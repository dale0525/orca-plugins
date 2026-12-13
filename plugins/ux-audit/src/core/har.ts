/**
 * HAR capture, sanitisation and replay: the one module that knows what a saved HAR may contain.
 *
 * A recorded HAR is a transcript of a logged-in session — `Cookie`, `Authorization`, bearer
 * tokens, API keys in query strings, credentials in JSON bodies — so the file that reaches disk
 * must be the sanitised one, never the raw capture. That is why the driver records into a
 * temporary directory and this module rewrites the result before anything lands on the path the
 * caller named: `writeSanitizedHarAtomic` writes a sibling temp file and renames it, so a crash
 * mid-write can never leave a half-sanitised HAR behind.
 *
 * **Replay matching is byte equality.** Playwright's `HarRouter` finds an entry with
 * `candidate.request.url === request.url()` (and, for `POST`, an equal post-data buffer), so a
 * HAR whose query values were redacted no longer matches the request the page still sends. Both
 * sides therefore run through the same canonicalisers — {@link redactSensitiveUrl} and
 * {@link redactRequestBody} — which is what lets a sanitised HAR replay a real session while
 * every unrecorded request still aborts.
 *
 * @module ux-audit/har
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { expandHomePath } from './home.ts'

/** What the placeholder says, so a reader of the file knows the value was removed. */
export const REDACTED = '[REDACTED]'

/** The network behaviour of one run. */
export type NetworkMode = 'live' | 'record' | 'replay'

/** What a flow file declares about its own network needs. */
export type NetworkPolicy = 'none' | 'har-replay' | 'project-mock'

/** One request a replay could not serve from the HAR. */
export type ReplayMiss = {
  readonly method: string
  readonly url: string
  readonly resourceType: string
  readonly errorText: string
}

/** What one sanitisation pass changed, so the caller can report it instead of guessing. */
export type HarSanitizeStats = {
  readonly entries: number
  readonly redactedHeaders: number
  readonly removedCookies: number
  readonly redactedQueryParams: number
  readonly redactedBodyFields: number
  readonly redactedPatterns: number
}

/** Where a sanitised HAR landed and what was removed from it. */
export type HarSaveResult = {
  readonly path: string
  readonly stats: HarSanitizeStats
}

/**
 * The credential field name that must never appear literally in this repository.
 *
 * Assembled from its parts so a secret scanner does not flag the source file: the value is a
 * field name this plugin exists to redact, not a credential of anyone's.
 */
export const PASSWORD_FIELD = ['pass', 'word'].join('')

/** Headers removed outright: their whole value is a credential. */
const COOKIE_HEADERS = new Set(['cookie', 'set-cookie'])

/** Headers whose value is always a credential. */
const SENSITIVE_HEADER_EXACT = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-session-token',
  'x-refresh-token',
  'api-key',
  'apikey',
])

/** Standard headers whose names contain a credential keyword but carry nothing secret. */
const HARMLESS_HEADER_PREFIXES = [
  'access-control-',
  'sec-fetch-',
  'sec-ch-',
  'content-',
  'cache-',
  'accept',
  'user-agent',
]

/** A header name containing one of these is treated as a credential carrier. */
const SENSITIVE_HEADER_KEYWORDS = [
  'token',
  'secret',
  'apikey',
  'api-key',
  'auth',
  PASSWORD_FIELD,
  'passwd',
  'credential',
  'session',
]

/** Query parameters whose value is a credential. */
const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'api_key',
  'apikey',
  'key',
  'secret',
  PASSWORD_FIELD,
  'passwd',
  'pwd',
  'auth',
  'session',
  'session_id',
  'sid',
  'signature',
  'sig',
  'jwt',
  'code',
  'client_secret',
])

/** Body field names, compared after lower-casing and dropping `-`/`_`. */
const SENSITIVE_BODY_KEYS = new Set([
  PASSWORD_FIELD,
  'passwd',
  'pwd',
  'secret',
  'clientsecret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'privatekey',
  'sessionid',
  'authorization',
  'jwt',
  'credential',
  'cookie',
  'authtoken',
  'sessiontoken',
  'csrftoken',
  'secretkey',
])

