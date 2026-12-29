// The mobile web board HTTP server: a zero-dependency `node:http` listener bound to 0.0.0.0 with
// strict Host/Origin hygiene, a static whitelist, a compact JSON API routed to injected handlers,
// and loopback-only protection for local machine-management routes.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_MOBILE_WEB_PORT,
  allowedHosts,
  addressScope,
  isAllowedOrigin,
  isHostAllowed,
  isLocalOnlyRoute,
  isLoopbackAddress,
  normalizeHostname,
  resolveRemoteAddress as defaultResolveRemoteAddress,
  splitHostHeader,
  type InterfacesMap,
} from './mobile-network.ts'
import {
  type WatchdogView,
} from './protocol.ts'

export const MAX_MOBILE_BODY_BYTES = 128 * 1024
export const MOBILE_HEADERS_TIMEOUT_MS = 10_000
export const MOBILE_REQUEST_TIMEOUT_MS = 30_000
export const MOBILE_PORT_ATTEMPTS = 10

const DEFAULT_STATIC_ROOT = fileURLToPath(new URL('./mobile/', import.meta.url))
const LOCAL_ONLY_MESSAGE = '该操作仅支持在本机 Orca 桌面端执行'
const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'"

/** An error the HTTP layer turns into `{ error, message }` with the given status. */
export class MobileHttpError extends Error {
  readonly status: number
  readonly code: string
  /** Extra JSON fields merged into the error body (e.g. a batch `conflicts[]` list). */
  readonly body?: Record<string, unknown>

  constructor(status: number, code: string, message: string, body?: Record<string, unknown>) {
    super(message)
    this.name = 'MobileHttpError'
    this.status = status
    this.code = code
    this.body = body
  }
}

/** The raw (non-JSON) response an avatar byte endpoint returns. */
export type MobileRawResponse = {
  status: number
  contentType?: string
  etag?: string
  cacheControl?: string
  body?: Uint8Array
}

export type MobileWebHandlers = {
  getSnapshot?(input: { selectedChatId?: string; refresh?: boolean }): unknown
  heartbeat?(): unknown
  getAvatar?(input: { botId: string }): unknown
  getAvatarBytes?(input: { botId: string; ifNoneMatch: string | null; fingerprint?: string | null }): MobileRawResponse
  getWorkerTranscript?(input: { dispatchId: string; limit: number }): unknown
  getWorkerApproval?(input: { dispatchId: string }): unknown
  denyWorkerApproval?(input: { dispatchId?: string; body: unknown }): unknown
  getNeedsYouContext?(input: {
    chatId: string
    source?: 'orchestrator' | 'downstream'
    limit?: number
    decisionId?: string
    itemNumber?: number
    includeOrchestratorBrief?: boolean
    includeEarlier?: boolean
    earlierBeforeIndex?: number
    earlierBeforeAnchor?: string
    earlierLimit?: number
  }): unknown
  getChatMessages?(input: { chatId: string; limit: number }): unknown
  sendChatMessage?(input: { chatId: string; text: unknown; clientRequestId?: unknown; now?: unknown }): unknown
  getChatDecision?(input: { chatId: string }): unknown
  answerChatDecision?(input: { chatId: string; body: unknown }): unknown
  createTodo?(body: unknown): unknown
  updateTodo?(input: { id: string; body: unknown }): unknown
  deleteTodo?(input: { id: string }): unknown
  startTodo?(input: { id: string }): unknown
  moveCard?(input: { cardId: string; toLane: unknown }): unknown
  inspectCleanup?(input: { cardId: string }): unknown
  executeCleanup?(input: { cardId: string; body: unknown }): unknown
  retryCloseChats?(input: { cardId: string }): unknown
  archiveCard?(input: { cardId: string; archived: boolean }): unknown
  getWatchdog?(): WatchdogView | { watchdog: WatchdogView }
  runWatchdogNow?(input?: unknown): unknown
  triggerWatchdogAction?(input: { alertId: unknown }): unknown
  delegateWatchdog?(input: { alertId: unknown }): unknown
  ignoreWatchdogAlert?(body: unknown): unknown
  restoreWatchdogIgnored?(input: { alertId?: unknown }): unknown
  getSettings?(): unknown
  saveSettings?(body: unknown): unknown
  listAgentClis?(input?: unknown): unknown
  runAgentCliAction?(body: unknown): unknown
  cancelAgentCliAction?(body: unknown): unknown
  openBoard?(): unknown
  openNode?(body: unknown): unknown
  focusNode?(body: unknown): unknown
  selectChat?(body: unknown): unknown
}

