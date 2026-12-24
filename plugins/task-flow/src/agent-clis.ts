// Agent CLI environment manager (view F): a static catalog of official CLIs, safe PATH/common-dir
// version probing with a whitelisted environment, package-manager detection, immutable whitelist
// install/update commands, and a cancellable streaming runner. Nothing here ever runs a shell string,
// elevates privileges, or edits a shell profile.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentCliCommand,
  AgentCliItemView,
  AgentCliManagerView,
  AgentCliProgress,
  AgentCliRunResult,
  AgentCliSource,
  PackageManagerId,
  RawInstalledAgent,
} from './protocol.ts'
import { planSpawn, type ExecFileFn } from './orca-cli.ts'

export type { AgentCliCommand, AgentCliItemView, AgentCliManagerView, AgentCliRunResult }

export type AgentCliCatalogEntry = {
  id: string
  name: string
  command: string
  versionArgs: string[]
  source: AgentCliSource
  packageName?: string
  brewFormula?: string
  brewCask?: string
  wingetId?: string
  /** Shown when no package manager is available (display only, never executed). */
  manualCommand: string
  /** Common install locations relative to the user's home, probed after PATH. */
  commonPaths?: string[]
}

/**
 * The static official CLI catalog. `source: 'orca'` entries are covered by Orca's own managed
 * updater table; `source: 'external'` entries (e.g. `pi`) are not, and are installed/updated here via
 * the user's existing package manager. Every package/formula id is a fixed literal — never input.
 */
export const AGENT_CLI_CATALOG: readonly AgentCliCatalogEntry[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@anthropic-ai/claude-code',
    wingetId: 'Anthropic.ClaudeCode',
    manualCommand: 'npm install -g @anthropic-ai/claude-code@latest',
    commonPaths: ['.local/bin/claude', '.claude/local/claude'],
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@openai/codex',
    brewCask: 'codex',
    wingetId: 'OpenAI.Codex',
    manualCommand: 'npm install -g @openai/codex@latest',
    commonPaths: ['.local/bin/codex', '.cargo/bin/codex'],
  },
  {
    id: 'grok',
    name: 'Grok CLI',
    command: 'grok',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@xai-official/grok',
    wingetId: 'xAI.GrokBuild',
    manualCommand: 'npm install -g @xai-official/grok@latest',
    commonPaths: ['.local/bin/grok'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: 'opencode-ai',
    brewFormula: 'opencode',
    manualCommand: 'npm install -g opencode-ai',
    commonPaths: ['.opencode/bin/opencode', '.local/bin/opencode'],
  },
  {
    id: 'omp',
    name: 'OMP',
    command: 'omp',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@oh-my-pi/pi-coding-agent',
    manualCommand: 'npm install -g @oh-my-pi/pi-coding-agent@latest',
    commonPaths: ['.local/bin/omp'],
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    command: 'copilot',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@github/copilot',
    manualCommand: 'npm install -g @github/copilot@latest',
    commonPaths: ['.local/bin/copilot'],
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    command: 'kimi',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@moonshot-ai/kimi-code',
    brewFormula: 'kimi-code',
    manualCommand: 'npm install -g @moonshot-ai/kimi-code@latest',
    commonPaths: ['.local/bin/kimi'],
  },
  {
    id: 'cursor',
    name: 'Cursor Agent',
    command: 'cursor-agent',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: 'curl https://cursor.com/install -fsS | bash',
    commonPaths: ['.local/bin/cursor-agent'],
  },
  {
    id: 'aug',
    name: 'Auggie',
    command: 'auggie',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@augmentcode/auggie',
    manualCommand: 'npm install -g @augmentcode/auggie@latest',
    commonPaths: ['.local/bin/auggie'],
  },
  {
    id: 'kilo',
    name: 'Kilo Code',
    command: 'kilo',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@kilocode/cli',
    manualCommand: 'npm install -g @kilocode/cli@latest',
    commonPaths: ['.local/bin/kilo'],
  },
  {
    id: 'mimo-code',
    name: 'MiMo Code',
    command: 'mimo',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@mimo-ai/cli',
    brewFormula: 'mimo-code',
    manualCommand: 'npm install -g @mimo-ai/cli@latest',
    commonPaths: ['.local/bin/mimo'],
  },
  {
    id: 'qwen-code',
    name: 'Qwen Code',
    command: 'qwen',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@qwen-code/qwen-code',
    brewFormula: 'qwen-code',
    manualCommand: 'npm install -g @qwen-code/qwen-code@latest',
    commonPaths: ['.local/bin/qwen'],
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy Code',
    command: 'codebuddy',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@tencent-ai/codebuddy-code',
    manualCommand: 'npm install -g @tencent-ai/codebuddy-code@latest',
    commonPaths: ['.local/bin/codebuddy'],
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    command: 'agy',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: '请通过 Antigravity 官方安装包安装 CLI（agy）',
    commonPaths: ['.local/bin/agy'],
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    command: 'dsh',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@deepseek-ai/dsh',
    manualCommand: 'npm install -g @deepseek-ai/dsh@latest',
    commonPaths: ['.local/bin/dsh'],
  },
  {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    versionArgs: ['--version'],
    source: 'external',
    packageName: '@earendil-works/pi-coding-agent',
    manualCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
    commonPaths: ['.pi/agent/bin/pi', '.local/bin/pi'],
  },
]

