import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export type WorkbenchSettings = {
  autoStartServer?: boolean
  defaultPort?: number
  enableLanReader?: boolean
  enableLanAccess?: boolean
  lanAccessPort?: number
  lanReaderPort?: number
  /** The effective Zhuque detector key — the plugin's stored secret, else the ambient
   *  variable; empty means the detector is off. */
  zhuqueApiKey?: string
}

export type ServerWorkspace = {
  workspaceId: string
  path: string
}

export type ServerState = {
  rootKey: string
  path: string
  workspaceId: string
  url: string
  port: number
  pid: number
  token: string | null
  adopted: boolean
  healthy: boolean
  lanEnabled: boolean
  lanUrls: string[]
}

export type ServerEntryResolution = {
  entry: string
  fallback: boolean
}

export type ServerEntryOptions = {
  fallbackEntry?: string
}

type StorageLike = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<unknown>
}

type ManagerDeps = {
  spawn?: typeof nodeSpawn
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  realpath?: (path: string) => string
  isProcessAlive?: (pid: number) => boolean
  /** Host executable to inspect when resolving Node; defaults to `process.execPath`. A test seam. */
  execPath?: string
}

export type ServerManagerOptions = {
  bridgeUrl: string
  bridgeToken: string
  getSettings: () => Promise<WorkbenchSettings>
  storage: StorageLike
  log?: (message: string) => void
  deps?: ManagerDeps
  /** The fingerprint of the key a server would spawn with right now; `'none'` when unset. */
  getKeyFingerprint?: () => string
}

type StoredServer = {
  root?: string
  path?: string
  workspaceId?: string
  url?: string
  port?: number
  pid?: number
  token?: string
  /** The digest of the key the recorded process spawned with — never the key itself. */
  keyFingerprint?: string
  updatedAt?: string
}

const READY_TIMEOUT_MS = 5000
const HEALTH_TIMEOUT_MS = 800
const STOP_TIMEOUT_MS = 3000
/** The fixed default port a main checkout binds when LAN access is on. */
export const LAN_ACCESS_DEFAULT_PORT = 10001
const LAN_ACCESS_PORT_MIN = 1024
const LAN_ACCESS_PORT_MAX = 65535

/**
 * Normalize the configured LAN access port, falling back to 10001 for any
 * non-integer or out-of-range value.
 *
 * @param value - the configured `lanAccessPort` value.
 * @returns a valid port number.
 */
export function normalizeLanAccessPort(value: unknown): number {
  const port = Number(value)
  if (!Number.isInteger(port) || port < LAN_ACCESS_PORT_MIN || port > LAN_ACCESS_PORT_MAX) {
    return LAN_ACCESS_DEFAULT_PORT
  }
  return port
}
const FALLBACK_SERVER_ENTRY = fileURLToPath(new URL('../runtime/server/bin/novel-workbench-server.mjs', import.meta.url))

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorWithCode(message: string, code: string, extra?: Record<string, unknown>): Error {
  const error = new Error(message) as Error & { code: string } & Record<string, unknown>
  error.code = code
  if (extra) Object.assign(error, extra)
  return error
}

/** Common macOS install locations a GUI-launched app may miss on PATH. */
const MACOS_NODE_FALLBACKS = ['/opt/homebrew/bin/node', '/usr/local/bin/node']

export type NodeExecutableOptions = {
  /** Host executable to inspect; defaults to `process.execPath`. */
  execPath?: string
  /** Environment to read `NOVEL_WORKBENCH_NODE` and `PATH` from; defaults to `process.env`. */
  env?: Record<string, string | undefined>
  /** Target platform; defaults to `process.platform`. */
  platform?: NodeJS.Platform
  /** File existence probe; defaults to `existsSync`. Injectable for tests. */
  exists?: (path: string) => boolean
}

function isNodeExecutable(path: string): boolean {
  // Match either separator so a Windows path is recognized even when the host running
  // the resolution is not Windows (tests, or a forward-slash path on win32).
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1).toLowerCase()
  return base === 'node' || base === 'node.exe'
}