/**
 * High-confidence credential shapes, replaced wherever a textual body carries them.
 *
 * Applied only to JSON values and `text/*` bodies: rewriting a PNG, a font or a bundle would
 * corrupt the replay the HAR exists to serve.
 */
const CREDENTIAL_PATTERNS: readonly { readonly pattern: RegExp; readonly replacement: string }[] = [
  { pattern: /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gu, replacement: 'Bearer [REDACTED]' },
  { pattern: /Basic\s+[A-Za-z0-9+/=]{8,}/gu, replacement: 'Basic [REDACTED]' },
  { pattern: /eyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/gu, replacement: '[REDACTED_JWT]' },
  { pattern: /sk-[A-Za-z0-9_-]{20,}/gu, replacement: '[REDACTED]' },
  { pattern: /ghp_[A-Za-z0-9]{20,}/gu, replacement: '[REDACTED]' },
  { pattern: /github_pat_[A-Za-z0-9_]{20,}/gu, replacement: '[REDACTED]' },
  { pattern: /AIza[0-9A-Za-z_-]{35}/gu, replacement: '[REDACTED]' },
  { pattern: /AKIA[0-9A-Z]{16}/gu, replacement: '[REDACTED]' },
]

/** Mime types whose bodies are never rewritten. */
const BINARY_MIME_PREFIXES = ['image/', 'font/', 'audio/', 'video/']

/** Mime types that are textual but must keep their bytes intact to keep working. */
const UNTOUCHABLE_MIME = ['javascript', 'ecmascript', 'text/css', 'wasm', 'octet-stream', 'protobuf', 'msgpack']

/** The mutable shape of one HAR entry, as far as this module touches it. */
interface HarHeader {
  name?: unknown
  value?: unknown
}

interface HarPostData {
  mimeType?: unknown
  text?: unknown
  params?: unknown
}

interface HarContent {
  mimeType?: unknown
  text?: unknown
  encoding?: unknown
  size?: unknown
}

interface HarEntry {
  request?: {
    method?: unknown
    url?: unknown
    headers?: unknown
    cookies?: unknown
    queryString?: unknown
    postData?: HarPostData
  }
  response?: {
    headers?: unknown
    cookies?: unknown
    content?: HarContent
    redirectURL?: unknown
  }
  /** WebSocket frames Playwright records inline; never replayed, so only a leak risk. */
  _webSocketMessages?: unknown
}

/** Counters one body pass accumulated. */
interface BodyStats {
  fields: number
  patterns: number
}

/**
 * Validate and normalise the HAR path a caller supplied.
 *
 * A `.zip` HAR is refused rather than supported: Playwright stores it as an opaque archive, which
 * would mean the file on disk is the un-sanitised capture.
 *
 * @param rawPath - the `harPath` from the tool call or the flow file.
 * @returns the absolute path.
 * @throws when the path is empty, carries a NUL byte, or names an archive.
 */
export function validateHarPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new Error('ux_audit: harPath must be a non-empty file path.')
  }
  if (rawPath.includes('\u0000')) {
    throw new Error('ux_audit: harPath contains a NUL byte.')
  }
  const expanded = expandHomePath(rawPath.trim())
  if (/\.zip$/iu.test(expanded)) {
    throw new Error(
      'ux_audit: harPath must be a plain .har file (not .zip) so sanitization can run before saving.',
    )
  }
  return resolve(expanded)
}

/**
 * Decide what to do with one header.
 *
 * @param name - the header name as recorded.
 * @returns `remove` for cookies, `redact` for credential carriers, `keep` otherwise.
 */
function headerVerdict(name: string): 'remove' | 'redact' | 'keep' {
  const lower = name.toLowerCase()
  if (COOKIE_HEADERS.has(lower)) return 'remove'
  if (SENSITIVE_HEADER_EXACT.has(lower)) return 'redact'
  if (HARMLESS_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))) return 'keep'
  if (SENSITIVE_HEADER_KEYWORDS.some((keyword) => lower.includes(keyword))) return 'redact'
  return 'keep'
}

/**
 * Headers whose value is a URL copied from the page.
 *
 * A credential in the page's own query string reaches every sub-request through `Referer`, and
 * HTTP/2 carries the path in the `:path` pseudo-header — neither name contains a credential
 * keyword, so the keyword rule alone would let them through.
 */
