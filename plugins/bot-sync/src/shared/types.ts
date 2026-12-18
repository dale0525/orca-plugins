// Domain model shared by the worker and the panel. Types only: no Node and no DOM imports, so the
// same file type-checks in both processes.

export type SyncDirection = 'remote-to-local' | 'local-to-remote' | 'skip'

export type BotPresence = 'both' | 'local-only' | 'remote-only'

export type BotSyncStatus =
  | 'synced'
  | 'modified'
  | 'local-only'
  | 'remote-only'
  | 'pending-create'
  | 'pending-update'
  | 'pending-delete'
  | 'conflict'
  | 'duplicate'

export interface SyncConfig {
  owner: string
  repo: string
  branch: string
  folder: string
}

/** Which Bot folders sync, on top of the fixed default `['skills', 'corpus']` set. */
export interface SyncScope {
  schemaVersion: 1
  include: string[]
  exclude: string[]
}

export interface ScopeSummary {
  defaultInclude: string[]
  include: string[]
  exclude: string[]
}

export interface ScopeDiff {
  changed: boolean
  local: SyncScope
  remote: SyncScope
  /** Both sides changed the scope and the two values differ. */
  conflict: boolean
  /** `local-to-remote` for a local-only change; `skip` on conflict or no change. */
  defaultDirection: SyncDirection
}

export interface UnsyncedGroup {
  /** Top-level directory or top-level relative file. */
  path: string
  kind: 'dir' | 'file'
  fileCount: number
  totalBytes: number
}

export interface ResidueGroup {
  path: string
  kind: 'dir' | 'file'
  fileCount: number
  totalBytes: number
}

export interface CleanupEventFile {
  relPath: string
  sha256: string
  size: number
}

export interface CleanupEvent {
  cleanupId: string
  cleanedAt: string
  path: string
  fileCount: number
  totalBytes: number
  files: CleanupEventFile[]
  coarse?: boolean
}

export interface CleanupLog {
  schemaVersion: 1
  events: Record<string, CleanupEvent>
}

export interface CleanupPrompt {
  path: string
  cleanupId: string
  cleanedAt: string
  /** Y: every local file under this path. */
  localFileCount: number
  /** X: files added or changed (sha256 differs) remotely since the cleanup. */
  newOrModifiedCount: number
  /** X === 0 && !coarse */
  safe: boolean
  coarse: boolean
}

export interface MagpieProbeResult {
  found: boolean
  /** e.g. "http://127.0.0.1:43123" */
  baseUrl: string | null
  source: 'gateway-live' | 'gateway-stale' | 'orca-host-config' | 'none'
  warning?: string
}

export interface AvatarDescriptor {
  kind: 'mascot' | 'upload' | 'emoji' | 'none'
  /** "mascot:R3" | "upload:<16hex>" | emoji | null */
  value: string | null
  /** "#rrggbb" | null */
  color: string | null
  /** "detective" | null */
  outfit: string | null
  revision: number
  /** upload PNG size */
  byteLength?: number
  /** upload PNG full sha256 */
  sha256?: string
}

export interface BotSyncMeta {
  agent: string
  launch?: {
    model?: string
    options?: Record<string, string>
  }
  itemsStale?: 3 | 5 | 7 | 14 | 'never'
  lookAround?: {
    on: boolean
    every: 'every-4h' | 'every-2h' | 'twice-daily' | 'mornings'
    weekdaysOnly: boolean
    focus: string
  }
}

/**
 * Only the fields a person actually chose. `null` means "remove this field from the Bot record", so
 * a helper never has to write `null` into Orca's `.strict()` schema.
 */
export interface BotSyncMetaPatch {
  agent?: string
  launch?: { model?: string | null; options?: Record<string, string> | null } | null
  itemsStale?: BotSyncMeta['itemsStale'] | null
  lookAround?: BotSyncMeta['lookAround'] | null
}

/** Two or more Bots or repository folders that resolve to the same (name-only) identity. */
export interface DuplicateInfo {
  /** Every local Bot folder carrying this identity (empty when none). */
  localFolders: string[]
  /** Every remote repository directory carrying this identity (empty when none). */
  remoteDirs: string[]
}