/** The environment keys a package-manager probe or install child may see (no unrelated secrets). */
export const TOOLCHAIN_ENV_KEYS = [
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'TERM',
  'SHELL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NPM_CONFIG_PREFIX',
  'PNPM_HOME',
  'VOLTA_HOME',
  'BUN_INSTALL',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'MISE_DATA_DIR',
  'MISE_CONFIG_DIR',
  'MISE_CACHE_DIR',
  'MISE_STATE_DIR',
  'HOMEBREW_PREFIX',
]

/** Manager probe preference per platform: existing user toolchains first, no elevation. */
export function managerOrderFor(platform: NodeJS.Platform = process.platform): PackageManagerId[] {
  if (platform === 'win32') return ['npm', 'pnpm', 'yarn', 'winget', 'mise', 'brew']
  return ['npm', 'pnpm', 'yarn', 'brew', 'mise', 'winget']
}

/** The executable name a manager needs on the given platform (Windows batch shims go through planSpawn). */
export function managerFile(manager: PackageManagerId, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    if (manager === 'npm' || manager === 'pnpm' || manager === 'yarn') return `${manager}.cmd`
    if (manager === 'winget') return 'winget.exe'
  }
  return manager
}

/** Static, whitelist-only argument arrays for one catalog entry + manager + action. */
export function commandArgsFor(
  entry: AgentCliCatalogEntry,
  manager: PackageManagerId,
  action: 'install' | 'update',
): string[] | null {
  const pkg = entry.packageName
  if (manager === 'npm' && pkg) return ['install', '-g', `${pkg}@latest`]
  if (manager === 'pnpm' && pkg) return ['add', '-g', `${pkg}@latest`]
  if (manager === 'yarn' && pkg) return ['global', 'add', `${pkg}@latest`]
  if (manager === 'mise' && pkg) return ['use', '-g', `npm:${pkg}@latest`]
  if (manager === 'brew') {
    if (entry.brewCask) {
      return action === 'update'
        ? ['upgrade', '--cask', entry.brewCask]
        : ['install', '--cask', entry.brewCask]
    }
    if (entry.brewFormula) {
      return action === 'update'
        ? ['upgrade', entry.brewFormula]
        : ['install', entry.brewFormula]
    }
    return null
  }
  if (manager === 'winget' && entry.wingetId) {
    return action === 'update'
      ? ['upgrade', '-e', '--id', entry.wingetId]
      : ['install', '-e', '--id', entry.wingetId]
  }
  return null
}