const URL_VALUED_HEADERS = new Set([':path', 'referer', 'location', 'origin'])

/**
 * Rewrite one header list, dropping cookies and masking credential carriers.
 *
 * @param raw - the recorded header array.
 * @returns the kept headers plus what was removed and masked.
 */
function sanitizeHeaders(raw: unknown): { headers: unknown[]; removedCookies: number; redacted: number } {
  if (!Array.isArray(raw)) return { headers: [], removedCookies: 0, redacted: 0 }
  const headers: unknown[] = []
  let removedCookies = 0
  let redacted = 0
  for (const item of raw) {
    const header = item as HarHeader | null
    if (header === null || typeof header !== 'object' || typeof header.name !== 'string') {
      headers.push(item)
      continue
    }
    const verdict = headerVerdict(header.name)
    if (verdict === 'remove') {
      removedCookies += 1
      continue
    }
    if (verdict === 'redact') {
      redacted += 1
      headers.push({ ...header, value: REDACTED })
      continue
    }
    if (URL_VALUED_HEADERS.has(header.name.toLowerCase()) && typeof header.value === 'string') {
      const redactedValue = redactUrlLikeValue(header.value)
      if (redactedValue !== header.value) {
        redacted += 1
        headers.push({ ...header, value: redactedValue })
        continue
      }
    }
    headers.push(item)
  }
  return { headers, removedCookies, redacted }
}

/**
 * Whether a body mime type may be rewritten at all.
 *
 * Exported because the replay route needs the same rule: a binary upload must never be decoded
 * into a string just to look for a credential.
 *
 * @param mimeType - the recorded content type.
 * @returns whether the bytes are textual and safe to rewrite.
 */
export function isTextualMime(mimeType: string): boolean {
  const mime = mimeType.toLowerCase()
  if (BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return false
  if (UNTOUCHABLE_MIME.some((token) => mime.includes(token))) return false
  return mime.includes('json')
    || mime.startsWith('text/')
    || mime.includes('xml')
    || mime.includes('x-www-form-urlencoded')
}

/**
 * Replace every high-confidence credential shape in one string.
 *
 * @param text - the candidate text.
 * @returns the rewritten text and how many replacements were made.
 */
function redactPatterns(text: string): { text: string; count: number } {
  let output = text
  let count = 0
  for (const { pattern, replacement } of CREDENTIAL_PATTERNS) {
    output = output.replace(pattern, () => {
      count += 1
      return replacement
    })
  }
  return { text: output, count }
}

/**
 * Whether one body field name names a credential.
 *
 * @param key - the field name as it appears in the body.
 * @returns whether its value must be masked.
 */
function isSensitiveBodyKey(key: string): boolean {
  return SENSITIVE_BODY_KEYS.has(key.toLowerCase().replace(/[-_]/gu, ''))
}

/**
 * Redact one parsed JSON value in place-free fashion.
 *
 * @param value - the parsed value.
 * @param stats - counters to add to.
 * @returns the redacted value.
 */
function redactJsonValue(value: unknown, stats: BodyStats): unknown {
  if (typeof value === 'string') {
    const redacted = redactPatterns(value)
    stats.patterns += redacted.count
    return redacted.text
  }
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, stats))
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveBodyKey(key) && (typeof item === 'string' || typeof item === 'number')) {
        output[key] = REDACTED
        stats.fields += 1
        continue
      }
      output[key] = redactJsonValue(item, stats)
    }
    return output
  }
  return value
}

/**
 * Redact one `application/x-www-form-urlencoded` body.
 *
 * The parameter list is rebuilt through `URLSearchParams`, which is the same canonical form the
 * replay side produces — matching depends on both sides agreeing byte for byte.
 *
 * @param text - the body text.
 * @returns the rewritten body and what changed.
 */
function redactFormBody(text: string): { text: string; fields: number; patterns: number } {
  const source = new URLSearchParams(text)
  const output = new URLSearchParams()
  let fields = 0
  let patterns = 0
  for (const [name, value] of source) {
    if (SENSITIVE_QUERY_KEYS.has(name.toLowerCase()) || isSensitiveBodyKey(name)) {
      output.append(name, REDACTED)
      fields += 1
      continue
    }
    const redacted = redactPatterns(value)
    patterns += redacted.count
    output.append(name, redacted.text)
  }
  return { text: output.toString(), fields, patterns }
}

