// The orchestration layer: merge both sides into one Bot list, compute what differs, then apply the
// person's choices in three layers — files that take effect immediately, the repository, and the
// cold queue that needs a restart.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type {
  ApplyHelperResult,
  AvatarDescriptor,
  BotListItem,
  BotSyncMeta,
  BotSyncMetaPatch,
  BotSyncStatus,
  CleanupEvent,
  CleanupEventFile,
  CleanupLog,
  CleanupPrompt,
  DuplicateCompare,
  DuplicateCopySummary,
  DuplicateFileDiff,
  DuplicateInfo,
  DuplicateOverview,
  DuplicateResolveResult,
  FileDiffItem,
  LocalHttpMcpHeaderInfo,
  MagpieProbeResult,
  McpServerDiff,
  McpWarning,
  MetaFieldDiff,
  PendingOp,
  ResidueGroup,
  ScopeDiff,
  ScopeSummary,
  SoulHunk,
  SyncConfig,
  SyncDirection,
  SyncJobEnvelope,
  SyncScope,
  UnsyncedGroup,
} from '../shared/types.ts'
import {
  BOT_FOLDER_RE,
  allocateUniqueFolder,
  computeBotIdentity,
  deriveRemoteSlug,
  sha256Hex,
  validatePortableRelPath,
  validateSyncConfig,
} from './identity.ts'
import {
  HASH_CONCURRENCY,
  LARGE_TEXT_THRESHOLD,
  categoryOf,
  hashFile,
  invalidateHashCacheForPrefix,
  isExcludedPath,
  listUnsyncedFiles,
  scanSyncableFiles,
  scanUnsyncedCandidates,
  type SyncableFile,
} from './filter.ts'
import {
  EMPTY_SYNC_SCOPE,
  ScopeError,
  copyScope,
  isPathInScope,
  mayContainScopedPath,
  normalizeScope,
  parseScope,
  scopeSummary,
  scopesEqual,
  topLevelOf,
} from './scope.ts'
import {
  deleteScopeEntry,
  readScopeEntry,
  writeLocalScope,
  writeScopeEntry,
} from './scope-store.ts'
import {
  boundCleanupEvent,
  deleteCleanupAcksForIdentity,
  parseCleanupLog,
  readCleanupAck,
  serializeCleanupLog,
  upsertCleanupEvent,
  writeCleanupAck,
} from './cleanup-store.ts'
import { diffSoul, reconstructTarget, toPublicHunk } from './hunk-diff.ts'
import { canonicalJson } from './canonical-json.ts'
import { createGitEngine, type GitEngine } from './git-engine.ts'
import {
  diffMcpConfigs,
  fromSyncMcpConfig,
  normalizeSyncMcpConfig,
  probeLocalMagpie,
  toSyncMcpConfig,
  type McpServerRecord,
  type SyncMcpConfig,
} from './mcp-adapter.ts'
import {
  readBaselineCas,
  copyIntoBotDir,
  readLocalSnapshot,
  stagePendingCreate,
  writeHotLayer,
  type AgentLaunchChoice,
  type BotRecord,
  type LocalSnapshot,
} from './local-store.ts'
import { isIgnoredPath, parseGitignore, readSafeGitignoreFile, type GitignoreLayer } from './gitignore.ts'
import { syncHeadersPathOf } from './paths.ts'
import {
  clearSyncHeadersForFolder,
  readSyncHeadersForFolder,
  removeSyncHeadersForServer,
  replaceSyncHeadersForFolder,
  writeSyncHeadersForServer,
  type SyncHeadersMap,
} from './sync-headers-store.ts'
import {
  copyHeaders,
  emptyKeyedObject,
  ownValue,
  setOwnKey,
  validateSyncHeaders,
} from '../shared/sync-headers-validation.ts'
import { resolveContainedPath } from './safe-path.ts'
import { defaultResourcesPath, resolveMascotSvg } from './mascot-assets.ts'
import {
  buildTargetBaselines,
  cancelOp,
  dismissLastResult,
  enqueueOp,
  launchSafeRestartHelper,
  loadQueue,
  readLastApplyResult,
  saveQueue,
  type LaunchHelperOptions,
  type LaunchHelperResult,
  type PendingQueue,
} from './pending-queue.ts'

const RESPONSE_BUDGET_BYTES = 500 * 1024
const AVATAR_CHUNK_BYTES = 300_000
const DEFAULT_SOUL_HUNK_LIMIT = 20
const MAX_SOUL_HUNK_LIMIT = 50
const DEFAULT_FILE_LIMIT = 50
const MAX_FILE_LIMIT = 100
const DEFAULT_PREVIEW_HUNKS = 10
const MAX_PREVIEW_HUNKS = 30
/** A duplicate comparison answers in one shot; both sides are bounded so the reply stays small. */
const MAX_DUPLICATE_COMPARE_HUNKS = 50
const MAX_DUPLICATE_FILE_DIFFS = 500
const MAX_UNSYNCED_PAGE_LIMIT = 100
const LONG_JOB_MS = 10_000

type GitProgressEvent = { phase: string; message: string; percent?: number }

export interface PlannerError extends Error {
  code: string
}

function plannerError(code: string, message: string): PlannerError {
  const error = new Error(message) as PlannerError
  error.code = code
  return error
}

/**
 * The panel switches on a string code, so a Git failure reports its own named code
 * (`push_protection`) and everything else without one falls back to `action_failed`.
 */
