// The cold queue: changes that only take effect after Orca restarts. The queue is a plain JSON file so
// the detached helper needs nothing but a path, and every write goes through a temporary file so a
// crash never truncates it.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  ApplyHelperResult,
  BotSyncFieldName,
  BotSyncMetaPatch,
  PendingOp,
  TargetBaselines,
} from '../shared/types.ts'
import type { CasBaseline, LocalSnapshot } from './local-store.ts'
import { computeIdentityKey } from './identity.ts'

export interface PendingQueue {
  schemaVersion: 1
  ops: PendingOp[]
}

export interface ApplyJob {
  schemaVersion: 1
  jobId: string
  platform: string
  orcaMainPid: number
  relaunchTarget: string
  profileDir: string
  dbPath: string
  botsRoot: string
  pendingQueuePath: string
  resultPath: string
  logPath: string
  casBaseline: CasBaseline
  /** Semantic per-target baselines; absent on jobs written by older versions. */
  targetBaselines?: TargetBaselines
  ops: PendingOp[]
  /** Test seam: the helper still applies everything but never opens Orca. */
  skipRelaunch?: boolean
  /** Backoff between closing the database and opening Orca; defaults to 500 ms. */
  relaunchDelayMs?: number
}

export function loadQueue(queuePath: string): PendingQueue {
  if (!existsSync(queuePath)) return { schemaVersion: 1, ops: [] }
  try {
    const parsed = JSON.parse(readFileSync(queuePath, 'utf8')) as Partial<PendingQueue>
    const rawOps = Array.isArray(parsed.ops) ? (parsed.ops as PendingOp[]) : []
    let ops: PendingOp[] = rawOps
    // 0.3.1 queued ops carry the old name+description identityKey. Re-derive it from botName through
    // the name-only formula, then fold the list through `enqueueOp` so two ops that collapse to one
    // identity never coexist (e.g. a stale create-bot beside a fresh one).
    try {
      let normalised: PendingQueue = { schemaVersion: 1, ops: [] }
      for (const raw of rawOps) {
        if (!raw || typeof raw !== 'object') continue
        const op = raw as PendingOp
        if (typeof op.id !== 'string' || typeof op.kind !== 'string') continue
        const next =
          typeof op.botName === 'string' && op.botName.trim()
            ? { ...op, identityKey: computeIdentityKey(op.botName) }
            : op
        normalised = enqueueOp(normalised, next)
      }
      ops = normalised.ops
    } catch {
      ops = rawOps
    }
    return { schemaVersion: 1, ops }
  } catch {
    return { schemaVersion: 1, ops: [] }
  }
}

export function saveQueue(queuePath: string, queue: PendingQueue): void {
  mkdirSync(dirname(queuePath), { recursive: true })
  const temp = `${queuePath}.tmp`
  writeFileSync(temp, JSON.stringify({ schemaVersion: 1, ops: queue.ops }, null, 2), 'utf8')
  renameSync(temp, queuePath)
}

function mergePatches<T extends object>(base: T | undefined, patch: T | undefined): T | undefined {
  if (!base) return patch
  if (!patch) return base
  return { ...base, ...patch }
}

function mergeMetaPatches(
  base: BotSyncMetaPatch | undefined,
  patch: BotSyncMetaPatch | undefined,
): BotSyncMetaPatch | undefined {
  if (!base) return patch
  if (!patch) return base
  const merged: BotSyncMetaPatch = { ...base, ...patch }
  // A new agent brings its own launch picks: the previous agent's model and options must not follow
  // it, even when the incoming patch only sets one of the two fields.
  if (typeof patch.agent === 'string' && patch.agent !== base.agent) {
    if (patch.launch === undefined) delete merged.launch
    else merged.launch = patch.launch
    return merged
  }
  const baseLaunch = base.launch
  const patchLaunch = patch.launch
  if (
    baseLaunch &&
    patchLaunch &&
    typeof baseLaunch === 'object' &&
    typeof patchLaunch === 'object'
  ) {
    merged.launch = { ...baseLaunch, ...patchLaunch }
  }
  return merged
}