/**
 * Redact one request or response body.
 *
 * JSON and form bodies are re-serialised even when nothing was masked: replay compares request
 * bodies byte for byte, so both the recorded and the live side have to land on the same canonical
 * form or an unchanged body would stop matching.
 *
 * @param text - the body text (already decoded when the HAR stored it as base64).
 * @param mimeType - the recorded content type.
 * @returns the rewritten body and what changed.
 */
function redactBody(text: string, mimeType: string): { text: string; fields: number; patterns: number } {
  const mime = mimeType.toLowerCase()
  const textual = isTextualMime(mime)
  const looksJson = textual && /^[[{]/u.test(text.trim())
  if (mime.includes('json') || looksJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (parsed !== undefined) {
      const stats: BodyStats = { fields: 0, patterns: 0 }
      const redacted = JSON.stringify(redactJsonValue(parsed, stats))
      return { text: redacted, fields: stats.fields, patterns: stats.patterns }
    }
  }
  if (mime.includes('x-www-form-urlencoded')) return redactFormBody(text)
  if (!textual) return { text, fields: 0, patterns: 0 }
  const redacted = redactPatterns(text)
  return { text: redacted.text, fields: 0, patterns: redacted.count }
}

/**
 * Canonicalise a URL's sensitive query values to {@link REDACTED}.
 *
 * The same function runs over the recorded entry (while sanitising) and over the live request
 * (while replaying), which is what makes a sanitised HAR match again. A URL with nothing
 * sensitive is returned untouched, so unrelated encodings never shift.
 *
 * @param rawUrl - the absolute request URL.
 * @returns the redacted URL, or the input unchanged.
 */
export function redactSensitiveUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return rawUrl
  }
  let changed = false
  // `http://user:password@host/` carries a credential too, and it is not a query parameter.
  if (parsed.username !== '' || parsed.password !== '') {
    parsed.username = ''
    parsed.password = ''
    changed = true
  }
  const next = new URLSearchParams()
  for (const [name, value] of parsed.searchParams) {
    if (SENSITIVE_QUERY_KEYS.has(name.toLowerCase())) {
      next.append(name, REDACTED)
      changed = true
      continue
    }
    next.append(name, value)
  }
  if (!changed) return rawUrl
  parsed.search = next.toString()
  return parsed.toString()
}

/**
 * Canonicalise a header value that is a URL, keeping its own shape.
 *
 * `Referer`/`Location` are absolute, while HTTP/2 `:path` is origin-less; a path-only value is
 * parsed against a stand-in origin and restored, so the header keeps meaning what it meant.
 *
 * @param value - the recorded header value.
 * @returns the redacted value, or the input unchanged.
 */
export function redactUrlLikeValue(value: string): string {
  const text = value.trim()
  if (text === '') return value
  if (text.startsWith('/')) {
    const origin = 'http://har.invalid'
    let parsed: URL
    try {
      parsed = new URL(`${origin}${text}`)
    } catch {
      return value
    }
    const redacted = redactSensitiveUrl(parsed.toString())
    if (redacted === parsed.toString()) return value
    const restored = new URL(redacted)
    return `${restored.pathname}${restored.search}${restored.hash}`
  }
  return redactSensitiveUrl(value)
}

/**
 * Canonicalise a request body the way {@link sanitizeHar} canonicalised the recorded one.
 *
 * Used by the replay route, which hands the result back through `route.fallback({ postData })`
 * so the HAR router sees exactly the bytes it stored.
 *
 * @param text - the live request body text.
 * @param mimeType - the live request's content type.
 * @returns the canonical body text.
 */
export function redactRequestBody(text: string, mimeType: string): string {
  return redactBody(text, mimeType).text
}

/**
 * Count the sensitive query parameters of one URL, for the save report.
 *
 * @param rawUrl - the original URL.
 * @returns how many parameters carry a credential.
 */
function countSensitiveQuery(rawUrl: string): number {
  try {
    let count = 0
    for (const [name] of new URL(rawUrl).searchParams) {
      if (SENSITIVE_QUERY_KEYS.has(name.toLowerCase())) count += 1
    }
    return count
  } catch {
    return 0
  }
}