export type MobileWebDeps = {
  handlers: MobileWebHandlers
  version: string
  interfaces?: InterfacesMap | (() => InterfacesMap)
  hostname?: string | (() => string)
  extraHosts?: string[]
  staticRoot?: string
  logger?: (message: string) => void
  resolveRemoteAddress?: (request: IncomingMessage) => string | undefined
  port?: number
}

export type MobileWebServerOptions = MobileWebDeps & { port?: number }
export type MobileWebServer = {
  readonly port: number
  readonly url: string
  close(): Promise<void>
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

/** The candidate ports to try from the configured port, at most 10 and never past 65535. */
export function planMobileListenPort(
  configuredPort: number,
  attempts: number = MOBILE_PORT_ATTEMPTS,
): number[] {
  const base =
    Number.isInteger(configuredPort) && configuredPort >= 1024 && configuredPort <= 65535
      ? configuredPort
      : DEFAULT_MOBILE_WEB_PORT
  const count = Math.max(
    1,
    Math.min(
      Number.isInteger(attempts) && attempts > 0 ? Math.trunc(attempts) : MOBILE_PORT_ATTEMPTS,
      65535 - base + 1,
    ),
  )
  return Array.from({ length: count }, (_, index) => base + index)
}

const STATIC_FILES: Record<string, string> = {
  '/': 'index.html',
  '/app.js': 'app.js',
  '/mobile/markdown.js': 'markdown.js',
  '/app.css': 'app.css',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/sw.js': 'sw.js',
  '/icons/icon-192.png': 'icons/icon-192.png',
  '/icons/icon-512.png': 'icons/icon-512.png',
  '/icons/apple-touch-icon.png': 'icons/apple-touch-icon.png',
  '/apple-touch-icon.png': 'icons/apple-touch-icon.png',
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

function contentTypeOf(path: string): string {
  const match = /(\.[a-zA-Z0-9]+)$/.exec(path)
  return (match ? CONTENT_TYPES[match[1]!.toLowerCase()] : undefined) ?? 'application/octet-stream'
}

function decodePathname(raw: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const segments = decoded.split('/')
  if (segments.some((segment) => segment === '..' || segment === '.')) return null
  return decoded
}

function applySecurityHeaders(response: ServerResponse): void {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Content-Security-Policy', CSP)
  response.setHeader('X-Frame-Options', 'DENY')
}

function sendJson(
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  const text = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Content-Length', Buffer.byteLength(text))
  response.setHeader('Cache-Control', 'no-store')
  applySecurityHeaders(response)
  if (request.method === 'HEAD') response.end()
  else response.end(text)
}

function sendError(
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  code: string,
  message: string,
  body?: Record<string, unknown>,
): void {
  sendJson(request, response, status, body ? { error: code, message, ...body } : { error: code, message })
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const declared = Number(request.headers['content-length'])
    if (Number.isFinite(declared) && declared > MAX_MOBILE_BODY_BYTES) {
      // Drain the rejected body instead of resetting the socket, so the 413 response reaches the caller.
      request.resume()
      rejectBody(new MobileHttpError(413, 'request_too_large', '请求体过大（上限 128 KiB）'))
      return
    }
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const cleanup = (): void => {
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('error', onError)
      request.removeListener('aborted', onAborted)
      request.removeListener('close', onClose)
    }
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      rejectBody(error)
    }
    const onData = (chunk: Buffer | string): void => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.length
      if (total > MAX_MOBILE_BODY_BYTES) {
        chunks.length = 0
        request.resume()
        fail(new MobileHttpError(413, 'request_too_large', '请求体过大（上限 128 KiB）'))
        return
      }
      chunks.push(buffer)
    }
    const onEnd = (): void => {
      if (settled) return
      settled = true
      cleanup()
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text.length === 0) {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(text))
      } catch {
        rejectBody(new MobileHttpError(400, 'invalid_json', '请求体不是合法 JSON'))
      }
    }
    const onError = (): void => fail(new MobileHttpError(400, 'invalid_json', '读取请求体失败'))
    const onAborted = (): void =>
      fail(new MobileHttpError(400, 'request_aborted', '请求已中断'))
    const onClose = (): void => {
      if (!settled && !request.complete) onAborted()
    }
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('error', onError)
    request.on('aborted', onAborted)
    request.on('close', onClose)
  })
}

function requireHandler<K extends keyof MobileWebHandlers>(
  handlers: MobileWebHandlers,
  key: K,
): NonNullable<MobileWebHandlers[K]> {
  const handler = handlers[key]
  if (typeof handler !== 'function') {
    throw new MobileHttpError(404, 'not_found', '接口不存在')
  }
  return handler as NonNullable<MobileWebHandlers[K]>
}

type RouteDescriptor = {
  label: string
  write: boolean
  /** When true, `run` returns a {@link MobileRawResponse} of bytes instead of a JSON value. */
  raw?: boolean
  run(body: unknown): unknown | Promise<unknown>
}

