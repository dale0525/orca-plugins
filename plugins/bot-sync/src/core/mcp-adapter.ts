// MCP tools are the one part of a Bot that cannot cross machines unchanged: the magpie hub listens on
// a different port everywhere. Everything here converts between the host-specific file and the
// portable one that lives in the repository. `env` crosses machines in plain text, and so do an HTTP
// server's request headers — the repository must therefore stay private. A `credential` is a handle
// into the *other* machine's keychain, so it never crosses; plugin-contributed servers never leave the
// machine that owns them.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson } from './canonical-json.ts'
import {
  emptyKeyedObject,
  ownValue,
  setOwnKey,
  validateSyncHeaders,
} from '../shared/sync-headers-validation.ts'
import type { MagpieProbeResult, McpServerDiff, McpWarning } from '../shared/types.ts'

export const MAGPIE_URL_RE =
  /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/mcp\/magpie(?:\/.*)?)$/i

const MAGPIE_LOGICAL_RE = /^magpie:\/\/local(\/.*)?$/i

const LOOPBACK_ADDR_RE = /^(?:127\.0\.0\.1|localhost):(\d{1,5})$/i

const POSIX_ABS_RE = /^\/(?:Users|home|opt|usr|Volumes|Applications|Library)\//
const WINDOWS_DRIVE_RE = /^[A-Za-z]:\\/
const UNC_RE = /^\\\\/

/**
 * The fields that travel to the repository. `credential` is deliberately absent: Orca stores a
 * server's secret as a handle into this machine's keychain, and restoring another machine's handle
 * either fails its sign-in path outright or is silently dropped when the URL differs.
 */
const SYNCED_FIELDS = ['name', 'url', 'transport', 'command', 'args', 'env', 'headers'] as const

/** Fields bot-sync owns on a local server; anything else belongs to another feature and is kept. */
const RESERVED_LOCAL_FIELDS = new Set([
  'name',
  'url',
  'transport',
  'headers',
  'credential',
  'command',
  'args',
  'env',
  'plugin',
  'id',
])

/**
 * One server in its portable shape. Both directions go through this, so what a push writes and what a
 * later read of that same file produces cannot drift apart into a permanent phantom diff.
 */
function logicalServerOf(entry: Record<string, unknown>): McpServerRecord | null {
  const name = typeof entry.name === 'string' ? entry.name : ''
  if (!name) return null
  const logical: McpServerRecord = { name }
  for (const field of SYNCED_FIELDS) {
    if (field === 'name' || field === 'headers') continue
    const value = entry[field]
    if (value === undefined) continue
    if (field === 'env') {
      const copied = copyKeyValueMap(value)
      if (copied) logical.env = copied
      continue
    }
    if (field === 'url' && typeof value === 'string') {
      logical.url = magpieUrlToLogical(value) ?? value
      continue
    }
    logical[field] = value
  }
  return logical
}

function byName(a: McpServerRecord, b: McpServerRecord): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export interface McpServerRecord {
  name: string
  [key: string]: unknown
}

export interface SyncMcpConfig {
  schemaVersion: 1
  servers: McpServerRecord[]
}

export interface LocalMcpConfig {
  servers: McpServerRecord[]
}

/** `http://127.0.0.1:PORT/mcp/magpie/...` becomes `magpie://local/mcp/magpie/...`. */
export function magpieUrlToLogical(url: string): string | null {
  const match = MAGPIE_URL_RE.exec(url)
  return match ? `magpie://local${match[2]}` : null
}