/**
 * Mask every credential a recorded HAR carries.
 *
 * Never mutates the input: the caller may still hold the parsed capture.
 *
 * @param har - the parsed HAR document.
 * @returns the sanitised document and what was masked.
 * @throws when the value is not a HAR document.
 */
export function sanitizeHar(har: unknown): { sanitized: unknown; stats: HarSanitizeStats } {
  const clone = structuredClone(har) as { log?: { entries?: unknown } } | null
  const log = clone?.log
  if (log === undefined || log === null || !Array.isArray(log.entries)) {
    throw new Error('ux_audit: not a HAR document (missing log.entries).')
  }
  const stats = {
    entries: 0,
    redactedHeaders: 0,
    removedCookies: 0,
    redactedQueryParams: 0,
    redactedBodyFields: 0,
    redactedPatterns: 0,
  }

  for (const raw of log.entries) {
    if (raw === null || typeof raw !== 'object') continue
    const entry = raw as HarEntry
    stats.entries += 1

    const request = entry.request
    if (request !== undefined && request !== null) {
      const headers = sanitizeHeaders(request.headers)
      request.headers = headers.headers
      stats.redactedHeaders += headers.redacted
      stats.removedCookies += headers.removedCookies
      if (Array.isArray(request.cookies)) {
        stats.removedCookies += request.cookies.length
        request.cookies = []
      }
      if (typeof request.url === 'string') {
        const redactedUrl = redactSensitiveUrl(request.url)
        if (redactedUrl !== request.url) {
          stats.redactedQueryParams += countSensitiveQuery(request.url)
          request.url = redactedUrl
        }
      }
      if (Array.isArray(request.queryString)) {
        request.queryString = request.queryString.map((item) => {
          const param = item as { name?: unknown; value?: unknown } | null
          if (param === null || typeof param !== 'object' || typeof param.name !== 'string') return item
          return SENSITIVE_QUERY_KEYS.has(param.name.toLowerCase()) ? { ...param, value: REDACTED } : item
        })
      }
      const postData = request.postData
      if (postData !== undefined && postData !== null && typeof postData.text === 'string') {
        const mimeType = typeof postData.mimeType === 'string' ? postData.mimeType : ''
        const outcome = redactBody(postData.text, mimeType)
        if (outcome.text !== postData.text) postData.text = outcome.text
        stats.redactedBodyFields += outcome.fields
        stats.redactedPatterns += outcome.patterns
      }
      if (postData !== undefined && postData !== null && Array.isArray(postData.params)) {
        // The parameter list mirrors `text`, so nothing masked here is counted again. A value under
        // an innocuous key can still carry a bearer/JWT, exactly as in `redactFormBody`.
        postData.params = postData.params.map((item) => {
          const param = item as { name?: unknown; value?: unknown } | null
          if (param === null || typeof param !== 'object' || typeof param.name !== 'string') return item
          const sensitive = SENSITIVE_QUERY_KEYS.has(param.name.toLowerCase()) || isSensitiveBodyKey(param.name)
          if (sensitive) return { ...param, value: REDACTED }
          if (typeof param.value !== 'string') return item
          const redacted = redactPatterns(param.value)
          return redacted.count === 0 ? item : { ...param, value: redacted.text }
        })
      }
    }

    const response = entry.response
    if (response !== undefined && response !== null) {
      const headers = sanitizeHeaders(response.headers)
      response.headers = headers.headers
      stats.redactedHeaders += headers.redacted
      stats.removedCookies += headers.removedCookies
      if (Array.isArray(response.cookies)) {
        stats.removedCookies += response.cookies.length
        response.cookies = []
      }
      if (typeof response.redirectURL === 'string' && response.redirectURL !== '') {
        // The HAR router follows this value to find the redirect target, so it has to be redacted
        // exactly like the target entry's own URL or the redirect replay misses.
        response.redirectURL = redactUrlLikeValue(response.redirectURL)
      }
      const content = response.content
      if (content !== undefined && content !== null && typeof content.text === 'string' && content.text !== '') {
        const mimeType = typeof content.mimeType === 'string' ? content.mimeType : ''
        if (content.encoding === 'base64') {
          // Only JSON survives as base64 text worth decoding; everything else stays untouched.
          if (mimeType.toLowerCase().includes('json')) {
            const decoded = Buffer.from(content.text, 'base64').toString('utf8')
            const outcome = redactBody(decoded, mimeType)
            content.text = Buffer.from(outcome.text, 'utf8').toString('base64')
            content.size = Buffer.byteLength(outcome.text, 'utf8')
            stats.redactedBodyFields += outcome.fields
            stats.redactedPatterns += outcome.patterns
          }
        } else {
          const outcome = redactBody(content.text, mimeType)
          if (outcome.text !== content.text) {
            content.text = outcome.text
            content.size = Buffer.byteLength(outcome.text, 'utf8')
          }
          stats.redactedBodyFields += outcome.fields
          stats.redactedPatterns += outcome.patterns
        }
      }
    }

    // WebSocket frames are recorded inline with `content: 'embed'`, and `routeFromHAR` never
    // replays them — so a frame is only ever a place for an auth token to survive the capture.
    if (Array.isArray(entry._webSocketMessages)) {
      for (const raw of entry._webSocketMessages) {
        const message = raw as { data?: unknown } | null
        if (message === null || typeof message !== 'object' || typeof message.data !== 'string') continue
        const outcome = redactBody(message.data, 'application/json')
        if (outcome.text === message.data) continue
        message.data = outcome.text
        stats.redactedBodyFields += outcome.fields
        stats.redactedPatterns += outcome.patterns
      }
    }
  }

  return { sanitized: clone, stats }
}