/**
 * The Node.js executable the workbench child process should run under.
 *
 * Under `trusted-worker` the plugin host runs in Orca's Bun AOT runtime, so
 * `process.execPath` is `orca-runtime`, not Node — spawning it as the command
 * makes it reject the server entry as an unknown subcommand. Resolve the real
 * Node instead: an explicit `NOVEL_WORKBENCH_NODE` wins, our own Node runtime is
 * used as-is, and otherwise PATH (plus the usual macOS install dirs) is searched.
 */
export function resolveNodeExecutable(options: NodeExecutableOptions = {}): string {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const exists = options.exists ?? existsSync

  const override = typeof env.NOVEL_WORKBENCH_NODE === 'string' ? env.NOVEL_WORKBENCH_NODE.trim() : ''
  if (override !== '') return override

  const execPath = options.execPath ?? process.execPath
  if (isNodeExecutable(execPath)) return execPath

  const pathValue = typeof env.PATH === 'string'
    ? env.PATH
    : (typeof env.Path === 'string' ? env.Path : '')
  const pathDelimiter = platform === 'win32' ? ';' : delimiter
  const names = platform === 'win32' ? windowsNodeNames(env) : ['node']
  const candidates: string[] = []
  for (const dir of pathValue.split(pathDelimiter)) {
    if (dir === '') continue
    for (const name of names) candidates.push(join(dir, name))
  }
  if (platform === 'darwin') candidates.push(...MACOS_NODE_FALLBACKS)

  for (const candidate of candidates) {
    if (exists(candidate)) return candidate
  }

  throw errorWithCode(
    'cannot find a Node.js executable to run the workbench server: install Node.js, or set NOVEL_WORKBENCH_NODE to the path of a node binary',
    'server_node_missing',
    { execPath },
  )
}

function windowsNodeNames(env: Record<string, string | undefined>): string[] {
  const names = ['node.exe', 'node']
  const pathExt = typeof env.PATHEXT === 'string' && env.PATHEXT !== '' ? env.PATHEXT : '.EXE;.CMD;.BAT'
  for (const ext of pathExt.split(';')) {
    const suffix = ext.trim().toLowerCase()
    if (suffix === '') continue
    const name = `node${suffix}`
    if (!names.includes(name)) names.push(name)
  }
  return names
}

