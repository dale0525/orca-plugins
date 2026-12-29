// Part A of the Worker-route seam (#51): the single local source-of-truth file
// `worker-routes.json` — strict parse/validate, exact-byte revision, a same-directory exclusive lock
// with a serialized + safely-recoverable reclaim guard, forced CAS and a `0600` atomic replace.
// Nothing here probes the CLI, resolves routes, or touches the board `storage.json`.
//
// The on-disk bytes ARE the revision: `revision` is the SHA-256 of the exact bytes read, so a same
// `mtime` content swap is still visible on the next read (never cached by mtime). A missing file uses
// the distinct sentinel `absent`. Parsing is memoized by that digest so a repeated read of unchanged
// bytes never re-parses or re-scans for duplicate keys.
//
// Trusted root: when the caller passes `dataDir` (the host `userData` directory) the document MUST be
// exactly `<dataDir>/plugins-data/<PLUGIN_KEY>/worker-routes.json`, and every level from the anchor
// down — including `plugins-data` — is checked to be a real directory that does not cross a symlink;
// missing levels are created one at a time under the same anchor. Read, write and lock all use that
// one root. Only when `dataDir` is omitted (unit tests / legacy) does it fall back to the file's own
// directory, still rejecting a symlinked parent and leaf.
//
// Shared on-disk lock protocol (both plugins MUST use the same files and order so a `task-flow` writer
// and a `bot-sync` writer never both win the same CAS):
//   <dir>/worker-routes.json                  the document (canonical compact JSON, `0600`)
//   <dir>/worker-routes.json.lock             the write lock (JSON record, `wx`, `0600`)
//   <dir>/worker-routes.json.lock.reclaim     a short-lived reclaimer guard (`wx`, `0600`)
//   <dir>/worker-routes.json.lock.reclaim.recover  short-lived exclusive recovery mutex (`wx`, `0600`)
// Acquire: `wx`-create the lock; on `EEXIST`, reclaim ONLY when the holder is same-host AND its pid is
// confirmed dead (strictly ESRCH; every other kill(0) result is treated as alive). Reclamation runs
// under the `.lock.reclaim` guard so two reclaimers cannot both move the lock; under the guard the lock
// is re-read and must still be the SAME stale holder (matching `token`+`pid`) before unlinking.
// Recovering a dead guard is single-winner via an exclusive `.recover` MUTEX (`wx`): only its holder may
// remove the dead guard, and it re-reads the guard inside the critical section so a guard that became a
// live holder is never removed. A guard is never MOVED with `rename` (moving a live guard is what opened
// a double-winner window); if the mutex is contended we bounded-wait and, at the deadline, refuse.
// A `.recover` mutex left behind by a DEAD same-host holder (a crash mid-recovery) is itself reclaimed —
// only the exact confirmed-dead record is unlinked — so a single crash can never become a permanent
// mutual exclusion; a live, cross-host or unreadable `.recover` is never touched (bounded-wait + refuse).
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { PLUGIN_KEY } from './board-file.ts'
import {
  WORKER_ROUTE_MODEL_MAX_LENGTH,
  WORKER_ROUTE_VARIANT_EFFORT_MESSAGE,
  WORKER_ROUTES_FILE_NAME,
  WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH,
  WORKER_ROUTES_LOCK_RETRY_MS,
  WORKER_ROUTES_LOCK_WAIT_MS,
  WORKER_ROUTES_REVISION_ABSENT,
  WORKER_ROUTES_SCHEMA_VERSION,
  isWorkerRouteVariantEffortConflict,
  canReclaimWorkerRoutesLock,
  isWorkerRoutesLockRecord,
  validateWorkerRouteProfileName,
  type SaveWorkerRoutesResult,
  type WorkerRouteProfile,
  type WorkerRouteProfileNameProblem,
  type WorkerRoutesDocument,
  type WorkerRoutesIssueCode,
  type WorkerRoutesLockRecord,
  type WorkerRoutesValidationIssue,
  type WorkerRoutesValidationResult,
} from './protocol.ts'

/** Suffix appended to the main lock path for the short-lived reclaimer guard. */
export const WORKER_ROUTES_RECLAIM_LOCK_SUFFIX = '.reclaim'
/** Transient rename target used to recover a dead guard (single-winner recovery). */
const WORKER_ROUTES_RECOVER_LOCK_SUFFIX = '.recover'
/** Fixed sub-path between the trusted `userData` anchor and the plugin folder. */
const WORKER_ROUTES_DATA_SUBDIR = 'plugins-data'

/** Result of {@link readWorkerRoutesFile}: pure data, never throws for a merely absent/corrupt file. */
export type ReadWorkerRoutesFileResult = {
  exists: boolean
  revision: string
  raw?: string
  document?: WorkerRoutesDocument
  validation: WorkerRoutesValidationResult
  corrupt: boolean
  unsupportedVersion: boolean
}

/** Read options. `dataDir` is the trusted host `userData`; production always supplies it. */
export type ReadWorkerRoutesFileOptions = {
  dataDir?: string
}

/** Request for {@link saveWorkerRoutesAtomic}. `expectedRevision` is mandatory (forced CAS). */
export type SaveWorkerRoutesAtomicRequest = {
  path: string
  document: unknown
  expectedRevision: string
}

