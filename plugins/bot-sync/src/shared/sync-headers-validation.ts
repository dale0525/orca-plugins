// The request-header rules Orca itself enforces, declared once and imported by both processes: the
// worker before it writes `sync-headers.json` or a Bot's tools file, and the panel so a save it
// already knows is invalid never reaches the worker. Header names and server names are attacker- or
// hand-edit-controlled strings, so every container keyed by one is created without a prototype:
// `obj['constructor']` must be `undefined`, not `Object`.
export const MAX_SYNC_HEADERS = 64
export const MAX_SYNC_HEADER_NAME = 256
/** Orca's own limit for one header value; a longer value makes it reject the whole tools file. */
export const MAX_SYNC_HEADER_VALUE = 4096
/** RFC 7230 `token`: the only characters Orca accepts as a header name. */
export const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

export type SyncHeadersValidation =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; message: string }

/** A plain object with no prototype, for anything keyed by a name that came from outside. */
export function emptyKeyedObject<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

/** Always an own, enumerable, writable property — never a prototype write for `__proto__`. */
export function setOwnKey<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

/** Reads only an own property, so `'toString'` or `'constructor'` never reaches a prototype. */
export function ownValue<T>(source: Record<string, T> | null | undefined, key: string): T | undefined {
  if (!source || !Object.hasOwn(source, key)) return undefined
  return source[key]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Mirrors the checks Orca applies before it accepts a Bot's tools file (`headers` is a record of
 * RFC 7230 tokens to strings of at most 4096 characters with no `\0`, `\r` or `\n`). A name is
 * trimmed and a duplicate that differs only in case is refused, because two rows that differ only in
 * case are one HTTP header and would be sent twice.
 */
export function validateSyncHeaders(input: unknown): SyncHeadersValidation {
  if (!isPlainObject(input)) return { ok: false, message: '请求头必须是键值对象' }
  const entries = Object.entries(input)
  if (entries.length > MAX_SYNC_HEADERS) {
    return { ok: false, message: `最多只能有 ${MAX_SYNC_HEADERS} 条请求头` }
  }
  const headers = emptyKeyedObject<string>()
  const seen = new Set<string>()
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim()
    if (key.length === 0) return { ok: false, message: '请求头名称不能为空' }
    if (key.length > MAX_SYNC_HEADER_NAME) {
      return { ok: false, message: `请求头名称「${key.slice(0, 32)}…」超过 ${MAX_SYNC_HEADER_NAME} 个字符` }
    }
    if (!HEADER_NAME_RE.test(key)) {
      return { ok: false, message: `请求头名称「${key}」含非法字符，只能使用字母、数字和 !#$%&'*+.^_\`|~-` }
    }
    const lower = key.toLowerCase()
    if (seen.has(lower)) return { ok: false, message: `请求头「${key}」重复（名称不区分大小写）` }
    seen.add(lower)
    if (typeof rawValue !== 'string') return { ok: false, message: `请求头「${key}」的值必须是字符串` }
    if (rawValue.length > MAX_SYNC_HEADER_VALUE) {
      return { ok: false, message: `请求头「${key}」的值超过 ${MAX_SYNC_HEADER_VALUE} 个字符` }
    }
    if (/[\0\r\n]/.test(rawValue)) {
      return { ok: false, message: `请求头「${key}」的值不能包含换行符或空字节` }
    }
    setOwnKey(headers, key, rawValue)
  }
  return { ok: true, headers }
}

/** A copy of a header map on a prototype-free object; unknown value types are dropped. */
export function copyHeaders(value: unknown): Record<string, string> {
  const headers = emptyKeyedObject<string>()
  if (!isPlainObject(value)) return headers
  for (const [key, header] of Object.entries(value)) {
    if (typeof header === 'string') setOwnKey(headers, key, header)
  }
  return headers
}