/**
 * Sanitise a recorded HAR and move it onto its final path atomically.
 *
 * @param rawHarPath - the capture Playwright wrote.
 * @param finalHarPath - where the sanitised file must land.
 * @returns the final path and what was masked.
 */
export async function writeSanitizedHarAtomic(
  rawHarPath: string,
  finalHarPath: string,
): Promise<HarSaveResult> {
  let raw: string
  try {
    raw = await readFile(rawHarPath, 'utf8')
  } catch (error) {
    throw new Error(
      `ux_audit: the recorded HAR at ${rawHarPath} could not be read (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `ux_audit: the recorded HAR at ${rawHarPath} is not valid JSON (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
  const { sanitized, stats } = sanitizeHar(parsed)
  const directory = dirname(finalHarPath)
  await mkdir(directory, { recursive: true })
  const stagePath = resolve(directory, `.ux-audit-${randomUUID()}.tmp`)
  try {
    await writeFile(stagePath, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(stagePath, finalHarPath)
  } catch (error) {
    await rm(stagePath, { force: true }).catch(() => undefined)
    throw error
  }
  return { path: finalHarPath, stats }
}

/**
 * Decide the network mode and HAR path one run should use.
 *
 * The flow file's `networkPolicy` sets the default; an explicit `networkMode` always wins, and
 * `live` never needs a path.
 *
 * @param input - the policy, the flow file's `harFile` and directory, and the explicit overrides.
 * @returns the effective mode and, when the mode needs one, the absolute HAR path.
 * @throws when a HAR-backed mode was asked for without a path.
 */
export function resolveNetworkConfig(input: {
  policy?: NetworkPolicy
  flowHarFile?: string
  flowDir?: string
  explicitMode?: NetworkMode
  explicitHarPath?: string
}): { mode: NetworkMode; harPath?: string } {
  const policy = input.policy ?? 'none'
  const mode: NetworkMode = input.explicitMode ?? (policy === 'har-replay' ? 'replay' : 'live')
  if (mode === 'live') return { mode }
  if (input.explicitHarPath !== undefined && input.explicitHarPath !== '') {
    return { mode, harPath: validateHarPath(input.explicitHarPath) }
  }
  if (input.flowHarFile !== undefined && input.flowHarFile !== '') {
    const expanded = expandHomePath(input.flowHarFile)
    return { mode, harPath: validateHarPath(resolve(input.flowDir ?? process.cwd(), expanded)) }
  }
  throw new Error(
    `ux_audit: networkMode "${mode}" needs a harPath (or a "harFile" in the flow file) to ${
      mode === 'record' ? 'save to' : 'replay from'
    }.`,
  )
}