/**
 * One local folder or remote repository directory that carries a duplicated name. `copyId` is unique
 * across both sides (`local:<folder>` / `remote:<dir>`) so a person can name any one copy.
 */
export interface DuplicateCopySummary {
  copyId: string
  side: 'local' | 'remote'
  /** The local Bot folder, or the repository-relative remote directory. */
  path: string
  description: string | null
  specialty: string | null
  /** Ordinary syncable files plus `SOUL.md` (and the avatar when it is an upload). */
  fileCount: number
  totalBytes: number
  /** e.g. `MCP: magpie、ux-audit (2)`; `MCP: 无` when the Bot has none. */
  mcpSummary: string
  mcpServerCount: number
  /** ISO 8601: newest sync-file mtime locally, newest commit time remotely. */
  updatedAt: string | null
  /** Remote only: the subject of the newest commit that touched the directory. */
  commitSubject?: string
  /** Local only: `bot.json` is missing or cannot be proven to own the folder, so it cannot be deleted automatically. */
  metadataMissing?: boolean
}

export interface DuplicateOverview {
  identityKey: string
  name: string
  localCount: number
  remoteCount: number
  /** Every copy, locals first, in a stable order. */
  copies: DuplicateCopySummary[]
}

export interface DuplicateFileDiff {
  relPath: string
  status: 'only-left' | 'only-right' | 'modified'
  leftSize?: number
  rightSize?: number
  isBinary: boolean
}

/** Read-only comparison of any two copies of one duplicated identity. */
export interface DuplicateCompare {
  leftCopyId: string
  rightCopyId: string
  sameCopy: boolean
  soulHunks: SoulHunk[]
  soulTotalHunks: number
  fileDiffs: DuplicateFileDiff[]
  avatarDiff: { changed: boolean; left: AvatarDescriptor; right: AvatarDescriptor }
}

/** What one atomic remote cleanup changed, and where the panel should go next. */
export interface DuplicateResolveResult {
  removedDirs: string[]
  /** `diff` only when exactly one local and one remote copy remain; everything else is `list`. */
  nextView: 'diff' | 'list'
  /** Remaining same-name local copies when more than one survives; `0` otherwise. */
  remainingLocalDuplicates: number
  bots: BotListItem[]
}

export interface BotListItem {
  /** sha256(JSON.stringify([normalizeIdentityName(name)])): the Bot's name alone. */
  identityKey: string
  name: string
  /** exact soulDescription() (display only; never part of the identity) */
  description: string | null
  /** exact soulSpecialty() (matches `orca bot list` For:) */
  specialty: string | null
  presence: BotPresence
  enabledLocally: boolean
  status: BotSyncStatus
  /** Set when two or more Bots/folders share this identity; cannot be synced until deduplicated. */
  duplicate?: DuplicateInfo
  localBotId?: string
  localFolder?: string
  remoteSlug?: string
  avatar: AvatarDescriptor
  diffCounts: {
    soulHunks: number
    filesChanged: number
    metaFields: number
    avatarChanged: boolean
    mcpServers: number
  }
  pendingOpId?: string
  pendingOpKind?: PendingOpKind
  /** How many non-plugin HTTP MCP servers this Bot has locally; 0 or absent means none. */
  localHttpMcpCount?: number
  /** Remote historical files outside the sync scope (total across groups). */
  residueCount?: number
  /** Local files that are unsynced candidates. */
  unsyncedCount?: number
  /** Local old copies waiting for a cleanup decision. */
  localOldCopyCount?: number
  updatedAt?: number
}

export interface SoulDiffLine {
  kind: 'context' | 'remove' | 'add'
  oldLine?: number
  newLine?: number
  text: string
}

export interface SoulHunk {
  /** deterministic: `h${index}:${shortHash}` */
  id: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  /** `@@ -a,b +c,d @@` */
  header: string
  lines: SoulDiffLine[]
}

export interface FileDiffItem {
  /** POSIX relative path under bot root, e.g. "skills/review/SKILL.md" */
  relPath: string
  category: 'skill' | 'corpus' | 'other'
  change: 'added-remote' | 'added-local' | 'modified' | 'deleted-remote' | 'deleted-local'
  localSize?: number
  remoteSize?: number
  localSha256?: string
  remoteSha256?: string
  isBinary: boolean
  /** > 512 KiB */
  isLargeText: boolean
}

