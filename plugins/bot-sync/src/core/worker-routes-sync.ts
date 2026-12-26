import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { resolveContainedPath } from './safe-path.ts'
import { validateSyncConfig } from './identity.ts'
import { PLUGIN_KEY } from './paths.ts'
import { lstatSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync, chmodSync, fsyncSync, fstatSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, dirname, basename, relative } from 'node:path'
import { createGitEngine } from './git-engine.ts'

export const ROUTE_RELATIVE_PATH = 'task-flow/worker-routes.json'
export const TASK_FLOW_PLUGIN_KEY = 'dale0525.task-flow'
const ABSENT = 'absent'
const HASH = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
export type RouteDoc = { schemaVersion: 1; profiles: Record<string, { agent: string; model?: string; effort?: string }> }
export type RouteConflict = { profile: string; local: RouteDoc['profiles'][string] | null; remote: RouteDoc['profiles'][string] | null }
export type RouteSyncState = { enabled: boolean; confirmed: boolean; status: 'idle' | 'syncing' | 'conflict' | 'error' | 'disabled'; conflicts: RouteConflict[]; local: RouteDoc | null; remote: RouteDoc | null; message?: string; lastSyncAt: number | null }
type PushSnapshot = { local: RouteDoc; published: RouteDoc }
// The enclosing identity and revision identify the target and proposed commit.
// R3 records without a parent were only written after Git acknowledged the push.
type PendingPush = PushSnapshot & { parent?: string; previous?: PushSnapshot }
type PersistedSyncState = {
  schemaVersion: 1
  identity: string
  lastCommon: RouteDoc | null
  revision: string
  pendingPush?: PendingPush
}