/** The immutable server-side command plan for one CLI (never accepts caller-supplied arguments). */
export function resolveAgentCliCommand(
  entry: AgentCliCatalogEntry,
  manager: PackageManagerId,
  action: 'install' | 'update',
  platform: NodeJS.Platform = process.platform,
): AgentCliCommand | null {
  const args = commandArgsFor(entry, manager, action)
  if (!args) return null
  const file = managerFile(manager, platform)
  return { manager, file, args, display: `${manager} ${args.join(' ')}` }
}

export function findAgentCliEntry(cliId: string): AgentCliCatalogEntry | null {
  const wanted = (cliId ?? '').trim().toLowerCase()
  if (!wanted) return null
  return AGENT_CLI_CATALOG.find((entry) => entry.id.toLowerCase() === wanted) ?? null
}

/** Whitelisted environment with the user's common bin dirs appended to PATH for probe/install. */
export function toolchainEnv(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const key of TOOLCHAIN_ENV_KEYS) {
    if (env[key] !== undefined) out[key] = env[key]
  }
  const pathKey = out.PATH !== undefined ? 'PATH' : out.Path !== undefined ? 'Path' : 'PATH'
  const existing = (out[pathKey] ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)
  const common = commonBinDirs(home, platform)
  const merged: string[] = []
  const seen = new Set<string>()
  for (const dir of [...existing, ...common]) {
    if (!dir) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(dir)
  }
  out[pathKey] = merged.join(platform === 'win32' ? ';' : ':')
  return out
}

export function commonBinDirs(home: string, platform: NodeJS.Platform = process.platform): string[] {
  const dirs = [
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
  ]
  if (platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin')
  else if (platform === 'win32') dirs.push(join(home, 'AppData', 'Roaming', 'npm'))
  else dirs.push('/usr/local/bin', '/usr/bin', '/bin')
  return dirs
}

/** Extracts the first semver-looking token from a `--version` output. */
export function parseVersionText(text: string | null | undefined): string | null {
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text ?? '')
  return match ? match[1]! : null
}

export type AgentCliProbeDeps = {
  execFile: ExecFileFn
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  home?: string
  exists?: (path: string) => boolean
  now?: () => number
}