function errorCodeOf(error: unknown): string {
  const named = (error as { code?: unknown; failureCode?: unknown } | null)?.failureCode
  if (typeof named === 'string') return named
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string') return code
  // A bare `GitError` carries Git's exit status; the panel has always shown it as the code.
  if (typeof code === 'number') return String(code)
  return 'action_failed'
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One `sync-headers.json` write, collected so it can be applied only after the real write succeeded. */
interface HeaderStoreOp {
  serverName: string
  headers: Record<string, string>
}

export interface RemoteFileMeta {
  relPath: string
  size: number
  sha256: string
  isBinary: boolean
  normalizedTextSha256?: string
}

export interface LocalBotView {
  identityKey: string
  name: string
  description: string | null
  specialty: string | null
  botId: string
  folder: string
  botDir: string
  soul: string
  meta: BotSyncMeta
  /** `settings.agentLaunchChoices[meta.agent]`: the Agent default a Bot without `launch` inherits. */
  inheritedLaunch: AgentLaunchChoice | null
  avatar: AvatarDescriptor
  files: SyncableFile[]
  mcp: SyncMcpConfig
  mcpWarnings: McpWarning[]
  /** Every non-plugin HTTP MCP server in the local tools file, for the header editor. */
  localHttpServers: LocalHttpMcpHeaderInfo[]
  /** ISO 8601 of the newest syncable file (or `SOUL.md`) on disk: a read-only reference time. */
  updatedAt: string
  /** `bot.json` is missing or cannot be proven to own the folder, so the folder cannot be deleted automatically. */
  metadataMissing: boolean
  /** The sync scope rule set this machine currently applies to the Bot. */
  scope: SyncScope
  /** Local paths that are not in scope, aggregated by top-level directory/file. */
  unsynced: { total: number; groups: UnsyncedGroup[] }
}

export interface RemoteBotView {
  identityKey: string
  name: string
  description: string | null
  specialty: string | null
  slug: string
  dir: string
  soul: string
  meta: BotSyncMeta
  avatar: AvatarDescriptor
  files: RemoteFileMeta[]
  mcp: SyncMcpConfig
  /** The scope stored in `manifest.json`; absent in older repositories means the default whitelist. */
  scope: SyncScope
  /** Files physically present under `files/` that the scope no longer includes. */
  residue: { total: number; groups: ResidueGroup[] }
  cleanupLog: CleanupLog
}

export interface BotPair {
  identityKey: string
  local: LocalBotView | null
  remote: RemoteBotView | null
  /** Every local copy sharing this identity, in scan order (including `local`). */
  locals: LocalBotView[]
  /** Every remote copy sharing this identity, in listing order (including `remote`). */
  remotes: RemoteBotView[]
  /** Set when two or more local Bots or remote dirs resolve to this identity; operations are blocked. */
  duplicate?: DuplicateInfo
}

export interface PlannerState {
  pairs: BotPair[]
  repoHeadSha: string | null
  conflict: { active: boolean; message?: string }
  warnings: string[]
}

/** A copy id is unique across both sides, so one string can name any local folder or remote dir. */
export function localDuplicateCopyId(folder: string): string {
  return `local:${folder}`
}

export function remoteDuplicateCopyId(dir: string): string {
  return `remote:${dir}`
}

/** Everything the duplicate view needs about one copy, before it is split into the public summary. */
interface DuplicateCopyView {
  summary: DuplicateCopySummary
  soul: string
  files: readonly { relPath: string; size: number; sha256: string; isBinary: boolean; normalizedTextSha256?: string }[]
  avatar: AvatarDescriptor
}

function avatarDiffers(a: AvatarDescriptor, b: AvatarDescriptor): boolean {
  return (
    (a.value ?? '') !== (b.value ?? '') ||
    (a.color ?? '') !== (b.color ?? '') ||
    (a.outfit ?? '') !== (b.outfit ?? '') ||
    (a.sha256 ?? '') !== (b.sha256 ?? '')
  )
}

export interface SyncPlannerOptions {
  botsRoot: string
  dbPath: string
  profileDir: string
  pluginDataDir: string
  cacheRoot: string
  readConfig: () => SyncConfig
  getPat: () => Promise<string | null>
  /** Test seam: a local bare repository instead of GitHub. */
  remoteUrl?: string
  magpie?: () => Promise<MagpieProbeResult>
  now?: () => number
  platform?: NodeJS.Platform
  relaunchTarget?: string
  orcaMainPid?: number
  /** Defaults to the running Electron host's `process.resourcesPath`; test seam. */
  resourcesPath?: string | null
  /** Test seam: never open Orca after the helper applies. */
  skipRelaunch?: boolean
  launchHelper?: (options: LaunchHelperOptions) => LaunchHelperResult
  /** Defaults to `<userData>`, derived from `profileDir`. */
  userData?: string
  homeDir?: string
  onProgress?: (progress: { jobId: string; phase: string; message: string; percent?: number }) => void
  onJobCompleted?: (job: SyncJobEnvelope) => void
  onStateChanged?: () => void
}

export type FilePreviewPayload =
  | {
      kind: 'binary' | 'large-summary'
      relPath: string
      localSize?: number
      remoteSize?: number
      localSha256?: string
      remoteSha256?: string
      note: string
    }
  | {
      kind: 'text-diff'
      relPath: string
      totalHunks: number
      offset: number
      hunks: SoulHunk[]
      truncatedByByteBudget: boolean
      eolOnlyDifference: boolean
      localEol: 'LF' | 'CRLF'
      remoteEol: 'LF' | 'CRLF'
      localTrailingNewline: boolean
      remoteTrailingNewline: boolean
      localHasBom: boolean
      remoteHasBom: boolean
    }

export interface DiffOverviewPayload {
  identityKey: string
  name: string
  soul: {
    identical: boolean
    eolOnlyDifference: boolean
    hasBareCrWarning: boolean
    totalHunks: number
    offset: number
    hunks: SoulHunk[]
    truncatedByByteBudget?: boolean
  }
  files: { total: number; offset: number; limit: number; items: FileDiffItem[] }
  meta: { items: MetaFieldDiff[] }
  avatar: { changed: boolean; local: AvatarDescriptor; remote: AvatarDescriptor }
  mcp: { items: McpServerDiff[]; magpie: MagpieProbeResult; localHttpServers: LocalHttpMcpHeaderInfo[] }
  scope: { summary: ScopeSummary; diff: ScopeDiff }
  unsynced: { total: number; groups: UnsyncedGroup[] }
  residue: { total: number; groups: ResidueGroup[] }
  cleanupPrompts: CleanupPrompt[]
}

const EMPTY_AVATAR: AvatarDescriptor = {
  kind: 'none',
  value: null,
  color: null,
  outfit: null,
  revision: 0,
}

const EMPTY_META: BotSyncMeta = { agent: 'pi' }

const META_FIELDS: {
  field: MetaFieldDiff['field']
  label: string
  read: (meta: BotSyncMeta) => unknown
}[] = [
  { field: 'agent', label: 'Agent', read: (meta) => meta.agent ?? null },
  { field: 'launch.model', label: '启动模型', read: (meta) => meta.launch?.model ?? null },
  { field: 'launch.options', label: '启动参数', read: (meta) => meta.launch?.options ?? null },
  { field: 'itemsStale', label: '条目过期阈值', read: (meta) => meta.itemsStale ?? null },
  { field: 'lookAround', label: '四处看看', read: (meta) => meta.lookAround ?? null },
]

function avatarFromRecord(bot: BotRecord): AvatarDescriptor {
  const raw = typeof bot.avatar === 'string' ? bot.avatar : null
  let kind: AvatarDescriptor['kind'] = 'none'
  if (raw && raw.startsWith('mascot:')) kind = 'mascot'
  else if (raw && raw.startsWith('upload:')) kind = 'upload'
  else if (raw) kind = 'emoji'
  return {
    kind,
    value: raw,
    color: typeof bot.avatarColor === 'string' ? bot.avatarColor : null,
    outfit: typeof bot.avatarOutfit === 'string' ? bot.avatarOutfit : null,
    revision: Number(bot.avatarRevision) || 0,
  }
}

function avatarFromManifest(value: unknown): AvatarDescriptor {
  if (!isObject(value)) return { ...EMPTY_AVATAR }
  const kind = value.kind
  return {
    kind: kind === 'mascot' || kind === 'upload' || kind === 'emoji' ? kind : 'none',
    value: typeof value.value === 'string' ? value.value : null,
    color: typeof value.color === 'string' ? value.color : null,
    outfit: typeof value.outfit === 'string' ? value.outfit : null,
    revision: Number(value.revision) || 0,
    ...(typeof value.sha256 === 'string' ? { sha256: value.sha256 } : {}),
  }
}

function metaFromRecord(bot: BotRecord): BotSyncMeta {
  const meta: BotSyncMeta = { agent: typeof bot.agent === 'string' ? bot.agent : 'pi' }
  if (isObject(bot.launch)) {
    const launch: BotSyncMeta['launch'] = {}
    if (typeof bot.launch.model === 'string') launch.model = bot.launch.model
    if (isObject(bot.launch.options)) launch.options = bot.launch.options as Record<string, string>
    meta.launch = launch
  }
  if (bot.itemsStale !== undefined) meta.itemsStale = bot.itemsStale as BotSyncMeta['itemsStale']
  if (isObject(bot.lookAround)) meta.lookAround = bot.lookAround as BotSyncMeta['lookAround']
  return meta
}

function metaFromManifest(value: unknown): BotSyncMeta {
  if (!isObject(value)) return { ...EMPTY_META }
  const meta: BotSyncMeta = { agent: typeof value.agent === 'string' ? value.agent : 'pi' }
  if (isObject(value.launch)) meta.launch = value.launch as BotSyncMeta['launch']
  if (value.itemsStale !== undefined) meta.itemsStale = value.itemsStale as BotSyncMeta['itemsStale']
  if (isObject(value.lookAround)) meta.lookAround = value.lookAround as BotSyncMeta['lookAround']
  return meta
}

/**
 * The same read-only ownership proofs `apply-helper.mjs` needs before it deletes a Bot folder: a
 * real (never symlinked) directory directly under the Bot root, plus a regular `bot.json` that
 * resolves directly inside that folder and carries this Bot's own id. Anything less means the
 * folder cannot be deleted automatically and the card must warn.
 */
function botMetadataMissing(botsRoot: string, botDir: string, botId: string): boolean {
  try {
    // Gate 1: the folder itself must be a real directory directly under the Bot root, so a symlink
    // cannot redirect every following read (or a later delete) outside the managed tree.
    const dirStat = lstatSync(botDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return true
    const realDir = realpathSync(botDir)
    if (dirname(realDir) !== realpathSync(botsRoot)) return true
    // Gate 2: bot.json must exist as a regular file (never a symlink) that resolves inside the folder.
    const file = join(botDir, 'bot.json')
    const fileStat = lstatSync(file)
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return true
    const realFile = realpathSync(file)
    if (dirname(realFile) !== realDir) return true
    // Gate 3: bot.json must carry a string id that proves this Bot owns the folder.
    const parsed = JSON.parse(readFileSync(realFile, 'utf8')) as unknown
    if (!isObject(parsed)) return true
    return typeof parsed.id !== 'string' || parsed.id !== botId
  } catch {
    return true
  }
}

/** The newest modification time among the syncable files plus `SOUL.md`; `floor` keeps it non-zero. */
function newestSyncMtime(
  botDir: string,
  files: readonly SyncableFile[],
  soulFile: string,
  floor: number,
): number {
  let newest = 0
  for (const file of files) {
    try {
      newest = Math.max(newest, statSync(join(botDir, file.relPath)).mtimeMs)
    } catch {
      // a file that vanished between the scan and the stat only loses its reference time
    }
  }
  try {
    newest = Math.max(newest, statSync(soulFile).mtimeMs)
  } catch {
    // SOUL.md was just read, so this only ever happens on a race
  }
  // Only a Bot with no readable reference at all falls back to the scan time.
  return newest > 0 ? newest : floor
}

/** `MCP: name、name (N)` / `MCP: 无`: the design card's one-line MCP summary. */
function mcpSummaryOf(mcp: SyncMcpConfig): { summary: string; count: number } {
  const names = mcp.servers.map((server) => server.name).sort()
  if (names.length === 0) return { summary: 'MCP: 无', count: 0 }
  return { summary: `MCP: ${names.join('、')} (${names.length})`, count: names.length }
}

export interface EffectiveLaunch {
  model: string | null
  modelSource: 'bot' | 'agent-default' | null
  options: Record<string, string> | null
  optionsSource: 'bot' | 'agent-default' | null
}

/**
 * Orca's two-layer launch model: an explicit `bot.launch` wins, and whatever it leaves out falls
 * back to the Agent default in `settings.agentLaunchChoices`. This is the value a person sees in the
 * Bot settings page, so it is the value a diff must compare and a push must publish.
 */
function effectiveLaunchOf(meta: BotSyncMeta, inherited: AgentLaunchChoice | null): EffectiveLaunch {
  const explicitModel =
    typeof meta.launch?.model === 'string' && meta.launch.model ? meta.launch.model : null
  const inheritedModel =
    typeof inherited?.model === 'string' && inherited.model ? inherited.model : null
  const model = explicitModel ?? inheritedModel
  const modelSource: EffectiveLaunch['modelSource'] = explicitModel
    ? 'bot'
    : inheritedModel
      ? 'agent-default'
      : null
  const explicitOptions =
    meta.launch?.options && Object.keys(meta.launch.options).length > 0 ? meta.launch.options : null
  const inheritedOptions =
    inherited?.options && Object.keys(inherited.options).length > 0 ? inherited.options : null
  let options: Record<string, string> | null = null
  let optionsSource: EffectiveLaunch['optionsSource'] = null
  if (explicitOptions) {
    options = inheritedOptions ? { ...inheritedOptions, ...explicitOptions } : { ...explicitOptions }
    const borrowed = inheritedOptions
      ? Object.keys(inheritedOptions).some((key) => !(key in explicitOptions))
      : false
    optionsSource = borrowed ? 'agent-default' : 'bot'
  } else if (inheritedOptions) {
    options = { ...inheritedOptions }
    optionsSource = 'agent-default'
  }
  return { model, modelSource, options, optionsSource }
}

/** The Bot's metadata with its launch fields resolved to what Orca would really start it with. */
function effectiveMetaOf(view: LocalBotView): BotSyncMeta {
  const effective = effectiveLaunchOf(view.meta, view.inheritedLaunch)
  const launch: NonNullable<BotSyncMeta['launch']> = { ...(view.meta.launch ?? {}) }
  if (effective.model) launch.model = effective.model
  else delete launch.model
  if (effective.options) launch.options = effective.options
  else delete launch.options
  const meta: BotSyncMeta = { ...view.meta }
  if (Object.keys(launch).length > 0) meta.launch = launch
  else delete meta.launch
  return meta
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function readJsonFile(file: string): unknown {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

function isSafeRelPath(relPath: unknown): relPath is string {
  return typeof relPath === 'string' && validatePortableRelPath(relPath).ok && !isExcludedPath(relPath)
}

/**
 * The local HTTP MCP servers the header editor may touch. `headers` prefers the store, because Orca
 * erases the file's plaintext block as soon as it has imported it into its own credential store.
 */
function localHttpServersOf(input: unknown, syncHeaders: SyncHeadersMap): LocalHttpMcpHeaderInfo[] {
  const raw = isObject(input) && Array.isArray(input.servers) ? input.servers : []
  const servers: LocalHttpMcpHeaderInfo[] = []
  for (const entry of raw) {
    if (!isObject(entry) || entry.plugin) continue
    if (typeof entry.name !== 'string' || entry.name.length === 0) continue
    if (typeof entry.url !== 'string' || entry.url.trim().length === 0) continue
    servers.push({
      serverName: entry.name,
      url: entry.url,
      // `Object.hasOwn`: a server named `toString` has no credential, it is not a function.
      hasLocalCredential:
        Object.hasOwn(entry, 'credential') &&
        entry.credential !== undefined &&
        entry.credential !== null,
      headers: ownValue(syncHeaders, entry.name) ?? copyHeaders(entry.headers),
    })
  }
  servers.sort((a, b) => (a.serverName < b.serverName ? -1 : a.serverName > b.serverName ? 1 : 0))
  return servers
}

function setMetaField(meta: BotSyncMeta, field: MetaFieldDiff['field'], value: unknown): void {
  if (field === 'agent') {
    meta.agent = typeof value === 'string' && value ? value : 'pi'
    return
  }
  if (field === 'launch.model') {
    const launch = { ...(meta.launch ?? {}) }
    if (typeof value === 'string' && value) launch.model = value
    else delete launch.model
    if (Object.keys(launch).length > 0) meta.launch = launch
    else delete meta.launch
    return
  }
  if (field === 'launch.options') {
    const launch = { ...(meta.launch ?? {}) }
    if (value && typeof value === 'object') launch.options = value as Record<string, string>
    else delete launch.options
    if (Object.keys(launch).length > 0) meta.launch = launch
    else delete meta.launch
    return
  }
  if (field === 'itemsStale') {
    if (value === null || value === undefined) delete meta.itemsStale
    else meta.itemsStale = value as BotSyncMeta['itemsStale']
    return
  }
  if (value === null || value === undefined) delete meta.lookAround
  else meta.lookAround = value as BotSyncMeta['lookAround']
}

/** Only the fields this selection actually changed; `null` is the explicit "remove" marker. */
function metaPatchOf(base: BotSyncMeta, next: BotSyncMeta): BotSyncMetaPatch {
  const patch: BotSyncMetaPatch = {}
  if (base.agent !== next.agent) patch.agent = next.agent
  if (JSON.stringify(base.launch ?? null) !== JSON.stringify(next.launch ?? null)) {
    const baseLaunch = base.launch ?? {}
    const nextLaunch = next.launch ?? {}
    const launch: NonNullable<BotSyncMetaPatch['launch']> = {}
    if ((baseLaunch.model ?? null) !== (nextLaunch.model ?? null)) launch.model = nextLaunch.model ?? null
    if (JSON.stringify(baseLaunch.options ?? null) !== JSON.stringify(nextLaunch.options ?? null)) {
      launch.options = nextLaunch.options ?? null
    }
    patch.launch = Object.keys(launch).length > 0 ? launch : null
  }
  if (JSON.stringify(base.itemsStale ?? null) !== JSON.stringify(next.itemsStale ?? null)) {
    patch.itemsStale = next.itemsStale ?? null
  }
  if (JSON.stringify(base.lookAround ?? null) !== JSON.stringify(next.lookAround ?? null)) {
    patch.lookAround = next.lookAround ?? null
  }
  return patch
}

function syncRootOf(config: SyncConfig): string {
  return config.folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

function remoteBotDirOf(config: SyncConfig, slug: string): string {
  const root = syncRootOf(config)
  return root ? `${root}/bots/${slug}` : `bots/${slug}`
}

export interface SyncPlanner {
  probeMagpie(): Promise<MagpieProbeResult>
  getState(): Promise<PlannerState>
  getBootstrapExtras(): Promise<{
    magpie: MagpieProbeResult
    bots: BotListItem[]
    repoHeadSha: string | null
    pendingOps: PendingOp[]
    lastApplyResult: ApplyHelperResult | null
    activeJob: SyncJobEnvelope | null
    conflict: { active: boolean; message?: string }
  }>
  refresh(forceFetch?: boolean): Promise<
    SyncJobEnvelope<{
      bots: BotListItem[]
      repoHeadSha: string | null
      lastSyncAt: number
      pendingOps: PendingOp[]
      warnings: string[]
      conflict: { active: boolean; message?: string }
    }>
  >
  getJobStatus(jobId: string): SyncJobEnvelope
  getActiveJob(): SyncJobEnvelope | null
  getDiffOverview(input: {
    identityKey: string
    soulHunkOffset?: number
    soulHunkLimit?: number
    fileLimit?: number
  }): Promise<DiffOverviewPayload>
  getFilePage(input: {
    identityKey: string
    offset: number
    limit: number
    category?: 'all' | 'skill' | 'corpus' | 'other'
    query?: string
  }): Promise<{ total: number; offset: number; limit: number; items: FileDiffItem[] }>
  getFilePreview(input: {
    identityKey: string
    relPath: string
    hunkOffset?: number
    hunkLimit?: number
  }): Promise<FilePreviewPayload>
  getAvatarChunk(input: {
    identityKey: string
    side: 'local' | 'remote'
    chunkIndex: number
  }): Promise<{
    available: boolean
    mimeType?: 'image/png'
    totalBytes?: number
    totalChunks?: number
    chunkIndex: number
    base64Chunk?: string
    sha256?: string
  }>
  getMascotSvg(input: { mascotId: string; color?: string | null }): {
    available: boolean
    mimeType?: 'image/svg+xml'
    svg?: string
  }
  getLocalHttpMcpHeaders(input: {
    identityKey: string
  }): Promise<{ identityKey: string; botName: string; servers: LocalHttpMcpHeaderInfo[] }>
  getDuplicateOverview(input: { identityKey: string }): Promise<DuplicateOverview>
  compareDuplicateCopies(input: {
    identityKey: string
    leftCopyId: string
    rightCopyId: string
  }): Promise<DuplicateCompare>
  resolveRemoteDuplicates(input: {
    identityKey: string
    keepCopyId: string
    removeRemoteDirs: string[]
  }): Promise<SyncJobEnvelope<DuplicateResolveResult>>
  saveLocalHttpMcpHeaders(input: {
    identityKey: string
    serverName: string
    headers: Record<string, string>
  }): Promise<{ ok: true; headers: Record<string, string>; bots: BotListItem[] }>
  applySelection(input: {
    identityKey: string
    soulChoices: Record<string, SyncDirection>
    fileChoices: Record<string, SyncDirection>
    metaChoices: Record<MetaFieldDiff['field'], SyncDirection>
    avatarChoice: SyncDirection
    mcpChoices: Record<string, SyncDirection>
    scopeChoices?: SyncDirection
    manualMagpiePort?: number
    commitMessage?: string
  }): Promise<
    SyncJobEnvelope<{
      hotAppliedCount: number
      remotePushedSha: string | null
      queuedColdOpsCount: number
      pendingOps: PendingOp[]
      warnings: string[]
    }>
  >
  setScope(input: {
    identityKey: string
    include?: string[]
    exclude?: string[]
  }): Promise<{ ok: true; scope: SyncScope; summary: ScopeSummary; bots: BotListItem[] }>
  getUnsyncedPage(input: {
    identityKey: string
    path?: string
    offset: number
    limit: number
  }): Promise<{
    total: number
    offset: number
    limit: number
    items: { relPath: string; size: number }[]
  }>
  cleanResidue(input: {
    identityKey: string
    paths: string[]
    confirm: true
  }): Promise<SyncJobEnvelope<{ removed: string[]; cleanupIds: Record<string, string>; bots: BotListItem[] }>>
  includeResidue(input: {
    identityKey: string
    paths: string[]
  }): Promise<{ ok: true; scope: SyncScope; summary: ScopeSummary; bots: BotListItem[] }>
  cleanLocalOldCopy(input: {
    identityKey: string
    path: string
    confirm: true
  }): Promise<{ ok: true; removed: boolean; path: string; bots: BotListItem[] }>
  keepLocalOldCopy(input: {
    identityKey: string
    path: string
    cleanupId: string
  }): Promise<{ ok: true; bots: BotListItem[] }>
  setBotEnabled(input: {
    identityKey: string
    enabled: boolean
    confirmDelete?: boolean
  }): Promise<{ ok: true; pendingOps: PendingOp[]; bots: BotListItem[]; warnings: string[] }>
  publishLocalBot(input: {
    identityKey: string
    commitMessage?: string
  }): Promise<
    SyncJobEnvelope<{
      remoteSlug: string
      pushedSha: string
      bots: BotListItem[]
      warnings: string[]
    }>
  >
  deleteRemoteBot(input: {
    identityKey: string
    confirmDeleteRemote: true
  }): Promise<SyncJobEnvelope<{ pushedSha: string; bots: BotListItem[] }>>
  resolveConflict(input: {
    strategy: 'abort' | 'reset-to-remote' | 'force-rebase-local'
  }): Promise<SyncJobEnvelope<{ bots: BotListItem[]; repoHeadSha: string | null }>>
  cancelPending(opId: string): Promise<{ ok: true; pendingOps: PendingOp[]; bots: BotListItem[] }>
  dismissLastResult(): Promise<{ ok: true }>
  triggerSafeRestart(): Promise<{
    launched: true
    jobId: string
    helperPid: number
    opCount: number
  }>
  testConnection(input: {
    owner?: string
    repo?: string
    branch?: string
    token?: string
  }): Promise<{
    ok: boolean
    branchExists?: boolean
    remoteHeadSha?: string | null
    errorCode?: 'git_missing' | 'auth_failed' | 'repo_not_found' | 'network_error' | 'invalid_config'
    message: string
  }>
  checkGit(): Promise<{ available: boolean; version: string | null }>
}

export function createSyncPlanner(options: SyncPlannerOptions): SyncPlanner {
  const now = options.now ?? (() => Date.now())
  const platform = options.platform ?? process.platform
  const queuePath = join(options.pluginDataDir, 'pending-ops.json')
  const resultPath = join(options.pluginDataDir, 'last-apply-result.json')
  const syncHeadersFile = syncHeadersPathOf(options.pluginDataDir)
  const scopeStoreFile = join(options.pluginDataDir, 'sync-scope.json')
  const cleanupAckFile = join(options.pluginDataDir, 'cleanup-acks.json')
  const jobs = new Map<string, SyncJobEnvelope>()
  let activeJob: SyncJobEnvelope | null = null
  let cachedState: { state: PlannerState; hasClone: boolean } | null = null
  let stateEpoch = 0
  let inFlightLoad: { epoch: number; promise: Promise<PlannerState>; hasClone: boolean } | null = null
  let lastSyncAt: number | null = null
  let engine: GitEngine | null = null
  let engineKey = ''

  const rememberJob = (jobId: string, envelope: SyncJobEnvelope): void => {
    jobs.set(jobId, envelope)
    while (jobs.size > 20) {
      const oldest = jobs.keys().next().value
      if (oldest === undefined || oldest === jobId) break
      jobs.delete(oldest)
    }
  }

  /**
   * The staged create folder is only ever removed when it is provably the one this queue entry
   * wrote: a kebab-case folder directly under the Bot root, not a symlink, and carrying the marker.
   */
  const stagedDirOf = (entry: PendingOp): string | null => {
    if (entry.kind !== 'create-bot' || !BOT_FOLDER_RE.test(entry.targetFolder)) return null
    const target = join(options.botsRoot, entry.targetFolder)
    let stat
    try {
      stat = lstatSync(target)
    } catch {
      return null
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null
    let realTarget: string
    let realRoot: string
    try {
      realTarget = realpathSync(target)
      realRoot = realpathSync(options.botsRoot)
    } catch {
      return null
    }
    if (dirname(realTarget) !== realRoot) return null
    if (!existsSync(join(target, '.bot-sync-pending-create'))) return null
    return target
  }

  const invalidate = (): void => {
    stateEpoch += 1
    cachedState = null
    inFlightLoad = null
  }

  /**
   * The cross-machine scope rules. Both sides agreeing refreshes a drifted baseline; only the remote
   * having changed is adopted automatically; anything else is left for the person to decide.
   */
  const reconcileScope = (identityKey: string, remoteScope: SyncScope | null): SyncScope => {
    const entry = readScopeEntry(scopeStoreFile, identityKey)
    if (!remoteScope) return entry.local
    if (scopesEqual(entry.local, remoteScope)) {
      if (!scopesEqual(entry.local, entry.baseline)) {
        writeScopeEntry(scopeStoreFile, identityKey, { baseline: entry.local })
      }
      return entry.local
    }
    if (scopesEqual(entry.local, entry.baseline)) {
      writeScopeEntry(scopeStoreFile, identityKey, { local: remoteScope, baseline: remoteScope })
      return copyScope(remoteScope)
    }
    return entry.local
  }

  const scopeDiffOf = (identityKey: string, remote: RemoteBotView | null): ScopeDiff => {
    const entry = readScopeEntry(scopeStoreFile, identityKey)
    const local = copyScope(entry.local)
    const remoteScope = remote ? copyScope(remote.scope) : copyScope(EMPTY_SYNC_SCOPE)
    const localChanged = !scopesEqual(local, entry.baseline)
    const remoteChanged = !scopesEqual(remoteScope, entry.baseline)
    if (scopesEqual(local, remoteScope)) {
      return { changed: false, local, remote: remoteScope, conflict: false, defaultDirection: 'skip' }
    }
    if (localChanged && remoteChanged) {
      return { changed: true, local, remote: remoteScope, conflict: true, defaultDirection: 'skip' }
    }
    if (localChanged && !remoteChanged) {
      return { changed: true, local, remote: remoteScope, conflict: false, defaultDirection: 'local-to-remote' }
    }
    return { changed: true, local, remote: remoteScope, conflict: false, defaultDirection: 'skip' }
  }

  const localFilesUnder = (botDir: string, relPath: string): { relPath: string; absPath: string; size: number }[] => {
    const target = resolveContainedPath(botDir, relPath)
    if (!target) return []
    let stat
    try {
      stat = lstatSync(target)
    } catch {
      return []
    }
    if (stat.isSymbolicLink()) return []
    if (stat.isFile()) {
      if (isExcludedPath(relPath)) return []
      return [{ relPath, absPath: target, size: stat.size }]
    }
    if (!stat.isDirectory()) return []
    const found: { relPath: string; absPath: string; size: number }[] = []
    const walk = (dir: string, prefix: string): void => {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const childRel = `${prefix}/${entry.name}`
        if (isExcludedPath(childRel)) continue
        const full = join(dir, entry.name)
        let childStat
        try {
          childStat = lstatSync(full)
        } catch {
          continue
        }
        if (childStat.isSymbolicLink()) continue
        if (childStat.isDirectory()) {
          walk(full, childRel)
          continue
        }
        if (!childStat.isFile()) continue
        found.push({ relPath: childRel, absPath: full, size: childStat.size })
      }
    }
    walk(target, relPath)
    found.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
    return found
  }

  const ownEvent = (log: CleanupLog, path: string): CleanupEvent | null => {
    if (!Object.hasOwn(log.events, path)) return null
    const event = log.events[path]
    return event && event.path === path ? event : null
  }

  /** 2A: old local copies whose remote cleanup tombstone has not been acknowledged on this machine. */
  const cleanupPromptsOf = async (pair: BotPair, localScope: SyncScope): Promise<CleanupPrompt[]> => {
    const local = pair.local
    const remote = pair.remote
    if (!local || !remote) return []
    const events = Object.values(remote.cleanupLog.events)
    if (events.length === 0) return []
    const prompts: CleanupPrompt[] = []
    for (const event of events) {
      if (!validatePortableRelPath(event.path).ok) continue
      if (isExcludedPath(event.path)) continue
      if (isPathInScope(event.path, localScope)) continue
      if (readCleanupAck(cleanupAckFile, pair.identityKey, event.path) === event.cleanupId) continue
      const target = resolveContainedPath(local.botDir, event.path)
      if (!target) continue
      let stat
      try {
        stat = lstatSync(target)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue
      if (!stat.isFile() && !stat.isDirectory()) continue
      const localFiles = localFilesUnder(local.botDir, event.path)
      const localFileCount = localFiles.length
      let newOrModifiedCount = 0
      if (event.coarse === true) {
        newOrModifiedCount = localFileCount
      } else {
        const expected = new Map(event.files.map((file) => [file.relPath, file.sha256]))
        for (const file of localFiles) {
          const expectedSha = expected.get(file.relPath)
          if (expectedSha === undefined) {
            newOrModifiedCount += 1
            continue
          }
          try {
            const digest = await hashFile(file.absPath)
            if (digest.sha256 !== expectedSha) newOrModifiedCount += 1
          } catch {
            newOrModifiedCount += 1
          }
        }
      }
      prompts.push({
        path: event.path,
        cleanupId: event.cleanupId,
        cleanedAt: event.cleanedAt,
        localFileCount,
        newOrModifiedCount,
        safe: newOrModifiedCount === 0 && event.coarse !== true,
        coarse: event.coarse === true,
      })
    }
    prompts.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return prompts
  }

  const normalizeScopePatch = (
    input: { include?: string[]; exclude?: string[] },
    current: SyncScope,
  ): SyncScope => {
    try {
      return normalizeScope({
        include: input.include === undefined ? current.include : input.include,
        exclude: input.exclude === undefined ? current.exclude : input.exclude,
      })
    } catch (error) {
      if (error instanceof ScopeError) {
        throw plannerError('invalid_params', `同步范围规则不合法：${error.message}`)
      }
      throw error
    }
  }

  /**
   * Every regular file under one requested remote path that is currently outside the scope: either a
   * red-line name or a path the scope does not include. Symlinks and `.git` are never collected.
   */
  const collectRemoteResidueFiles = (
    git: GitEngine,
    remoteDir: string,
    localScope: SyncScope,
    requestedPath: string,
    alreadyCollected: Set<string>,
  ): { relPath: string; repoPath: string; absolute: string }[] => {
    const filesRoot = `${remoteDir}/files`
    const found: { relPath: string; repoPath: string; absolute: string }[] = []
    for (const repoPath of git.listFiles(filesRoot)) {
      if (!repoPath.startsWith(`${filesRoot}/`)) continue
      const relPath = repoPath.slice(`${filesRoot}/`.length)
      if (relPath !== requestedPath && !relPath.startsWith(`${requestedPath}/`)) continue
      if (alreadyCollected.has(repoPath)) continue
      if (!validatePortableRelPath(relPath).ok) continue
      if (isPathInScope(relPath, localScope) && !isExcludedPath(relPath)) continue
      const absolute = resolveContainedPath(git.cacheDir, repoPath)
      if (!absolute) continue
      let stat
      try {
        stat = lstatSync(absolute)
      } catch {
        continue
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue
      found.push({ relPath, repoPath, absolute })
    }
    found.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
    return found
  }

  /**
   * The plaintext headers a push publishes, as store operations to apply once the repository really
   * holds them. The local copy in `.orca/bot-tools.json` is transient — Orca imports it and erases it
   * — so without this the next diff would read as “this machine deleted its headers”.
   */
  const publishedHeaderOps = (servers: readonly McpServerRecord[]): HeaderStoreOp[] => {
    const ops: HeaderStoreOp[] = []
    for (const server of servers) {
      if (typeof server.url !== 'string') continue
      const headers = copyHeaders(server.headers)
      if (Object.keys(headers).length === 0) continue
      ops.push({ serverName: server.name, headers })
    }
    return ops
  }

  const applyHeaderOps = (
    folder: string,
    ops: readonly HeaderStoreOp[],
    removals: readonly string[],
  ): void => {
    for (const op of ops) writeSyncHeadersForServer(syncHeadersFile, folder, op.serverName, op.headers)
    for (const serverName of removals) removeSyncHeadersForServer(syncHeadersFile, folder, serverName)
  }

  /**
   * A repository can be hand-edited or written by an older version. Headers Orca would reject must
   * never reach `.orca/bot-tools.json`: one illegal row makes Orca refuse the whole tools file.
   */
  const assertRemoteHeaders = (servers: readonly McpServerRecord[]): void => {
    for (const server of servers) {
      if (server.headers === undefined) continue
      const checked = validateSyncHeaders(server.headers)
      if (!checked.ok) {
        throw plannerError(
          'invalid_params',
          `远端 MCP「${server.name}」的请求头不合法，已拒绝写入：${checked.message}`,
        )
      }
    }
  }

  const config = (): SyncConfig => {
    const raw = options.readConfig()
    return {
      owner: (raw.owner ?? '').trim(),
      repo: (raw.repo ?? '').trim(),
      branch: (raw.branch ?? 'main').trim() || 'main',
      folder: (raw.folder ?? '').trim(),
    }
  }

  const isConfigured = (value: SyncConfig): boolean =>
    value.owner.length > 0 && value.repo.length > 0 && validateSyncConfig(value).ok

  const getEngine = async (value: SyncConfig): Promise<GitEngine | null> => {
    if (!isConfigured(value)) return null
    const pat = await options.getPat()
    const key = `${value.owner}/${value.repo}#${value.branch}#${pat ? sha256Hex(pat).slice(0, 12) : 'nopat'}#${options.remoteUrl ?? ''}`
    if (engine && engineKey === key) return engine
    engine = createGitEngine({
      owner: value.owner,
      repo: value.repo,
      branch: value.branch,
      pat,
      cacheRoot: options.cacheRoot,
      ...(options.remoteUrl ? { remoteUrl: options.remoteUrl } : {}),
    })
    engineKey = key
    return engine
  }

  const userData = options.userData ?? dirname(dirname(options.profileDir))
  const homeDir = options.homeDir ?? homedir()

  const probeMagpie = async (): Promise<MagpieProbeResult> => {
    if (options.magpie) return options.magpie()
    return probeLocalMagpie({ homeDir, userData })
  }

  const readLocalBots = async (
    snapshot: LocalSnapshot,
    warnings: string[],
    git: GitEngine | null,
    effectiveScopes: Map<string, SyncScope>,
  ): Promise<LocalBotView[]> => {
    // The repository's own `.gitignore` is the one both machines share, so it also governs the local
    // scan; a Bot's own `.gitignore` files are picked up by the walk itself.
    const rootGitignore = git?.readGitignore() ?? null
    const scanOptions = rootGitignore ? { rootGitignore } : {}
    const views: LocalBotView[] = []
    for (const bot of snapshot.bots) {
      if (!bot || typeof bot.folder !== 'string') continue
      if (!BOT_FOLDER_RE.test(bot.folder)) {
        warnings.push(`跳过文件夹名不合法的本机 Bot：${bot.folder}`)
        continue
      }
      const botDir = join(options.botsRoot, bot.folder)
      const soulFile = join(botDir, 'SOUL.md')
      if (!existsSync(soulFile)) continue
      let soul: string
      try {
        soul = readFileSync(soulFile, 'utf8')
      } catch {
        continue
      }
      const identity = computeBotIdentity(typeof bot.name === 'string' ? bot.name : bot.folder, soul)
      const scope = effectiveScopes.get(identity.identityKey) ?? readScopeEntry(scopeStoreFile, identity.identityKey).local
      const mcpRaw = readJsonFile(join(botDir, '.orca', 'bot-tools.json'))
      const syncHeaders = readSyncHeadersForFolder(syncHeadersFile, bot.folder)
      const mcpSync = toSyncMcpConfig(mcpRaw, { syncHeaders })
      const avatar = avatarFromRecord(bot)
      const avatarFile = resolveContainedPath(botDir, 'avatar.png')
      if (avatar.kind === 'upload' && avatarFile && existsSync(avatarFile)) {
        try {
          const digest = await hashFile(avatarFile)
          avatar.byteLength = digest.size
          avatar.sha256 = digest.sha256
        } catch {
          // a missing avatar.png only means the preview is unavailable
        }
      }
      const meta = metaFromRecord(bot)
      const files = await scanSyncableFiles(botDir, { ...scanOptions, scope })
      const unsynced = scanUnsyncedCandidates(botDir, scope)
      views.push({
        identityKey: identity.identityKey,
        name: identity.name,
        description: identity.description,
        specialty: identity.specialty,
        botId: String(bot.id),
        folder: bot.folder,
        botDir,
        soul,
        meta,
        inheritedLaunch: Object.hasOwn(snapshot.agentLaunchChoices, meta.agent)
          ? (snapshot.agentLaunchChoices[meta.agent] ?? null)
          : null,
        avatar,
        files,
        mcp: mcpSync.config,
        mcpWarnings: mcpSync.warnings,
        localHttpServers: localHttpServersOf(mcpRaw, syncHeaders),
        updatedAt: new Date(newestSyncMtime(botDir, files, soulFile, now())).toISOString(),
        metadataMissing: botMetadataMissing(options.botsRoot, botDir, String(bot.id)),
        scope: copyScope(scope),
        unsynced: { total: unsynced.total, groups: unsynced.groups },
      })
    }
    return views
  }

  const readRemoteBots = async (
    git: GitEngine,
    value: SyncConfig,
  ): Promise<RemoteBotView[]> => {
    const root = syncRootOf(value)
    const botsPrefix = root ? `${root}/bots` : 'bots'
    const views: RemoteBotView[] = []
    const botsDir = resolveContainedPath(git.cacheDir, botsPrefix)
    if (!botsDir) return views
    let botEntries
    try {
      botEntries = readdirSync(botsDir, { withFileTypes: true })
    } catch {
      return views
    }
    botEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    // The repository's own `.gitignore` is the one both machines share, so it also governs the
    // remote scan; each Bot's `.gitignore` files stack on top in the same order as before.
    const baseLayers: GitignoreLayer[] = []
    const rootGitignore = git.readGitignore()
    if (rootGitignore) {
      const parsedRoot = parseGitignore(rootGitignore, '')
      if (parsedRoot.rules.length > 0) baseLayers.push(parsedRoot)
    }

    for (const entry of botEntries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      const slug = entry.name
      const dir = `${botsPrefix}/${slug}`
      const manifestRel = `${dir}/manifest.json`
      if (!validatePortableRelPath(manifestRel).ok) continue
      const manifestFile = resolveContainedPath(git.cacheDir, manifestRel)
      if (!manifestFile) continue
      const manifest = readJsonFile(manifestFile)
      if (!isObject(manifest)) continue
      const soul = git.readFile(`${dir}/SOUL.md`)
      if (soul === null) continue
      const identityBlock = isObject(manifest.identity) ? manifest.identity : {}
      const name = typeof identityBlock.name === 'string' && identityBlock.name.trim() ? identityBlock.name : slug
      const identity = computeBotIdentity(name, soul)
      const mcpRaw = git.readFile(`${dir}/bot-tools.sync.json`)
      // A repository written by 0.2.0 still carries `credential` handles and may carry a hand-edited
      // `plugin` entry; neither may reach this machine.
      const mcp: SyncMcpConfig = mcpRaw
        ? normalizeSyncMcpConfig(parseJsonText(mcpRaw))
        : { schemaVersion: 1, servers: [] }
      // The manifest keeps the remote's own rule set (so `scopeDiffOf` can see a two-sided change),
      // but classification uses the reconciled local-effective scope: a local exclude not yet pushed
      // must surface remote files as residue, and a local include not yet pushed must surface them as
      // ordinary file differences instead of a residue banner.
      const scope = parseScope(manifest.syncScope)
      const effectiveScope = reconcileScope(identity.identityKey, scope)
      const residueGroups = new Map<string, ResidueGroup>()
      let residueTotal = 0
      const filesDir = `${dir}/files`
      const filesRootAbs = resolveContainedPath(git.cacheDir, filesDir)

      // Walk with one lstat per entry and never cross a symlink, avoiding per-file ancestor realpath.
      const walked: { relative: string; absolute: string; size: number }[] = []
      const gitignoreFiles: { relative: string; absolute: string }[] = []
      const walkFiles = (currentDir: string, prefix: string): void => {
        let children
        try {
          children = readdirSync(currentDir, { withFileTypes: true })
        } catch {
          return
        }
        for (const child of children) {
          if (child.name === '.git') continue
          const relative = prefix ? `${prefix}/${child.name}` : child.name
          const absolute = join(currentDir, child.name)
          let stat
          try {
            stat = lstatSync(absolute)
          } catch {
            continue
          }
          if (stat.isSymbolicLink()) continue
          if (stat.isDirectory()) {
            walkFiles(absolute, relative)
            continue
          }
          if (!stat.isFile()) continue
          if (child.name === '.gitignore') gitignoreFiles.push({ relative, absolute })
          walked.push({ relative, absolute, size: stat.size })
        }
      }
      if (filesRootAbs) walkFiles(filesRootAbs, '')

      const layers = [...baseLayers]
      gitignoreFiles.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
      for (const item of gitignoreFiles) {
        const text = readSafeGitignoreFile(item.absolute)
        if (!text) continue
        const base = item.relative === '.gitignore'
          ? ''
          : item.relative.slice(0, item.relative.length - '/.gitignore'.length)
        const layer = parseGitignore(text, base)
        if (layer.rules.length > 0) layers.push(layer)
      }

      walked.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
      const hashTargets: { relative: string; absolute: string }[] = []
      for (const item of walked) {
        const { relative, absolute, size } = item
        if (!validatePortableRelPath(relative).ok) continue
        // Red lines and dedicated-channel names are never listed nor offered as residue.
        if (isExcludedPath(relative)) continue
        if (!isPathInScope(relative, effectiveScope)) {
          residueTotal += 1
          const top = topLevelOf(relative)
          const kind: ResidueGroup['kind'] = relative === top ? 'file' : 'dir'
          const existing = residueGroups.get(top)
          if (existing) {
            existing.fileCount += 1
            existing.totalBytes += size
          } else {
            residueGroups.set(top, { path: top, kind, fileCount: 1, totalBytes: size })
          }
          continue
        }
        if (isIgnoredPath(layers, relative, false)) continue
        hashTargets.push({ relative, absolute })
      }

      const hashed: (RemoteFileMeta | null)[] = new Array(hashTargets.length).fill(null)
      let cursor = 0
      const workers = Array.from(
        { length: Math.min(HASH_CONCURRENCY, hashTargets.length) },
        async () => {
          while (cursor < hashTargets.length) {
            const index = cursor
            cursor += 1
            const target = hashTargets[index]
            try {
              const digest = await hashFile(target.absolute)
              hashed[index] = {
                relPath: target.relative,
                size: digest.size,
                sha256: digest.sha256,
                isBinary: digest.isBinary,
                ...(digest.normalizedTextSha256 ? { normalizedTextSha256: digest.normalizedTextSha256 } : {}),
              }
            } catch {
              hashed[index] = null
            }
          }
        },
      )
      await Promise.all(workers)
      const files = hashed.filter((file): file is RemoteFileMeta => file !== null)
      const cleanupLog = parseCleanupLog(git.readFile(`${dir}/cleanup.json`))
      views.push({
        identityKey: identity.identityKey,
        name: identity.name,
        description: identity.description,
        specialty: identity.specialty,
        slug,
        dir,
        soul,
        meta: metaFromManifest(manifest.meta),
        avatar: avatarFromManifest(manifest.avatar),
        files,
        mcp,
        scope,
        residue: {
          total: residueTotal,
          groups: [...residueGroups.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
        },
        cleanupLog,
      })
    }
    return views
  }

  const loadState = async (git: GitEngine | null, value: SyncConfig): Promise<PlannerState> => {
    const warnings: string[] = []
    let snapshot: LocalSnapshot | null = null
    if (existsSync(options.dbPath)) {
      try {
        snapshot = readLocalSnapshot(options.dbPath)
      } catch (error) {
        warnings.push(`无法读取本机 Bot 注册表：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const remoteViews = git ? await readRemoteBots(git, value) : []
    const remoteScopeByKey = new Map<string, SyncScope>()
    for (const remote of remoteViews) {
      if (!remoteScopeByKey.has(remote.identityKey)) remoteScopeByKey.set(remote.identityKey, remote.scope)
    }
    const effectiveScopes = new Map<string, SyncScope>()
    for (const [key, remoteScope] of remoteScopeByKey) {
      effectiveScopes.set(key, reconcileScope(key, remoteScope))
    }
    const localViews = snapshot ? await readLocalBots(snapshot, warnings, git, effectiveScopes) : []
    // Group both sides by the name-only identity so a duplicate can never silently overwrite another
    // entry: every local folder and remote dir that shares an identity is kept and reported together.
    const localByKey = new Map<string, LocalBotView[]>()
    for (const local of localViews) {
      const list = localByKey.get(local.identityKey)
      if (list) list.push(local)
      else localByKey.set(local.identityKey, [local])
    }
    const remoteByKey = new Map<string, RemoteBotView[]>()
    for (const remote of remoteViews) {
      const list = remoteByKey.get(remote.identityKey)
      if (list) list.push(remote)
      else remoteByKey.set(remote.identityKey, [remote])
    }
    const keys = new Set<string>([...localByKey.keys(), ...remoteByKey.keys()])
    const pairs: BotPair[] = []
    for (const key of keys) {
      const locals = localByKey.get(key) ?? []
      const remotes = remoteByKey.get(key) ?? []
      const pair: BotPair = {
        identityKey: key,
        local: locals[0] ?? null,
        remote: remotes[0] ?? null,
        locals,
        remotes,
      }
      if (locals.length > 1 || remotes.length > 1) {
        pair.duplicate = {
          localFolders: locals.map((entry) => entry.folder),
          remoteDirs: remotes.map((entry) => entry.dir),
        }
        const name = pair.local?.name ?? pair.remote?.name ?? key
        warnings.push(
          `「${name}」存在重名冲突：本机 ${locals.length} 个、远端 ${remotes.length} 个同名 Bot，请在「处理重名」中清理多余副本后再同步。`,
        )
      }
      pairs.push(pair)
    }
    let repoHeadSha: string | null = null
    if (git) {
      try {
        repoHeadSha = await git.headSha()
      } catch {
        repoHeadSha = null
      }
    }
    return {
      pairs,
      repoHeadSha,
      conflict: { active: false },
      warnings,
    }
  }

  const getState = (clone = true, cloneIfMissing = false): Promise<PlannerState> => {
    const wantsClone = clone || cloneIfMissing
    if (cachedState && (!wantsClone || cachedState.hasClone)) return Promise.resolve(cachedState.state)
    const current = inFlightLoad && inFlightLoad.epoch === stateEpoch ? inFlightLoad : null
    if (current && (!wantsClone || current.hasClone)) return current.promise
    // A non-clone load cannot satisfy a caller that needs remote state: drop it from the cache path
    // and let the epoch guard keep its late result from overwriting the rebuilt clone-aware state.
    if (wantsClone && (cachedState || current)) invalidate()
    const epoch = stateEpoch
    const entry: { epoch: number; promise: Promise<PlannerState>; hasClone: boolean } = {
      epoch,
      promise: Promise.resolve() as unknown as Promise<PlannerState>,
      hasClone: wantsClone,
    }
    const load = (async () => {
      const value = config()
      const git = await getEngine(value)
      if (!git) {
        entry.hasClone = true
      } else {
        const gitExists = existsSync(join(git.cacheDir, '.git'))
        const mustClone = clone || (cloneIfMissing && !gitExists)
        if (mustClone) await git.ensureClone()
        entry.hasClone = gitExists || mustClone
      }
      return loadState(git, value)
    })()
    const tracked = load.then((state) => {
      if (epoch === stateEpoch) cachedState = { state, hasClone: entry.hasClone }
      return state
    })
    entry.promise = tracked
    inFlightLoad = entry
    const clear = (): void => {
      if (inFlightLoad?.promise === tracked) inFlightLoad = null
    }
    void tracked.then(clear, clear)
    return tracked
  }

  const queue = (): PendingQueue => loadQueue(queuePath)

  const pendingFor = (pendingOps: PendingOp[], identityKey: string): PendingOp | undefined =>
    pendingOps.find((op) => op.identityKey === identityKey)

  const fileDiffItems = (pair: BotPair): FileDiffItem[] => {
    const items: FileDiffItem[] = []
    const localMap = new Map((pair.local?.files ?? []).map((file) => [file.relPath, file]))
    const remoteMap = new Map((pair.remote?.files ?? []).map((file) => [file.relPath, file]))
    const names = [...new Set([...localMap.keys(), ...remoteMap.keys()])].sort()
    for (const relPath of names) {
      const local = localMap.get(relPath)
      const remote = remoteMap.get(relPath)
      const category = categoryOf(relPath)
      if (local && remote) {
        if (local.sha256 === remote.sha256) continue
        // Same rule as SOUL.md: a text file whose bytes differ only in line endings or a trailing
        // newline reads identically on both machines, so it is not a difference to resolve.
        if (
          !local.isBinary &&
          !remote.isBinary &&
          local.normalizedTextSha256 !== undefined &&
          local.normalizedTextSha256 === remote.normalizedTextSha256
        ) {
          continue
        }
        items.push({
          relPath,
          category,
          change: 'modified',
          localSize: local.size,
          remoteSize: remote.size,
          localSha256: local.sha256,
          remoteSha256: remote.sha256,
          isBinary: local.isBinary || remote.isBinary,
          isLargeText: !(local.isBinary || remote.isBinary) && Math.max(local.size, remote.size) > LARGE_TEXT_THRESHOLD,
        })
        continue
      }
      if (local) {
        items.push({
          relPath,
          category,
          change: 'added-local',
          localSize: local.size,
          localSha256: local.sha256,
          isBinary: local.isBinary,
          isLargeText: !local.isBinary && local.size > LARGE_TEXT_THRESHOLD,
        })
        continue
      }
      if (!remote) continue
      items.push({
        relPath,
        category,
        change: 'added-remote',
        remoteSize: remote.size,
        remoteSha256: remote.sha256,
        isBinary: remote.isBinary,
        isLargeText: !remote.isBinary && remote.size > LARGE_TEXT_THRESHOLD,
      })
    }
    return items
  }

  const metaDiffs = (pair: BotPair): MetaFieldDiff[] => {
    if (!pair.local || !pair.remote) return []
    const effective = effectiveLaunchOf(pair.local.meta, pair.local.inheritedLaunch)
    const localMeta = effectiveMetaOf(pair.local)
    const items: MetaFieldDiff[] = []
    for (const entry of META_FIELDS) {
      const localValue = entry.read(localMeta)
      const remoteValue = entry.read(pair.remote.meta)
      if (canonicalJson(localValue) === canonicalJson(remoteValue)) continue
      const source =
        entry.field === 'launch.model'
          ? effective.modelSource
          : entry.field === 'launch.options'
            ? effective.optionsSource
            : null
      items.push({
        field: entry.field,
        label: entry.label,
        localValue,
        remoteValue,
        requiresRestart: true,
        ...(source ? { localSource: source } : {}),
        ...(source === 'agent-default' ? { localAgent: pair.local.meta.agent } : {}),
      })
    }
    return items
  }

  const avatarChanged = (pair: BotPair): boolean => {
    if (!pair.local || !pair.remote) return false
    const a = pair.local.avatar
    const b = pair.remote.avatar
    return (
      (a.value ?? '') !== (b.value ?? '') ||
      (a.color ?? '') !== (b.color ?? '') ||
      (a.outfit ?? '') !== (b.outfit ?? '') ||
      (a.sha256 ?? '') !== (b.sha256 ?? '')
    )
  }

  const mcpDiffs = (pair: BotPair, magpie: MagpieProbeResult): McpServerDiff[] => {
    if (!pair.local && !pair.remote) return []
    return diffMcpConfigs(pair.local?.mcp ?? null, pair.remote?.mcp ?? null, {
      magpieBaseUrl: magpie.baseUrl,
      localWarnings: pair.local?.mcpWarnings ?? [],
    })
  }

  const statusOf = (
    pair: BotPair,
    pendingOps: PendingOp[],
    counts: { soulHunks: number; filesChanged: number; metaFields: number; avatarChanged: boolean; mcpServers: number },
    conflictActive: boolean,
    scopeChanged: boolean,
  ): BotSyncStatus => {
    if (pair.duplicate) return 'duplicate'
    const pending = pendingFor(pendingOps, pair.identityKey)
    if (pending) {
      if (pending.kind === 'create-bot') return 'pending-create'
      if (pending.kind === 'delete-bot') return 'pending-delete'
      return 'pending-update'
    }
    if (conflictActive) return 'conflict'
    if (pair.local && pair.remote) {
      const anyDiff =
        counts.soulHunks > 0 ||
        counts.filesChanged > 0 ||
        counts.metaFields > 0 ||
        counts.avatarChanged ||
        counts.mcpServers > 0 ||
        scopeChanged
      return anyDiff ? 'modified' : 'synced'
    }
    return pair.local ? 'local-only' : 'remote-only'
  }

  const buildList = async (magpie: MagpieProbeResult, clone = true): Promise<BotListItem[]> => {
    const state = await getState(clone)
    const pendingOps = queue().ops
    const items: BotListItem[] = []
    for (const pair of state.pairs) {
      const name = pair.local?.name ?? pair.remote?.name ?? ''
      const description = pair.local?.description ?? pair.remote?.description ?? null
      const specialty = pair.local?.specialty ?? pair.remote?.specialty ?? null
      const isDuplicate = Boolean(pair.duplicate)
      const soulHunks =
        !isDuplicate && pair.local && pair.remote ? diffSoul(pair.local.soul, pair.remote.soul).hunks.length : 0
      const counts = isDuplicate
        ? { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 }
        : {
            soulHunks,
            filesChanged: fileDiffItems(pair).length,
            metaFields: metaDiffs(pair).length,
            avatarChanged: avatarChanged(pair),
            mcpServers: mcpDiffs(pair, magpie).length,
          }
      const pending = pendingFor(pendingOps, pair.identityKey)
      const scopeDiff = scopeDiffOf(pair.identityKey, pair.remote)
      const cleanupPrompts = isDuplicate
        ? []
        : await cleanupPromptsOf(pair, scopeDiff.local)
      items.push({
        identityKey: pair.identityKey,
        name,
        description,
        specialty,
        presence: pair.local && pair.remote ? 'both' : pair.local ? 'local-only' : 'remote-only',
        enabledLocally: pair.local !== null,
        status: statusOf(pair, pendingOps, counts, state.conflict.active, scopeDiff.changed),
        ...(pair.duplicate ? { duplicate: pair.duplicate } : {}),
        ...(!isDuplicate && pair.local ? { localBotId: pair.local.botId, localFolder: pair.local.folder } : {}),
        ...(!isDuplicate && pair.remote ? { remoteSlug: pair.remote.slug } : {}),
        avatar: pair.local?.avatar ?? pair.remote?.avatar ?? { ...EMPTY_AVATAR },
        diffCounts: counts,
        ...(!isDuplicate && pair.local ? { localHttpMcpCount: pair.local.localHttpServers.length } : {}),
        ...(pending ? { pendingOpId: pending.id, pendingOpKind: pending.kind } : {}),
        residueCount: pair.remote?.residue.total ?? 0,
        unsyncedCount: pair.local?.unsynced.total ?? 0,
        localOldCopyCount: cleanupPrompts.length,
      })
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return items
  }

  const duplicateLabel = (pair: BotPair): string =>
    [...(pair.duplicate?.localFolders.map((folder) => `本机文件夹 ${folder}`) ?? []),
      ...(pair.duplicate?.remoteDirs.map((dir) => `远端目录 ${dir}`) ?? [])].join('、')

  /** Refuse any sync action on a name that resolves to more than one Bot: never overwrite silently. */
  const assertNoDuplicate = (pair: BotPair): void => {
    if (pair.duplicate) {
      const name = pair.local?.name ?? pair.remote?.name ?? pair.identityKey
      throw plannerError(
        'duplicate_conflict',
        `「${name}」存在重名冲突（${duplicateLabel(pair)}），请先清理多余副本后再操作。`,
      )
    }
  }

  /**
   * Refuse to write a remote directory unless it is a clean, empty slot: any pre-existing path (a real
   * directory, a dirty folder without a manifest, a file, or a symlink) would let a write or `git mv`
   * clobber or nest into it. `resolveContainedPath` also rejects an escaping or symlinked path.
   */
  const assertRemoteDirFree = (git: GitEngine, dir: string, ownDir: string | null): void => {
    if (ownDir && dir === ownDir) return
    const target = resolveContainedPath(git.cacheDir, dir)
    if (!target) {
      throw plannerError('duplicate_conflict', `远端目录 ${dir} 超出仓库缓存或经过符号链接，无法写入。`)
    }
    let existing = true
    try {
      lstatSync(target)
    } catch (error) {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') existing = false
      else throw plannerError('duplicate_conflict', `远端目录 ${dir} 状态异常，无法写入以免覆盖。`)
    }
    if (existing) {
      throw plannerError('duplicate_conflict', `远端目录 ${dir} 已存在，无法写入以免覆盖。`)
    }
  }

  const findPair = async (
    identityKey: string,
    options: { clone?: boolean; cloneIfMissing?: boolean; allowDuplicate?: boolean } = {},
  ): Promise<BotPair> => {
    const state = await getState(options.clone ?? true, options.cloneIfMissing ?? false)
    const pair = state.pairs.find((entry) => entry.identityKey === identityKey)
    if (!pair) throw plannerError('invalid_params', `unknown Bot ${identityKey}`)
    if (!options.allowDuplicate) assertNoDuplicate(pair)
    return pair
  }

  const duplicateNameOf = (pair: BotPair): string =>
    pair.local?.name ?? pair.remote?.name ?? pair.identityKey

  /** Every copy of one duplicated identity, locals first, with its read-only reference metadata. */
  const duplicateCopyViews = async (
    pair: BotPair,
    git: GitEngine | null,
  ): Promise<DuplicateCopyView[]> => {
    const copies: DuplicateCopyView[] = []
    for (const local of pair.locals) {
      const mcp = mcpSummaryOf(local.mcp)
      const avatarBytes = local.avatar.kind === 'upload' ? (local.avatar.byteLength ?? 0) : 0
      copies.push({
        summary: {
          copyId: localDuplicateCopyId(local.folder),
          side: 'local',
          path: local.folder,
          description: local.description,
          specialty: local.specialty,
          fileCount: local.files.length + 1 + (local.avatar.kind === 'upload' ? 1 : 0),
          totalBytes:
            local.files.reduce((total, file) => total + file.size, 0) +
            Buffer.byteLength(local.soul, 'utf8') +
            avatarBytes,
          mcpSummary: mcp.summary,
          mcpServerCount: mcp.count,
          updatedAt: local.updatedAt,
          metadataMissing: local.metadataMissing,
        },
        soul: local.soul,
        files: local.files,
        avatar: local.avatar,
      })
    }
    for (const remote of pair.remotes) {
      const commit = git ? await git.lastCommitOf(remote.dir) : null
      const mcp = mcpSummaryOf(remote.mcp)
      // The remote manifest only carries the avatar hash, so the byte count comes from the checked-out
      // file itself: the totals must mean the same thing on both sides of the conflict.
      let avatarBytes = remote.avatar.kind === 'upload' ? (remote.avatar.byteLength ?? 0) : 0
      if (remote.avatar.kind === 'upload' && git && avatarBytes === 0) {
        const avatarFile = resolveContainedPath(git.cacheDir, `${remote.dir}/avatar.png`)
        if (avatarFile) {
          try {
            avatarBytes = statSync(avatarFile).size
          } catch {
            // a missing avatar.png only means the preview is unavailable
          }
        }
      }
      copies.push({
        summary: {
          copyId: remoteDuplicateCopyId(remote.dir),
          side: 'remote',
          path: remote.dir,
          description: remote.description,
          specialty: remote.specialty,
          fileCount: remote.files.length + 1 + (remote.avatar.kind === 'upload' ? 1 : 0),
          totalBytes:
            remote.files.reduce((total, file) => total + file.size, 0) +
            Buffer.byteLength(remote.soul, 'utf8') +
            avatarBytes,
          mcpSummary: mcp.summary,
          mcpServerCount: mcp.count,
          updatedAt: commit?.iso ?? null,
          ...(commit?.subject ? { commitSubject: commit.subject } : {}),
        },
        soul: remote.soul,
        files: remote.files,
        avatar: remote.avatar,
      })
    }
    return copies
  }

  const trimToBudget = <T>(payload: T, trim: (value: T) => boolean): T => {
    let current = payload
    let guard = 0
    while (byteLength(current) > RESPONSE_BUDGET_BYTES && guard < 500) {
      if (!trim(current)) break
      guard += 1
    }
    return current
  }

  const nextJobId = (): string => globalThis.crypto.randomUUID()

  const runJob = async <T>(
    jobId: string,
    task: () => Promise<T>,
  ): Promise<SyncJobEnvelope<T>> => {
    const envelope: SyncJobEnvelope<T> = { jobId, status: 'running' }
    rememberJob(jobId, envelope as SyncJobEnvelope)
    activeJob = envelope as SyncJobEnvelope
    const settle = (): void => {
      if (activeJob === (envelope as SyncJobEnvelope)) activeJob = null
    }
    const promise = task()
      .then((result) => {
        envelope.status = 'done'
        envelope.result = result
        rememberJob(jobId, envelope as SyncJobEnvelope)
        settle()
        options.onJobCompleted?.(envelope as SyncJobEnvelope)
        options.onStateChanged?.()
        return envelope
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        envelope.status = 'failed'
        envelope.error = {
          code: errorCodeOf(error),
          message: engine ? engine.redact(message) : message,
          retryable: false,
          ...((error as { rolledBack?: boolean } | null)?.rolledBack ? { rolledBack: true } : {}),
        }
        rememberJob(jobId, envelope as SyncJobEnvelope)
        settle()
        options.onJobCompleted?.(envelope as SyncJobEnvelope)
        return envelope
      })
    const timer = new Promise<null>((resolvePromise) => {
      const handle = setTimeout(() => resolvePromise(null), LONG_JOB_MS)
      handle.unref?.()
    })
    const raced = await Promise.race([promise, timer])
    return raced ?? envelope
  }

  const progressReporter = (jobId: string) => (progress: GitProgressEvent): void => {
    options.onProgress?.({
      jobId,
      phase: progress.phase,
      message: engine ? engine.redact(progress.message) : progress.message,
      ...(progress.percent !== undefined ? { percent: progress.percent } : {}),
    })
  }

  const manifestFor = (
    pair: BotPair,
    soul: string,
    meta: BotSyncMeta,
    avatar: AvatarDescriptor,
    avatarSha: string | null,
    scope: SyncScope,
  ): Record<string, unknown> => {
    const identity = computeBotIdentity(pair.local?.name ?? pair.remote?.name ?? '', soul)
    return {
      schemaVersion: 1,
      identity: {
        name: identity.name,
        description: identity.description,
        specialty: identity.specialty,
        identityKey: identity.identityKey,
      },
      meta,
      avatar: {
        kind: avatar.kind,
        value: avatar.value,
        color: avatar.color,
        outfit: avatar.outfit,
        revision: avatar.revision,
        ...(avatar.kind === 'upload' && avatarSha ? { file: 'avatar.png', sha256: avatarSha } : {}),
      },
      syncScope: scope,
      updatedAt: new Date(now()).toISOString(),
    }
  }

  const writeRemoteBot = (
    git: GitEngine,
    pair: BotPair,
    dir: string,
    soul: string,
    meta: BotSyncMeta,
    avatar: AvatarDescriptor,
    mcp: SyncMcpConfig,
    avatarSource: string | null,
    avatarSha: string | null,
    keepAvatarFile: boolean,
    scope: SyncScope,
  ): void => {
    git.writeFile(`${dir}/SOUL.md`, soul)
    git.writeFile(
      `${dir}/manifest.json`,
      `${JSON.stringify(manifestFor(pair, soul, meta, avatar, avatar.kind === 'upload' ? avatarSha : null, scope), null, 2)}\n`,
    )
    if (avatarSource) git.copyFileTo(`${dir}/avatar.png`, avatarSource)
    else if (!keepAvatarFile) git.removePath(`${dir}/avatar.png`)
    const servers = [...mcp.servers].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    if (servers.length > 0) {
      git.writeFile(
        `${dir}/bot-tools.sync.json`,
        `${JSON.stringify({ schemaVersion: 1, servers }, null, 2)}\n`,
      )
    } else {
      git.removePath(`${dir}/bot-tools.sync.json`)
    }
    const root = syncRootOf(config())
    const markerPath = root ? `${root}/.bot-sync-repo.json` : '.bot-sync-repo.json'
    git.writeFile(markerPath, `${JSON.stringify({ schemaVersion: 1, managedBy: 'bot-sync' }, null, 2)}\n`)
    git.ensureGitattributes()
  }

  const commitMessage = (fallback: string, provided?: string): string =>
    provided && provided.trim() ? provided.trim() : fallback

  return {
    probeMagpie,
    getState,

    async getBootstrapExtras() {
      const magpie = await probeMagpie()
      // Bootstrap must answer inside the IPC deadline even on a first run: read the snapshot and any
      // existing clone, but never start a network clone here. The panel triggers `sync.refresh`.
      const bots = await buildList(magpie, false)
      const state = await getState(false)
      return {
        magpie,
        bots,
        repoHeadSha: state.repoHeadSha,
        pendingOps: queue().ops,
        lastApplyResult: readLastApplyResult(resultPath),
        activeJob,
        conflict: state.conflict,
      }
    },

    async refresh() {
      const jobId = nextJobId()
      const value = config()
      const git = await getEngine(value)
      return runJob(jobId, async () => {
        let conflict: { active: boolean; message?: string } = { active: false }
        const warnings: string[] = []
        if (git) {
          await git.ensureClone(progressReporter(jobId))
          const pull = await git.syncPull(progressReporter(jobId))
          if (pull.status === 'conflict') {
            conflict = { active: true, message: pull.message }
          }
        }
        invalidate()
        const state = await getState(false)
        state.conflict = conflict
        const mergedWarnings = [...state.warnings, ...warnings]
        state.warnings = mergedWarnings
        const magpie = await probeMagpie()
        const bots = await buildList(magpie, false)
        lastSyncAt = now()
        return {
          bots,
          repoHeadSha: state.repoHeadSha,
          lastSyncAt,
          pendingOps: queue().ops,
          warnings: mergedWarnings,
          conflict,
        }
      })
    },

    getJobStatus(jobId) {
      return jobs.get(jobId) ?? {
        jobId,
        status: 'failed',
        error: { code: 'unknown_method', message: `unknown job ${jobId}` },
      }
    },

    getActiveJob() {
      return activeJob
    },

    async getDiffOverview(input) {
      const pair = await findPair(input.identityKey, { clone: false, cloneIfMissing: true })
      const magpie = await probeMagpie()
      const offset = Math.max(0, input.soulHunkOffset ?? 0)
      const limit = Math.min(MAX_SOUL_HUNK_LIMIT, Math.max(1, input.soulHunkLimit ?? DEFAULT_SOUL_HUNK_LIMIT))
      const fileLimit = Math.min(MAX_FILE_LIMIT, Math.max(1, input.fileLimit ?? DEFAULT_FILE_LIMIT))
      const soul =
        pair.local && pair.remote
          ? diffSoul(pair.local.soul, pair.remote.soul)
          : { identical: true, eolOnlyDifference: false, hasBareCrWarning: false, hunks: [] }
      const files = fileDiffItems(pair)
      const scopeDiff = scopeDiffOf(pair.identityKey, pair.remote)
      const cleanupPrompts = await cleanupPromptsOf(pair, scopeDiff.local)
      const payload: DiffOverviewPayload = {
        identityKey: pair.identityKey,
        name: pair.local?.name ?? pair.remote?.name ?? '',
        soul: {
          identical: soul.identical,
          eolOnlyDifference: soul.eolOnlyDifference,
          hasBareCrWarning: soul.hasBareCrWarning,
          totalHunks: soul.hunks.length,
          offset,
          hunks: soul.hunks.slice(offset, offset + limit).map(toPublicHunk),
        },
        files: {
          total: files.length,
          offset: 0,
          limit: fileLimit,
          items: files.slice(0, fileLimit),
        },
        meta: { items: metaDiffs(pair) },
        avatar: {
          changed: avatarChanged(pair),
          local: pair.local?.avatar ?? { ...EMPTY_AVATAR },
          remote: pair.remote?.avatar ?? { ...EMPTY_AVATAR },
        },
        mcp: { items: mcpDiffs(pair, magpie), magpie, localHttpServers: pair.local?.localHttpServers ?? [] },
        scope: { summary: scopeSummary(scopeDiff.local), diff: scopeDiff },
        unsynced: {
          total: pair.local?.unsynced.total ?? 0,
          groups: pair.local?.unsynced.groups ?? [],
        },
        residue: {
          total: pair.remote?.residue.total ?? 0,
          groups: pair.remote?.residue.groups ?? [],
        },
        cleanupPrompts,
      }
      return trimToBudget(payload, (value) => {
        if (value.cleanupPrompts.length > 1) {
          value.cleanupPrompts = value.cleanupPrompts.slice(0, Math.floor(value.cleanupPrompts.length / 2))
          return true
        }
        if (value.residue.groups.length > 1) {
          value.residue = {
            total: value.residue.total,
            groups: value.residue.groups.slice(0, Math.floor(value.residue.groups.length / 2)),
          }
          return true
        }
        if (value.unsynced.groups.length > 1) {
          value.unsynced = {
            total: value.unsynced.total,
            groups: value.unsynced.groups.slice(0, Math.floor(value.unsynced.groups.length / 2)),
          }
          return true
        }
        if (value.files.items.length > 1) {
          value.files.items = value.files.items.slice(0, Math.floor(value.files.items.length / 2))
          value.files.limit = value.files.items.length
          return true
        }
        if (value.soul.hunks.length > 1) {
          value.soul.hunks = value.soul.hunks.slice(0, Math.floor(value.soul.hunks.length / 2))
          return true
        }
        if (value.soul.hunks.length === 1) {
          const hunk = value.soul.hunks[0]
          if (hunk.lines.length > 1) {
            value.soul.hunks = [{ ...hunk, lines: hunk.lines.slice(0, Math.max(1, Math.floor(hunk.lines.length / 2))) }]
            value.soul.truncatedByByteBudget = true
            return true
          }
          const line = hunk.lines[0]
          if (line && line.text.length > 64) {
            value.soul.hunks = [
              { ...hunk, lines: [{ ...line, text: line.text.slice(0, Math.floor(line.text.length / 2)) }] },
            ]
            value.soul.truncatedByByteBudget = true
            return true
          }
        }
        return false
      })
    },

    async getFilePage(input) {
      const pair = await findPair(input.identityKey, { clone: false, cloneIfMissing: true })
      const offset = Math.max(0, input.offset ?? 0)
      const limit = Math.min(MAX_FILE_LIMIT, Math.max(1, input.limit ?? DEFAULT_FILE_LIMIT))
      let items = fileDiffItems(pair)
      if (input.category && input.category !== 'all') {
        items = items.filter((item) => item.category === input.category)
      }
      if (input.query && input.query.trim()) {
        const needle = input.query.trim().toLowerCase()
        items = items.filter((item) => item.relPath.toLowerCase().includes(needle))
      }
      const page = items.slice(offset, offset + limit)
      return trimToBudget(
        { total: items.length, offset, limit, items: page },
        (value) => {
          if (value.items.length <= 1) return false
          value.items = value.items.slice(0, Math.floor(value.items.length / 2))
          return true
        },
      )
    },

    async getFilePreview(input) {
      const pair = await findPair(input.identityKey, { clone: false, cloneIfMissing: true })
      if (!isSafeRelPath(input.relPath)) {
        throw plannerError('invalid_params', `${input.relPath} is not a portable relative path`)
      }
      const item = fileDiffItems(pair).find((entry) => entry.relPath === input.relPath)
      // A file the list layer skipped (line endings only) has no `item`, but its metadata still decides
      // whether reading it whole is allowed — resolve that before any file is opened.
      const localMeta = pair.local?.files.find((file) => file.relPath === input.relPath) ?? null
      const remoteMeta = pair.remote?.files.find((file) => file.relPath === input.relPath) ?? null
      if (!item && !localMeta && !remoteMeta) {
        throw plannerError('invalid_params', `${input.relPath} is not part of the diff`)
      }
      const isBinary = item?.isBinary ?? Boolean(localMeta?.isBinary || remoteMeta?.isBinary)
      const isLargeText =
        item?.isLargeText ??
        (!(localMeta?.isBinary || remoteMeta?.isBinary) &&
          Math.max(localMeta?.size ?? 0, remoteMeta?.size ?? 0) > LARGE_TEXT_THRESHOLD)
      if (isBinary || isLargeText) {
        // Never open a binary or oversized file just to describe it: the digest metadata is enough.
        const localSize = item?.localSize ?? localMeta?.size
        const remoteSize = item?.remoteSize ?? remoteMeta?.size
        const localSha256 = item?.localSha256 ?? localMeta?.sha256
        const remoteSha256 = item?.remoteSha256 ?? remoteMeta?.sha256
        return {
          kind: isBinary ? ('binary' as const) : ('large-summary' as const),
          relPath: input.relPath,
          ...(localSize !== undefined ? { localSize } : {}),
          ...(remoteSize !== undefined ? { remoteSize } : {}),
          ...(localSha256 ? { localSha256 } : {}),
          ...(remoteSha256 ? { remoteSha256 } : {}),
          note: isBinary
            ? '二进制文件，只比较摘要'
            : `文本超过 ${Math.round(LARGE_TEXT_THRESHOLD / 1024)} KiB，只比较摘要`,
        }
      }
      const value = config()
      const git = await getEngine(value)
      const localFile = pair.local ? resolveContainedPath(pair.local.botDir, input.relPath) : null
      const remoteFile = pair.remote ? `${pair.remote.dir}/files/${input.relPath}` : null
      const localExists = localFile !== null && existsSync(localFile)
      const remoteBytes = git && remoteFile ? git.readFileBuffer(remoteFile) : null
      if (!item && (!localExists || remoteBytes === null)) {
        throw plannerError('invalid_params', `${input.relPath} is not part of the diff`)
      }
      const localText = localExists && localFile ? readFileSync(localFile, 'utf8') : ''
      const remoteText = remoteBytes ? remoteBytes.toString('utf8') : ''
      const offset = Math.max(0, input.hunkOffset ?? 0)
      const limit = Math.min(MAX_PREVIEW_HUNKS, Math.max(1, input.hunkLimit ?? DEFAULT_PREVIEW_HUNKS))
      const diff = diffSoul(localText, remoteText)
      const payload = {
        kind: 'text-diff' as const,
        relPath: input.relPath,
        totalHunks: diff.hunks.length,
        offset,
        hunks: diff.hunks.slice(offset, offset + limit).map(toPublicHunk),
        truncatedByByteBudget: false,
        // A zero-hunk preview must be able to say why: the panel cannot guess line endings itself.
        eolOnlyDifference: diff.eolOnlyDifference,
        localEol: (diff.local.eol === '\r\n' ? 'CRLF' : 'LF') as 'LF' | 'CRLF',
        remoteEol: (diff.remote.eol === '\r\n' ? 'CRLF' : 'LF') as 'LF' | 'CRLF',
        localTrailingNewline: diff.local.trailingNewline,
        remoteTrailingNewline: diff.remote.trailingNewline,
        localHasBom: localText.startsWith('\uFEFF'),
        remoteHasBom: remoteText.startsWith('\uFEFF'),
      }
      const trimmed = trimToBudget(payload, (value2) => {
        if (value2.hunks.length > 1) {
          value2.hunks = value2.hunks.slice(0, Math.floor(value2.hunks.length / 2))
          value2.truncatedByByteBudget = true
          return true
        }
        if (value2.hunks.length === 1) {
          const hunk = value2.hunks[0]
          if (hunk.lines.length > 1) {
            value2.hunks = [{ ...hunk, lines: hunk.lines.slice(0, Math.max(1, Math.floor(hunk.lines.length / 2))) }]
            value2.truncatedByByteBudget = true
            return true
          }
          const line = hunk.lines[0]
          if (line && line.text.length > 64) {
            value2.hunks = [
              { ...hunk, lines: [{ ...line, text: line.text.slice(0, Math.floor(line.text.length / 2)) }] },
            ]
            value2.truncatedByByteBudget = true
            return true
          }
        }
        return false
      })
      if (byteLength(trimmed) > RESPONSE_BUDGET_BYTES) {
        return {
          kind: 'large-summary' as const,
          relPath: input.relPath,
          ...(item?.localSize !== undefined ? { localSize: item.localSize } : {}),
          ...(item?.remoteSize !== undefined ? { remoteSize: item.remoteSize } : {}),
          ...(item?.localSha256 ? { localSha256: item.localSha256 } : {}),
          ...(item?.remoteSha256 ? { remoteSha256: item.remoteSha256 } : {}),
          note: '单个差异块超过应答预算，已降级为摘要',
        }
      }
      return trimmed
    },

    getMascotSvg(input) {
      const resourcesPath = options.resourcesPath ?? defaultResourcesPath()
      const svg = resolveMascotSvg(input.mascotId, input.color ?? null, resourcesPath)
      if (!svg) return { available: false }
      return { available: true, mimeType: 'image/svg+xml' as const, svg }
    },

    async getLocalHttpMcpHeaders(input) {
      // Same rule as avatars: reading the header list must never start a clone or a fetch.
      const pair = await findPair(input.identityKey, { clone: false })
      if (!pair.local) throw plannerError('invalid_params', '该 Bot 还没有本机目录，无法管理请求头')
      return {
        identityKey: pair.identityKey,
        botName: pair.local.name,
        servers: pair.local.localHttpServers,
      }
    },

    async saveLocalHttpMcpHeaders(input) {
      const pair = await findPair(input.identityKey, { clone: false })
      if (!pair.local) throw plannerError('invalid_params', '该 Bot 还没有本机目录，无法管理请求头')
      const mcpFile = join(pair.local.botDir, '.orca', 'bot-tools.json')
      const currentMcp = readJsonFile(mcpFile)
      const servers: unknown[] =
        isObject(currentMcp) && Array.isArray(currentMcp.servers) ? [...currentMcp.servers] : []
      const index = servers.findIndex(
        (server) =>
          isObject(server) &&
          !server.plugin &&
          server.name === input.serverName &&
          typeof server.url === 'string',
      )
      if (index < 0) {
        throw plannerError('invalid_params', `本机没有名为「${input.serverName}」的 HTTP MCP Server`)
      }
      const validation = validateSyncHeaders(input.headers)
      if (!validation.ok) throw plannerError('invalid_params', validation.message)
      const normalized = validation.headers
      const entry = servers[index] as Record<string, unknown>
      const existingManaged = ownValue(
        readSyncHeadersForFolder(syncHeadersFile, pair.local.folder),
        input.serverName,
      )
      const hadManaged =
        existingManaged !== undefined || Object.keys(copyHeaders(entry.headers)).length > 0

      // The local file is only a hand-over: Orca imports `headers` into its credential store on the
      // next read. Emptying them while this machine never managed them must not touch a native sign-in.
      const nextEntry: Record<string, unknown> = { ...entry }
      delete nextEntry.headers
      if (Object.keys(normalized).length > 0) {
        nextEntry.headers = normalized
        delete nextEntry.credential
      } else if (hadManaged) {
        delete nextEntry.credential
      }
      const nextServers = [...servers]
      nextServers[index] = nextEntry
      writeHotLayer(pair.local.botDir, {
        '.orca/bot-tools.json': `${JSON.stringify({ servers: nextServers }, null, 2)}\n`,
      })
      // Only a file that really changed may change the store.
      writeSyncHeadersForServer(syncHeadersFile, pair.local.folder, input.serverName, normalized)
      invalidate()
      // Reading the Bot list must never start a clone: this is a purely local save.
      return { ok: true as const, headers: normalized, bots: await buildList(await probeMagpie(), false) }
    },

    async getDuplicateOverview(input) {
      const identityKey = typeof input?.identityKey === 'string' ? input.identityKey : ''
      if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识，无法读取重名冲突')
      const pair = await findPair(identityKey, { clone: false, cloneIfMissing: true, allowDuplicate: true })
      if (!pair.duplicate) {
        throw plannerError('invalid_params', `「${duplicateNameOf(pair)}」没有重名冲突，无需处理`)
      }
      const git = await getEngine(config())
      const copies = await duplicateCopyViews(pair, git)
      return {
        identityKey: pair.identityKey,
        name: duplicateNameOf(pair),
        localCount: pair.locals.length,
        remoteCount: pair.remotes.length,
        copies: copies.map((copy) => copy.summary),
      }
    },

    async compareDuplicateCopies(input) {
      const identityKey = typeof input?.identityKey === 'string' ? input.identityKey : ''
      const leftCopyId = typeof input?.leftCopyId === 'string' ? input.leftCopyId : ''
      const rightCopyId = typeof input?.rightCopyId === 'string' ? input.rightCopyId : ''
      if (!identityKey || !leftCopyId || !rightCopyId) {
        throw plannerError('invalid_params', '缺少 Bot 标识或对比副本')
      }
      const pair = await findPair(identityKey, { clone: false, cloneIfMissing: true, allowDuplicate: true })
      if (!pair.duplicate) {
        throw plannerError('invalid_params', `「${duplicateNameOf(pair)}」没有重名冲突，无需对比`)
      }
      const git = await getEngine(config())
      const copies = await duplicateCopyViews(pair, git)
      const left = copies.find((copy) => copy.summary.copyId === leftCopyId)
      const right = copies.find((copy) => copy.summary.copyId === rightCopyId)
      if (!left || !right) {
        throw plannerError('invalid_params', '所选副本不属于当前重名冲突')
      }
      if (leftCopyId === rightCopyId) {
        return {
          leftCopyId,
          rightCopyId,
          sameCopy: true,
          soulHunks: [],
          soulTotalHunks: 0,
          fileDiffs: [],
          avatarDiff: { changed: false, left: left.avatar, right: right.avatar },
        }
      }
      const soul = diffSoul(left.soul, right.soul)
      const leftFiles = new Map(left.files.map((file) => [file.relPath, file]))
      const rightFiles = new Map(right.files.map((file) => [file.relPath, file]))
      const names = [...new Set([...leftFiles.keys(), ...rightFiles.keys()])].sort()
      const fileDiffs: DuplicateFileDiff[] = []
      for (const relPath of names) {
        if (fileDiffs.length >= MAX_DUPLICATE_FILE_DIFFS) break
        const leftFile = leftFiles.get(relPath)
        const rightFile = rightFiles.get(relPath)
        if (leftFile && rightFile) {
          if (leftFile.sha256 === rightFile.sha256) continue
          // Same rule as the sync diff: a text file that only differs in line endings reads the same.
          if (
            !leftFile.isBinary &&
            !rightFile.isBinary &&
            leftFile.normalizedTextSha256 !== undefined &&
            leftFile.normalizedTextSha256 === rightFile.normalizedTextSha256
          ) {
            continue
          }
          fileDiffs.push({
            relPath,
            status: 'modified',
            leftSize: leftFile.size,
            rightSize: rightFile.size,
            isBinary: leftFile.isBinary || rightFile.isBinary,
          })
          continue
        }
        if (leftFile) {
          fileDiffs.push({
            relPath,
            status: 'only-left',
            leftSize: leftFile.size,
            isBinary: leftFile.isBinary,
          })
          continue
        }
        if (rightFile) {
          fileDiffs.push({
            relPath,
            status: 'only-right',
            rightSize: rightFile.size,
            isBinary: rightFile.isBinary,
          })
        }
      }
      const compare: DuplicateCompare = {
        leftCopyId,
        rightCopyId,
        sameCopy: false,
        soulHunks: soul.hunks.slice(0, MAX_DUPLICATE_COMPARE_HUNKS).map(toPublicHunk),
        soulTotalHunks: soul.hunks.length,
        fileDiffs,
        avatarDiff: { changed: avatarDiffers(left.avatar, right.avatar), left: left.avatar, right: right.avatar },
      }
      // The comparison crosses the same IPC boundary as every other payload and must honour the same cap.
      return trimToBudget(compare, (value) => {
        if (value.fileDiffs.length > 1) {
          value.fileDiffs = value.fileDiffs.slice(0, Math.floor(value.fileDiffs.length / 2))
          return true
        }
        if (value.soulHunks.length > 1) {
          value.soulHunks = value.soulHunks.slice(0, Math.floor(value.soulHunks.length / 2))
          return true
        }
        if (value.soulHunks.length === 1 && value.soulHunks[0].lines.length > 1) {
          const hunk = value.soulHunks[0]
          value.soulHunks = [{ ...hunk, lines: hunk.lines.slice(0, Math.max(1, Math.floor(hunk.lines.length / 2))) }]
          return true
        }
        if (value.soulHunks.length === 1) {
          const hunk = value.soulHunks[0]
          const line = hunk.lines[0]
          if (line && line.text.length > 64) {
            value.soulHunks = [
              { ...hunk, lines: [{ ...line, text: line.text.slice(0, Math.max(64, Math.floor(line.text.length / 2))) }] },
            ]
            return true
          }
        }
        return false
      })
    },

    async resolveRemoteDuplicates(input) {
      const jobId = nextJobId()
      const value = config()
      return runJob(jobId, async () => {
        const identityKey = typeof input?.identityKey === 'string' ? input.identityKey : ''
        if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识，无法清理重名冲突')
        const pair = await findPair(identityKey, { allowDuplicate: true })
        if (!pair.duplicate) {
          throw plannerError('invalid_params', `「${duplicateNameOf(pair)}」没有重名冲突，无需清理`)
        }
        const keepCopyId = typeof input.keepCopyId === 'string' ? input.keepCopyId : ''
        const keepLocal = pair.locals.find((local) => localDuplicateCopyId(local.folder) === keepCopyId)
        const keepRemote = pair.remotes.find((remote) => remoteDuplicateCopyId(remote.dir) === keepCopyId)
        if (!keepLocal && !keepRemote) {
          throw plannerError('invalid_params', '保留的副本不属于当前重名冲突')
        }
        const rawDirs = Array.isArray(input.removeRemoteDirs) ? input.removeRemoteDirs : null
        if (!rawDirs || rawDirs.length === 0) {
          throw plannerError('invalid_params', '没有指定要清理的云端副本')
        }
        if (rawDirs.some((dir) => typeof dir !== 'string' || dir.length === 0)) {
          throw plannerError('invalid_params', '待清理的云端目录不合法')
        }
        const requested = [...new Set(rawDirs as string[])]
        // The only legal set is exactly every remote copy except a kept remote one; keeping a local
        // copy means every remote copy goes. A subset would leave the name duplicated remotely.
        const expectedDirs = keepRemote
          ? pair.remotes.filter((remote) => remote.dir !== keepRemote.dir).map((remote) => remote.dir)
          : pair.remotes.map((remote) => remote.dir)
        if (keepRemote && requested.includes(keepRemote.dir)) {
          throw plannerError('invalid_params', '不能删除要保留的云端副本')
        }
        if (
          expectedDirs.length === 0 ||
          requested.length !== expectedDirs.length ||
          expectedDirs.some((dir) => !requested.includes(dir))
        ) {
          throw plannerError(
            'invalid_params',
            expectedDirs.length === 0
              ? '当前没有多余云端副本可清理'
              : '待清理目录必须正好是当前冲突中除保留副本外的全部云端副本',
          )
        }
        const git = await getEngine(value)
        if (!git) throw plannerError('invalid_params', 'GitHub 仓库尚未配置')
        const orderedDirs = expectedDirs.filter((dir) => requested.includes(dir))
        const name = duplicateNameOf(pair)
        await git.ensureClone(progressReporter(jobId))
        await git.removePathsAndPush(
          orderedDirs,
          `bot-sync: 清理「${name}」的 ${orderedDirs.length} 个重复云端副本`,
          progressReporter(jobId),
        )
        invalidate()
        const state = await getState(false)
        const nextPair = state.pairs.find((entry) => entry.identityKey === identityKey) ?? null
        const remainingLocalDuplicates =
          nextPair && nextPair.locals.length > 1 ? nextPair.locals.length : 0
        // Only a clean one-local/one-remote pair can jump straight into the sync diff; every other
        // outcome (no remote left, one remote left, or local copies still duplicated) stays in the list.
        const nextView: 'diff' | 'list' =
          nextPair &&
          !nextPair.duplicate &&
          nextPair.locals.length === 1 &&
          nextPair.remotes.length === 1
            ? 'diff'
            : 'list'
        return {
          removedDirs: orderedDirs,
          nextView,
          remainingLocalDuplicates,
          bots: await buildList(await probeMagpie(), false),
        }
      })
    },

    async getAvatarChunk(input) {
      // The list asks for avatars before any diff is open; never let that trigger a clone or a fetch.
      const pair = await findPair(input.identityKey, { clone: false, allowDuplicate: true })
      const side = input.side === 'remote' ? pair.remote : pair.local
      if (!side) return { available: false, chunkIndex: input.chunkIndex }
      const file =
        input.side === 'remote'
          ? pair.remote && engine
            ? resolveContainedPath(engine.cacheDir, `${pair.remote.dir}/avatar.png`)
            : null
          : pair.local
            ? resolveContainedPath(pair.local.botDir, 'avatar.png')
            : null
      if (!file || !existsSync(file)) return { available: false, chunkIndex: input.chunkIndex }
      const bytes = readFileSync(file)
      const totalChunks = Math.max(1, Math.ceil(bytes.length / AVATAR_CHUNK_BYTES))
      if (input.chunkIndex < 0 || input.chunkIndex >= totalChunks) {
        throw plannerError('invalid_params', `chunk ${input.chunkIndex} is out of range`)
      }
      const start = input.chunkIndex * AVATAR_CHUNK_BYTES
      const slice = bytes.subarray(start, start + AVATAR_CHUNK_BYTES)
      return {
        available: true,
        mimeType: 'image/png' as const,
        totalBytes: bytes.length,
        totalChunks,
        chunkIndex: input.chunkIndex,
        base64Chunk: slice.toString('base64'),
        sha256: sha256Hex(bytes),
      }
    },

    async applySelection(input) {
      const jobId = nextJobId()
      const value = config()
      return runJob(jobId, async () => {
        const pair = await findPair(input.identityKey)
        const git = await getEngine(value)
        const warnings: string[] = []
        let hotAppliedCount = 0
        const report = progressReporter(jobId)
        const scopeDiff = scopeDiffOf(pair.identityKey, pair.remote)
        const scopeChoice = input.scopeChoices ?? 'skip'
        const localScope = copyScope(scopeDiff.local)
        const remoteScope = copyScope(scopeDiff.remote)
        const remoteScopeTarget = scopeChoice === 'local-to-remote' ? copyScope(localScope) : copyScope(remoteScope)
        const scopeRemoteChanged =
          scopeChoice === 'local-to-remote' && !scopesEqual(localScope, remoteScope)

        for (const relPath of Object.keys(input.fileChoices ?? {})) {
          if (!isSafeRelPath(relPath)) {
            throw plannerError('invalid_params', `${relPath} is not a portable relative path`)
          }
        }

        const fileItems = new Map(fileDiffItems(pair).map((item) => [item.relPath, item]))

        let localSoul = pair.local?.soul ?? ''
        let remoteSoul = pair.remote?.soul ?? ''
        if (pair.local && pair.remote) {
          const diff = diffSoul(pair.local.soul, pair.remote.soul)
          localSoul = reconstructTarget(diff.local, diff.remote, diff.hunks, input.soulChoices, 'local')
          remoteSoul = reconstructTarget(diff.local, diff.remote, diff.hunks, input.soulChoices, 'remote')
        }

        const magpie = await probeMagpie()
        if (input.manualMagpiePort) {
          const port = Math.trunc(input.manualMagpiePort)
          if (port < 1 || port > 65535) throw plannerError('invalid_params', 'magpie 端口必须在 1–65535 之间')
          magpie.found = true
          magpie.baseUrl = `http://127.0.0.1:${port}`
        }

        const localMeta: BotSyncMeta = { ...(pair.local?.meta ?? EMPTY_META) }
        const remoteMeta: BotSyncMeta = { ...(pair.remote?.meta ?? EMPTY_META) }
        if (pair.local && pair.remote) {
          // A push carries the effective model and options, so a machine whose Agent defaults differ
          // still receives the model this Bot really runs on.
          const localEffective = effectiveMetaOf(pair.local)
          for (const entry of META_FIELDS) {
            const direction = input.metaChoices?.[entry.field] ?? 'skip'
            if (direction === 'remote-to-local') setMetaField(localMeta, entry.field, entry.read(pair.remote.meta))
            else if (direction === 'local-to-remote') setMetaField(remoteMeta, entry.field, entry.read(localEffective))
          }
        }
        const localMetaChanged = !!pair.local && JSON.stringify(localMeta) !== JSON.stringify(pair.local.meta)
        const remoteMetaChanged = !!pair.remote && JSON.stringify(remoteMeta) !== JSON.stringify(pair.remote.meta)

        const localAvatar: AvatarDescriptor = { ...(pair.local?.avatar ?? EMPTY_AVATAR) }
        let localAvatarSource: string | null = null
        if (pair.local && pair.remote && input.avatarChoice === 'remote-to-local') {
          const remoteAvatarFile = git ? resolveContainedPath(git.cacheDir, `${pair.remote.dir}/avatar.png`) : null
          const hasRemoteFile =
            pair.remote.avatar.kind === 'upload' && remoteAvatarFile && existsSync(remoteAvatarFile)
          localAvatar.kind = pair.remote.avatar.kind
          localAvatar.value = pair.remote.avatar.value
          localAvatar.color = pair.remote.avatar.color
          localAvatar.outfit = pair.remote.avatar.outfit
          localAvatar.revision = pair.remote.avatar.revision
          if (hasRemoteFile && remoteAvatarFile) {
            localAvatarSource = remoteAvatarFile
            localAvatar.sha256 = pair.remote.avatar.sha256
            localAvatar.byteLength = pair.remote.avatar.byteLength
          } else if (pair.remote.avatar.kind === 'upload') {
            localAvatar.kind = 'none'
            localAvatar.value = null
            delete localAvatar.sha256
            delete localAvatar.byteLength
          }
        }
        const localAvatarChanged = !!pair.local && avatarChanged(pair) && input.avatarChoice === 'remote-to-local'

        const remoteAvatar: AvatarDescriptor = { ...(pair.remote?.avatar ?? EMPTY_AVATAR) }
        let remoteAvatarSource: string | null = null
        let remoteAvatarSha: string | null = pair.remote?.avatar.sha256 ?? null
        let keepRemoteAvatarFile = pair.remote?.avatar.kind === 'upload'
        if (pair.local && pair.remote && input.avatarChoice === 'local-to-remote') {
          const localAvatarFile = resolveContainedPath(pair.local.botDir, 'avatar.png')
          const hasLocalFile =
            pair.local.avatar.kind === 'upload' && localAvatarFile && existsSync(localAvatarFile)
          remoteAvatar.kind = pair.local.avatar.kind
          remoteAvatar.value = pair.local.avatar.value
          remoteAvatar.color = pair.local.avatar.color
          remoteAvatar.outfit = pair.local.avatar.outfit
          remoteAvatar.revision = pair.local.avatar.revision
          if (hasLocalFile && localAvatarFile) {
            remoteAvatarSource = localAvatarFile
            const digest = await hashFile(localAvatarFile)
            remoteAvatarSha = digest.sha256
            remoteAvatar.byteLength = digest.size
            keepRemoteAvatarFile = true
          } else {
            remoteAvatarSha = null
            keepRemoteAvatarFile = false
            if (pair.local.avatar.kind === 'upload') {
              remoteAvatar.kind = 'none'
              remoteAvatar.value = null
            }
          }
        }
        const remoteAvatarChanged =
          !!pair.remote && input.avatarChoice === 'local-to-remote' && avatarChanged(pair)

        // Hot layer: files that Orca reads straight from the Bot folder.
        const hotFiles: Record<string, string | Uint8Array> = {}
        const hotCopies: { relPath: string; sourcePath: string }[] = []
        const hotRemovals: string[] = []
        // Store writes wait for the file writes to succeed: a failed hot layer must not leave the
        // store claiming headers the Bot folder does not have.
        const localHeaderOps: HeaderStoreOp[] = []
        const localHeaderRemovals: string[] = []
        if (pair.local) {
          if (localSoul !== pair.local.soul) {
            hotFiles['SOUL.md'] = localSoul
            hotAppliedCount += 1
          }
          if (pair.remote && localAvatarChanged) {
            if (localAvatarSource) hotCopies.push({ relPath: 'avatar.png', sourcePath: localAvatarSource })
            else hotRemovals.push('avatar.png')
            hotAppliedCount += 1
          }
          if (pair.remote && git) {
            for (const [relPath, direction] of Object.entries(input.fileChoices ?? {})) {
              if (direction !== 'remote-to-local') continue
              const remoteFile = resolveContainedPath(git.cacheDir, `${pair.remote.dir}/files/${relPath}`)
              if (remoteFile && existsSync(remoteFile)) {
                hotCopies.push({ relPath, sourcePath: remoteFile })
              } else {
                hotRemovals.push(relPath)
              }
              hotAppliedCount += 1
            }
            const mcpChoices = Object.entries(input.mcpChoices ?? {}).filter(
              ([, direction]) => direction === 'remote-to-local',
            )
            if (mcpChoices.length > 0) {
              const mcpFile = join(pair.local.botDir, '.orca', 'bot-tools.json')
              const currentMcp = readJsonFile(mcpFile)
              const existingServers =
                isObject(currentMcp) && Array.isArray(currentMcp.servers) ? [...currentMcp.servers] : []
              const restoredServers: SyncMcpConfig['servers'] = []
              const removals: string[] = []
              for (const [serverName] of mcpChoices) {
                const remoteServer = pair.remote.mcp.servers.find((entry) => entry.name === serverName)
                if (remoteServer) restoredServers.push(remoteServer)
                else removals.push(serverName)
              }
              let nextServers = existingServers.filter(
                (server) =>
                  !isObject(server) || Boolean(server.plugin) || !removals.includes(String(server.name)),
              )
              const managedHeaderServers = new Set(
                Object.keys(readSyncHeadersForFolder(syncHeadersFile, pair.local.folder)),
              )
              let restoredServersApplied: SyncMcpConfig['servers'] = []
              if (restoredServers.length > 0) {
                assertRemoteHeaders(restoredServers)
                const restored = fromSyncMcpConfig(
                  { schemaVersion: 1, servers: restoredServers },
                  { magpieBaseUrl: magpie.baseUrl, existing: currentMcp, managedHeaderServers },
                )
                warnings.push(...restored.warnings.map((warning) => `${warning.serverName}: ${warning.detail}`))
                const restoredNames = new Set(restored.config.servers.map((server) => server.name))
                nextServers = nextServers.filter(
                  (server) =>
                    !isObject(server) || Boolean(server.plugin) || !restoredNames.has(String(server.name)),
                )
                nextServers.push(...restored.config.servers)
                restoredServersApplied = restored.config.servers
              }
              nextServers.sort((a, b) => (String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0))
              if (JSON.stringify(nextServers) !== JSON.stringify(existingServers)) {
                hotFiles['.orca/bot-tools.json'] = `${JSON.stringify({ servers: nextServers }, null, 2)}\n`
                hotAppliedCount += 1
              }
              // Only servers that really reached the local file may change the store: one skipped for a
              // missing magpie port keeps whatever state this machine already had.
              for (const server of restoredServersApplied) {
                const remoteServer = restoredServers.find((entry) => entry.name === server.name)
                const headers = copyHeaders(remoteServer?.headers)
                localHeaderOps.push({ serverName: server.name, headers })
              }
              localHeaderRemovals.push(...removals)
            }
          }
          try {
            if (Object.keys(hotFiles).length > 0) writeHotLayer(pair.local.botDir, hotFiles)
            // The file write above is the one that can fail, so the store follows it.
            applyHeaderOps(pair.local.folder, localHeaderOps, localHeaderRemovals)
            for (const copy of hotCopies) copyIntoBotDir(pair.local.botDir, copy.relPath, copy.sourcePath)
            for (const relPath of hotRemovals) {
              const target = resolveContainedPath(pair.local.botDir, relPath)
              if (target) rmSync(target, { force: true })
            }
          } finally {
            const touchedRelPaths = new Set([
              ...Object.keys(hotFiles),
              ...hotCopies.map((copy) => copy.relPath),
              ...hotRemovals,
            ])
            for (const relPath of touchedRelPaths) {
              const target = resolveContainedPath(pair.local.botDir, relPath)
              if (target) invalidateHashCacheForPrefix(target)
            }
          }
        }

        // Cold layer: registry and metadata changes need the helper.
        let queuedColdOpsCount = 0
        if (pair.local && (localMetaChanged || localAvatarChanged)) {
          const metaPatch = localMetaChanged ? metaPatchOf(pair.local.meta, localMeta) : undefined
          const avatarPatch = localAvatarChanged
            ? { value: localAvatar.value, color: localAvatar.color, outfit: localAvatar.outfit }
            : undefined
          const ops = queue()
          const op: PendingOp = {
            id: globalThis.crypto.randomUUID(),
            kind: 'update-bot',
            identityKey: pair.identityKey,
            botName: pair.local.name,
            botId: pair.local.botId,
            targetFolder: pair.local.folder,
            summary: `更新「${pair.local.name}」的元数据与头像`,
            createdAt: now(),
            ...(metaPatch ? { metaPatch } : {}),
            ...(avatarPatch ? { avatarPatch } : {}),
          }
          saveQueue(queuePath, enqueueOp(ops, op))
          queuedColdOpsCount += 1
        }

        // Remote layer: only explicit local-to-remote choices may touch the repository.
        let remotePushedSha: string | null = null
        if (git && pair.local && pair.remote) {
          const remoteFileOps: { relPath: string; sourcePath: string | null }[] = []
          for (const [relPath, direction] of Object.entries(input.fileChoices ?? {})) {
            if (direction !== 'local-to-remote') continue
            const item = fileItems.get(relPath)
            if (!item) continue
            const localFile = resolveContainedPath(pair.local.botDir, relPath)
            if (localFile && existsSync(localFile) && (item.change === 'modified' || item.change === 'added-local')) {
              remoteFileOps.push({ relPath, sourcePath: localFile })
            } else if (!localFile || !existsSync(localFile)) {
              remoteFileOps.push({ relPath, sourcePath: null })
            }
          }

          const nextRemoteMcp: SyncMcpConfig = { schemaVersion: 1, servers: [...pair.remote.mcp.servers] }
          let remoteMcpChanged = false
          const pushedLocalServers: SyncMcpConfig['servers'] = []
          const droppedRemoteServers: string[] = []
          for (const [serverName, direction] of Object.entries(input.mcpChoices ?? {})) {
            if (direction !== 'local-to-remote') continue
            const localServer = pair.local.mcp.servers.find((entry) => entry.name === serverName)
            const index = nextRemoteMcp.servers.findIndex((entry) => entry.name === serverName)
            if (localServer) {
              pushedLocalServers.push(localServer)
              if (index >= 0) {
                if (JSON.stringify(nextRemoteMcp.servers[index]) !== JSON.stringify(localServer)) {
                  nextRemoteMcp.servers[index] = localServer
                  remoteMcpChanged = true
                }
              } else {
                nextRemoteMcp.servers.push(localServer)
                remoteMcpChanged = true
              }
            } else if (index >= 0) {
              nextRemoteMcp.servers.splice(index, 1)
              remoteMcpChanged = true
              droppedRemoteServers.push(serverName)
            }
          }
          // The store records the headers this push publishes only after the repository really holds
          // them, so a refused push cannot leave a local claim the remote does not share.
          const pushedHeaderOps = publishedHeaderOps(pushedLocalServers)

          const remoteSoulChosen = Object.values(input.soulChoices ?? {}).some(
            (direction) => direction === 'local-to-remote',
          )
          const remoteChanged =
            (remoteSoulChosen && remoteSoul !== pair.remote.soul) ||
            remoteMetaChanged ||
            remoteAvatarChanged ||
            remoteFileOps.length > 0 ||
            remoteMcpChanged ||
            scopeRemoteChanged
          if (remoteChanged) {
            const name = pair.local.name || pair.remote.name
            const nextIdentity = computeBotIdentity(name, remoteSoul)
            const slug = deriveRemoteSlug(nextIdentity.name, nextIdentity.identityKey)
            const dir = remoteBotDirOf(value, slug)
            if (dir !== pair.remote.dir) {
              assertRemoteDirFree(git, dir, null)
              await git.movePath(pair.remote.dir, dir)
            }
            writeRemoteBot(
              git,
              pair,
              dir,
              remoteSoul,
              remoteMeta,
              remoteAvatar,
              nextRemoteMcp,
              remoteAvatarSource,
              remoteAvatarSha,
              keepRemoteAvatarFile,
              remoteScopeTarget,
            )
            for (const operation of remoteFileOps) {
              if (operation.sourcePath) git.copyFileTo(`${dir}/files/${operation.relPath}`, operation.sourcePath)
              else git.removePath(`${dir}/files/${operation.relPath}`)
            }
            report({ phase: 'pushing', message: 'pushing' })
            const pushed = await git.commitAndPush(
              commitMessage(`bot-sync: update ${name}`, input.commitMessage),
              report,
            )
            remotePushedSha = pushed.sha
          }
          applyHeaderOps(pair.local.folder, pushedHeaderOps, droppedRemoteServers)
        }

        if (pair.remote) {
          if (scopeChoice === 'remote-to-local') {
            writeScopeEntry(scopeStoreFile, pair.identityKey, { local: remoteScope, baseline: remoteScope })
          } else if (scopeChoice === 'local-to-remote' && git && pair.local) {
            writeScopeEntry(scopeStoreFile, pair.identityKey, { baseline: localScope })
          }
        }

        invalidate()
        return {
          hotAppliedCount,
          remotePushedSha,
          queuedColdOpsCount,
          pendingOps: queue().ops,
          warnings,
        }
      })
    },

    async setBotEnabled(input) {
      const pair = await findPair(input.identityKey)
      const warnings: string[] = []
      const ops = queue()
      if (input.enabled) {
        if (pair.local) {
          return { ok: true as const, pendingOps: ops.ops, bots: await buildList(await probeMagpie()), warnings }
        }
        if (!pair.remote) throw plannerError('invalid_params', 'this Bot is not on either side')
        const snapshot = existsSync(options.dbPath) ? readLocalSnapshot(options.dbPath) : null
        const taken = (snapshot?.bots ?? []).map((bot) => bot.folder)
        const existingDirs = existsSync(options.botsRoot) ? readdirSync(options.botsRoot) : []
        const folder = allocateUniqueFolder(deriveRemoteSlug(pair.remote.name, pair.remote.identityKey), {
          taken,
          existingDirs,
        })
        const botDir = join(options.botsRoot, folder)
        const git = await getEngine(config())
        const hotFiles: Record<string, string | Uint8Array> = { 'SOUL.md': pair.remote.soul }
        const copies: { relPath: string; sourcePath: string }[] = []
        for (const file of pair.remote.files) {
          if (!isSafeRelPath(file.relPath)) continue
          const source = git
            ? resolveContainedPath(git.cacheDir, `${pair.remote.dir}/files/${file.relPath}`)
            : null
          if (source && existsSync(source)) copies.push({ relPath: file.relPath, sourcePath: source })
        }
        if (pair.remote.avatar.kind === 'upload' && git) {
          const avatarSource = resolveContainedPath(git.cacheDir, `${pair.remote.dir}/avatar.png`)
          if (avatarSource && existsSync(avatarSource)) {
            copies.push({ relPath: 'avatar.png', sourcePath: avatarSource })
          }
        }
        const restoredServers: SyncMcpConfig['servers'] = []
        if (pair.remote.mcp.servers.length > 0) {
          const magpie = await probeMagpie()
          assertRemoteHeaders(pair.remote.mcp.servers)
          const restored = fromSyncMcpConfig(
            { schemaVersion: 1, servers: pair.remote.mcp.servers },
            { magpieBaseUrl: magpie.baseUrl },
          )
          if (restored.config.servers.length > 0) {
            hotFiles['.orca/bot-tools.json'] = `${JSON.stringify({ servers: restored.config.servers }, null, 2)}\n`
          }
          warnings.push(...restored.warnings.map((warning) => `${warning.serverName}: ${warning.detail}`))
          restoredServers.push(...restored.config.servers)
        }
        try {
          writeHotLayer(botDir, hotFiles)
          // The new folder starts with exactly the headers this restore wrote — a same-named folder from
          // an earlier life must not leave stale headers behind — and only after the file exists.
          const createdHeaders = emptyKeyedObject<Record<string, string>>()
          for (const server of restoredServers) {
            const headers = copyHeaders(
              pair.remote.mcp.servers.find((entry) => entry.name === server.name)?.headers,
            )
            if (Object.keys(headers).length > 0) setOwnKey(createdHeaders, server.name, headers)
          }
          replaceSyncHeadersForFolder(syncHeadersFile, folder, createdHeaders)
          writeScopeEntry(scopeStoreFile, pair.identityKey, {
            local: pair.remote.scope,
            baseline: pair.remote.scope,
          })
          for (const copy of copies) copyIntoBotDir(botDir, copy.relPath, copy.sourcePath)
        } finally {
          invalidateHashCacheForPrefix(botDir)
        }
        stagePendingCreate(botDir, pair.remote.name)
        const op: PendingOp = {
          id: globalThis.crypto.randomUUID(),
          kind: 'create-bot',
          identityKey: pair.identityKey,
          botName: pair.remote.name,
          targetFolder: folder,
          summary: `在本机创建 Bot「${pair.remote.name}」`,
          createdAt: now(),
          fullCreateSpec: { meta: pair.remote.meta, avatar: pair.remote.avatar },
        }
        saveQueue(queuePath, enqueueOp(ops, op))
        invalidate()
        return {
          ok: true as const,
          pendingOps: queue().ops,
          bots: await buildList(await probeMagpie()),
          warnings,
        }
      }
      if (!pair.local) {
        return { ok: true as const, pendingOps: ops.ops, bots: await buildList(await probeMagpie()), warnings }
      }
      if (!input.confirmDelete) {
        throw plannerError('invalid_params', '取消勾选会删除本机目录与注册项，需要二次确认')
      }
      const op: PendingOp = {
        id: globalThis.crypto.randomUUID(),
        kind: 'delete-bot',
        identityKey: pair.identityKey,
        botName: pair.local.name,
        botId: pair.local.botId,
        targetFolder: pair.local.folder,
        summary: `从本机删除 Bot「${pair.local.name}」`,
        createdAt: now(),
      }
      const snapshot = existsSync(options.dbPath) ? readLocalSnapshot(options.dbPath) : null
      const record = snapshot?.bots.find((bot) => bot.id === pair.local?.botId)
      if (record && typeof record.folderWorkspaceId === 'string') op.folderWorkspaceId = record.folderWorkspaceId
      saveQueue(queuePath, enqueueOp(ops, op, { stagedDirOf }))
      deleteScopeEntry(scopeStoreFile, pair.identityKey)
      deleteCleanupAcksForIdentity(cleanupAckFile, pair.identityKey)
      invalidate()
      return {
        ok: true as const,
        pendingOps: queue().ops,
        bots: await buildList(await probeMagpie()),
        warnings,
      }
    },

    async publishLocalBot(input) {
      const jobId = nextJobId()
      const value = config()
      return runJob(jobId, async () => {
        const pair = await findPair(input.identityKey)
        if (!pair.local) throw plannerError('invalid_params', 'this Bot only exists on the remote side')
        const git = await getEngine(value)
        if (!git) throw plannerError('invalid_params', 'GitHub 仓库尚未配置')
        await git.ensureClone(progressReporter(jobId))
        const slug = deriveRemoteSlug(pair.local.name, pair.local.identityKey)
        const dir = remoteBotDirOf(value, slug)
        assertRemoteDirFree(git, dir, pair.remote?.dir ?? null)
        const localAvatarFile = resolveContainedPath(pair.local.botDir, 'avatar.png')
        const avatarSource =
          pair.local.avatar.kind === 'upload' && localAvatarFile && existsSync(localAvatarFile)
            ? localAvatarFile
            : null
        const avatarSha = avatarSource ? (await hashFile(avatarSource)).sha256 : null
        const localScope = readScopeEntry(scopeStoreFile, pair.local.identityKey).local
        writeRemoteBot(
          git,
          pair,
          dir,
          pair.local.soul,
          effectiveMetaOf(pair.local),
          pair.local.avatar,
          pair.local.mcp,
          avatarSource,
          avatarSha,
          false,
          localScope,
        )
        for (const file of pair.local.files) {
          if (!isSafeRelPath(file.relPath)) continue
          const source = resolveContainedPath(pair.local.botDir, file.relPath)
          if (source && existsSync(source)) git.copyFileTo(`${dir}/files/${file.relPath}`, source)
        }
        const pushed = await git.commitAndPush(
          commitMessage(`bot-sync: publish ${pair.local.name}`, input.commitMessage),
          progressReporter(jobId),
        )
        // Only a push that really landed may claim these headers locally.
        applyHeaderOps(pair.local.folder, publishedHeaderOps(pair.local.mcp.servers), [])
        writeScopeEntry(scopeStoreFile, pair.identityKey, { local: localScope, baseline: localScope })
        invalidate()
        return {
          remoteSlug: slug,
          pushedSha: pushed.sha ?? '',
          bots: await buildList(await probeMagpie()),
          warnings: [] as string[],
        }
      })
    },

    async deleteRemoteBot(input) {
      const jobId = nextJobId()
      const value = config()
      return runJob(jobId, async () => {
        if (!input.confirmDeleteRemote) throw plannerError('invalid_params', '需要二次确认才能删除远端 Bot')
        const pair = await findPair(input.identityKey)
        if (!pair.remote) throw plannerError('invalid_params', 'this Bot does not exist on the remote side')
        const git = await getEngine(value)
        if (!git) throw plannerError('invalid_params', 'GitHub 仓库尚未配置')
        await git.ensureClone(progressReporter(jobId))
        git.removePath(pair.remote.dir)
        const pushed = await git.commitAndPush(
          `bot-sync: remove ${pair.remote.name} from the repository`,
          progressReporter(jobId),
        )
        deleteScopeEntry(scopeStoreFile, pair.identityKey)
        deleteCleanupAcksForIdentity(cleanupAckFile, pair.identityKey)
        invalidate()
        return { pushedSha: pushed.sha ?? '', bots: await buildList(await probeMagpie()) }
      })
    },

    async setScope(input) {
      const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
      if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识')
      await findPair(identityKey, { clone: false })
      const current = readScopeEntry(scopeStoreFile, identityKey).local
      const next = normalizeScopePatch(input, current)
      if (!scopesEqual(current, next)) writeLocalScope(scopeStoreFile, identityKey, next)
      invalidate()
      return {
        ok: true as const,
        scope: next,
        summary: scopeSummary(next),
        bots: await buildList(await probeMagpie(), false),
      }
    },

    async getUnsyncedPage(input) {
      const pair = await findPair(input.identityKey, { clone: false })
      const offset = Math.max(0, Math.trunc(Number.isFinite(input.offset) ? input.offset : 0))
      const limit = Math.min(
        MAX_UNSYNCED_PAGE_LIMIT,
        Math.max(1, Math.trunc(Number.isFinite(input.limit) ? input.limit : MAX_UNSYNCED_PAGE_LIMIT)),
      )
      if (!pair.local) return { total: 0, offset, limit, items: [] }
      let filterPath: string | null = null
      if (input.path !== undefined) {
        if (typeof input.path !== 'string' || !validatePortableRelPath(input.path).ok) {
          throw plannerError('invalid_params', '未同步目录路径不合法')
        }
        filterPath = input.path
      }
      const scope = readScopeEntry(scopeStoreFile, pair.identityKey).local
      const allFiles = listUnsyncedFiles(pair.local.botDir, scope)
      const files = filterPath
        ? allFiles.filter(
            (file) => file.relPath === filterPath || file.relPath.startsWith(`${filterPath}/`),
          )
        : allFiles
      const items = files.slice(offset, offset + limit)
      return trimToBudget(
        { total: files.length, offset, limit, items },
        (value) => {
          if (value.items.length <= 1) return false
          value.items = value.items.slice(0, Math.floor(value.items.length / 2))
          return true
        },
      )
    },

    async cleanResidue(input) {
      const jobId = nextJobId()
      const value = config()
      return runJob(jobId, async () => {
        if (input?.confirm !== true) {
          throw plannerError('invalid_params', '清理云端旧副本需要二次确认')
        }
        const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
        if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识')
        if (!Array.isArray(input.paths) || input.paths.length === 0) {
          throw plannerError('invalid_params', '没有指定要清理的云端旧副本路径')
        }
        const pair = await findPair(identityKey)
        if (!pair.remote) throw plannerError('invalid_params', '云端不存在该 Bot，无法清理云端旧副本')
        const git = await getEngine(value)
        if (!git) throw plannerError('invalid_params', 'GitHub 仓库尚未配置')
        const scopeDiff = scopeDiffOf(identityKey, pair.remote)
        if (scopeDiff.conflict) {
          throw plannerError('invalid_params', '请先解决规则冲突再清理云端旧副本')
        }
        const localScope = copyScope(scopeDiff.local)
        const requestedPaths: string[] = []
        for (const rawPath of input.paths) {
          if (typeof rawPath !== 'string' || !validatePortableRelPath(rawPath).ok) {
            throw plannerError('invalid_params', `云端旧副本路径不合法：${String(rawPath)}`)
          }
          const segments = rawPath.split('/')
          if (segments.includes('.git')) {
            throw plannerError('invalid_params', `禁止清理 Git 元数据：${rawPath}`)
          }
          if (isPathInScope(rawPath, localScope) && !isExcludedPath(rawPath)) {
            throw plannerError('invalid_params', `${rawPath} 仍在同步范围内，无需作为云端旧副本清理`)
          }
          const target = resolveContainedPath(git.cacheDir, `${pair.remote.dir}/files/${rawPath}`)
          if (!target) {
            throw plannerError('invalid_params', `${rawPath} 超出仓库缓存或经过符号链接，无法清理`)
          }
          if (!requestedPaths.includes(rawPath)) requestedPaths.push(rawPath)
        }
        const report = progressReporter(jobId)
        let cleanupLog = pair.remote.cleanupLog
        const removed: string[] = []
        const cleanupIds: Record<string, string> = {}
        const removeRepoPaths: string[] = []
        const collected = new Set<string>()
        for (const requestedPath of requestedPaths) {
          const files = collectRemoteResidueFiles(git, pair.remote.dir, localScope, requestedPath, collected)
          if (files.length === 0) continue
          const eventFiles: CleanupEventFile[] = []
          let totalBytes = 0
          for (const file of files) {
            collected.add(file.repoPath)
            removeRepoPaths.push(file.repoPath)
            const digest = await hashFile(file.absolute)
            totalBytes += digest.size
            eventFiles.push({ relPath: file.relPath, sha256: digest.sha256, size: digest.size })
          }
          const cleanupId = globalThis.crypto.randomUUID()
          const event: CleanupEvent = boundCleanupEvent({
            cleanupId,
            cleanedAt: new Date(now()).toISOString(),
            path: requestedPath,
            fileCount: eventFiles.length,
            totalBytes,
            files: eventFiles,
          })
          cleanupLog = upsertCleanupEvent(cleanupLog, event)
          removed.push(requestedPath)
          cleanupIds[requestedPath] = cleanupId
        }
        const scopeWillChange = !scopesEqual(localScope, pair.remote.scope)
        if (removeRepoPaths.length === 0 && !scopeWillChange) {
          writeScopeEntry(scopeStoreFile, identityKey, { local: localScope, baseline: localScope })
          invalidate()
          return { removed, cleanupIds, bots: await buildList(await probeMagpie()) }
        }
        const manifestPath = `${pair.remote.dir}/manifest.json`
        const manifestRaw = git.readFile(manifestPath)
        const manifest = parseJsonText(manifestRaw ?? '')
        if (!isObject(manifest)) {
          throw plannerError('action_failed', '远端 manifest.json 无法解析，未执行清理')
        }
        const writeFiles: Record<string, string> = {
          [manifestPath]: `${JSON.stringify({ ...manifest, syncScope: localScope }, null, 2)}\n`,
        }
        if (removed.length > 0) {
          writeFiles[`${pair.remote.dir}/cleanup.json`] = serializeCleanupLog(cleanupLog)
        }
        await git.applyRemoteCleanupAndPush(
          {
            botDir: pair.remote.dir,
            removePaths: removeRepoPaths,
            writeFiles,
            message: `bot-sync: 清理「${pair.remote.name}」的云端旧副本`,
          },
          report,
        )
        writeScopeEntry(scopeStoreFile, identityKey, { local: localScope, baseline: localScope })
        for (const path of removed) {
          writeCleanupAck(cleanupAckFile, identityKey, path, cleanupIds[path])
        }
        invalidate()
        return { removed, cleanupIds, bots: await buildList(await probeMagpie()) }
      })
    },

    async includeResidue(input) {
      const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
      if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识')
      if (!Array.isArray(input.paths) || input.paths.length === 0) {
        throw plannerError('invalid_params', '没有指定要纳入同步的路径')
      }
      await findPair(identityKey, { clone: false })
      const current = readScopeEntry(scopeStoreFile, identityKey).local
      let normalizedPaths: string[]
      try {
        normalizedPaths = normalizeScope({ include: input.paths, exclude: [] }).include
      } catch (error) {
        if (error instanceof ScopeError) {
          throw plannerError('invalid_params', `同步范围规则不合法：${error.message}`)
        }
        throw error
      }
      const nextExclude = current.exclude.filter(
        (entry) => !normalizedPaths.some((path) => path === entry || path.startsWith(`${entry}/`)),
      )
      const next = normalizeScope({
        include: [...current.include, ...normalizedPaths],
        exclude: nextExclude,
      })
      if (!scopesEqual(current, next)) writeLocalScope(scopeStoreFile, identityKey, next)
      invalidate()
      return {
        ok: true as const,
        scope: next,
        summary: scopeSummary(next),
        bots: await buildList(await probeMagpie(), false),
      }
    },

    async cleanLocalOldCopy(input) {
      if (input?.confirm !== true) {
        throw plannerError('invalid_params', '清理本机旧副本需要二次确认')
      }
      const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
      if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识')
      const relPath = typeof input?.path === 'string' ? input.path : ''
      if (!validatePortableRelPath(relPath).ok) {
        throw plannerError('invalid_params', '清理路径不是合法的相对路径')
      }
      if (isExcludedPath(relPath)) {
        throw plannerError('invalid_params', '系统红线路径不可作为旧副本清理')
      }
      const pair = await findPair(identityKey, { clone: false })
      if (!pair.local) throw plannerError('invalid_params', '该 Bot 没有本机目录，无法清理本机旧副本')
      const scope = readScopeEntry(scopeStoreFile, identityKey).local
      if (isPathInScope(relPath, scope)) {
        throw plannerError('invalid_params', '该路径仍在同步范围内，不能作为本机旧副本清理')
      }
      if (mayContainScopedPath(relPath, scope)) {
        throw plannerError('invalid_params', '该路径或其下仍有同步范围内的路径，不能整体清理')
      }
      const target = resolveContainedPath(pair.local.botDir, relPath)
      if (!target) {
        throw plannerError('invalid_params', '清理路径超出 Bot 目录或经过符号链接')
      }
      let stat
      try {
        stat = lstatSync(target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          const event = pair.remote ? ownEvent(pair.remote.cleanupLog, relPath) : null
          if (event) writeCleanupAck(cleanupAckFile, identityKey, relPath, event.cleanupId)
          invalidate()
          return {
            ok: true as const,
            removed: false,
            path: relPath,
            bots: await buildList(await probeMagpie(), false),
          }
        }
        throw plannerError(
          'action_failed',
          `无法读取要清理的本机路径：${error instanceof Error ? error.message : String(error)}`,
        )
      }
      if (stat.isSymbolicLink()) {
        throw plannerError('invalid_params', '清理目标不能是符号链接')
      }
      if (!stat.isFile() && !stat.isDirectory()) {
        throw plannerError('invalid_params', '清理目标不是普通文件或目录')
      }
      if (stat.isDirectory()) {
        const inside = localFilesUnder(pair.local.botDir, relPath)
        if (inside.some((file) => isPathInScope(file.relPath, scope))) {
          throw plannerError('invalid_params', '该路径下仍有同步范围内的文件，不能整体清理')
        }
      }
      try {
        rmSync(target, { recursive: true, force: true })
      } catch (error) {
        throw plannerError(
          'action_failed',
          `清理本机旧副本失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
      invalidateHashCacheForPrefix(target)
      const event = pair.remote ? ownEvent(pair.remote.cleanupLog, relPath) : null
      if (event) writeCleanupAck(cleanupAckFile, identityKey, relPath, event.cleanupId)
      invalidate()
      return {
        ok: true as const,
        removed: true,
        path: relPath,
        bots: await buildList(await probeMagpie(), false),
      }
    },

    async keepLocalOldCopy(input) {
      const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
      if (!identityKey) throw plannerError('invalid_params', '缺少 Bot 标识')
      const relPath = typeof input?.path === 'string' ? input.path : ''
      if (!validatePortableRelPath(relPath).ok) {
        throw plannerError('invalid_params', '保留路径不是合法的相对路径')
      }
      if (isExcludedPath(relPath)) {
        throw plannerError('invalid_params', '系统红线路径不可作为旧副本保留标记')
      }
      const cleanupId = typeof input?.cleanupId === 'string' ? input.cleanupId : ''
      if (!cleanupId) throw plannerError('invalid_params', '缺少清理事件标识')
      await findPair(identityKey, { clone: false })
      writeCleanupAck(cleanupAckFile, identityKey, relPath, cleanupId)
      invalidate()
      return { ok: true as const, bots: await buildList(await probeMagpie(), false) }
    },

    async resolveConflict(input) {
      const jobId = nextJobId()
      const value = config()
      return runJob(jobId, async () => {
        const git = await getEngine(value)
        if (!git) throw plannerError('invalid_params', 'GitHub 仓库尚未配置')
        await git.ensureClone(progressReporter(jobId))
        await git.resolveConflict(input.strategy, progressReporter(jobId))
        invalidate()
        const state = await getState()
        state.conflict = { active: false }
        return { bots: await buildList(await probeMagpie()), repoHeadSha: state.repoHeadSha }
      })
    },

    async cancelPending(opId) {
      const pending = queue()
      const cancelled = pending.ops.find((op) => op.id === opId)
      saveQueue(queuePath, cancelOp(pending, opId, { stagedDirOf }))
      // A staged create never became a Bot, so its managed headers must not outlive the staged folder.
      if (cancelled?.kind === 'create-bot') {
        clearSyncHeadersForFolder(syncHeadersFile, cancelled.targetFolder)
      }
      invalidate()
      return { ok: true as const, pendingOps: queue().ops, bots: await buildList(await probeMagpie()) }
    },

    async dismissLastResult() {
      dismissLastResult(resultPath)
      return { ok: true as const }
    },

    async triggerSafeRestart() {
      const ops = queue().ops
      if (ops.length === 0) throw plannerError('invalid_params', '待应用队列为空')
      if (!existsSync(options.dbPath)) throw plannerError('invalid_params', '找不到 profile-state.db')
      const snapshot = readLocalSnapshot(options.dbPath)
      const casBaseline = readBaselineCas(snapshot)
      const targetBaselines = buildTargetBaselines(snapshot, ops)
      const launch = options.launchHelper ?? launchSafeRestartHelper
      const result = launch({
        pluginDataDir: options.pluginDataDir,
        profileDir: options.profileDir,
        dbPath: options.dbPath,
        botsRoot: options.botsRoot,
        queuePath,
        resultPath,
        ops,
        casBaseline,
        targetBaselines,
        platform,
        ...(options.relaunchTarget ? { relaunchTarget: options.relaunchTarget } : {}),
        ...(options.orcaMainPid !== undefined ? { orcaMainPid: options.orcaMainPid } : {}),
        skipRelaunch: options.skipRelaunch ?? false,
      })
      return { launched: true as const, jobId: result.jobId, helperPid: result.helperPid, opCount: result.opCount }
    },

    async testConnection(input) {
      const value = {
        owner: (input.owner ?? config().owner).trim(),
        repo: (input.repo ?? config().repo).trim(),
        branch: (input.branch ?? config().branch).trim() || 'main',
        folder: '',
      }
      const validation = validateSyncConfig(value)
      if (!validation.ok) {
        const messages: Record<string, string> = {
          owner: 'GitHub 用户名或组织名不合法',
          repo: 'GitHub 仓库名不合法',
          branch: 'Git 分支名不合法',
          folder: '子目录路径不合法',
        }
        return {
          ok: false,
          errorCode: 'invalid_config' as const,
          message: messages[validation.field] ?? '同步仓库配置不合法',
        }
      }
      const pat = input.token ?? (await options.getPat())
      const git = createGitEngine({
        owner: value.owner,
        repo: value.repo,
        branch: value.branch,
        pat,
        cacheRoot: options.cacheRoot,
        ...(options.remoteUrl ? { remoteUrl: options.remoteUrl } : {}),
      })
      const available = await git.checkGit()
      if (!available.available) {
        return { ok: false, errorCode: 'git_missing' as const, message: '未找到 git 命令' }
      }
      const remote = await git.testRemote()
      return {
        ok: remote.ok,
        branchExists: remote.branchExists,
        remoteHeadSha: remote.remoteHeadSha,
        ...(remote.errorCode ? { errorCode: remote.errorCode } : {}),
        message: remote.message,
      }
    },

    async checkGit() {
      // Probing the Git binary must never depend on the saved settings, which may be half-typed or
      // dirty; a throwaway valid configuration is enough to spawn `git --version`.
      const git = createGitEngine({
        owner: 'owner',
        repo: 'repo',
        branch: 'main',
        pat: null,
        cacheRoot: options.cacheRoot,
      })
      return git.checkGit()
    },
  }
}