export interface EnqueueOptions {
  /** Where a staged create-bot already wrote its files; removed when the create is cancelled. */
  stagedDirOf?: (op: PendingOp) => string | null
}

/** Merge semantics: one Bot never accumulates two conflicting queue entries. */
export function enqueueOp(
  queue: PendingQueue,
  incoming: PendingOp,
  options: EnqueueOptions = {},
): PendingQueue {
  const ops = queue.ops.filter((op) => op.id !== incoming.id)
  const sameBot = ops.findIndex((op) => op.identityKey === incoming.identityKey)
  if (incoming.kind === 'update-bot' && sameBot >= 0) {
    const existing = ops[sameBot]
    if (existing.kind === 'update-bot') {
      const sameTarget =
        !existing.botId || !incoming.botId || existing.botId === incoming.botId
      if (sameTarget) {
        ops[sameBot] = {
          ...existing,
          metaPatch: mergeMetaPatches(existing.metaPatch, incoming.metaPatch),
          avatarPatch: mergePatches(existing.avatarPatch, incoming.avatarPatch),
          summary: incoming.summary,
        }
        return { schemaVersion: 1, ops }
      }
      // Two legacy 0.3.1 updates sharing a name but carrying different botId are different Bots:
      // never merge their patches across ids — keep both as independent queue entries.
      ops.push(incoming)
      return { schemaVersion: 1, ops }
    }
    if (existing.kind === 'delete-bot') return { schemaVersion: 1, ops }
    ops.splice(sameBot, 1)
    ops.push(incoming)
    return { schemaVersion: 1, ops }
  }
  if (incoming.kind === 'delete-bot' && sameBot >= 0) {
    const existing = ops[sameBot]
    const staged = options.stagedDirOf?.(existing) ?? null
    if (staged) rmSync(staged, { recursive: true, force: true })
    ops.splice(sameBot, 1)
    ops.push(incoming)
    return { schemaVersion: 1, ops }
  }
  if (sameBot >= 0) ops.splice(sameBot, 1)
  ops.push(incoming)
  return { schemaVersion: 1, ops }
}

export function cancelOp(
  queue: PendingQueue,
  opId: string,
  options: EnqueueOptions = {},
): PendingQueue {
  const target = queue.ops.find((op) => op.id === opId)
  if (target) {
    const staged = options.stagedDirOf?.(target) ?? null
    if (staged) rmSync(staged, { recursive: true, force: true })
  }
  return { schemaVersion: 1, ops: queue.ops.filter((op) => op.id !== opId) }
}

export function readLastApplyResult(resultPath: string): ApplyHelperResult | null {
  if (!existsSync(resultPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(resultPath, 'utf8')) as ApplyHelperResult
    return parsed && typeof parsed.jobId === 'string' ? parsed : null
  } catch {
    return null
  }
}

export function dismissLastResult(resultPath: string): void {
  const current = readLastApplyResult(resultPath)
  if (!current) return
  writeFileSync(resultPath, JSON.stringify({ ...current, dismissed: true }, null, 2), 'utf8')
}

/** The outermost `.app` that contains `execPath`, which is what `open -a` needs. */
export function deriveRelaunchTarget(
  platform: NodeJS.Platform,
  execPath: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (platform === 'darwin') {
    const marker = execPath.indexOf('.app/')
    if (marker >= 0) return execPath.slice(0, marker + 4)
    return '/Applications/Orca.app'
  }
  if (platform === 'win32') {
    return execPath
  }
  return env.APPIMAGE || execPath
}