async function runProbe(
  execFile: ExecFileFn,
  file: string,
  args: string[],
  env: Record<string, string | undefined>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFile(file, args, { timeoutMs: 5_000, maxBuffer: 256 * 1024, env })
    return { code: result.code, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  } catch (error) {
    return { code: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
  }
}

/** Probes which package managers exist on this host, in the platform's preference order. */
export async function probePackageManagers(deps: AgentCliProbeDeps): Promise<AgentCliManagerView[]> {
  const platform = deps.platform ?? process.platform
  const home = deps.home?.trim() || deps.env?.HOME?.trim() || deps.env?.USERPROFILE?.trim() || homedir()
  const env = toolchainEnv(deps.env ?? process.env, home, platform)
  const managers: AgentCliManagerView[] = []
  for (const manager of managerOrderFor(platform)) {
    const result = await runProbe(deps.execFile, managerFile(manager, platform), ['--version'], env)
    const ok = result.code === 0
    managers.push({
      id: manager,
      available: ok,
      ...(ok ? { version: parseVersionText(`${result.stdout}\n${result.stderr}`) } : {}),
    })
  }
  return managers
}

/** Probes one CLI's version via PATH first, then the catalog's common install locations. */
export async function probeAgentCli(
  entry: AgentCliCatalogEntry,
  deps: AgentCliProbeDeps,
): Promise<{ installed: boolean; version: string | null }> {
  const platform = deps.platform ?? process.platform
  const home = deps.home?.trim() || deps.env?.HOME?.trim() || deps.env?.USERPROFILE?.trim() || homedir()
  const env = toolchainEnv(deps.env ?? process.env, home, platform)
  const exists = deps.exists ?? ((path: string) => existsSync(path))
  const candidates: { file: string; args: string[]; check?: boolean }[] = [
    { file: entry.command, args: entry.versionArgs },
  ]
  if (platform === 'win32') {
    candidates.push({ file: `${entry.command}.cmd`, args: entry.versionArgs })
    candidates.push({ file: `${entry.command}.exe`, args: entry.versionArgs })
  }
  for (const relative of entry.commonPaths ?? []) {
    const base = join(home, relative)
    if (platform === 'win32') {
      candidates.push({ file: `${base}.exe`, args: entry.versionArgs, check: true })
      candidates.push({ file: `${base}.cmd`, args: entry.versionArgs, check: true })
      candidates.push({ file: base, args: entry.versionArgs, check: true })
    } else {
      candidates.push({ file: base, args: entry.versionArgs, check: true })
    }
  }
  for (const candidate of candidates) {
    if (candidate.check && !exists(candidate.file)) continue
    const result = await runProbe(deps.execFile, candidate.file, candidate.args, env)
    if (result.code === 0) {
      return { installed: true, version: parseVersionText(`${result.stdout}\n${result.stderr}`) }
    }
    // A binary that answers with a non-zero code but printed a version still exists on this host.
    const version = parseVersionText(`${result.stdout}\n${result.stderr}`)
    if (candidate.check && version) return { installed: true, version }
  }
  return { installed: false, version: null }
}

/** The manager chosen for a CLI: the first detected available manager with a static template. */
export function selectPackageManager(
  entry: AgentCliCatalogEntry,
  managers: readonly AgentCliManagerView[],
  platform: NodeJS.Platform = process.platform,
): PackageManagerId | null {
  const available = new Set(managers.filter((manager) => manager.available).map((manager) => manager.id))
  for (const manager of managerOrderFor(platform)) {
    if (!available.has(manager)) continue
    if (commandArgsFor(entry, manager, 'install') || commandArgsFor(entry, manager, 'update')) return manager
  }
  return null
}

/* --- streaming process seam ------------------------------------------------------------- */

export type SpawnProcess = {
  onData(callback: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void): void
  onExit(callback: (code: number | null, signal: NodeJS.Signals | null) => void): void
  kill(signal?: NodeJS.Signals): void
}

export type SpawnProcessFn = (
  file: string,
  args: string[],
  options: { env: Record<string, string | undefined>; windowsVerbatimArguments?: boolean },
) => SpawnProcess

/** The real spawn seam: argument array, no shell, piped stdout/stderr, hidden window. */
export function createSpawnProcess(
  platform: NodeJS.Platform = process.platform,
  baseEnv: Record<string, string | undefined> = process.env,
): SpawnProcessFn {
  return (file, args, options) => {
    const plan = planSpawn(file, args, { platform, env: baseEnv })
    const child = plan.ok
      ? spawn(plan.file, plan.args, {
          env: options.env as NodeJS.ProcessEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        })
      : null
    const dataCallbacks: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void)[] = []
    const exitCallbacks: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = []
    let exited = false
    const emitExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (exited) return
      exited = true
      for (const callback of exitCallbacks) callback(code, signal)
    }
    if (!plan.ok || !child) {
      const message = plan.ok ? '无法启动子进程' : plan.error
      queueMicrotask(() => {
        for (const callback of dataCallbacks) callback({ stream: 'stderr', text: `${message}\n` })
        emitExit(1, null)
      })
      return {
        onData(callback) {
          dataCallbacks.push(callback)
        },
        onExit(callback) {
          exitCallbacks.push(callback)
        },
        kill() {},
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (text: string) => {
      for (const callback of dataCallbacks) callback({ stream: 'stdout', text })
    })
    child.stderr?.on('data', (text: string) => {
      for (const callback of dataCallbacks) callback({ stream: 'stderr', text })
    })
    child.on('error', (error) => {
      for (const callback of dataCallbacks) callback({ stream: 'stderr', text: `${error.message}\n` })
      emitExit(1, null)
    })
    child.on('close', (code, signal) => emitExit(code, signal))
    return {
      onData(callback) {
        dataCallbacks.push(callback)
      },
      onExit(callback) {
        exitCallbacks.push(callback)
      },
      kill(signal) {
        try {
          child.kill(signal ?? 'SIGTERM')
        } catch {
          // The child already exited; nothing to kill.
        }
      },
    }
  }
}