function parseLimit(raw: string | null, fallback = 50): number {
  if (raw === null || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return fallback
  return Math.max(1, Math.min(100, Math.trunc(value)))
}

/** Whether an Origin header names the same host as the request's Host header (or a loopback proxy). */
function originMatchesHost(origin: string, hostHeader: string): boolean {
  let originHost: string
  try {
    originHost = normalizeHostname(new URL(origin.trim()).hostname)
  } catch {
    return false
  }
  const host = normalizeHostname(splitHostHeader(hostHeader).hostname)
  if (host.length === 0) return false
  if (originHost === host) return true
  // URL keeps IPv6 brackets; tolerate a bracketed/unbracketed spelling difference.
  if (originHost.replace(/^\[|\]$/g, '') === host.replace(/^\[|\]$/g, '')) return true
  // Tailscale Serve may rewrite Host to loopback while preserving the public Origin hostname.
  // `isAllowedOrigin` has already checked that the Origin hostname belongs to allowedHosts.
  return isLoopbackHostname(host)
}

function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (host === 'localhost') return true
  return isLoopbackAddress(host.replace(/^\[|\]$/g, ''))
}

function buildRoute(
  method: string,
  pathname: string,
  request: IncomingMessage,
  segments: string[],
  searchParams: URLSearchParams,
  handlers: MobileWebHandlers,
  deps: MobileWebDeps,
  port: number,
  assertLoopback: () => void,
): RouteDescriptor | null {
  const get = method === 'HEAD' ? 'GET' : method
  const queryRefresh = searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true'
  const queryLimitRaw = searchParams.get('limit')

  // Worker 路由配置只走桌面回环 RPC：这里绝不暴露任何手机 HTTP 写面。LAN 写请求直接 403
  // （local_only），本机写请求也仅落到 404（无此端点），避免手机端新增任何配置写入通道。
  if (pathname === '/api/worker-routes' || pathname.startsWith('/api/worker-routes/')) {
    if (method !== 'GET' && method !== 'HEAD') assertLoopback()
    return null
  }

  if (pathname === '/api/health' && get === 'GET') {
    return {
      label: 'GET /api/health',
      write: false,
      run: () => ({ ok: true, version: deps.version, port }),
    }
  }
  if (pathname === '/api/snapshot' && get === 'GET') {
    return {
      label: 'GET /api/snapshot',
      write: false,
      run: () => {
        const handler = requireHandler(handlers, 'getSnapshot')
        return handler({
          ...(searchParams.get('selectedChatId')
            ? { selectedChatId: searchParams.get('selectedChatId') as string }
            : {}),
          ...(queryRefresh ? { refresh: true } : {}),
        })
      },
    }
  }
  if (pathname === '/api/heartbeat' && get === 'GET') {
    return {
      label: 'GET /api/heartbeat',
      write: false,
      run: () => requireHandler(handlers, 'heartbeat')(),
    }
  }
  if (pathname === '/api/todo' && method === 'POST') {
    return {
      label: 'POST /api/todo',
      write: true,
      run: (body) => requireHandler(handlers, 'createTodo')(body),
    }
  }
  if (pathname === '/api/watchdog' && get === 'GET') {
    return {
      label: 'GET /api/watchdog',
      write: false,
      run: async () => {
        const result = await requireHandler(handlers, 'getWatchdog')()
        const watchdog =
          result && typeof result === 'object' && 'watchdog' in result
            ? (result as { watchdog: WatchdogView }).watchdog
            : (result as WatchdogView)
        return { ok: true, watchdog }
      },
    }
  }
  if (pathname === '/api/watchdog/run' && method === 'POST') {
    return {
      label: 'POST /api/watchdog/run',
      write: true,
      run: () => requireHandler(handlers, 'runWatchdogNow')(undefined),
    }
  }
  if (pathname === '/api/watchdog/action' && method === 'POST') {
    return {
      label: 'POST /api/watchdog/action',
      write: true,
      run: (body) =>
        requireHandler(handlers, 'triggerWatchdogAction')({ alertId: asRecord(body).alertId }),
    }
  }
  if (pathname === '/api/watchdog/delegate' && method === 'POST') {
    return {
      label: 'POST /api/watchdog/delegate',
      write: true,
      run: (body) => requireHandler(handlers, 'delegateWatchdog')({ alertId: asRecord(body).alertId }),
    }
  }
  if (pathname === '/api/watchdog/ignore' && method === 'POST') {
    return {
      label: 'POST /api/watchdog/ignore',
      write: true,
      run: (body) => requireHandler(handlers, 'ignoreWatchdogAlert')(body),
    }
  }
  if (pathname === '/api/watchdog/restore' && method === 'POST') {
    return {
      label: 'POST /api/watchdog/restore',
      write: true,
      run: (body) =>
        requireHandler(handlers, 'restoreWatchdogIgnored')({ alertId: asRecord(body).alertId }),
    }
  }

  // `/api/avatar/:botId?v=<fingerprint>` — raw `image/*` bytes, ETag + immutable cache, 304 support.
  if (segments.length === 3 && segments[0] === 'api' && segments[1] === 'avatar' && get === 'GET') {
    const botId = segments[2]!
    return {
      label: 'GET /api/avatar/:botId',
      write: false,
      raw: true,
      run: () => {
        const rawHeader = request.headers['if-none-match']
        const ifNoneMatch = typeof rawHeader === 'string' ? rawHeader : null
        if (typeof handlers.getAvatarBytes === 'function') {
          return handlers.getAvatarBytes({
            botId,
            ifNoneMatch,
            fingerprint: searchParams.get('v'),
          })
        }
        return requireHandler(handlers, 'getAvatar')({ botId })
      },
    }
  }

  // `/api/worker/:dispatchId/transcript?limit=N` — read-only, LAN/Tailscale-safe worker progress.
  if (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'worker' &&
    segments[3] === 'transcript' &&
    get === 'GET'
  ) {
    return {
      label: 'GET /api/worker/:dispatchId/transcript',
      write: false,
      run: () =>
        requireHandler(handlers, 'getWorkerTranscript')({
          dispatchId: segments[2]!,
          limit: parseLimit(queryLimitRaw, 20),
        }),
    }
  }

  // `/api/worker/:dispatchId/approval` — on-demand read-only permission-request lookup (in memory).
  if (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'worker' &&
    segments[3] === 'approval' &&
    get === 'GET'
  ) {
    return {
      label: 'GET /api/worker/:dispatchId/approval',
      write: false,
      run: () => requireHandler(handlers, 'getWorkerApproval')({ dispatchId: segments[2]! }),
    }
  }
  // `/api/worker/:dispatchId/deny` — reject one explicit permission request with a reason.
  if (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'worker' &&
    segments[3] === 'deny' &&
    method === 'POST'
  ) {
    return {
      label: 'POST /api/worker/:dispatchId/deny',
      write: true,
      run: (body) =>
        requireHandler(handlers, 'denyWorkerApproval')({
          dispatchId: segments[2]!,
          body,
        }),
    }
  }
  if (segments.length === 3 && segments[0] === 'api' && segments[1] === 'approval' && segments[2] === 'deny' && method === 'POST') {
    return {
      label: 'POST /api/approval/deny',
      write: true,
      run: (body) => requireHandler(handlers, 'denyWorkerApproval')({ body }),
    }
  }

  // `/api/chat/:chatId/{messages,send,decision}`
  if (segments.length === 4 && segments[0] === 'api' && segments[1] === 'chat') {
    const chatId = segments[2]!
    const action = segments[3]!
    if (action === 'messages' && get === 'GET') {
      return {
        label: 'GET /api/chat/:chatId/messages',
        write: false,
        run: () => requireHandler(handlers, 'getChatMessages')({ chatId, limit: parseLimit(queryLimitRaw, 50) }),
      }
    }
    if (action === 'send' && method === 'POST') {
      return {
        label: 'POST /api/chat/:chatId/send',
        write: true,
        run: (body) => {
          const record = asRecord(body)
          return requireHandler(handlers, 'sendChatMessage')({
            chatId,
            text: record.text,
            ...(record.clientRequestId !== undefined ? { clientRequestId: record.clientRequestId } : {}),
            ...(Object.prototype.hasOwnProperty.call(record, 'now') ? { now: record.now } : {}),
          })
        },
      }
    }
    if (action === 'decision' && get === 'GET') {
      return {
        label: 'GET /api/chat/:chatId/decision',
        write: false,
        run: () => requireHandler(handlers, 'getChatDecision')({ chatId }),
      }
    }
    if (action === 'decision' && method === 'POST') {
      return {
        label: 'POST /api/chat/:chatId/decision',
        write: true,
        run: (body) => requireHandler(handlers, 'answerChatDecision')({ chatId, body }),
      }
    }
    if (action === 'needs-you-context' && get === 'GET') {
      const sourceRaw = searchParams.get('source')
      const decisionIdRaw = searchParams.get('decisionId')
      const itemNumberRaw = searchParams.get('itemNumber')
      const includeBriefRaw = searchParams.get('includeOrchestratorBrief')
      const includeEarlierRaw = searchParams.get('includeEarlier')
      const earlierBeforeIndexRaw = searchParams.get('earlierBeforeIndex')
      const earlierBeforeAnchorRaw = searchParams.get('earlierBeforeAnchor')
      const earlierLimitRaw = searchParams.get('earlierLimit')
      return {
        label: 'GET /api/chat/:chatId/needs-you-context',
        write: false,
        run: () => {
          if (
            sourceRaw !== null &&
            sourceRaw !== '' &&
            sourceRaw !== 'orchestrator' &&
            sourceRaw !== 'downstream'
          ) {
            throw new MobileHttpError(400, 'invalid_source', '上下文来源无效')
          }
          const source =
            sourceRaw === 'downstream'
              ? ('downstream' as const)
              : sourceRaw === 'orchestrator'
                ? ('orchestrator' as const)
                : undefined
          let decisionId: string | undefined
          if (decisionIdRaw !== null && decisionIdRaw.trim() !== '') {
            decisionId = decisionIdRaw.trim()
          }
          let itemNumber: number | undefined
          if (itemNumberRaw !== null && itemNumberRaw.trim() !== '') {
            const parsed = Number(itemNumberRaw)
            if (!Number.isInteger(parsed) || parsed <= 0) {
              throw new MobileHttpError(400, 'invalid_item', '拍板项编号无效')
            }
            itemNumber = parsed
          }
          const includeOrchestratorBrief = includeBriefRaw === '1' || includeBriefRaw === 'true'
          const includeEarlier = includeEarlierRaw === '1' || includeEarlierRaw === 'true'
          let earlierBeforeIndex: number | undefined
          if (earlierBeforeIndexRaw !== null && earlierBeforeIndexRaw.trim() !== '') {
            const trimmed = earlierBeforeIndexRaw.trim()
            const parsed = Number(trimmed)
            if (!/^\d+$/u.test(trimmed) || !Number.isSafeInteger(parsed)) {
              throw new MobileHttpError(400, 'invalid_before_index', '更早对话游标无效')
            }
            earlierBeforeIndex = parsed
          }
          let earlierBeforeAnchor: string | undefined
          if (earlierBeforeAnchorRaw !== null && earlierBeforeAnchorRaw.trim() !== '') {
            const trimmedAnchor = earlierBeforeAnchorRaw.trim()
            if (!/^\d+:[0-9a-f]{8}(?::[0-9a-f]{8})?$/i.test(trimmedAnchor) || trimmedAnchor.length > 40) {
              throw new MobileHttpError(400, 'invalid_before_anchor', '更早对话锚点无效')
            }
            earlierBeforeAnchor = trimmedAnchor
          }
          let earlierLimit: number | undefined
          if (earlierLimitRaw !== null && earlierLimitRaw.trim() !== '') {
            const trimmed = earlierLimitRaw.trim()
            const parsed = Number(trimmed)
            if (!/^\d+$/u.test(trimmed) || !Number.isSafeInteger(parsed) || parsed < 1) {
              throw new MobileHttpError(400, 'invalid_limit', '更早对话条数无效')
            }
            earlierLimit = Math.min(50, parsed)
          }
          return requireHandler(handlers, 'getNeedsYouContext')({
            chatId,
            ...(source ? { source } : {}),
            ...(decisionId !== undefined ? { decisionId } : {}),
            ...(itemNumber !== undefined ? { itemNumber } : {}),
            limit: parseLimit(queryLimitRaw, 6),
            ...(includeOrchestratorBrief ? { includeOrchestratorBrief } : {}),
            ...(includeEarlier ? { includeEarlier } : {}),
            ...(earlierBeforeIndex !== undefined ? { earlierBeforeIndex } : {}),
            ...(earlierBeforeAnchor !== undefined ? { earlierBeforeAnchor } : {}),
            ...(earlierLimit !== undefined ? { earlierLimit } : {}),
          })
        },
      }
    }
  }

  // `/api/todo/:id` and `/api/todo/:id/start`
  if (segments.length === 3 && segments[0] === 'api' && segments[1] === 'todo') {
    const id = segments[2]!
    if (method === 'PATCH') {
      return {
        label: 'PATCH /api/todo/:id',
        write: true,
        run: (body) => requireHandler(handlers, 'updateTodo')({ id, body }),
      }
    }
    if (method === 'DELETE') {
      return {
        label: 'DELETE /api/todo/:id',
        write: true,
        run: () => requireHandler(handlers, 'deleteTodo')({ id }),
      }
    }
  }
  if (segments.length === 4 && segments[0] === 'api' && segments[1] === 'todo' && segments[3] === 'start' && method === 'POST') {
    return {
      label: 'POST /api/todo/:id/start',
      write: true,
      run: () => requireHandler(handlers, 'startTodo')({ id: segments[2]! }),
    }
  }

  // `/api/card/:cardId/{move,cleanup,retry-close-chats,archive}`
  if (segments.length === 4 && segments[0] === 'api' && segments[1] === 'card') {
    const cardId = segments[2]!
    const action = segments[3]!
    if (action === 'move' && method === 'POST') {
      return {
        label: 'POST /api/card/:cardId/move',
        write: true,
        run: (body) =>
          requireHandler(handlers, 'moveCard')({ cardId, toLane: asRecord(body).toLane }),
      }
    }
    if (action === 'cleanup' && get === 'GET') {
      return {
        label: 'GET /api/card/:cardId/cleanup',
        write: false,
        run: () => requireHandler(handlers, 'inspectCleanup')({ cardId }),
      }
    }
    if (action === 'cleanup' && method === 'POST') {
      return {
        label: 'POST /api/card/:cardId/cleanup',
        write: true,
        run: (body) => requireHandler(handlers, 'executeCleanup')({ cardId, body }),
      }
    }
    if (action === 'retry-close-chats' && method === 'POST') {
      return {
        label: 'POST /api/card/:cardId/retry-close-chats',
        write: true,
        run: () => requireHandler(handlers, 'retryCloseChats')({ cardId }),
      }
    }
    if (action === 'archive' && method === 'POST') {
      return {
        label: 'POST /api/card/:cardId/archive',
        write: true,
        run: (body) =>
          requireHandler(handlers, 'archiveCard')({ cardId, archived: asRecord(body).archived === true }),
      }
    }
  }

  // LOCAL_ONLY routes are only reachable once the loopback guard has passed.
  if (pathname === '/api/settings') {
    if (get === 'GET') {
      return {
        label: 'GET /api/settings',
        write: false,
        run: () => {
          assertLoopback()
          return requireHandler(handlers, 'getSettings')()
        },
      }
    }
    if (method === 'PUT') {
      return {
        label: 'PUT /api/settings',
        write: true,
        run: (body) => {
          assertLoopback()
          return requireHandler(handlers, 'saveSettings')(body)
        },
      }
    }
  }
  if (pathname === '/api/agent-clis' && get === 'GET') {
    return {
      label: 'GET /api/agent-clis',
      write: false,
      run: () => {
        assertLoopback()
        return requireHandler(handlers, 'listAgentClis')(undefined)
      },
    }
  }
  if (pathname === '/api/agent-clis/action' && method === 'POST') {
    return {
      label: 'POST /api/agent-clis/action',
      write: true,
      run: (body) => {
        assertLoopback()
        return requireHandler(handlers, 'runAgentCliAction')(body)
      },
    }
  }
  if (pathname === '/api/agent-clis/cancel' && method === 'POST') {
    return {
      label: 'POST /api/agent-clis/cancel',
      write: true,
      run: (body) => {
        assertLoopback()
        return requireHandler(handlers, 'cancelAgentCliAction')(body)
      },
    }
  }
  if (pathname === '/api/board/open' && method === 'POST') {
    return {
      label: 'POST /api/board/open',
      write: true,
      run: () => {
        assertLoopback()
        return requireHandler(handlers, 'openBoard')()
      },
    }
  }
  if ((pathname === '/api/open' || pathname === '/api/open-node') && method === 'POST') {
    return {
      label: 'POST /api/open',
      write: true,
      run: (body) => {
        assertLoopback()
        return requireHandler(handlers, 'openNode')(body)
      },
    }
  }
  if ((pathname === '/api/focus' || pathname === '/api/focus/node') && method === 'POST') {
    return {
      label: 'POST /api/focus',
      write: true,
      run: (body) => {
        assertLoopback()
        return requireHandler(handlers, 'focusNode')(body)
      },
    }
  }
  if (pathname === '/api/select-chat' && method === 'POST') {
    return {
      label: 'POST /api/select-chat',
      write: true,
      run: (body) => {
        assertLoopback()
        return requireHandler(handlers, 'selectChat')(body)
      },
    }
  }
  return null
}

