// The cold queue: changes that only take effect after Orca restarts. The queue is a plain JSON file so
// the detached helper needs nothing but a path, and every write goes through a temporary file so a
// crash never truncates it.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ApplyHelperResult, BotSyncMetaPatch, PendingOp } from '../shared/types.ts'
import type { CasBaseline } from './local-store.ts'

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
  ops: PendingOp[]
  /** Test seam: the helper still applies everything but never opens Orca. */
  skipRelaunch?: boolean
}

export function loadQueue(queuePath: string): PendingQueue {
  if (!existsSync(queuePath)) return { schemaVersion: 1, ops: [] }
  try {
    const parsed = JSON.parse(readFileSync(queuePath, 'utf8')) as Partial<PendingQueue>
    return {
      schemaVersion: 1,
      ops: Array.isArray(parsed.ops) ? (parsed.ops as PendingOp[]) : [],
    }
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
  const merged = mergePatches(base, patch)
  if (!merged) return merged
  const baseLaunch = base?.launch
  const patchLaunch = patch?.launch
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
      ops[sameBot] = {
        ...existing,
        metaPatch: mergeMetaPatches(existing.metaPatch, incoming.metaPatch),
        avatarPatch: mergePatches(existing.avatarPatch, incoming.avatarPatch),
        summary: incoming.summary,
      }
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
  if (!probe.error && probe.status === 0) {
    return { command: 'node', args: [], env: { ...process.env } }
  }
  return {
    command: execPath,
    args: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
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