/** `magpie://local/mcp/magpie/...` becomes `http://127.0.0.1:PORT/mcp/magpie/...`. */
export function magpieLogicalToUrl(logical: string, baseUrl: string): string | null {
  const match = MAGPIE_LOGICAL_RE.exec(logical)
  if (!match) return null
  const port = /:(\d{1,5})$/.exec(baseUrl)?.[1]
  if (!port) return null
  return `http://127.0.0.1:${port}${match[1] ?? ''}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function looksLikeHostPath(value: string): boolean {
  return POSIX_ABS_RE.test(value) || WINDOWS_DRIVE_RE.test(value) || UNC_RE.test(value)
}

/** `headers`/`env` cross machines verbatim; an empty map is dropped so it never reads as a change. */
function copyKeyValueMap(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length === 0) return undefined
  // Prototype-free: a header named `__proto__` must survive the copy as an ordinary key.
  const copy = emptyKeyedObject<unknown>()
  for (const [key, entry] of entries) setOwnKey(copy, key, entry)
  return copy
}

/**
 * A header map in the one shape both sides compare: names trimmed by `validateSyncHeaders` when the
 * map is legal. A repository whose headers Orca would reject is kept raw, so the difference stays
 * visible (and a pull refuses to write it) instead of being silently rewritten.
 */
function syncHeadersOf(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined
  const checked = validateSyncHeaders(value)
  if (checked.ok) {
    return Object.keys(checked.headers).length === 0 ? undefined : checked.headers
  }
  return copyKeyValueMap(value)
}

/**
 * The headers that belong to this machine: the store's managed copy wins over whatever is still left
 * in `.orca/bot-tools.json`, because Orca erases the file's copy as soon as it has imported it.
 */
export function toSyncMcpConfig(
  input: unknown,
  options: { syncHeaders?: Record<string, Record<string, string>> } = {},
): {
  config: SyncMcpConfig
  warnings: McpWarning[]
} {
  const warnings: McpWarning[] = []
  const rawServers = isPlainObject(input) && Array.isArray(input.servers) ? input.servers : []
  const servers: McpServerRecord[] = []
  for (const entry of rawServers) {
    if (!isPlainObject(entry)) continue
    if (entry.plugin) continue
    const logical = logicalServerOf(entry)
    if (!logical) continue
    const name = logical.name
    if (typeof logical.url === 'string') {
      const headers =
        syncHeadersOf(ownValue(options.syncHeaders, name)) ?? syncHeadersOf(entry.headers)
      // Never an empty object: `{}` reads as a change against a server that simply has no headers.
      if (headers) logical.headers = headers
    }
    const command = logical.command
    if (typeof command === 'string' && looksLikeHostPath(command)) {
      warnings.push({
        serverName: name,
        kind: 'platform-abs-path',
        field: 'command',
        detail: `${command} is a path from this machine`,
      })
    }
    const args = logical.args
    if (Array.isArray(args)) {
      for (const arg of args) {
        if (typeof arg === 'string' && looksLikeHostPath(arg)) {
          warnings.push({
            serverName: name,
            kind: 'platform-abs-path',
            field: 'args',
            detail: `${arg} is a path from this machine`,
          })
        }
      }
    }
    servers.push(logical)
  }
  servers.sort(byName)
  return { config: { schemaVersion: 1, servers }, warnings }
}

/**
 * Cleans a `bot-tools.sync.json` read from the repository: a repository written by 0.2.0 still carries
 * a `credential` handle, which must never reach this machine, and a hand-edited one may carry a
 * `plugin` marker or empty maps. The result is exactly what a fresh push would have written.
 */
export function normalizeSyncMcpConfig(input: unknown): SyncMcpConfig {
  const rawServers = isPlainObject(input) && Array.isArray(input.servers) ? input.servers : []
  const servers: McpServerRecord[] = []
  for (const entry of rawServers) {
    if (!isPlainObject(entry)) continue
    if (entry.plugin) continue
    const logical = logicalServerOf(entry)
    if (!logical) continue
    if (typeof logical.url === 'string') {
      const headers = syncHeadersOf(entry.headers)
      if (headers) logical.headers = headers
    }
    servers.push(logical)
  }
  servers.sort(byName)
  return { schemaVersion: 1, servers }
}

export interface RestoreMcpOptions {
  magpieBaseUrl: string | null
  /**
   * The file already on this machine. Only its `id` is kept, plus its `credential` when nothing about
   * this server is managed from here: a remote change is applied instead of being masked by the local
   * copy. A server carrying `plugin` is contributed by an installed plugin and is never overwritten.
   */
  existing?: unknown
  /** Servers whose request headers this machine manages in `sync-headers.json`. */
  managedHeaderServers?: ReadonlySet<string>
  newId?: () => string
}

function existingServers(input: unknown): Record<string, unknown>[] {
  if (!isPlainObject(input) || !Array.isArray(input.servers)) return []
  return input.servers.filter(isPlainObject)
}

export function fromSyncMcpConfig(
  sync: SyncMcpConfig,
  options: RestoreMcpOptions,
): { config: LocalMcpConfig; warnings: McpWarning[] } {
  const warnings: McpWarning[] = []
  const existing = existingServers(options.existing)
  const servers: McpServerRecord[] = []
  for (const remote of sync.servers) {
    const name = typeof remote.name === 'string' ? remote.name : ''
    if (!name) continue
    // A hand-edited repository can carry an entry the panel would never write; a server a plugin
    // contributes stays with that plugin and is never restored from the repository.
    if (remote.plugin) continue
    const current = existing.find((server) => server.name === name)
    // A plugin-contributed server is owned by that plugin: it is neither restored nor duplicated.
    if (current?.plugin) continue
    const local: Record<string, unknown> = {}
    if (current) {
      // Keep the fields another feature put on this entry (e.g. `sharedProcess`); Orca's own schema
      // accepts them and dropping them would silently break that feature on every pull.
      for (const [field, value] of Object.entries(current)) {
        if (RESERVED_LOCAL_FIELDS.has(field)) continue
        local[field] = value
      }
    }
    for (const field of SYNCED_FIELDS) {
      if (field === 'headers') continue
      if (remote[field] === undefined) continue
      local[field] = remote[field]
    }
    local.name = name
    const url = local.url
    if (typeof url === 'string' && MAGPIE_LOGICAL_RE.test(url)) {
      const resolved = options.magpieBaseUrl ? magpieLogicalToUrl(url, options.magpieBaseUrl) : null
      if (!resolved) {
        warnings.push({
          serverName: name,
          kind: 'magpie-unresolved',
          field: 'url',
          detail: 'no local magpie port was found; this server was left out',
        })
        continue
      }
      local.url = resolved
    }
    if (typeof local.url === 'string') {
      const remoteHeaders = syncHeadersOf(remote.headers)
      if (remoteHeaders) {
        // Writing headers makes Orca import them into its own credential store on the next read, so a
        // stale local `credential` would make its sign-in path reject the server outright.
        local.headers = remoteHeaders
      } else {
        const hadManaged =
          options.managedHeaderServers?.has(name) === true ||
          copyKeyValueMap(current?.headers) !== undefined
        // A server this machine never managed keeps whatever native sign-in it already had.
        if (!hadManaged && current?.credential !== undefined) local.credential = current.credential
      }
    }
    if (current) {
      if (current.id !== undefined) local.id = current.id
    } else {
      local.id = (options.newId ?? defaultNewId)()
    }
    servers.push(local as McpServerRecord)
  }
  servers.sort(byName)
  return { config: { servers }, warnings }
}

function defaultNewId(): string {
  return globalThis.crypto.randomUUID()
}

export function diffMcpConfigs(
  local: SyncMcpConfig | null,
  remote: SyncMcpConfig | null,
  options: { magpieBaseUrl?: string | null; localWarnings?: McpWarning[] } = {},
): McpServerDiff[] {
  const localMap = new Map((local?.servers ?? []).map((server) => [server.name, server]))
  const remoteMap = new Map((remote?.servers ?? []).map((server) => [server.name, server]))
  const names = [...new Set([...localMap.keys(), ...remoteMap.keys()])].sort()
  const items: McpServerDiff[] = []
  for (const name of names) {
    const localServer = localMap.get(name) ?? null
    const remoteServer = remoteMap.get(name) ?? null
    if (localServer && remoteServer && canonicalJson(localServer) === canonicalJson(remoteServer)) continue
    if (!localServer && !remoteServer) continue
    const warnings: McpWarning[] = []
    const seen = new Set<string>()
    const pushWarning = (warning: McpWarning): void => {
      const key = `${warning.serverName}:${warning.kind}:${warning.field ?? ''}:${warning.detail}`
      if (seen.has(key)) return
      seen.add(key)
      warnings.push(warning)
    }
    for (const warning of options.localWarnings ?? []) {
      if (warning.serverName === name) pushWarning(warning)
    }
    if (remoteServer) {
      for (const warning of hostPathWarnings(remoteServer, name)) pushWarning(warning)
    }
    const resolvedRemotePreview = remoteServer
      ? resolvePreview(remoteServer, options.magpieBaseUrl ?? null, name, pushWarning)
      : null
    items.push({
      serverName: name,
      change: localServer && remoteServer ? 'modified' : localServer ? 'added-local' : 'added-remote',
      localLogical: localServer,
      remoteLogical: remoteServer,
      resolvedRemotePreview,
      warnings,
    })
  }
  return items
}

/** A repository written on another machine can still carry that machine's absolute paths. */
function hostPathWarnings(server: McpServerRecord, serverName: string): McpWarning[] {
  const warnings: McpWarning[] = []
  const command = server.command
  if (typeof command === 'string' && looksLikeHostPath(command)) {
    warnings.push({
      serverName,
      kind: 'platform-abs-path',
      field: 'command',
      detail: `${command} is a path from another machine`,
    })
  }
  const args = server.args
  if (Array.isArray(args)) {
    args.forEach((arg, index) => {
      if (typeof arg === 'string' && looksLikeHostPath(arg)) {
        warnings.push({
          serverName,
          kind: 'platform-abs-path',
          field: `args[${index}]`,
          detail: `${arg} is a path from another machine`,
        })
      }
    })
  }
  return warnings
}

function resolvePreview(
  server: McpServerRecord,
  magpieBaseUrl: string | null,
  serverName: string,
  pushWarning: (warning: McpWarning) => void,
): Record<string, unknown> | null {
  const url = server.url
  if (typeof url !== 'string' || !MAGPIE_LOGICAL_RE.test(url)) return { ...server }
  const resolved = magpieBaseUrl ? magpieLogicalToUrl(url, magpieBaseUrl) : null
  if (!resolved) {
    pushWarning({
      serverName,
      kind: 'magpie-unresolved',
      field: 'url',
      detail: 'no local magpie port was found; the logical address cannot be previewed',
    })
    return null
  }
  return { ...server, url: resolved }
}

export interface MagpieProbeOptions {
  homeDir: string
  userData: string
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  /** Injected for tests; defaults to the global fetch with a 1.5 s deadline. */
  fetchImpl?: (url: string) => Promise<{ json: () => Promise<unknown> }>
  timeoutMs?: number
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

function gatewayCandidates(options: MagpieProbeOptions): string[] {
  const env = options.env ?? process.env
  const candidates = [join(options.homeDir, '.config', 'magpie', 'gateway.json')]
  if ((options.platform ?? process.platform) === 'win32') {
    if (env.APPDATA) candidates.push(join(env.APPDATA, 'magpie', 'gateway.json'))
    if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, 'magpie', 'gateway.json'))
  }
  return candidates
}

function loopbackAddr(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return LOOPBACK_ADDR_RE.test(value.trim()) ? value.trim() : null
}

async function fingerprint(
  baseUrl: string,
  options: MagpieProbeOptions,
): Promise<boolean> {
  const fetchImpl =
    options.fetchImpl ??
    ((url: string) =>
      fetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 1500) }) as Promise<{
        json: () => Promise<unknown>
      }>)
  try {
    const response = await fetchImpl(`${baseUrl}/`)
    const body = await response.json()
    if (!isPlainObject(body)) return false
    if (body.name !== 'magpie') return false
    if (body.mcp_hub === true) return true
    const apis = body.apis
    return Array.isArray(apis) && apis.includes('/mcp/magpie/hub')
  } catch {
    return false
  }
}

function hostConfigBaseUrl(userData: string): string | null {
  const file = join(userData, 'mcp-servers', '.orca', 'bot-tools.json')
  const parsed = readJson(file)
  if (!isPlainObject(parsed) || !Array.isArray(parsed.servers)) return null
  for (const entry of parsed.servers) {
    if (!isPlainObject(entry) || typeof entry.url !== 'string') continue
    const match = MAGPIE_URL_RE.exec(entry.url)
    if (match) return `http://127.0.0.1:${match[1]}`
  }
  return null
}

/** Level 1 gateway.json, level 2 HTTP fingerprint, level 3 Orca's own host MCP list. */
export async function probeLocalMagpie(options: MagpieProbeOptions): Promise<MagpieProbeResult> {
  let staleAddr: string | null = null
  for (const candidate of gatewayCandidates(options)) {
    const parsed = readJson(candidate)
    if (!isPlainObject(parsed)) continue
    const addr = loopbackAddr(parsed.addr)
    if (!addr) continue
    if (!staleAddr) staleAddr = addr
    const baseUrl = `http://${addr}`
    if (await fingerprint(baseUrl, options)) {
      return { found: true, baseUrl, source: 'gateway-live' }
    }
  }
  const fromHost = hostConfigBaseUrl(options.userData)
  if (fromHost) return { found: true, baseUrl: fromHost, source: 'orca-host-config' }
  if (staleAddr) {
    return {
      found: false,
      baseUrl: `http://${staleAddr}`,
      source: 'gateway-stale',
      warning: 'magpie gateway.json exists but nothing answers on it',
    }
  }
  return { found: false, baseUrl: null, source: 'none' }
}