/** Build the request listener for the mobile web server (usable directly in tests). */
export function createMobileWebHandler(
  deps: MobileWebDeps,
  port: number = deps.port ?? DEFAULT_MOBILE_WEB_PORT,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const logger = deps.logger ?? (() => undefined)
  const staticRoot = resolve(deps.staticRoot ?? DEFAULT_STATIC_ROOT)
  const resolveRemote = deps.resolveRemoteAddress ?? defaultResolveRemoteAddress

  const hostOptions = (): {
    interfaces?: InterfacesMap
    hostname?: string
    extraHosts?: string[]
  } => {
    const interfaces =
      typeof deps.interfaces === 'function' ? deps.interfaces() : deps.interfaces
    const hostname = typeof deps.hostname === 'function' ? deps.hostname() : deps.hostname
    return {
      ...(interfaces ? { interfaces } : {}),
      ...(hostname ? { hostname } : {}),
      ...(deps.extraHosts ? { extraHosts: deps.extraHosts } : {}),
    }
  }

  return async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const startedAt = Date.now()
    const method = (request.method ?? 'GET').toUpperCase()
    let label = 'request'
    const finishLog = (status: number): void => {
      logger(`mobile-web: ${method} ${label} -> ${status} (${Date.now() - startedAt}ms)`)
    }
    try {
      const rawUrl = request.url ?? '/'
      let parsedUrl: URL
      try {
        parsedUrl = new URL(rawUrl, `http://127.0.0.1:${port}`)
      } catch {
        throw new MobileHttpError(400, 'invalid_url', '请求地址无效')
      }
      const decodedPath = decodePathname(parsedUrl.pathname)
      if (decodedPath === null) {
        throw new MobileHttpError(404, 'not_found', '请求的路径不存在')
      }
      const pathname = decodedPath.length > 1 ? decodedPath.replace(/\/+$/, '') : decodedPath

      // Host / Origin / cross-site hygiene, computed from live interfaces on every request.
      const options = hostOptions()
      const hosts = allowedHosts(port, options)
      const hostHeader = typeof request.headers.host === 'string' ? request.headers.host : ''
      if (!isHostAllowed(hostHeader, hosts, port)) {
        throw new MobileHttpError(403, 'forbidden_host', '请求的 Host 不被允许')
      }
      const fetchSite = String(request.headers['sec-fetch-site'] ?? '').trim().toLowerCase()
      if (fetchSite === 'cross-site') {
        throw new MobileHttpError(403, 'forbidden_cross_site', '拒绝跨站请求')
      }
      const originHeader = typeof request.headers.origin === 'string' ? request.headers.origin : null
      if (originHeader !== null) {
        if (!isAllowedOrigin(originHeader, port, options)) {
          throw new MobileHttpError(403, 'forbidden_origin', '请求的 Origin 不被允许')
        }
        if (!originMatchesHost(originHeader, hostHeader)) {
          throw new MobileHttpError(403, 'forbidden_origin', '请求的 Origin 与 Host 不一致')
        }
      }

      const assertLoopback = (): void => {
        if (addressScope(resolveRemote(request)) !== 'loopback') {
          throw new MobileHttpError(403, 'local_only', LOCAL_ONLY_MESSAGE)
        }
      }
      // LOCAL_ONLY routes: pathname-based for every method (HEAD included), re-checked in handlers.
      if (isLocalOnlyRoute(method, pathname)) assertLoopback()

      // Static whitelist.
      if (method === 'GET' || method === 'HEAD') {
        let fileName = STATIC_FILES[pathname]
        if (!fileName && /^\/icons\/[A-Za-z0-9._-]+\.png$/.test(pathname)) {
          fileName = pathname.slice(1)
        }
        if (fileName) {
          label = `GET ${pathname === '/' ? '/' : '/static'}`
          const target = resolve(staticRoot, fileName)
          const rootPrefix = `${staticRoot}${sep}`
          if (target !== staticRoot && !target.startsWith(rootPrefix)) {
            throw new MobileHttpError(404, 'not_found', '请求的路径不存在')
          }
          let data: Buffer
          try {
            data = await readFile(target)
          } catch {
            throw new MobileHttpError(404, 'not_found', '请求的路径不存在')
          }
          const isVersioned = fileName === 'sw.js' || fileName === 'manifest.webmanifest'
          let bodyBuffer = data
          if (isVersioned) {
            const replaced = data.toString('utf8').replaceAll('__TASK_FLOW_VERSION__', deps.version)
            bodyBuffer = Buffer.from(replaced, 'utf8')
          }
          response.statusCode = 200
          response.setHeader('Content-Type', contentTypeOf(fileName))
          response.setHeader('Content-Length', bodyBuffer.length)
          response.setHeader('Cache-Control', 'no-cache')
          applySecurityHeaders(response)
          if (method === 'HEAD') response.end()
          else response.end(bodyBuffer)
          finishLog(200)
          return
        }
      }

      const segments = pathname.split('/').filter((segment) => segment.length > 0)
      const route = buildRoute(
        method,
        pathname,
        request,
        segments,
        parsedUrl.searchParams,
        deps.handlers,
        deps,
        port,
        assertLoopback,
      )
      if (!route) {
        throw new MobileHttpError(404, 'not_found', '请求的路径不存在')
      }
      label = route.label
      let body: unknown = undefined
      if (route.write) {
        const fetchMode = String(request.headers['sec-fetch-mode'] ?? '').trim().toLowerCase()
        if (fetchMode === 'no-cors') {
          throw new MobileHttpError(403, 'forbidden_cors_mode', '拒绝 no-cors 写请求')
        }
        const contentType = String(request.headers['content-type'] ?? '')
          .split(';')[0]!
          .trim()
          .toLowerCase()
        if (contentType !== 'application/json') {
          throw new MobileHttpError(415, 'unsupported_media_type', '写请求必须使用 application/json')
        }
        body = await readJsonBody(request)
      }
      const result = await route.run(body)
      if (route.raw && result && typeof result === 'object' && typeof (result as MobileRawResponse).status === 'number') {
        const raw = result as MobileRawResponse
        response.statusCode = raw.status
        if (raw.contentType) response.setHeader('Content-Type', raw.contentType)
        if (raw.etag) response.setHeader('ETag', raw.etag)
        if (raw.cacheControl) response.setHeader('Cache-Control', raw.cacheControl)
        applySecurityHeaders(response)
        if (raw.status === 304 || !raw.body) {
          response.end()
          finishLog(raw.status)
          return
        }
        const buffer = Buffer.from(raw.body)
        response.setHeader('Content-Length', buffer.length)
        if (method === 'HEAD') response.end()
        else response.end(buffer)
        finishLog(raw.status)
        return
      }
      sendJson(request, response, 200, result === undefined ? {} : result)
      finishLog(200)
    } catch (error) {
      const mapped = mapError(error)
      if (mapped.status === 413) response.setHeader('Connection', 'close')
      if (!response.headersSent) {
        sendError(request, response, mapped.status, mapped.code, mapped.message, mapped.body)
      } else if (!response.writableEnded) {
        response.end()
      }
      finishLog(mapped.status)
    }
  }
}