// Keep the #51 token and credential rules local: Orca installs each plugin independently.
function validId(value: unknown, model = false): value is string {
  if (typeof value !== 'string' || !value || /^-|[\s\u0000-\u001f\u007f-\u009f\\]/.test(value)) return false
  if (/^(?:\.|~)$|^~\/|^[A-Za-z]:\/|^\/|(^|\/)\.\.(\/|$)/.test(value) || (!model && value.includes('/'))) return false
  return !/\b(?:(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b/.test(value)
}

export function validateRouteDoc(value: unknown): value is RouteDoc {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const doc = value as Record<string, unknown>
  if (Object.keys(doc).some(key => key !== 'profiles' && key !== 'schemaVersion')) return false
  if (doc.schemaVersion !== 1 || !doc.profiles || typeof doc.profiles !== 'object' || Array.isArray(doc.profiles)) return false
  if (!Object.hasOwn(doc.profiles, 'default')) return false
  for (const [name, raw] of Object.entries(doc.profiles)) {
    if (!validId(name) || name.length > 128 || !raw || typeof raw !== 'object' || Array.isArray(raw)) return false
    const { agent, model, effort } = raw as Record<string, unknown>
    if (!validId(agent) || Object.keys(raw).some(key => !['agent', 'model', 'effort'].includes(key))) return false
    if (model !== undefined && model !== '' && !validId(model, true)) return false
    if (effort !== undefined && effort !== '' && (!validId(effort) || !model)) return false
  }
  return true
}

function normalize(doc: RouteDoc): RouteDoc {
  const profiles = Object.entries(doc.profiles).map(([name, { agent, model, effort }]) =>
    [name, { agent, ...(model && { model }), ...(effort && { effort }) }])
  return { schemaVersion: 1, profiles: Object.fromEntries(profiles) }
}

// JSON.parse validates syntax but discards earlier keys. Scan the accepted text, decoding
// escaped key spellings and skipping entire string values before checking each object scope.
function parseDocument(bytes: Buffer): RouteDoc | null {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const value: unknown = JSON.parse(text)
  const scopes: Set<string>[] = []
  for (const [token, key] of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")(?:\s*:)?/g)) {
    if (token === '{') scopes.push(new Set())
    else if (token === '}') scopes.pop()
    else if (token.endsWith(':')) {
      const name = JSON.parse(key)
      const current = scopes[scopes.length - 1]
      if (current.has(name)) return null
      current.add(name)
    }
  }
  return validateRouteDoc(value) ? normalize(value) : null
}

function checkPath(path: string): void {
  const parent = dirname(path)
  const root = basename(dirname(parent)) === 'plugins-data' ? dirname(dirname(parent)) : dirname(parent)
  if (lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() || !resolveContainedPath(root, relative(root, path))) {
    throw new Error('unsafe route path')
  }
}

function decode(bytes: Buffer | null) {
  if (bytes === null) return { doc: null, revision: ABSENT, invalid: false }
  let doc: RouteDoc | null
  try { doc = parseDocument(bytes) } catch { doc = null }
  return { doc, revision: HASH(bytes), invalid: !doc }
}

function read(path: string) {
  try {
    checkPath(path)
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('route file is not a regular file')
    return decode(readFileSync(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return decode(null)
    throw error
  }
}

const isPidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' } }
const parseLock = (path: string): { pid: number; host: string; token: string; acquiredAt: number } | null => {
  try {
    if (!lstatSync(path).isFile()) return null
    const { pid, host, token, acquiredAt } = JSON.parse(readFileSync(path, 'utf8'))
    if (!Number.isInteger(pid) || pid <= 0 || typeof host !== 'string' || !host ||
        typeof token !== 'string' || !token || !Number.isFinite(acquiredAt)) return null
    return { pid, host, token, acquiredAt }
  } catch { return null }
}

async function acquireLock(path: string, now: () => number): Promise<() => Promise<void>> {
  const lockPath = `${path}.lock`, guardPath = `${lockPath}.reclaim`, recoverPath = `${guardPath}.recover`
  const deadline = Date.now() + 2000
  const make = () => JSON.stringify({ pid: process.pid, host: hostname(), token: randomUUID(), acquiredAt: now(), actor: 'sync' })
  const create = (target: string, record: string): boolean => {
    let fd: number
    try { fd = openSync(target, 'wx', 0o600) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
    try {
      writeFileSync(fd, record)
      fsyncSync(fd)
      if (fstatSync(fd).size !== Buffer.byteLength(record)) throw new Error('lock write incomplete')
      return true
    } catch (error) {
      try {
        const owned = fstatSync(fd), current = lstatSync(target)
        if (current.dev === owned.dev && current.ino === owned.ino) unlinkSync(target)
      } catch { /* leave an unverified lock intact */ }
      throw error
    } finally { closeSync(fd) }
  }
  const safeRemove = (target: string, record: { token: string; pid: number }) => { const again = parseLock(target); if (again?.token === record.token && again.pid === record.pid && again.host === hostname() && !isPidAlive(again.pid)) try { unlinkSync(target) } catch {} }
  while (Date.now() < deadline) {
    checkPath(path)
    const record = make()
    if (create(lockPath, record)) return async () => { try { if (readFileSync(lockPath, 'utf8') === record) unlinkSync(lockPath) } catch {} }
    const stale = parseLock(lockPath)
    if (stale?.host === hostname() && !isPidAlive(stale.pid)) {
      const guardRecord = make()
      if (create(guardPath, guardRecord)) {
        try { safeRemove(lockPath, stale) } finally { try { if (readFileSync(guardPath, 'utf8') === guardRecord) unlinkSync(guardPath) } catch {} }
      } else {
        const staleGuard = parseLock(guardPath)
        if (staleGuard?.host === hostname() && !isPidAlive(staleGuard.pid)) {
          const recoverRecord = make()
          if (create(recoverPath, recoverRecord)) {
            try { safeRemove(guardPath, staleGuard) }
            finally { try { if (readFileSync(recoverPath, 'utf8') === recoverRecord) unlinkSync(recoverPath) } catch {} }
          } else {
            const recovery = parseLock(recoverPath)
            if (recovery?.host === hostname() && !isPidAlive(recovery.pid)) safeRemove(recoverPath, recovery)
          }
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('worker routes lock timed out')
}

export async function saveRouteAtomic(path: string, doc: RouteDoc, expectedRevision: string, now: () => number = Date.now, signal?: AbortSignal): Promise<string> {
  if (!validateRouteDoc(doc)) throw new Error('route document is invalid')
  checkPath(path)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const release = await acquireLock(path, now)
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    signal?.throwIfAborted()
    const current = read(path)
    if (current.invalid) throw new Error('current route document is corrupt or unsupported')
    if (current.revision !== expectedRevision) throw Object.assign(new Error('route revision changed'), { code: 'revision_mismatch' })
    const bytes = Buffer.from(JSON.stringify(normalize(doc)))
    let fd: number | undefined
    try { fd = openSync(temp, 'wx', 0o600); writeFileSync(fd, bytes); fsyncSync(fd); chmodSync(temp, 0o600); closeSync(fd); fd = undefined; renameSync(temp, path) }
    finally { if (fd !== undefined) closeSync(fd) }
    return HASH(bytes)
  } finally { try { unlinkSync(temp) } catch {}; await release() }
}

const equal = isDeepStrictEqual
function mergeProfiles(base: RouteDoc | null, local: RouteDoc, remote: RouteDoc, pending?: PendingPush) {
  const merged: RouteDoc = { schemaVersion: 1, profiles: Object.create(null) }
  const conflicts: RouteConflict[] = []
  const keys = new Set([...Object.keys((pending?.local ?? base)?.profiles ?? {}), ...Object.keys(local.profiles), ...Object.keys(remote.profiles)])
  const entry = (doc: RouteDoc | null, key: string) => doc && Object.hasOwn(doc.profiles, key) ? doc.profiles[key] : null
  for (const profile of keys) {
    const l = entry(local, profile), r = entry(remote, profile)
    // A successful push may still be waiting for local CAS. Compare edits with the
    // local snapshot that produced it, not with the older last-agreed document.
    const b = entry(pending?.local ?? base, profile)
    const published = pending ? entry(pending.published, profile) : b
    if (equal(l, r)) { if (l) merged.profiles[profile] = l }
    else if ((base || pending) && (equal(l, b) || equal(l, published))) { if (r) merged.profiles[profile] = r }
    else if ((base || pending) && equal(r, b) && equal(r, published)) { if (l) merged.profiles[profile] = l }
    else conflicts.push({ profile, local: l, remote: r })
  }
  merged.profiles = { ...merged.profiles }
  return { merged, conflicts }
}

type Config = { owner: string; repo: string; branch: string; folder: string; pat: string | null }
type Choices = Record<string, 'local' | 'remote' | 'skip'>
export type VerifyPrivate = (config: Pick<Config, 'owner' | 'repo' | 'pat'>) => Promise<boolean>

export class WorkerRoutesSync {
  readonly path: string
  private readonly stateDir: string
  private timer: ReturnType<typeof setTimeout> | null = null
  private poll: ReturnType<typeof setTimeout> | null = null
  private backoffMs = 60_000
  private active: Promise<void> | null = null
  private controller = new AbortController()
  private rerun = false
  private disposed = false
  private state: RouteSyncState = { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null }
  private config: Config | null = null
  private pendingMerge: { localRevision: string; remoteHead: string } | null = null
  private readonly clock: () => number
  private readonly setTimer: typeof setTimeout
  private readonly clearTimer: typeof clearTimeout
  private readonly verifyPrivate: VerifyPrivate
  private readonly remoteUrl?: string
  constructor(userData: string, private readonly cacheRoot: string, private readonly onChange: (state: RouteSyncState) => void, now: () => number = Date.now, remoteUrl?: string, routePluginKey = PLUGIN_KEY, verifyPrivate?: (config: { owner: string; repo: string; pat: string | null }) => Promise<boolean>, timers: { setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout } = {}) {
    this.path = join(userData, 'plugins-data', TASK_FLOW_PLUGIN_KEY, 'worker-routes.json')
    this.stateDir = join(userData, 'plugins-data', routePluginKey)
    this.clock = now
    this.remoteUrl = remoteUrl
    this.verifyPrivate = verifyPrivate ?? (async ({ owner, repo, pat }) => {
      const response = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
        redirect: 'error',
        headers: { accept: 'application/vnd.github+json', ...(pat ? { authorization: `Bearer ${pat}` } : {}) },
      })
      if (!response.ok) return false
      const data = await response.json() as { private?: boolean; full_name?: string }
      return data.private === true && data.full_name?.toLowerCase() === `${owner}/${repo}`.toLowerCase()
    })
    this.setTimer = timers.setTimeout ?? setTimeout; this.clearTimer = timers.clearTimeout ?? clearTimeout
  }
  private identity(config: { owner: string; repo: string; branch: string; folder: string }): string { return `${config.owner.toLowerCase()}/${config.repo.toLowerCase()}#${config.branch}#${config.folder}` }
  private baselinePath(id: string): string {
    return join(this.stateDir, 'worker-routes-sync-' + HASH(Buffer.from(id)) + '.json')
  }

  private loadBaseline(id: string): PersistedSyncState | null {
    for (const path of [this.baselinePath(id), join(this.stateDir, 'worker-routes-sync-state.json')]) {
      checkPath(path)
      try {
        const value = JSON.parse(readFileSync(path, 'utf8')) as PersistedSyncState
        if (value.identity !== id && path !== this.baselinePath(id)) continue
        if (value.schemaVersion !== 1 || value.identity !== id || typeof value.revision !== 'string' ||
            !(validateRouteDoc(value.lastCommon) || (value.lastCommon === null && value.pendingPush)) ||
            (value.pendingPush !== undefined && (!validateRouteDoc(value.pendingPush.local) ||
              !validateRouteDoc(value.pendingPush.published) ||
              (value.pendingPush.previous !== undefined && (!validateRouteDoc(value.pendingPush.previous.local) ||
                !validateRouteDoc(value.pendingPush.previous.published)))))) throw new Error('invalid baseline')
        return { ...value, lastCommon: value.lastCommon && normalize(value.lastCommon) }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return null
  }

  private savePersisted(value: PersistedSyncState): void {
    const path = this.baselinePath(value.identity)
    checkPath(path)
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
    const temp = path + '.' + randomUUID() + '.tmp'
    const fd = openSync(temp, 'wx', 0o600)
    try {
      try { writeFileSync(fd, JSON.stringify(value)); chmodSync(temp, 0o600); fsyncSync(fd) } finally { closeSync(fd) }
      renameSync(temp, path)
    } catch (error) {
      try { unlinkSync(temp) } catch { /* preserve the original persistence error */ }
      throw error
    }
    if (process.platform !== 'win32') {
      const dir = openSync(this.stateDir, 'r')
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
  }
  localRevision(): string { return read(this.path).revision }
  getState(): RouteSyncState {
    return JSON.parse(JSON.stringify(this.state)) as RouteSyncState
  }
  enable(config: { owner: string; repo: string; branch: string; folder?: string; pat: string | null }, confirmed: boolean): void {
    if (confirmed !== true) throw new Error('启用前必须确认路由同步目标')
    const next = { ...config, folder: (config.folder ?? '').trim().replace(/^\/+|\/+$/g, '') }
    if (!validateSyncConfig(next).ok || this.disposed) throw new Error('同步目标不可用')
    if (this.config) this.disable()
    this.backoffMs = 60_000
    this.config = next
    this.controller = new AbortController()
    this.state.enabled = true
    this.state.confirmed = true
    void this.sync()
  }

  disable(): void {
    this.controller.abort()
    this.config = null
    this.pendingMerge = null
    this.rerun = false
    if (this.poll) this.clearTimer(this.poll)
    if (this.timer) this.clearTimer(this.timer)
    this.poll = this.timer = null
    this.state = { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null }
    this.emit()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.disable()
    await this.active
  }

  private schedulePoll(delay: number): void {
    if (this.poll) this.clearTimer(this.poll)
    this.poll = this.setTimer(() => { this.poll = null; void this.sync() }, delay)
    this.poll.unref?.()
  }

  localChanged(): void {
    if (!this.config || this.state.status === 'conflict') return
    if (this.timer) this.clearTimer(this.timer)
    this.timer = this.setTimer(() => {
      this.timer = null
      if (this.active) this.rerun = true
      else void this.sync()
    }, 700)
    this.timer.unref?.()
  }

  async refresh(): Promise<RouteSyncState> {
    await this.sync()
    return this.getState()
  }

  async resolve(choices: Choices): Promise<void> {
    if (!this.pendingMerge || this.state.status !== 'conflict' || this.active) throw new Error('请重新比较路由冲突')
    for (const { profile } of this.state.conflicts) {
      if (!Object.hasOwn(choices, profile) || !['local', 'remote'].includes(choices[profile])) throw new Error('请解决每条冲突后再确认应用')
    }
    await this.run(choices)
  }

  sync(): Promise<void> { return this.run() }

  private async run(choices?: Choices): Promise<void> {
    const config = this.config
    if (!config || this.disposed) return
    if (this.active) {
      const previous = this.active
      await previous
      if (this.config === config && this.state.status === 'disabled') await this.sync()
      return
    }
    const signal = this.controller.signal
    if (this.poll) this.clearTimer(this.poll)
    this.poll = null
    if (this.timer) this.clearTimer(this.timer)
    this.timer = null
    this.state.status = 'syncing'
    this.state.conflicts = []
    this.emit()
    this.active = this.compare(config, signal, choices).catch((error) => {
      if (signal.aborted) return
      this.backoffMs = Math.min(this.backoffMs * 2, 15 * 60_000)
      this.state.status = 'error'
      if (error?.code === 'revision_mismatch') {
        this.rerun = true
        this.state.message = '本机路由已更新，已保留新编辑，正在重算'
      } else if (error?.code === 'unconfirmed_push') {
        this.state.message = '无法确认上次路由推送是否成功，已保留本机编辑并暂停覆盖，稍后重试'
      } else if (error?.code === 'invalid_document') {
        this.state.message = '路由文件损坏、含重复字段或版本不受支持，已保留原件，请恢复有效版本后刷新'
      } else if (error?.code === 'missing_document') {
        this.state.message = '路由文件缺失，已暂停同步，请恢复原件后刷新'
      } else {
        this.state.message = '路由同步失败或私仓校验暂不可用，已暂停上传并稍后重试'
      }
    }).finally(() => {
      this.active = null
      if (signal.aborted) return
      if (this.state.status !== 'conflict') this.schedulePoll(this.rerun ? 700 : this.backoffMs)
      this.rerun = false
      this.emit()
    })
    await this.active
  }

  private async compare(config: Config, signal: AbortSignal, choices?: Choices): Promise<void> {
    const authorize = async () => {
      signal.throwIfAborted()
      if (!await this.verifyPrivate(config)) throw new Error('private repository required')
      signal.throwIfAborted()
    }
    await authorize()
    const id = this.identity(config)
    checkPath(this.path)
    const remoteUrl = this.remoteUrl ?? `https://github.com/${config.owner}/${config.repo}.git`
    const engine = createGitEngine({
      ...config, remoteUrl, routeOnly: true,
      cacheRoot: join(this.cacheRoot, 'worker-routes', HASH(Buffer.from(JSON.stringify([id, remoteUrl]))).slice(0, 24)),
    })
    const relPath = config.folder ? config.folder + '/' + ROUTE_RELATIVE_PATH : ROUTE_RELATIVE_PATH
    let rejectedHead: string | undefined
    for (;;) {
      const { head, bytes } = await engine.fetchRoute(relPath)
      signal.throwIfAborted()
      if (head === rejectedHead) throw new Error('route push refused')
      // Reload after a rejected push too: a lost acknowledgement can look just
      // like a rejection, and another machine may already have advanced HEAD.
      const saved = this.loadBaseline(id)
      const base = saved?.lastCommon ?? null
      let accepted: PushSnapshot | undefined
      if (saved?.pendingPush) {
        const attempt = saved.pendingPush
        try {
          if (await engine.routeContains(head, saved.revision)) {
            accepted = { local: attempt.local, published: attempt.published }
          } else if (attempt.parent && await engine.routeContains(head, attempt.parent)) {
            // This attempt did not land. Retain any previously accepted push
            // whose local CAS was still pending when this attempt began.
            accepted = attempt.previous
          } else {
            throw new Error('unrelated remote history')
          }
        } catch {
          throw Object.assign(new Error('cannot verify route publication'), { code: 'unconfirmed_push' })
        }
        signal.throwIfAborted()
      }
      const local = read(this.path), remote = decode(bytes)
      this.state.local = local.doc
      this.state.remote = remote.doc
      this.state.message = undefined
      this.state.conflicts = []
      if (local.invalid || remote.invalid) throw Object.assign(new Error('invalid routes'), { code: 'invalid_document' })
      if ((base || accepted) && (!local.doc || !remote.doc)) throw Object.assign(new Error('missing routes'), { code: 'missing_document' })
      if (!local.doc && !remote.doc) {
        this.state.status = 'idle'
        return
      }

      const { merged, conflicts } = local.doc && remote.doc
        ? mergeProfiles(base, local.doc, remote.doc, accepted)
        : { merged: (local.doc ?? remote.doc)!, conflicts: [] }
      const pending = this.pendingMerge
      this.pendingMerge = null
      if (conflicts.length) {
        if (!choices || pending?.localRevision !== local.revision || pending.remoteHead !== head) {
          this.pendingMerge = { localRevision: local.revision, remoteHead: head }
          this.state.conflicts = conflicts
          this.state.status = 'conflict'
          this.state.message = '路由冲突待逐 Profile 解决'
          return
        }
        for (const conflict of conflicts) {
          const selected = choices[conflict.profile] === 'local' ? conflict.local : conflict.remote
          if (selected) Object.defineProperty(merged.profiles, conflict.profile, { value: selected, enumerable: true })
        }
      }
      if (!validateRouteDoc(merged)) throw new Error('invalid merged routes')
      let revision = head
      if (!equal(remote.doc, merged)) {
        try {
          revision = await engine.commitAndPushExactFile(relPath, JSON.stringify(merged), head, async sha => {
            await authorize()
            if (read(this.path).revision !== local.revision) throw Object.assign(new Error('local routes changed'), { code: 'revision_mismatch' })
            this.savePersisted({
              schemaVersion: 1, identity: id, lastCommon: base, revision: sha,
              pendingPush: { parent: head, local: local.doc!, published: merged, previous: accepted },
            })
          }, signal)
        } catch (error) {
          signal.throwIfAborted()
          if (rejectedHead || (error as { code?: string }).code !== 'route_push_failed') throw error
          rejectedHead = head
          choices = undefined
          continue
        }
      }
      signal.throwIfAborted()
      if (read(this.path).revision !== local.revision) {
        throw Object.assign(new Error('local routes changed'), { code: 'revision_mismatch' })
      }
      if (!equal(local.doc, merged)) await saveRouteAtomic(this.path, merged, local.revision, this.clock, signal)
      signal.throwIfAborted()
      this.savePersisted({ schemaVersion: 1, identity: id, lastCommon: merged, revision })
      this.state.local = this.state.remote = merged
      this.state.status = 'idle'
      this.state.lastSyncAt = this.clock()
      this.backoffMs = 60_000
      return
    }
  }
  private emit(): void { this.onChange(this.getState()) }
}