export interface HelperRunner {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

/** The IPC channel descriptors that belong to this process, never to the detached helper. */
const HELPER_ENV_DROP: readonly string[] = ['NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE']

/** Windows environment keys are case insensitive, so these are matched that way. */
function stripEnvKeys(
  base: NodeJS.ProcessEnv,
  names: readonly string[],
): NodeJS.ProcessEnv {
  const wanted = new Set(names.map((name) => name.toUpperCase()))
  const env: NodeJS.ProcessEnv = { ...base }
  for (const key of Object.keys(env)) {
    if (wanted.has(key.toUpperCase())) delete env[key]
  }
  return env
}

/**
 * A system Node with `node:sqlite` first (a `node.exe` image on Windows, fully separate from
 * `Orca.exe`), then Orca's own Electron binary in Node mode.
 */
export function detectHelperRunner(
  spawnSyncImpl: typeof spawnSync = spawnSync,
  execPath: string = process.execPath,
): HelperRunner {
  const probe = spawnSyncImpl(
    'node',
    [
      '-e',
      "const s = require('node:sqlite'); process.exit(typeof s.DatabaseSync === 'function' && typeof s.backup === 'function' ? 0 : 1)",
    ],
    { stdio: 'ignore' },
  )
  // The helper is a detached Node program, not a child of Orca's IPC: the channel descriptors belong
  // to this process and must never be inherited by the Orca instance the helper will relaunch.
  // Windows environment keys are case insensitive, so the match is too.
  const baseEnv = stripEnvKeys(process.env, HELPER_ENV_DROP)
  if (!probe.error && probe.status === 0) {
    return { command: 'node', args: [], env: stripEnvKeys(baseEnv, ['ELECTRON_RUN_AS_NODE']) }
  }
  // Falling back to Orca's own binary needs Node mode for the helper itself; `apply-helper.mjs`
  // strips it again before it opens Orca.
  return {
    command: execPath,
    args: [],
    env: { ...stripEnvKeys(baseEnv, ['ELECTRON_RUN_AS_NODE']), ELECTRON_RUN_AS_NODE: '1' },
  }
}

export interface LaunchHelperOptions {
  pluginDataDir: string
  profileDir: string
  dbPath: string
  botsRoot: string
  queuePath: string
  resultPath: string
  ops: PendingOp[]
  casBaseline: CasBaseline
  targetBaselines?: TargetBaselines
  platform?: NodeJS.Platform
  relaunchTarget?: string
  orcaMainPid?: number
  helperPath?: string
  runner?: HelperRunner
  /** Test seam: apply without opening Orca afterwards. */
  skipRelaunch?: boolean
  jobId?: string
  spawnImpl?: typeof spawn
}

export interface LaunchHelperResult {
  launched: true
  jobId: string
  helperPid: number
  opCount: number
}

export function defaultHelperPath(): string {
  return fileURLToPath(new URL('../helper/apply-helper.mjs', import.meta.url))
}

const SYNC_FIELDS: BotSyncFieldName[] = [
  'name',
  'agent',
  'launch',
  'itemsStale',
  'lookAround',
  'avatar',
  'avatarColor',
  'avatarOutfit',
  'avatarRevision',
]

/** The `lookAround` sub-fields bot-sync syncs; `since` is local runtime state, never compared. */
const LOOK_AROUND_SYNC_FIELDS = ['on', 'every', 'weekdaysOnly', 'focus'] as const

/**
 * The subset of a Bot record bot-sync may write, normalised. `null` stands in for "absent" so the
 * snapshot survives a JSON round trip unchanged, and `lookAround` is trimmed to its sync fields so a
 * flushed `lookAround.since` cannot look like an external edit.
 */
export function extractSyncFields(bot: Record<string, unknown>): Record<BotSyncFieldName, unknown> {
  const fields = {} as Record<BotSyncFieldName, unknown>
  for (const field of SYNC_FIELDS) fields[field] = bot[field] === undefined ? null : bot[field]
  const lookAround = fields.lookAround
  if (lookAround && typeof lookAround === 'object' && !Array.isArray(lookAround)) {
    const source = lookAround as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const field of LOOK_AROUND_SYNC_FIELDS) {
      normalized[field] = source[field] === undefined ? null : source[field]
    }
    fields.lookAround = normalized
  }
  return fields
}