function mapError(error: unknown): {
  status: number
  code: string
  message: string
  body?: Record<string, unknown>
} {
  if (error instanceof MobileHttpError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.body ? { body: error.body } : {}),
    }
  }
  if (error && typeof error === 'object') {
    const record = error as { status?: unknown; code?: unknown; message?: unknown }
    const message = typeof record.message === 'string' && record.message.trim().length > 0
      ? record.message
      : '操作失败，请稍后重试'
    if (typeof record.status === 'number' && Number.isInteger(record.status)) {
      return {
        status: record.status,
        code: typeof record.code === 'string' ? record.code : 'error',
        message,
      }
    }
    if (record.code === 'invalid_params') {
      return { status: 400, code: 'invalid_params', message }
    }
  }
  return { status: 500, code: 'internal_error', message: '服务内部错误，请稍后重试' }
}

/** Start the mobile web board listener on 0.0.0.0, trying up to 10 sequential ports. */
export async function startMobileWebServer(
  options: MobileWebServerOptions,
): Promise<MobileWebServer> {
  const configured = options.port ?? DEFAULT_MOBILE_WEB_PORT
  const candidates = planMobileListenPort(configured)
  const logger = options.logger ?? (() => undefined)
  let lastError: unknown = null
  for (const candidate of candidates) {
    const handler = createMobileWebHandler({ ...options, port: candidate }, candidate)
    const server = createServer((request, response) => {
      void handler(request, response)
    })
    server.headersTimeout = MOBILE_HEADERS_TIMEOUT_MS
    server.requestTimeout = MOBILE_REQUEST_TIMEOUT_MS
    try {
      const actualPort = await new Promise<number>((resolvePort, rejectPort) => {
        const onError = (error: NodeJS.ErrnoException): void => {
          server.removeListener('listening', onListening)
          rejectPort(error)
        }
        const onListening = (): void => {
          server.removeListener('error', onError)
          const address = server.address()
          if (address === null || typeof address === 'string') {
            rejectPort(new Error('listener gave no TCP address'))
            return
          }
          resolvePort(address.port)
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(candidate, '0.0.0.0')
      })
      server.on('error', (error) => logger(`mobile-web listener error: ${String(error)}`))
      let closed = false
      return {
        port: actualPort,
        url: `http://127.0.0.1:${actualPort}`,
        close: () =>
          new Promise<void>((resolveClose) => {
            if (closed) {
              resolveClose()
              return
            }
            closed = true
            server.close(() => resolveClose())
            server.closeAllConnections?.()
            server.closeIdleConnections?.()
          }),
      }
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException | null)?.code
      await new Promise<void>((resolveClose) => {
        try {
          server.close(() => resolveClose())
        } catch {
          resolveClose()
        }
        server.closeAllConnections?.()
      })
      if (code !== 'EADDRINUSE') {
        throw new Error(
          `手机网页版看板监听端口 ${candidate} 失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  const first = candidates[0] ?? DEFAULT_MOBILE_WEB_PORT
  const last = candidates[candidates.length - 1] ?? first
  logger(
    `mobile-web: 端口 ${first}–${last} 均被占用，无法启动手机网页版看板（${lastError instanceof Error ? lastError.message : String(lastError)}）`,
  )
  throw new Error(`手机网页版看板端口 ${first}–${last} 均被占用，请更换端口`)
}