/** Test/embedding seam for the lock and clock; production callers omit it. */
export type SaveWorkerRoutesAtomicOptions = {
  host?: string
  isPidAlive?: (pid: number) => boolean
  now?: () => number
  token?: () => string
  lockWaitMs?: number
  lockRetryMs?: number
  actor?: WorkerRoutesLockRecord['actor']
  /** Trusted host `userData` directory (see {@link ReadWorkerRoutesFileOptions.dataDir}). */
  dataDir?: string
  /** Fault-injection used only by the targeted regression tests. */
  faults?: {
    failLockFsync?: boolean
    failDataFsync?: boolean
    truncateTempTo?: number
    /** Successive transient rename error codes to inject (test seam); e.g. `['EPERM']`. */
    renameFailCodes?: string[]
  }
}

/* --- string safety: control chars (C0+C1), option disguise, paths, credentials ------------------- */

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/
const WHITESPACE_RE = /\s/
/** Shell-substitution / option-injection symbols that never belong in a model identifier. */
const MODEL_FORBIDDEN_SYNTAX_RE = /[$`;|&<>(){}[\]\\*?!"'%^]/
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true })

const ABSENT_RESULT = (): ReadWorkerRoutesFileResult => ({
  exists: false,
  revision: WORKER_ROUTES_REVISION_ABSENT,
  validation: { ok: false, issues: [] },
  corrupt: false,
  unsupportedVersion: false,
})

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException)?.code
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type IssueDraft = { code: WorkerRoutesIssueCode; message: string }

/** A path-looking token: absolute, drive-prefixed, `..` traversal, or a `~` home shortcut. */
function isPathLike(value: string): boolean {
  if (value === '.' || value === '..') return true
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) return true
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  if (value.startsWith('/') || value.startsWith('\\')) return true
  if (value.includes('\\')) return true
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) return true
  return false
}

/** Only unambiguous credential prefixes are blocked — never a length/entropy heuristic. */
function looksCredential(value: string): boolean {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return true
  if (/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/.test(value)) return true
  if (/\bgh[pousr]_[A-Za-z0-9]{20,}\b/.test(value)) return true
  if (/\bAKIA[0-9A-Z]{16}\b/.test(value)) return true
  if (/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/.test(value)) return true
  if (/\bAIza[0-9A-Za-z_-]{35}\b/.test(value)) return true
  if (/\bBearer\s+[A-Za-z0-9._-]{16,}\b/i.test(value)) return true
  return false
}

/** A single-token id (agent, effort): no empty, control chars, options or paths. */
function checkToken(value: string, field: string, extra: (draft: IssueDraft) => void): void {
  if (value.trim().length === 0) extra({ code: 'empty_name', message: `${field} 不能为空` })
  else if (CONTROL_CHAR_RE.test(value)) extra({ code: 'control_char', message: `${field} 含控制字符` })
  else if (WHITESPACE_RE.test(value)) extra({ code: 'option_disguise', message: `${field} 不能含空白字符` })
  else if (value.startsWith('-')) extra({ code: 'option_disguise', message: `${field} 不能以 - 开头（选项伪装）` })
  else if (/[\\/]/.test(value) || isPathLike(value)) extra({ code: 'path', message: `${field} 不能是路径` })
  else if (looksCredential(value)) extra({ code: 'credential', message: `${field} 疑似凭据` })
}

/** Structural model syntax: non-empty path/selector/effort segments and at most one non-empty variant. */
function modelSyntaxProblem(value: string): string | null {
  if (value.split('/').some((segment) => segment.length === 0)) return 'model 不能包含空的路径段'
  if (value.split(':').some((segment) => segment.length === 0)) {
    return 'model 不能包含空的 provider、model 或 effort 段'
  }
  const hashCount = value.split('#').length - 1
  if (hashCount > 1) return 'model 最多只能包含一个 #variant'
  if (hashCount === 1) {
    const [base, variant] = value.split('#')
    if (!base || !variant) return 'model 的 #variant 前后不能为空'
  }
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '@') continue
    const next = value[index + 1]
    if (next === undefined || next === '/' || next === ':' || next === '#' || next === '@') {
      return 'model 的 @ selector 缺少名称'
    }
  }
  return null
}

/** A model id: like a token but a `/` separator is allowed; still rejects C0/C1 control chars. */
function checkModel(value: string, extra: (draft: IssueDraft) => void): void {
  if (value.length > WORKER_ROUTE_MODEL_MAX_LENGTH) {
    extra({ code: 'wrong_type', message: `model 过长（最多 ${WORKER_ROUTE_MODEL_MAX_LENGTH} 字符）` })
  } else if (CONTROL_CHAR_RE.test(value)) extra({ code: 'control_char', message: 'model 含控制字符' })
  else if (WHITESPACE_RE.test(value)) extra({ code: 'option_disguise', message: 'model 不能含空白字符' })
  else if (value.startsWith('-')) extra({ code: 'option_disguise', message: 'model 不能以 - 开头（选项伪装）' })
  else if (isPathLike(value)) extra({ code: 'path', message: 'model 不能是路径' })
  else if (MODEL_FORBIDDEN_SYNTAX_RE.test(value)) extra({ code: 'wrong_type', message: 'model 含非法语法字符' })
  else if (looksCredential(value)) extra({ code: 'credential', message: 'model 疑似凭据' })
  else {
    const syntax = modelSyntaxProblem(value)
    if (syntax) extra({ code: 'wrong_type', message: syntax })
  }
}

/** Map the shared profile-name problem codes onto this module's issue codes (single source of truth). */
const PROFILE_NAME_PROBLEM: Record<WorkerRouteProfileNameProblem, IssueDraft> = {
  empty: { code: 'empty_name', message: 'profile 名不能为空' },
  edge_whitespace: { code: 'wrong_type', message: 'profile 名不能含首尾空格' },
  too_long: { code: 'wrong_type', message: `profile 名过长（最多 ${WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH}）` },
  control_char: { code: 'control_char', message: 'profile 名含控制字符' },
  option_disguise: { code: 'option_disguise', message: 'profile 名不能以 - 开头或含空白（选项伪装）' },
  path: { code: 'path', message: 'profile 名不能是路径' },
  credential: { code: 'credential', message: 'profile 名疑似凭据' },
}

/* --- duplicate-key scanner (operates on text already accepted by JSON.parse) --------------------- */

function scanDuplicateKeys(text: string): Array<{ path: string; key: string }> {
  let pos = 0
  const duplicates: Array<{ path: string; key: string }> = []

  const skipWs = (): void => {
    for (;;) {
      const c = text.charCodeAt(pos)
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos++
      else return
    }
  }

  const parseString = (): string => {
    pos++ // opening quote
    let out = ''
    while (pos < text.length) {
      const ch = text.charAt(pos++)
      if (ch === '"') return out
      if (ch === '\\') {
        const esc = text.charAt(pos++)
        if (esc === 'u') {
          out += String.fromCharCode(parseInt(text.slice(pos, pos + 4), 16))
          pos += 4
        } else if (esc === 'n') out += '\n'
        else if (esc === 't') out += '\t'
        else if (esc === 'r') out += '\r'
        else if (esc === 'b') out += '\b'
        else if (esc === 'f') out += '\f'
        else out += esc
      } else {
        out += ch
      }
    }
    return out
  }

  const skipNumber = (): void => {
    if (text.charCodeAt(pos) === 0x2d) pos++ // -
    for (;;) {
      const c = text.charCodeAt(pos)
      if ((c >= 0x30 && c <= 0x39) || c === 0x2e || c === 0x65 || c === 0x45 || c === 0x2b || c === 0x2d) pos++
      else return
    }
  }

  const parseValue = (path: string): void => {
    skipWs()
    const c = text.charCodeAt(pos)
    if (c === 0x7b) parseObject(path) // {
    else if (c === 0x5b) parseArray(path) // [
    else if (c === 0x22) void parseString() // "
    else if (c === 0x2d || (c >= 0x30 && c <= 0x39)) skipNumber()
    else if (text.startsWith('true', pos)) pos += 4
    else if (text.startsWith('false', pos)) pos += 5
    else if (text.startsWith('null', pos)) pos += 4
    else pos++ // unreachable for valid JSON
  }

  const parseObject = (path: string): void => {
    pos++ // {
    const seen = new Set<string>()
    skipWs()
    if (text.charCodeAt(pos) === 0x7d) {
      pos++ // }
      return
    }
    for (;;) {
      skipWs()
      const key = parseString()
      skipWs()
      pos++ // :
      const childPath = path ? `${path}.${key}` : key
      if (seen.has(key)) duplicates.push({ path: childPath, key })
      seen.add(key)
      parseValue(childPath)
      skipWs()
      if (text.charCodeAt(pos) === 0x2c) {
        pos++ // ,
        continue
      }
      if (text.charCodeAt(pos) === 0x7d) pos++ // }
      return
    }
  }

  const parseArray = (path: string): void => {
    pos++ // [
    skipWs()
    if (text.charCodeAt(pos) === 0x5d) {
      pos++ // ]
      return
    }
    let index = 0
    for (;;) {
      parseValue(`${path}[${index}]`)
      index++
      skipWs()
      if (text.charCodeAt(pos) === 0x2c) {
        pos++ // ,
        continue
      }
      if (text.charCodeAt(pos) === 0x5d) pos++ // ]
      return
    }
  }

  skipWs()
  parseValue('')
  return duplicates
}

/* --- strict structural validation --------------------------------------------------------------- */

const TOP_FIELDS = new Set(['schemaVersion', 'profiles'])
const PROFILE_FIELDS = new Set(['agent', 'model', 'effort'])

function validateProfileRule(
  rule: unknown,
  path: string,
  issues: WorkerRoutesValidationIssue[],
): WorkerRouteProfile | null {
  if (!isPlainObject(rule)) {
    issues.push({ path, code: 'wrong_type', message: 'profile 必须是对象' })
    return null
  }
  let bad = false
  for (const key of Object.keys(rule)) {
    if (!PROFILE_FIELDS.has(key)) {
      issues.push({ path: `${path}.${key}`, code: 'unknown_field', message: `未知字段「${key}」` })
      bad = true
    }
  }

  let agent: string | undefined
  if (!('agent' in rule)) {
    issues.push({ path: `${path}.agent`, code: 'wrong_type', message: '缺少 agent' })
    bad = true
  } else if (typeof rule.agent !== 'string') {
    issues.push({ path: `${path}.agent`, code: 'wrong_type', message: 'agent 必须是字符串' })
    bad = true
  } else {
    const before = issues.length
    checkToken(rule.agent, 'agent', (draft) => issues.push({ path: `${path}.agent`, ...draft }))
    if (issues.length > before) bad = true
    else if (rule.agent !== rule.agent.toLowerCase()) {
      issues.push({ path: `${path}.agent`, code: 'wrong_type', message: 'agent 必须使用规范的小写 ID' })
      bad = true
    } else agent = rule.agent
  }

  // Empty optionals are omitted only when the string is exactly empty; whitespace/control-only values
  // are a mistake and are rejected instead of silently dropped.
  let model: string | undefined
  if ('model' in rule && rule.model !== undefined) {
    const value = rule.model
    if (typeof value !== 'string') {
      issues.push({ path: `${path}.model`, code: 'wrong_type', message: 'model 必须是字符串' })
      bad = true
    } else if (value !== '') {
      const before = issues.length
      checkModel(value, (draft) => issues.push({ path: `${path}.model`, ...draft }))
      if (issues.length > before) bad = true
      else model = value
    }
  }

  let effort: string | undefined
  if ('effort' in rule && rule.effort !== undefined) {
    const value = rule.effort
    if (typeof value !== 'string') {
      issues.push({ path: `${path}.effort`, code: 'wrong_type', message: 'effort 必须是字符串' })
      bad = true
    } else if (value !== '') {
      const before = issues.length
      checkToken(value, 'effort', (draft) => issues.push({ path: `${path}.effort`, ...draft }))
      if (issues.length > before) bad = true
      else effort = value
    }
  }

  if (effort && !model) {
    issues.push({ path: `${path}.effort`, code: 'effort_without_model', message: 'effort 仅在 model 存在时合法' })
    bad = true
  }
  if (agent !== undefined && isWorkerRouteVariantEffortConflict({ agent, model, effort })) {
    issues.push({
      path: `${path}.effort`,
      code: 'variant_effort_conflict',
      message: WORKER_ROUTE_VARIANT_EFFORT_MESSAGE,
    })
    bad = true
  }

  if (bad || agent === undefined) return null
  const normalized: WorkerRouteProfile = { agent }
  if (model !== undefined) normalized.model = model
  if (effort !== undefined) normalized.effort = effort
  return normalized
}

function validateParsed(
  value: unknown,
  duplicates: Array<{ path: string; key: string }>,
): WorkerRoutesValidationResult {
  const issues: WorkerRoutesValidationIssue[] = []
  for (const dup of duplicates) {
    issues.push({ path: dup.path, code: 'duplicate_key', message: `重复的键「${dup.key}」` })
  }

  if (!isPlainObject(value)) {
    issues.push({ path: '', code: 'wrong_type', message: '根节点必须是 JSON 对象' })
    return { ok: false, issues }
  }

  for (const key of Object.keys(value)) {
    if (!TOP_FIELDS.has(key)) issues.push({ path: key, code: 'unknown_field', message: `未知字段「${key}」` })
  }

  const schemaVersion = value.schemaVersion
  if (!('schemaVersion' in value)) {
    issues.push({ path: 'schemaVersion', code: 'wrong_type', message: '缺少 schemaVersion' })
  } else if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion)) {
    issues.push({ path: 'schemaVersion', code: 'wrong_type', message: 'schemaVersion 必须是整数' })
  } else if (schemaVersion > WORKER_ROUTES_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', code: 'unknown_version', message: 'schemaVersion 高于当前支持版本，禁止写入' })
  } else if (schemaVersion < WORKER_ROUTES_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', code: 'wrong_type', message: '不支持的 schemaVersion' })
  }

  const normalizedProfiles: Record<string, WorkerRouteProfile> = Object.create(null)
  if (!('profiles' in value)) {
    issues.push({ path: 'profiles', code: 'wrong_type', message: '缺少 profiles' })
  } else if (!isPlainObject(value.profiles)) {
    issues.push({ path: 'profiles', code: 'wrong_type', message: 'profiles 必须是对象' })
  } else {
    const names = Object.keys(value.profiles)
    if (names.length === 0) {
      issues.push({ path: 'profiles', code: 'missing_default', message: 'profiles 不能为空，必须含 default' })
    }
    if (!names.includes('default')) {
      issues.push({ path: 'profiles', code: 'missing_default', message: '必须恰有一条 default profile' })
    }
    for (const name of names) {
      const profilePath = `profiles.${name}`
      const problem = validateWorkerRouteProfileName(name) // shared single source of truth
      if (problem) issues.push({ path: profilePath, ...PROFILE_NAME_PROBLEM[problem] })
      const normalized = validateProfileRule(value.profiles[name], profilePath, issues)
      if (normalized) normalizedProfiles[name] = normalized
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  const document: WorkerRoutesDocument = { schemaVersion: WORKER_ROUTES_SCHEMA_VERSION, profiles: normalizedProfiles }
  return { ok: true, document, issues }
}

function isUnsupportedVersion(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    typeof value.schemaVersion === 'number' &&
    Number.isInteger(value.schemaVersion) &&
    value.schemaVersion > WORKER_ROUTES_SCHEMA_VERSION
  )
}

/**
 * Strictly validate a raw worker-routes document. Synchronous and pure: accepts raw file text (JSON
 * syntax + duplicate keys checked) or an already-parsed object; returns a normalized document plus
 * every issue.
 */
export function validateWorkerRoutes(raw: unknown): WorkerRoutesValidationResult {
  let value: unknown
  let duplicates: Array<{ path: string; key: string }> = []
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown
    } catch {
      return { ok: false, issues: [{ path: '', code: 'wrong_type', message: '不是合法的 JSON 文本' }] }
    }
    duplicates = scanDuplicateKeys(raw)
  } else {
    value = raw
  }
  return validateParsed(value, duplicates)
}

/* --- parse (memoized by exact-byte digest) ------------------------------------------------------ */

let memoRevision: string | undefined
let memoResult: ReadWorkerRoutesFileResult | undefined

function doInterpret(bytes: Buffer, revision: string): ReadWorkerRoutesFileResult {
  let raw: string
  try {
    raw = TEXT_DECODER.decode(bytes)
  } catch {
    return {
      exists: true,
      revision,
      validation: { ok: false, issues: [{ path: '', code: 'wrong_type', message: '文件不是合法的 UTF-8' }] },
      corrupt: true,
      unsupportedVersion: false,
    }
  }
  let value: unknown
  let duplicates: Array<{ path: string; key: string }>
  try {
    value = JSON.parse(raw) as unknown
    duplicates = scanDuplicateKeys(raw)
  } catch {
    return {
      exists: true,
      revision,
      raw,
      validation: { ok: false, issues: [{ path: '', code: 'wrong_type', message: '文件不是合法的 JSON' }] },
      corrupt: true,
      unsupportedVersion: false,
    }
  }
  const unsupportedVersion = isUnsupportedVersion(value)
  const validation = validateParsed(value, duplicates)
  return {
    exists: true,
    revision,
    raw,
    document: validation.ok ? validation.document : undefined,
    validation,
    corrupt: false,
    unsupportedVersion,
  }
}

function interpretBytes(bytes: Buffer): ReadWorkerRoutesFileResult {
  const revision = sha256Hex(bytes)
  if (memoResult !== undefined && memoRevision === revision) return memoResult
  const result = doInterpret(bytes, revision)
  memoRevision = revision
  memoResult = result
  return result
}

function readWorkerRoutesFileSync(path: string): ReadWorkerRoutesFileResult {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return ABSENT_RESULT()
    throw error
  }
  return interpretBytes(bytes)
}

/* --- trusted-root path safety ------------------------------------------------------------------- */

/** The one fixed location for a host `userData` anchor: `<userData>/plugins-data/<PLUGIN_KEY>/…`. */
function fixedWorkerRoutesFilePath(dataDir: string): string {
  return join(resolve(dataDir), WORKER_ROUTES_DATA_SUBDIR, PLUGIN_KEY, WORKER_ROUTES_FILE_NAME)
}

function statOrUndefined(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Verify (and, when `create`, build) the directory chain from the trusted anchor to `filePath` level by
 * level: every existing level must be a real directory that is not a symlink, and the final target (if
 * it exists) must be a regular file. When `requireFixedSuffix` the target must be exactly the fixed
 * `userData/plugins-data/<PLUGIN_KEY>/worker-routes.json`. Returns `'present'` when the leaf exists,
 * otherwise `'absent'`; any unsafe path throws.
 */
function assertTrustedPath(
  anchorDir: string,
  filePath: string,
  options: { create: boolean; requireFixedSuffix: boolean },
): 'present' | 'absent' {
  const anchorAbs = resolve(anchorDir)
  const targetAbs = resolve(filePath)
  if (options.requireFixedSuffix && targetAbs !== fixedWorkerRoutesFilePath(anchorDir)) {
    throw new Error('路径不是固定数据后缀')
  }

  let anchorStat = statOrUndefined(anchorAbs)
  if (!anchorStat) {
    if (!options.create) return 'absent'
    mkdirSync(anchorAbs, { recursive: true })
    anchorStat = statOrUndefined(anchorAbs)
  }
  if (!anchorStat || !anchorStat.isDirectory() || anchorStat.isSymbolicLink()) {
    throw new Error('数据目录不是受信真实目录')
  }

  const rel = relative(anchorAbs, targetAbs)
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error('路径越出受信目录')
  }
  const segments = rel.split(sep)
  let current = anchorAbs
  for (let index = 0; index < segments.length; index++) {
    current = join(current, segments[index])
    const isLeaf = index === segments.length - 1
    let stat = statOrUndefined(current)
    if (!stat) {
      if (isLeaf) return 'absent'
      if (!options.create) return 'absent'
      mkdirSync(current) // one level at a time under the verified anchor
      stat = statOrUndefined(current)
    }
    if (!stat) throw new Error('路径创建失败')
    if (stat.isSymbolicLink()) throw new Error('路径含符号链接')
    if (isLeaf) {
      if (!stat.isFile()) throw new Error('正本不是普通文件')
      return 'present'
    }
    if (!stat.isDirectory()) throw new Error('路径含非目录')
  }
  return 'absent'
}

function anchorFor(options: { dataDir?: string }, path: string): { anchor: string; requireFixedSuffix: boolean } {
  if (options.dataDir !== undefined) return { anchor: resolve(options.dataDir), requireFixedSuffix: true }
  return { anchor: dirname(resolve(path)), requireFixedSuffix: false }
}

/**
 * Read the local worker-routes file: exact bytes → revision, strict UTF-8 decode + validation, and
 * explicit `corrupt` / `unsupportedVersion` flags. A missing file is `exists:false` with `absent`; an
 * unsafe path (symlink / non-regular / outside the trusted root) and other I/O errors propagate.
 */
export async function readWorkerRoutesFile(
  path: string,
  options: ReadWorkerRoutesFileOptions = {},
): Promise<ReadWorkerRoutesFileResult> {
  const { anchor, requireFixedSuffix } = anchorFor(options, path)
  if (assertTrustedPath(anchor, path, { create: false, requireFixedSuffix }) === 'absent') return ABSENT_RESULT()
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return ABSENT_RESULT()
    throw error
  }
  return interpretBytes(bytes)
}

/* --- full write helpers ------------------------------------------------------------------------- */

function writeAllSync(fd: number, data: Buffer): void {
  let offset = 0
  while (offset < data.length) {
    const written = writeSync(fd, data, offset, data.length - offset)
    if (!(written > 0)) throw new Error('写入未推进')
    offset += written
  }
}

function readFileTextSyncOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function parseLockRecord(text: string | null): WorkerRoutesLockRecord | null {
  if (text === null) return null
  try {
    const value = JSON.parse(text) as unknown
    return isWorkerRoutesLockRecord(value) ? value : null
  } catch {
    return null
  }
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // already gone
  }
}

/**
 * Create an exclusive lock file (`wx`, `0600`), write its record fully, fsync and verify its size. On
 * any failure only the file this call created is removed, then the error is rethrown (EEXIST is passed
 * through untouched so callers can branch).
 */
function createLockFileSync(lockPath: string, record: Buffer, failFsync: boolean): void {
  const fd = openSync(lockPath, 'wx', 0o600)
  try {
    writeAllSync(fd, record)
    if (failFsync) throw new Error('模拟锁 fsync 失败')
    fsyncSync(fd)
    if (fstatSync(fd).size !== record.length) throw new Error('锁文件写入不完整')
  } catch (error) {
    try {
      closeSync(fd)
    } catch {
      // ignore
    }
    safeUnlink(lockPath)
    throw error
  }
  closeSync(fd)
}

/* --- lock + atomic write ------------------------------------------------------------------------ */

/** A pid is dead ONLY when kill(0) reports ESRCH; EPERM and every other error are treated as alive. */
const DEFAULT_IS_PID_ALIVE = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return codeOf(error) !== 'ESRCH'
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type HeldLock = { release: () => Promise<void> }

type ResolvedOptions = {
  host: string
  isPidAlive: (pid: number) => boolean
  now: () => number
  token: () => string
  lockWaitMs: number
  lockRetryMs: number
  faults: NonNullable<SaveWorkerRoutesAtomicOptions['faults']>
  actor: WorkerRoutesLockRecord['actor']
}

const LOCK_ACTOR: WorkerRoutesLockRecord['actor'] = 'desktop'

function makeRecord(resolved: ResolvedOptions): WorkerRoutesLockRecord {
  return {
    pid: process.pid,
    host: resolved.host,
    token: resolved.token(),
    acquiredAt: resolved.now(),
    actor: resolved.actor,
  }
}

type GuardOutcome = { state: 'held'; release: () => void } | { state: 'busy' } | { state: 'retry' }

/**
 * Acquire the reclaimer guard, or safely recover it when its own holder is same-host and confirmed dead
 * (ESRCH). Recovery is single-winner by an exclusive `.recover` MUTEX created with `wx` (O_EXCL): only
 * the holder may remove the dead guard, and it re-reads the guard inside the critical section so a guard
 * that became a LIVE holder between observation and action is never removed. We never MOVE a guard with
 * `rename` (moving a live guard is exactly what opened the double-winner window). A `.recover` mutex
 * left behind by a DEAD same-host holder (a crash mid-recovery) is reclaimed so a single crash can never
 * become a permanent mutual exclusion: only the exact confirmed-dead record is unlinked, and that branch
 * never reads or unlinks the guard. A LIVE, cross-host or unreadable `.recover` is never broken; it is
 * bounded-waited upstream and, if it persists to the deadline, the whole save refuses. A guard that is
 * alive, cross-host, unreadable or changed is never deleted.
 */
function tryObtainGuard(guardPath: string, resolved: ResolvedOptions): GuardOutcome {
  const record = makeRecord(resolved)
  const recordText = JSON.stringify(record)
  try {
    createLockFileSync(guardPath, Buffer.from(recordText, 'utf8'), false)
    return {
      state: 'held',
      release: () => {
        if (readFileTextSyncOrNull(guardPath) === recordText) safeUnlink(guardPath)
      },
    }
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error
  }

  const ctx = { host: resolved.host, isPidAlive: resolved.isPidAlive }
  const observed = parseLockRecord(readFileTextSyncOrNull(guardPath))
  if (!observed || !canReclaimWorkerRoutesLock(observed, ctx)) return { state: 'busy' }

  // Dead guard: serialize recovery with an exclusive `.recover` mutex. If a DIFFERENT process holds it
  // we return busy (bounded wait / deadline upstream). If the mutex itself was left behind by a dead
  // same-host holder (a crash mid-recovery) we reclaim only that exact stale record, so a crash can
  // never leave a permanent `.recover` that blocks every future save.
  const recoverPath = `${guardPath}${WORKER_ROUTES_RECOVER_LOCK_SUFFIX}`
  const recoverRecordText = JSON.stringify(makeRecord(resolved))
  try {
    createLockFileSync(recoverPath, Buffer.from(recoverRecordText, 'utf8'), false)
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error
    const staleRecover = parseLockRecord(readFileTextSyncOrNull(recoverPath))
    if (staleRecover && canReclaimWorkerRoutesLock(staleRecover, ctx)) {
      // Re-read and unlink ONLY the same confirmed-dead record; a fresh live `.recover` swapped in
      // between observation and action has a different token/pid and is left untouched.
      const confirmRecover = parseLockRecord(readFileTextSyncOrNull(recoverPath))
      if (confirmRecover && confirmRecover.token === staleRecover.token && confirmRecover.pid === staleRecover.pid) {
        safeUnlink(recoverPath)
      }
      return { state: 'retry' }
    }
    return { state: 'busy' }
  }
  try {
    const again = parseLockRecord(readFileTextSyncOrNull(guardPath))
    if (again && again.token === observed.token && again.pid === observed.pid && canReclaimWorkerRoutesLock(again, ctx)) {
      // Still the exact confirmed-dead record: remove it. Creation of the fresh guard is left to the
      // retry loop, which uses `wx` so only one process can become the new holder.
      safeUnlink(guardPath)
      return { state: 'retry' }
    }
    if (!again) return { state: 'retry' } // another recoverer already cleared it
    return { state: 'busy' } // a different (likely live) guard now exists — do not touch it
  } finally {
    if (readFileTextSyncOrNull(recoverPath) === recoverRecordText) safeUnlink(recoverPath)
  }
}

async function acquireLock(lockPath: string, resolved: ResolvedOptions): Promise<HeldLock | null> {
  const guardPath = `${lockPath}${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`
  const deadline = resolved.now() + resolved.lockWaitMs
  const reclaimCtx = { host: resolved.host, isPidAlive: resolved.isPidAlive }

  for (;;) {
    const record = makeRecord(resolved)
    const recordText = JSON.stringify(record)
    try {
      createLockFileSync(lockPath, Buffer.from(recordText, 'utf8'), resolved.faults.failLockFsync === true)
      return {
        release: async () => {
          if (readFileTextSyncOrNull(lockPath) === recordText) safeUnlink(lockPath)
        },
      }
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error
    }

    const mainRecord = parseLockRecord(readFileTextSyncOrNull(lockPath))
    if (mainRecord && canReclaimWorkerRoutesLock(mainRecord, reclaimCtx)) {
      const guard = tryObtainGuard(guardPath, resolved)
      if (guard.state === 'held') {
        try {
          const confirm = parseLockRecord(readFileTextSyncOrNull(lockPath))
          if (
            confirm &&
            confirm.token === mainRecord.token &&
            confirm.pid === mainRecord.pid &&
            canReclaimWorkerRoutesLock(confirm, reclaimCtx)
          ) {
            // Delete the confirmed-dead main lock ONLY while we still hold the guard and the record is
            // unchanged. A failed deletion (e.g. EPERM) must NOT be swallowed into an unbounded spin:
            // we fall through to the shared deadline backoff below, so every retry path honours the
            // same deadline and never blocks the event loop.
            try {
              unlinkSync(lockPath)
            } catch {
              // deletion failed; bounded retry via the deadline backoff below
            }
          }
        } finally {
          guard.release()
        }
      }
      // 'held' (handled above), 'retry' (guard recovered) and 'busy' (guard contended) all fall through
      // to the SAME deadline check + backoff — no path can skip the deadline or spin synchronously.
    }

    if (resolved.now() >= deadline) return null
    await sleep(Math.max(1, Math.min(resolved.lockRetryMs, deadline - resolved.now())))
  }
}

/** Transient rename errors (Windows AV/indexer windows) safe to retry; every other code fails at once. */
const RENAME_RETRYABLE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
/** Total attempts for {@link renameAtomicWithRetry} (first try + bounded retries). */
const RENAME_RETRY_MAX_ATTEMPTS = 5
const RENAME_RETRY_SLEEP_MS = 10
const RENAME_RETRY_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

/** Synchronous bounded sleep so the rename retry stays inside the already-synchronous atomic write. */
function renameSleepSync(ms: number): void {
  Atomics.wait(RENAME_RETRY_SLEEP_BUF, 0, 0, ms)
}

/**
 * Replaces `targetPath` with `tempPath` via `rename`, retrying a bounded number of times ONLY on
 * transient EPERM/EBUSY/EACCES (e.g. a scanner briefly holding the file). Any other error, and an
 * exhausted retry budget, is rethrown so the caller leaves the original bytes untouched and removes
 * only its own temp file. `faults.renameFailCodes` injects successive codes for the targeted tests.
 */
function renameAtomicWithRetry(tempPath: string, targetPath: string, faults: ResolvedOptions['faults']): void {
  const injected = faults.renameFailCodes ? [...faults.renameFailCodes] : []
  for (let attempt = 0; ; attempt++) {
    try {
      if (injected.length > 0) {
        const error: NodeJS.ErrnoException = new Error('模拟 rename 失败')
        error.code = injected.shift()
        throw error
      }
      renameSync(tempPath, targetPath)
      return
    } catch (error) {
      const code = codeOf(error)
      if (!code || !RENAME_RETRYABLE_CODES.has(code)) throw error
      if (attempt + 1 >= RENAME_RETRY_MAX_ATTEMPTS) throw error
      renameSleepSync(RENAME_RETRY_SLEEP_MS)
    }
  }
}

/**
 * Write `data` to `targetPath` through a same-directory exclusive temp file (`wx`, `0600`), fully and
 * fsynced, size-verified, then atomically `rename`d into place (bounded retry on transient
 * EPERM/EBUSY/EACCES). On any failure only the temp file this call actually created is removed.
 */
function writeAtomicSync(targetPath: string, data: Buffer, token: string, faults: ResolvedOptions['faults']): void {
  const tempPath = `${targetPath}.${process.pid}.${token}.tmp`
  let fd: number | undefined
  let created = false
  try {
    fd = openSync(tempPath, 'wx', 0o600)
    created = true
    writeAllSync(fd, data)
    if (faults.failDataFsync === true) throw new Error('模拟数据 fsync 失败')
    fsyncSync(fd)
    try {
      fchmodSync(fd, 0o600)
    } catch {
      // mode is already 0600 from creation
    }
    if (faults.truncateTempTo !== undefined) ftruncateSync(fd, faults.truncateTempTo)
    const size = fstatSync(fd).size
    closeSync(fd)
    fd = undefined
    if (size !== data.length) throw new Error('临时文件写入不完整')
    renameAtomicWithRetry(tempPath, targetPath, faults)
    try {
      const dirFd = openSync(dirname(targetPath), 'r')
      try {
        fsyncSync(dirFd)
      } finally {
        closeSync(dirFd)
      }
    } catch {
      // directory fsync is best effort (not supported everywhere)
    }
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // ignore
      }
    }
    if (created) safeUnlink(tempPath)
    throw error
  }
}

/**
 * Forced-CAS atomic save. Validates the document, verifies/builds the trusted path chain (anchored on
 * `dataDir` when given) BEFORE touching the lock, takes the lock, re-reads the current file UNDER the
 * lock and refuses when it is an unsupported version, any file failing full validation (corrupt, bad
 * UTF-8, structurally-invalid, duplicate-key — all preserved untouched), or a revision mismatch. Then
 * writes canonical bytes (`0600`, atomic rename) and always releases the lock / removes its own temp.
 */
export async function saveWorkerRoutesAtomic(
  request: SaveWorkerRoutesAtomicRequest,
  options: SaveWorkerRoutesAtomicOptions = {},
): Promise<SaveWorkerRoutesResult> {
  const validation = validateWorkerRoutes(request.document)
  if (!validation.ok || !validation.document) {
    return { ok: false, issues: validation.issues }
  }
  if (typeof request.expectedRevision !== 'string') {
    return { ok: false, conflict: 'revision_mismatch', message: '缺少 expectedRevision，拒绝写入' }
  }

  const resolved: ResolvedOptions = {
    host: options.host ?? hostname(),
    isPidAlive: options.isPidAlive ?? DEFAULT_IS_PID_ALIVE,
    now: options.now ?? Date.now,
    token: options.token ?? randomUUID,
    lockWaitMs: options.lockWaitMs ?? WORKER_ROUTES_LOCK_WAIT_MS,
    lockRetryMs: options.lockRetryMs ?? WORKER_ROUTES_LOCK_RETRY_MS,
    faults: options.faults ?? {},
    actor: options.actor ?? LOCK_ACTOR,
  }

  const { anchor, requireFixedSuffix } = anchorFor(options, request.path)
  const lockPath = `${request.path}.lock`

  try {
    assertTrustedPath(anchor, request.path, { create: true, requireFixedSuffix })
    assertTrustedPath(anchor, lockPath, { create: true, requireFixedSuffix: false })
  } catch (error) {
    // An out-of-root / symlinked path is refused and any existing original preserved: signal the
    // "current document is not trusted" conflict so callers keep the draft instead of retrying blindly.
    return { ok: false, conflict: 'corrupt_current', message: `写入失败：${error instanceof Error ? error.message : '路径不安全'}` }
  }

  let lock: HeldLock | null
  try {
    lock = await acquireLock(lockPath, resolved)
  } catch (error) {
    return { ok: false, message: `获取写锁失败：${error instanceof Error ? error.message : '未知错误'}` }
  }
  if (!lock) return { ok: false, message: '获取写锁超时，请重试' }

  try {
    assertTrustedPath(anchor, request.path, { create: false, requireFixedSuffix })
    const current = readWorkerRoutesFileSync(request.path)
    if (current.exists) {
      if (current.unsupportedVersion) {
        return { ok: false, conflict: 'unsupported_version', message: '当前文件为未知版本，禁止写入' }
      }
      if (!current.validation.ok) {
        return { ok: false, conflict: 'corrupt_current', message: '当前文件未通过完整校验，已保留原件' }
      }
    }
    if (current.revision !== request.expectedRevision) {
      return { ok: false, conflict: 'revision_mismatch', message: 'revision 已变化，可能被其他写方更新' }
    }
    const data = Buffer.from(JSON.stringify(validation.document), 'utf8')
    writeAtomicSync(request.path, data, resolved.token(), resolved.faults)
    return { ok: true, revision: sha256Hex(data) }
  } catch (error) {
    return { ok: false, message: `写入失败：${error instanceof Error ? error.message : '未知错误'}` }
  } finally {
    await lock.release()
  }
}