export type AgentCliManagerDeps = AgentCliProbeDeps & {
  spawn?: SpawnProcessFn
  listOrcaInstalled?: () => Promise<RawInstalledAgent[] | null>
  /** Hard timeout for one install/update run (default 10 minutes). */
  runTimeoutMs?: number
}

export type AgentCliManager = {
  list(): Promise<{ items: AgentCliItemView[]; managers: AgentCliManagerView[]; checkedAt: number }>
  run(input: {
    cliId: string
    action?: 'install' | 'update'
    onProgress?: (progress: AgentCliProgress) => void
  }): Promise<AgentCliRunResult>
  cancel(input?: { runId?: string; cliId?: string }): { ok: boolean; message: string; runId?: string }
  dispose(): void
}

type ActiveRun = {
  cliId: string
  runId: string
  cancelled: boolean
  process: SpawnProcess | null
  killTimer: ReturnType<typeof setTimeout> | null
}

const MAX_TAIL_LINES = 40
const RUN_TIMEOUT_MS = 10 * 60_000

function orcaRecognizedSet(rows: readonly RawInstalledAgent[] | null): Set<string> {
  const set = new Set<string>()
  for (const row of rows ?? []) {
    if (row.id) set.add(row.id.trim().toLowerCase())
    if (row.name) set.add(row.name.trim().toLowerCase())
  }
  return set
}

function isRecognized(entry: AgentCliCatalogEntry, recognized: Set<string>): boolean {
  return (
    recognized.has(entry.id.toLowerCase()) ||
    recognized.has(entry.command.toLowerCase()) ||
    recognized.has(entry.name.toLowerCase())
  )
}