function recordPath(root: string): string {
  return join(root, '.novel-workbench', 'workbench-server.json')
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function trimUrl(url: string): string {
  return String(url || '').replace(/\/+$/, '')
}

/** Copies the LAN fields a ready line or `/api/health` reported onto a state, when present. */
function applyLan(
  target: { lanEnabled: boolean; lanUrls: string[] },
  source: Record<string, any> | null | undefined,
): void {
  if (!source) return
  if (typeof source.lanEnabled === 'boolean') target.lanEnabled = source.lanEnabled
  if (Array.isArray(source.lanUrls)) {
    target.lanUrls = source.lanUrls.filter((value: unknown): value is string => typeof value === 'string' && value !== '')
  }
}

function lanInfo(source: Record<string, any> | null | undefined): { lanEnabled: boolean; lanUrls: string[] } {
  const info = { lanEnabled: false, lanUrls: [] as string[] }
  applyLan(info, source)
  return info
}

/** Enough of a fingerprint to tell two apart in a log, and useless as a key. */
function shortFingerprint(fingerprint: string | undefined): string {
  return typeof fingerprint === 'string' && fingerprint !== '' ? fingerprint.slice(0, 8) : 'unknown'
}

function isMainCheckout(root: string): boolean {
  try {
    return statSync(join(root, '.git')).isDirectory()
  } catch {
    return false
  }
}

function hasStandaloneBundle(packageRoot: string): boolean {
  return existsSync(join(packageRoot, 'dist', 'index.html'))
    && existsSync(join(packageRoot, 'dist', 'workbench-standalone.js'))
    && existsSync(join(packageRoot, 'dist', 'vendor', 'react.production.min.js'))
    && existsSync(join(packageRoot, 'dist', 'vendor', 'react-dom.production.min.js'))
}

function isInside(root: string, target: string): boolean {
  try {
    const rootReal = realpathSync(root)
    const targetReal = realpathSync(target)
    return targetReal === rootReal || targetReal.startsWith(rootReal + sep)
  } catch {
    return false
  }
}

function hasResolvableDependencies(entry: string, boundaryRoot: string, packageRoot: string): boolean {
  const hasTreeNodeModules = existsSync(join(boundaryRoot, 'node_modules'))
    || existsSync(join(packageRoot, 'node_modules'))
  if (!hasTreeNodeModules) return false
  try {
    const resolved = createRequire(entry).resolve('@novel-workbench/core/core')
    return isInside(boundaryRoot, resolved)
  } catch {
    return false
  }
}

/**
 * Pick the server entry that can actually run for one worktree.
 *
 * A worktree that carries its own built workbench-server is preferred so a
 * developer can iterate on the server inside that branch. An old branch with no
 * workbench-server package, or a fresh worktree whose gitignored dist/ and
 * node_modules/ have not been built yet, falls back to the plugin checkout's
 * built entry. The caller always passes `--root <worktree>` to either entry, so
 * the fallback serves the worktree's own works/ and state files.
 *
 * @param worktreeRoot - absolute worktree root.
 * @param options - optional fallback entry override, used by tests.
 * @returns the runnable entry and whether it came from the plugin checkout.
 */
export function resolveServerEntry(worktreeRoot: string, options: ServerEntryOptions = {}): ServerEntryResolution {
  const root = resolve(worktreeRoot)
  const packageRoot = join(root, 'packages', 'server')
  const entry = join(packageRoot, 'bin', 'novel-workbench-server.mjs')
  const fallbackEntry = resolve(options.fallbackEntry ?? FALLBACK_SERVER_ENTRY)
  const fallbackPackageRoot = resolve(dirname(fallbackEntry), '..')
  if (
    existsSync(entry)
    && hasStandaloneBundle(packageRoot)
    && hasResolvableDependencies(entry, root, packageRoot)
  ) {
    return { entry, fallback: false }
  }

  if (!existsSync(fallbackEntry)) {
    const ownState = existsSync(entry)
      ? `the worktree entry ${entry} is not runnable (it needs dist/index.html, dist/workbench-standalone.js, dist/vendor/*, and installed node_modules)`
      : `the worktree entry ${entry} does not exist`
    throw errorWithCode(
      `standalone workbench entry is missing for ${root}: ${ownState}; the plugin's own ${fallbackEntry} also does not exist`,
      'server_entry_missing',
      { root, entry, fallback: fallbackEntry },
    )
  }
  if (!hasStandaloneBundle(fallbackPackageRoot)) {
    throw errorWithCode(
      `standalone workbench bundle is missing for ${root}: ${join(fallbackPackageRoot, 'dist')} is incomplete (requires index.html, workbench-standalone.js and the vendor react files); reinstall the plugin so its committed runtime/server/dist is present`,
      'server_bundle_missing',
      { root, entry: fallbackEntry, dist: join(fallbackPackageRoot, 'dist') },
    )
  }
  return { entry: fallbackEntry, fallback: true }
}

export function createServerManager(options: ServerManagerOptions) {
  const deps = options.deps ?? {}
  const spawnImpl = deps.spawn ?? nodeSpawn
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const sleep = deps.sleep ?? sleepDefault
  const realpath = deps.realpath ?? ((path: string) => realpathSync(path))
  const isProcessAlive = deps.isProcessAlive ?? ((pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return Boolean(error && (error as NodeJS.ErrnoException).code === 'EPERM')
    }
  })
  const getKeyFingerprint = options.getKeyFingerprint ?? (() => 'none')
  const bridgeUrl = trimUrl(options.bridgeUrl)
  const bridgeToken = options.bridgeToken
  const states = new Map<string, ServerState>()
  const inflight = new Map<string, Promise<ServerState>>()
  /** Tail of the restart queue per root, so two restarts of one root never interleave. */
  const restartQueue = new Map<string, Promise<ServerState>>()
  const safeRealpath = (path: string): string | null => {
    try {
      return realpath(path)
    } catch {
      return null
    }
  }

  const log = (message: string) => {
    try {
      options.log?.(message)
    } catch {
      // Logging must never take the worker down.
    }
  }

  async function probeHealth(url: string): Promise<Record<string, any> | null> {
    if (typeof fetchImpl !== 'function') return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS)
    try {
      const response = await fetchImpl(`${trimUrl(url)}/api/health`, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      })
      if (!response.ok) return null
      const body = await response.json().catch(() => null)
      return body && typeof body === 'object' ? body : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  async function readStoredServers(): Promise<Record<string, StoredServer>> {
    try {
      const value = await options.storage.get('servers')
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, StoredServer> : {}
    } catch {
      return {}
    }
  }

  async function writeStoredServer(state: ServerState, keyFingerprint: string): Promise<void> {
    try {
      const servers = await readStoredServers()
      servers[state.rootKey] = {
        root: state.rootKey,
        path: state.path,
        workspaceId: state.workspaceId,
        url: state.url,
        port: state.port,
        pid: state.pid,
        token: state.token ?? undefined,
        keyFingerprint,
        updatedAt: new Date().toISOString(),
      }
      await options.storage.set('servers', servers)
    } catch (error) {
      log(`could not persist server record: ${String(error)}`)
    }
  }

  async function forgetStoredServer(rootKey: string): Promise<void> {
    try {
      const servers = await readStoredServers()
      if (Object.hasOwn(servers, rootKey)) {
        delete servers[rootKey]
        await options.storage.set('servers', servers)
      }
    } catch {
      // A stale storage entry is harmless; the disk record is authoritative.
    }
  }

  async function registerBridge(state: ServerState): Promise<boolean> {
    if (typeof fetchImpl !== 'function' || !state.token) return false
    try {
      const response = await fetchImpl(`${state.url}/api/novel/bridge/register`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-novel-workbench-bridge-token': state.token,
        },
        body: JSON.stringify({
          bridgeUrl,
          bridgeToken: state.token,
          workspaceId: state.workspaceId,
        }),
      })
      if (!response.ok) return false
      const value = await response.json().catch(() => null)
      return Boolean(value && value.ok === true && value.connected === true)
    } catch {
      return false
    }
  }

  function toState(
    rootKey: string,
    workspace: ServerWorkspace,
    candidate: StoredServer,
    token: string | null,
    adopted: boolean,
    healthy: boolean,
    lanSource?: Record<string, any> | null,
  ): ServerState {
    const port = Number(candidate.port)
    return {
      rootKey,
      path: workspace.path,
      workspaceId: workspace.workspaceId,
      url: trimUrl(String(candidate.url || `http://127.0.0.1:${port}`)),
      port,
      pid: Number(candidate.pid),
      token,
      adopted,
      healthy,
      ...lanInfo(lanSource),
    }
  }

  async function adopt(rootKey: string, workspace: ServerWorkspace): Promise<ServerState | null> {
    const stored = await readStoredServers()
    const storedEntry = stored[rootKey]
    const diskEntry = readJson(recordPath(rootKey)) as StoredServer | null
    const candidate: StoredServer = {
      ...(storedEntry ?? {}),
      ...(diskEntry ?? {}),
    }
    if (!Number.isInteger(Number(candidate.port)) || !Number.isInteger(Number(candidate.pid))) return null
    const token = typeof storedEntry?.token === 'string' && storedEntry.token !== '' ? storedEntry.token : bridgeToken
    const candidateUrl = String(candidate.url || `http://127.0.0.1:${candidate.port}`)
    const health = await probeHealth(candidateUrl)
    if (health && health.ok === true && typeof health.root === 'string') {
      const healthRoot = safeRealpath(health.root) ?? health.root
      if (healthRoot === rootKey) {
        const state = toState(rootKey, workspace, candidate, token, true, true, health)
        state.pid = Number(health.pid ?? state.pid)
        state.url = trimUrl(String(health.url || state.url))
        state.port = Number(health.port ?? state.port)
        states.set(rootKey, state)
        const connected = await registerBridge(state)
        log(connected
          ? `adopted workbench server ${state.url} for ${rootKey}`
          : `adopted workbench server ${state.url} without a live bridge`)
        return state
      }
      // Another checkout answers on our recorded port: the lock file is stale.
      await unlink(recordPath(rootKey)).catch(() => {})
      await forgetStoredServer(rootKey)
      return null
    }
    if (isProcessAlive(Number(candidate.pid))) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await sleep(250)
        const retry = await probeHealth(candidateUrl)
        if (!retry || retry.ok !== true || typeof retry.root !== 'string') continue
        const retryRoot = safeRealpath(retry.root)
        if (retryRoot === rootKey) {
          const state = toState(rootKey, workspace, candidate, token, true, true, retry)
          state.pid = Number(retry.pid ?? state.pid)
          state.url = trimUrl(String(retry.url || state.url))
          state.port = Number(retry.port ?? state.port)
          states.set(rootKey, state)
          await registerBridge(state)
          return state
        }
        if (retryRoot !== null) {
          // The recorded pid was reused by an unrelated process; drop the stale lock.
          await unlink(recordPath(rootKey)).catch(() => {})
          await forgetStoredServer(rootKey)
          return null
        }
      }
      throw errorWithCode(
        `workbench server pid ${candidate.pid} is alive but did not answer /api/health`,
        'server_unhealthy',
        { pid: candidate.pid, url: candidate.url },
      )
    }
    await unlink(recordPath(rootKey)).catch(() => {})
    await forgetStoredServer(rootKey)
    return null
  }

  function choosePort(rootKey: string, settings: WorkbenchSettings): { port: number; autoIncrement: boolean } {
    if (!isMainCheckout(rootKey)) return { port: 0, autoIncrement: false }
    if (settings.enableLanAccess === true) {
      return { port: normalizeLanAccessPort(settings.lanAccessPort), autoIncrement: true }
    }
    const configured = Number(settings.defaultPort)
    if (Number.isInteger(configured) && configured > 0) return { port: configured, autoIncrement: false }
    return { port: 0, autoIncrement: false }
  }

  async function spawnServer(rootKey: string, workspace: ServerWorkspace): Promise<ServerState> {
    const settings = await options.getSettings()
    const resolution = resolveServerEntry(rootKey)
    const entry = resolution.entry
    if (resolution.fallback) {
      log(`workbench server for ${rootKey} uses the plugin's built entry ${entry}`)
    }
    const mainCheckout = isMainCheckout(rootKey)
    const lanAccess = settings.enableLanAccess === true
    const { port, autoIncrement: autoIncrementPort } = choosePort(rootKey, settings)
    const token = bridgeToken
    const args = [
      entry,
      '--root', rootKey,
      '--port', String(port),
      '--workspace-id', workspace.workspaceId,
      '--bridge-url', bridgeUrl,
    ]
    if (lanAccess) args.push('--lan-access')
    if (autoIncrementPort) args.push('--port-auto-increment')
    if (settings.enableLanReader === true && mainCheckout) {
      args.push('--lan', '--lan-port', String(Number(settings.lanReaderPort) || 10000))
    }
    // The runtime only ever reads the key from the environment; the worker hands us the
    // effective one (its encrypted secret, else the ambient variable). An empty key passes
    // nothing at all — what the runtime's "not configured" branch keys on — and a blank
    // ambient variable is dropped rather than passed through as a key.
    const env: Record<string, string | undefined> = { ...process.env, NOVEL_WORKBENCH_BRIDGE_TOKEN: token }
    const zhuqueApiKey = typeof settings.zhuqueApiKey === 'string' ? settings.zhuqueApiKey.trim() : ''
    if (zhuqueApiKey !== '') env.NOVEL_ZHUQUE_API_KEY = zhuqueApiKey
    else delete env.NOVEL_ZHUQUE_API_KEY
    // Recorded next to the pid so a worker that reloaded can tell whether the process still
    // running on that port is holding the key we would spawn with today.
    const keyFingerprint = getKeyFingerprint()
    const nodeExecutable = resolveNodeExecutable({ execPath: deps.execPath, env: process.env })
    const child = spawnImpl(nodeExecutable, args, {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    const ready = await new Promise<Record<string, any>>((resolve, reject) => {
      let settled = false
      let buffer = ''
      let stderr = ''
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill('SIGTERM') } catch { /* best effort */ }
        reject(errorWithCode('workbench server did not report ready in 5s', 'server_start_timeout'))
      }, READY_TIMEOUT_MS)
      const finish = (error: Error | null, value?: Record<string, any>) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value ?? {})
      }
      child.once('error', (error) => finish(errorWithCode(String(error), 'server_spawn_failed')))
      child.once('exit', (code) => finish(errorWithCode(
        `workbench server exited before ready (${code})${stderr ? `: ${stderr.trim()}` : ''}`,
        'server_exited',
      )))
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        buffer += chunk
        let newline = buffer.indexOf('\n')
        while (newline !== -1) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (line.startsWith('{')) {
            try {
              const value = JSON.parse(line)
              if (value && value.event === 'ready') {
                finish(null, value)
                return
              }
            } catch {
              // Non-JSON output is ignored until the ready line arrives.
            }
          }
          newline = buffer.indexOf('\n')
        }
      })
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-4000)
      })
    })
    if (typeof ready.root === 'string' && ready.root !== '') {
      const reportedRoot = safeRealpath(ready.root) ?? resolve(ready.root)
      if (reportedRoot !== rootKey) {
        try { child.kill('SIGTERM') } catch { /* best effort */ }
        throw errorWithCode(
          `workbench server reported root ${ready.root} while ${rootKey} was requested`,
          'server_root_mismatch',
          { root: rootKey, reportedRoot: ready.root },
        )
      }
    }
    child.stdout?.removeAllListeners('data')
    child.stderr?.removeAllListeners('data')
    child.stdout?.resume()
    child.stderr?.resume()
    ;(child.stdout as unknown as { unref?: () => void } | null)?.unref?.()
    ;(child.stderr as unknown as { unref?: () => void } | null)?.unref?.()
    child.unref()
    child.on('error', () => {})
    const state: ServerState = {
      rootKey,
      path: workspace.path,
      workspaceId: workspace.workspaceId,
      url: trimUrl(String(ready.url || `http://127.0.0.1:${ready.port}`)),
      port: Number(ready.port),
      pid: Number(ready.pid || child.pid),
      token,
      adopted: false,
      healthy: true,
      ...lanInfo(ready),
    }
    if (typeof ready.lanEnabled !== 'boolean' || !Array.isArray(ready.lanUrls)) {
      applyLan(state, await probeHealth(state.url))
    }
    states.set(rootKey, state)
    await writeStoredServer(state, keyFingerprint)
    const connected = await registerBridge(state)
    log(connected
      ? `started workbench server ${state.url} for ${rootKey}`
      : `started workbench server ${state.url} for ${rootKey}; bridge registration failed`)
    return state
  }

  async function ensureServer(workspace: ServerWorkspace): Promise<ServerState> {
    let rootKey = safeRealpath(workspace.path)
    if (!rootKey) {
      const memoryMatch = [...states.values()].find((entry) => entry.path === workspace.path)
      rootKey = memoryMatch?.rootKey ?? workspace.path
    }
    const existing = states.get(rootKey)
    if (existing) {
      const health = await probeHealth(existing.url)
      if (health && health.ok === true) return existing
      states.delete(rootKey)
    }
    const running = inflight.get(rootKey)
    if (running) return running
    const task = (async () => {
      const adopted = await adopt(rootKey, workspace)
      if (adopted) return adopted
      return spawnServer(rootKey, workspace)
    })()
    inflight.set(rootKey, task)
    try {
      return await task
    } finally {
      inflight.delete(rootKey)
    }
  }

  async function stopForWorkspace(path: string): Promise<{ stopped: boolean; pid?: number; reason?: string }> {
    const stored = await readStoredServers()
    let rootKey = safeRealpath(path)
    if (!rootKey) {
      const memoryMatch = [...states.values()].find((entry) => entry.path === path)
      if (memoryMatch) rootKey = memoryMatch.rootKey
    }
    if (!rootKey) {
      const storedMatch = Object.entries(stored).find(([, entry]) => entry?.path === path)
      if (storedMatch) rootKey = storedMatch[0]
    }
    if (!rootKey) return { stopped: false, reason: 'not_running' }
    const diskEntry = readJson(recordPath(rootKey)) as StoredServer | null
    const memory = states.get(rootKey)
    const candidate: StoredServer = {
      ...(stored[rootKey] ?? {}),
      ...(diskEntry ?? {}),
      ...(memory ? { url: memory.url, port: memory.port, pid: memory.pid } : {}),
    }
    const pid = Number(candidate.pid)
    if (!Number.isInteger(pid) || pid <= 0) {
      states.delete(rootKey)
      return { stopped: false, reason: 'not_running' }
    }
    const candidateUrl = String(candidate.url || `http://127.0.0.1:${candidate.port}`)
    const health = await probeHealth(candidateUrl)
    const healthRoot = health && typeof health.root === 'string' ? (safeRealpath(health.root) ?? health.root) : null
    if (!health || health.ok !== true || Number(health.pid) !== pid || healthRoot !== rootKey) {
      states.delete(rootKey)
      return { stopped: false, pid, reason: 'pid_not_verified' }
    }
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      states.delete(rootKey)
      return { stopped: false, pid, reason: 'signal_failed' }
    }
    const deadline = Date.now() + STOP_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (!isProcessAlive(pid)) break
      await sleep(100)
    }
    states.delete(rootKey)
    await forgetStoredServer(rootKey)
    await unlink(recordPath(rootKey)).catch(() => {})
    return { stopped: true, pid }
  }

  async function restartServerOnce(workspace: ServerWorkspace): Promise<ServerState> {
    await stopForWorkspace(workspace.path)
    const rootKey = safeRealpath(workspace.path) ?? workspace.path
    const stored = await readStoredServers()
    const diskEntry = readJson(recordPath(rootKey)) as StoredServer | null
    const memory = states.get(rootKey)
    const candidate: StoredServer = {
      ...(stored[rootKey] ?? {}),
      ...(diskEntry ?? {}),
      ...(memory ? { url: memory.url, port: memory.port, pid: memory.pid } : {}),
    }
    if (Number.isInteger(Number(candidate.port))) {
      const health = await probeHealth(String(candidate.url || `http://127.0.0.1:${candidate.port}`))
      if (
        health && health.ok === true && typeof health.root === 'string'
        && (safeRealpath(health.root) ?? health.root) === rootKey
      ) {
        throw errorWithCode('workbench server is still running', 'server_still_running', { pid: health.pid })
      }
    }
    states.delete(rootKey)
    await unlink(recordPath(rootKey)).catch(() => {})
    await forgetStoredServer(rootKey)
    return ensureServer(workspace)
  }

  /**
   * Serialize restarts of the same root.
   *
   * Two restarts racing on one root would each run `stopForWorkspace`, and the second could kill
   * the process the first just spawned (or see it alive and throw `server_still_running`). Queueing
   * per root makes them run one after another, so each restart stops only the server it replaces.
   *
   * @param workspace - the workspace whose server restarts.
   * @returns the state of the server this restart spawned.
   */
  async function restartServer(workspace: ServerWorkspace): Promise<ServerState> {
    const rootKey = safeRealpath(workspace.path) ?? workspace.path
    const previous = restartQueue.get(rootKey) ?? Promise.resolve(null as unknown as ServerState)
    const task = previous.catch(() => null).then(() => restartServerOnce(workspace))
    restartQueue.set(rootKey, task)
    try {
      return await task
    } finally {
      if (restartQueue.get(rootKey) === task) restartQueue.delete(rootKey)
    }
  }

  /**
   * Take over the servers that are still running, then align them with the key they must hold.
   *
   * A worker reload starts with nothing in memory, so the stored records are the only evidence
   * that a process started before the reload is still up — and the bridge it registered died with
   * the worker that reloaded. Adopting is therefore unconditional: it probes liveness, puts the
   * server back into `states` and registers the bridge again. Only the *restart* depends on the
   * key: a server reads the key once, at spawn, so a record whose fingerprint disagrees with
   * `fingerprint`, or that predates fingerprints entirely, is restarted once — the new process
   * spawns with the current key and the record is rewritten with its fingerprint. A record that
   * already matches keeps running. A record that no longer answers for this root is only cleaned
   * up by `adopt`, because there is nothing to restart. Failures are logged and never thrown: the
   * key is stored either way, and the writer can restart by hand.
   *
   * @param fingerprint - the fingerprint of the effective key right now, or `null` when the key
   *   could not be read: adopt (safe either way), but never restart on a guess.
   */
  async function adoptAndReconcile(fingerprint: string | null): Promise<void> {
    const stored = await readStoredServers()
    // Each root is visited once per activation, whichever of the two sources named it.
    const rootKeys = new Set<string>([...Object.keys(stored), ...states.keys()])
    for (const rootKey of rootKeys) {
      try {
        // The same merge `adopt` reads, so a disk record that lost its storage entry still counts.
        const record: StoredServer = {
          ...(stored[rootKey] ?? {}),
          ...(readJson(recordPath(rootKey)) as StoredServer | null ?? {}),
        }
        const workspace: ServerWorkspace = {
          workspaceId: String(record.workspaceId ?? states.get(rootKey)?.workspaceId ?? 'default'),
          path: rootKey,
        }
        // `adopt` is the liveness test: it returns a state only when a process is alive and its
        // /api/health answers for this root, and it drops the record when it is not.
        const adopted = await adopt(rootKey, workspace)
        if (!adopted) continue
        if (fingerprint === null || record.keyFingerprint === fingerprint) continue
        await restartServer(workspace)
        log(`restarted workbench server for ${rootKey} on key ${shortFingerprint(fingerprint)} (recorded ${shortFingerprint(record.keyFingerprint)})`)
      } catch (error) {
        log(`could not align the workbench server key for ${rootKey}: ${String(error)}`)
      }
    }
  }

  async function statusForWorkspace(path: string): Promise<ServerState | null> {
    const rootKey = safeRealpath(path) ?? path
    const memory = states.get(rootKey)
    if (memory) {
      const health = await probeHealth(memory.url)
      if (!health) return null
      applyLan(memory, health)
      return memory
    }
    const stored = await readStoredServers()
    const diskEntry = readJson(recordPath(rootKey)) as StoredServer | null
    const candidate: StoredServer = { ...(stored[rootKey] ?? {}), ...(diskEntry ?? {}) }
    if (!Number.isInteger(Number(candidate.port))) return null
    const health = await probeHealth(String(candidate.url || `http://127.0.0.1:${candidate.port}`))
    if (!health) return null
    return {
      rootKey,
      path,
      workspaceId: String(health.workspaceId ?? candidate.workspaceId ?? 'default'),
      url: trimUrl(String(health.url || candidate.url)),
      port: Number(health.port ?? candidate.port),
      pid: Number(health.pid ?? candidate.pid),
      token: typeof stored[rootKey]?.token === 'string' ? stored[rootKey].token : null,
      adopted: true,
      healthy: true,
      ...lanInfo(health),
    }
  }

  function deactivate(): void {
    // Deliberately leaves healthy servers running: a worker reload must not
    // disconnect the browser tab the writer is editing in.
  }

  return {
    ensureServer,
    stopForWorkspace,
    restartServer,
    adoptAndReconcile,
    statusForWorkspace,
    deactivate,
    states,
  }
}