export interface MetaFieldDiff {
  field: 'agent' | 'launch.model' | 'launch.options' | 'itemsStale' | 'lookAround'
  label: string
  localValue: unknown
  remoteValue: unknown
  requiresRestart: true
  /**
   * Where the local value comes from: the Bot's own `launch` override, or the Agent-wide default in
   * `settings.agentLaunchChoices`. Absent for fields that have no inheritance.
   */
  localSource?: 'bot' | 'agent-default'
  /** The Agent whose default is being followed, when `localSource` is `agent-default`. */
  localAgent?: string
}

export interface McpWarning {
  serverName: string
  kind: 'platform-abs-path' | 'magpie-unresolved'
  field?: string
  detail: string
}

/**
 * One HTTP MCP server this machine can carry request headers for. `headers` is what the sync store
 * holds, falling back to a plaintext block Orca has not imported yet, so the panel can show it before
 * any diff exists.
 */
export interface LocalHttpMcpHeaderInfo {
  serverName: string
  url: string
  /** Orca already holds a credential for this server (its own sign-in, or imported headers). */
  hasLocalCredential: boolean
  headers: Record<string, string>
}

export interface McpServerDiff {
  serverName: string
  change: 'added-remote' | 'added-local' | 'modified' | 'deleted-remote' | 'deleted-local'
  localLogical: Record<string, unknown> | null
  remoteLogical: Record<string, unknown> | null
  resolvedRemotePreview: Record<string, unknown> | null
  warnings: McpWarning[]
}

export type PendingOpKind = 'create-bot' | 'update-bot' | 'delete-bot'

export interface PendingOp {
  id: string
  kind: PendingOpKind
  identityKey: string
  botName: string
  /** update/delete */
  botId?: string
  /** delete */
  folderWorkspaceId?: string
  /** kebab-case folder name */
  targetFolder: string
  summary: string
  createdAt: number
  metaPatch?: BotSyncMetaPatch
  avatarPatch?: Partial<AvatarDescriptor>
  fullCreateSpec?: {
    meta: BotSyncMeta
    avatar: AvatarDescriptor
  }
}

/** The Bot fields bot-sync itself writes; a semantic CAS baseline only watches these. */
export type BotSyncFieldName =
  | 'name'
  | 'agent'
  | 'launch'
  | 'itemsStale'
  | 'lookAround'
  | 'avatar'
  | 'avatarColor'
  | 'avatarOutfit'
  | 'avatarRevision'

export interface CreateBotTargetBaseline {
  kind: 'create-bot'
  /** The folder the new Bot will take; a Bot created there externally is a real conflict. */
  targetFolder: string
  identityKey: string
}

export interface UpdateBotTargetBaseline {
  kind: 'update-bot'
  botId: string
  /** Normalised sync fields of the target Bot when the queue was built; `null` when it was absent. */
  fields: Record<BotSyncFieldName, unknown> | null
}

export interface DeleteBotTargetBaseline {
  kind: 'delete-bot'
  botId: string | null
  folder: string
  folderWorkspaceId: string | null
  /** `false` when the Bot was already gone before the restart, which makes the delete idempotent. */
  botExists: boolean
}

export type TargetBotBaseline = CreateBotTargetBaseline | UpdateBotTargetBaseline | DeleteBotTargetBaseline

/**
 * Semantic CAS baselines keyed by `PendingOp.id`. Jobs written before this existed have none, and the
 * helper then falls back to the strict whole-domain revision/content-hash comparison.
 */
export type TargetBaselines = Record<string, TargetBotBaseline>

export interface ApplyHelperResult {
  jobId: string
  status: 'succeeded' | 'cas_conflict' | 'aborted_orca_still_running' | 'failed'
  appliedCount: number
  appliedSummaries: string[]
  backupPath?: string
  errorMessage?: string
  finishedAt: number
  dismissed?: boolean
}

export interface SyncJobEnvelope<T = unknown> {
  jobId: string
  status: 'running' | 'done' | 'failed'
  phase?: string
  percent?: number
  message?: string
  result?: T
  /** `rolledBack` is set when a failed repository write was undone before the error was returned. */
  error?: { code: string; message: string; retryable?: boolean; rolledBack?: boolean }
}