export function createAgentCliManager(deps: AgentCliManagerDeps): AgentCliManager {
  const now = deps.now ?? (() => Date.now())
  const platform = deps.platform ?? process.platform
  const home = deps.home?.trim() || deps.env?.HOME?.trim() || deps.env?.USERPROFILE?.trim() || homedir()
  const spawnFn = deps.spawn ?? createSpawnProcess(platform, deps.env ?? process.env)
  const active = new Map<string, ActiveRun>()
  let seq = 0

  const listOrcaInstalled = async (): Promise<RawInstalledAgent[] | null> => {
    if (!deps.listOrcaInstalled) return null
    try {
      return await deps.listOrcaInstalled()
    } catch {
      return null
    }
  }

  const list = async (): Promise<{
    items: AgentCliItemView[]
    managers: AgentCliManagerView[]
    checkedAt: number
  }> => {
    const managers = await probePackageManagers(deps)
    const recognized = orcaRecognizedSet(await listOrcaInstalled())
    const items: AgentCliItemView[] = []
    // Probe versions with a small bounded pool so the drawer opens fast even with 16 CLIs.
    const probePool = 4
    let next = 0
    const probed: { installed: boolean; version: string | null }[] = new Array(AGENT_CLI_CATALOG.length)
    await Promise.all(
      Array.from({ length: Math.min(probePool, AGENT_CLI_CATALOG.length) }, async () => {
        while (next < AGENT_CLI_CATALOG.length) {
          const index = next++
          probed[index] = await probeAgentCli(AGENT_CLI_CATALOG[index]!, deps)
        }
      }),
    )
    for (let index = 0; index < AGENT_CLI_CATALOG.length; index += 1) {
      const entry = AGENT_CLI_CATALOG[index]!
      const orcaRecognized = isRecognized(entry, recognized)
      const probe = probed[index] ?? { installed: false, version: null }
      const installed = orcaRecognized || probe.installed
      const action: 'install' | 'update' = installed ? 'update' : 'install'
      const manager = selectPackageManager(entry, managers, platform)
      const commandPlan = manager ? resolveAgentCliCommand(entry, manager, action, platform) : null
      items.push({
        id: entry.id,
        name: entry.name,
        command: entry.command,
        source: entry.source,
        installed,
        version: probe.version,
        orcaRecognized,
        action,
        manager,
        commandPlan,
        manualCommand: entry.manualCommand,
      })
    }
    return { items, managers, checkedAt: now() }
  }

  const run = async (input: {
    cliId: string
    action?: 'install' | 'update'
    onProgress?: (progress: AgentCliProgress) => void
  }): Promise<AgentCliRunResult> => {
    const entry = findAgentCliEntry(input?.cliId ?? '')
    const action: 'install' | 'update' = input?.action === 'update' ? 'update' : 'install'
    const runId = `cli-${now().toString(36)}-${++seq}`
    const base = {
      cliId: entry?.id ?? String(input?.cliId ?? ''),
      runId,
      action,
      exitCode: null as number | null,
      command: null as AgentCliCommand | null,
      tail: [] as string[],
      installed: false,
      version: null as string | null,
      orcaRecognized: false,
    }
    if (!entry) {
      return { ...base, ok: false, message: '未知的 Agent CLI，无法生成安装命令' }
    }
    const managers = await probePackageManagers(deps)
    const manager = selectPackageManager(entry, managers, platform)
    const command = manager ? resolveAgentCliCommand(entry, manager, action, platform) : null
    if (!manager || !command) {
      return {
        ...base,
        ok: false,
        message: `未检测到可用的包管理器，请手动执行：${entry.manualCommand}`,
      }
    }
    const spawnEnv = toolchainEnv(deps.env ?? process.env, home, platform)
    const plan = planSpawn(command.file, command.args, { platform, env: spawnEnv })
    if (!plan.ok) {
      return { ...base, ok: false, command, message: plan.error }
    }

    const tail: string[] = []
    const emit = (
      phase: AgentCliProgress['phase'],
      extra: Partial<AgentCliProgress> = {},
    ): void => {
      input.onProgress?.({
        cliId: entry.id,
        runId,
        phase,
        tail: [...tail],
        ...extra,
      })
    }
    const pushTail = (line: string): void => {
      const trimmed = line.replace(/\r$/, '')
      if (trimmed.length === 0) return
      tail.push(trimmed)
      if (tail.length > MAX_TAIL_LINES) tail.splice(0, tail.length - MAX_TAIL_LINES)
    }

    emit('start', { command, message: `开始执行：${command.display}` })
    const record: ActiveRun = { cliId: entry.id, runId, cancelled: false, process: null, killTimer: null }
    active.set(runId, record)

    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      let buffer = ''
      const handleChunk = (stream: 'stdout' | 'stderr', text: string): void => {
        buffer += text
        let newlineAt = buffer.indexOf('\n')
        while (newlineAt >= 0) {
          const line = buffer.slice(0, newlineAt)
          buffer = buffer.slice(newlineAt + 1)
          pushTail(line)
          emit('output', { stream, line: line.replace(/\r$/, ''), tail: [...tail] })
          newlineAt = buffer.indexOf('\n')
        }
      }
      let settled = false
      const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return
        settled = true
        if (buffer.trim().length > 0) {
          pushTail(buffer)
          emit('output', { stream: 'stdout', line: buffer.replace(/\r$/, ''), tail: [...tail] })
        }
        resolve({ code, signal })
      }
      let child: SpawnProcess
      try {
        child = spawnFn(plan.file, plan.args, {
          env: spawnEnv,
          ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        })
      } catch (error) {
        pushTail(error instanceof Error ? error.message : String(error))
        finish(1, null)
        return
      }
      record.process = child
      child.onData((chunk) => handleChunk(chunk.stream, chunk.text))
      child.onExit((code, signal) => finish(code, signal))
      // A hung install must not linger forever; kill it like a user cancel.
      const timeout = setTimeout(() => {
        if (settled) return
        record.cancelled = true
        child.kill('SIGTERM')
      }, deps.runTimeoutMs ?? RUN_TIMEOUT_MS)
      if (typeof (timeout as { unref?: () => void }).unref === 'function') {
        (timeout as { unref: () => void }).unref()
      }
    })

    if (record.killTimer) clearTimeout(record.killTimer)
    active.delete(runId)

    // Re-verify both sources after the process exits: the version probe and `orca agent installed`.
    const recognized = orcaRecognizedSet(await listOrcaInstalled())
    const orcaRecognized = isRecognized(entry, recognized)
    const probe = await probeAgentCli(entry, deps)
    const installed = orcaRecognized || probe.installed
    const resultBase: AgentCliRunResult = {
      ...base,
      command,
      exitCode: exit.code,
      tail: [...tail],
      installed,
      version: probe.version,
      orcaRecognized,
    }
    if (record.cancelled) {
      const message = '已取消执行'
      emit('cancelled', { tail: [...tail], exitCode: exit.code, message })
      return { ...resultBase, ok: false, cancelled: true, message }
    }
    if (exit.code !== 0) {
      const message = `安装失败（退出码 ${exit.code ?? '未知'}）`
      emit('error', { tail: [...tail], exitCode: exit.code, message })
      return { ...resultBase, ok: false, message }
    }
    if (!installed || !orcaRecognized) {
      const message = installed
        ? '安装完成，但 Orca 暂未识别该 CLI，请重开 Orca 或检查 PATH'
        : '命令已执行成功，但未探测到该 CLI，请检查 PATH 或重开 Orca'
      emit('done', { tail: [...tail], exitCode: 0, message })
      return { ...resultBase, ok: true, needsOrcaRestart: true, message }
    }
    const versionLabel = probe.version ? ` ${probe.version}` : ''
    const message = `${action === 'update' ? '更新' : '安装'}完成：${entry.name}${versionLabel}`
    emit('done', { tail: [...tail], exitCode: 0, message })
    return { ...resultBase, ok: true, message }
  }

  const cancel = (input?: { runId?: string; cliId?: string }): { ok: boolean; message: string; runId?: string } => {
    const wantedRun = (input?.runId ?? '').trim()
    const wantedCli = (input?.cliId ?? '').trim().toLowerCase()
    const matches = [...active.values()].filter((record) => {
      if (wantedRun) return record.runId === wantedRun
      if (wantedCli) return record.cliId.toLowerCase() === wantedCli
      return true
    })
    if (matches.length === 0) return { ok: false, message: '当前没有正在执行的安装任务' }
    for (const record of matches) {
      record.cancelled = true
      try {
        record.process?.kill('SIGTERM')
      } catch {
        // already gone
      }
      if (!record.killTimer) {
        record.killTimer = setTimeout(() => {
          try {
            record.process?.kill('SIGKILL')
          } catch {
            // already gone
          }
        }, 3_000)
        if (typeof (record.killTimer as { unref?: () => void }).unref === 'function') {
          (record.killTimer as { unref: () => void }).unref()
        }
      }
    }
    return { ok: true, message: '已取消执行', runId: matches[0]!.runId }
  }

  return {
    list,
    run,
    cancel,
    dispose() {
      for (const record of active.values()) {
        record.cancelled = true
        try {
          record.process?.kill('SIGKILL')
        } catch {
          // already gone
        }
        if (record.killTimer) clearTimeout(record.killTimer)
      }
      active.clear()
    },
  }
}