/**
 * Records what each queued op expects to find after the restart. Orca rewrites unrelated rows
 * (`lastActivityAt`, `isUnread`, `chatSessionId`, ...) while it shuts down, so a whole-domain hash can
 * never be the only gate; these baselines let the helper tell a flush apart from a real edit.
 */
export function buildTargetBaselines(snapshot: LocalSnapshot, ops: PendingOp[]): TargetBaselines {
  const byId = new Map<string, Record<string, unknown>>()
  for (const bot of snapshot.bots) {
    if (bot && typeof bot.id === 'string') byId.set(bot.id, bot as unknown as Record<string, unknown>)
  }
  const baselines: TargetBaselines = {}
  for (const op of ops) {
    if (op.kind === 'create-bot') {
      baselines[op.id] = {
        kind: 'create-bot',
        targetFolder: op.targetFolder,
        identityKey: op.identityKey,
      }
      continue
    }
    const bot = op.botId ? byId.get(op.botId) : undefined
    if (op.kind === 'update-bot') {
      baselines[op.id] = {
        kind: 'update-bot',
        botId: op.botId ?? '',
        fields: bot ? extractSyncFields(bot) : null,
      }
      continue
    }
    baselines[op.id] = {
      kind: 'delete-bot',
      botId: op.botId ?? null,
      folder: bot && typeof bot.folder === 'string' ? bot.folder : op.targetFolder,
      folderWorkspaceId:
        op.folderWorkspaceId ??
        (bot && typeof bot.folderWorkspaceId === 'string' ? bot.folderWorkspaceId : null),
      botExists: Boolean(bot),
    }
  }
  return baselines
}

export function launchSafeRestartHelper(options: LaunchHelperOptions): LaunchHelperResult {
  const platform = options.platform ?? process.platform
  const orcaMainPid = options.orcaMainPid ?? process.ppid
  if (!Number.isInteger(orcaMainPid) || orcaMainPid <= 1) {
    throw new Error('refusing to start the helper: the Orca main process id is not known')
  }
  if (options.ops.length === 0) {
    throw new Error('refusing to restart Orca: the pending queue is empty')
  }
  const jobId = options.jobId ?? globalThis.crypto.randomUUID()
  const jobPath = join(options.pluginDataDir, 'apply-job.json')
  mkdirSync(options.pluginDataDir, { recursive: true })
  const job: ApplyJob = {
    schemaVersion: 1,
    jobId,
    platform,
    orcaMainPid,
    relaunchTarget: options.relaunchTarget ?? deriveRelaunchTarget(platform, process.execPath),
    profileDir: options.profileDir,
    dbPath: options.dbPath,
    botsRoot: options.botsRoot,
    pendingQueuePath: options.queuePath,
    resultPath: options.resultPath,
    logPath: join(options.pluginDataDir, 'logs', `apply-helper-${jobId}.log`),
    casBaseline: options.casBaseline,
    ...(options.targetBaselines ? { targetBaselines: options.targetBaselines } : {}),
    ops: options.ops,
    skipRelaunch: options.skipRelaunch ?? false,
  }
  writeFileSync(jobPath, JSON.stringify(job, null, 2), 'utf8')
  const runner = options.runner ?? detectHelperRunner()
  const helperPath = options.helperPath ?? defaultHelperPath()
  const spawnImpl = options.spawnImpl ?? spawn
  const child = spawnImpl(runner.command, [...runner.args, helperPath, jobPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: runner.env,
  })
  child.unref()
  return {
    launched: true,
    jobId,
    helperPid: child.pid ?? 0,
    opCount: options.ops.length,
  }
}
