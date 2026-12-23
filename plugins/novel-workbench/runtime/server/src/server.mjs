/**
 * The standalone local workbench server.
 *
 * One instance is bound to exactly one checkout/worktree. It mounts the same
 * seventeen core handlers the Orca plugin mounts, adds health/SSE/bridge endpoints, serves the
 * standalone browser shell, and keeps every write behind a loopback Host/Origin
 * check. The LAN reader is a second, read-only server; it never sees the API.
 */

import { createReadStream, existsSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { hostname as osHostname, networkInterfaces } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNovelCore, CORE_ROUTE_PATHS } from '../../core/src/novel-http-core.mjs'
import { startBackupWatch } from '../../core/src/story-backup-watch.mjs'
import { createNovelReaderHandler, lanIPv4Addresses, NOVEL_READER_PREFIX, NOVEL_SOURCE_PREFIX } from '../../core/src/novel-reader.mjs'
import { atomicWriteJson, createActiveWorkStore, removeFile, serverRecordPath } from './active-work-store.mjs'
import { createSseHub, projectPathOf } from './sse-hub.mjs'
import { createBridgeClient } from './bridge-client.mjs'

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_DIST_DIR = join(PACKAGE_DIR, 'dist')
const MAX_BODY_BYTES = 4 * 1024 * 1024
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Static files the standalone shell is allowed to ask for. */
const STATIC_ASSETS = new Map([
  ['/assets/workbench-standalone.js', { file: 'workbench-standalone.js', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/assets/vendor/react.production.min.js', { file: 'vendor/react.production.min.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=86400, immutable' }],
  ['/assets/vendor/react-dom.production.min.js', { file: 'vendor/react-dom.production.min.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=86400, immutable' }],
])

/** Whether a bind address is loopback-only. */
export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host || ''))
}

/**
 * Whether a request's remote address is loopback.
 *
 * Trims, lower-cases and strips the IPv6 brackets and the `::ffff:` IPv4-mapped
 * prefix, then accepts exactly `::1` and `127.0.0.0/8`. Anything else — empty,
 * undefined, a LAN address, a garbage string — is `false` so the caller
 * fails closed (a non-loopback source is treated as LAN, never trusted).
 *
 * @param {unknown} address - a socket remote address.
 * @returns {boolean} true only for loopback.
 */
export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false
  let value = address.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  // Test the IPv6 loopback before stripping the `::ffff:` prefix: otherwise a
  // malformed `::ffff:::1` would be shortened to `::1` and wrongly trusted.
  if (value === '::1') return true
  if (value.startsWith('::ffff:')) value = value.slice(7)
  const parts = value.split('.')
  if (parts.length === 4 && parts[0] === '127') {
    // Reject leading zeros (`127.00.00.01`) and out-of-range octets; only the
    // canonical `0` or a 1-3 digit value without a leading zero is allowed.
    return parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
  }
  return false
}

/**
 * The complete ordered LAN IPv4 list, live per call.
 *
 * @param {() => object} [getNetworkInterfaces] - injected for tests; defaults to `os.networkInterfaces`.
 * @returns {string[]} filtered, sorted, deduplicated IPv4 address strings.
 */
export function lanAddresses(getNetworkInterfaces = networkInterfaces) {
  return lanIPv4Addresses(getNetworkInterfaces)
}

/**
 * The Host header values this instance accepts.
 *
 * Always the loopback set. With `lanAccess`, appends the live LAN addresses (and
 * `os.hostname()` / `<hostname>.local`) on the bound port, plus any `extraHosts`.
 * Recomputed per request so a mid-session network change is honoured without a
 * restart.
 *
 * @param {number} port - the bound port.
 * @param {object} [options] - allowlist options.
 * @param {boolean} [options.lanAccess] - add LAN hosts.
 * @param {string[]} [options.extraHosts] - extra `host[:port]` entries (case-insensitive).
 * @param {() => object} [options.getNetworkInterfaces] - injected interface source.
 * @returns {Set<string>} accepted lowercase Host header values.
 */
export function allowedHosts(port, options = {}) {
  const lanAccess = options.lanAccess === true
  const extraHosts = Array.isArray(options.extraHosts) ? options.extraHosts : []
  const getNetworkInterfaces = typeof options.getNetworkInterfaces === 'function'
    ? options.getNetworkInterfaces
    : networkInterfaces
  const hosts = new Set()
  // At port 80 the browser drops the `:80` from the Host header, so every host
  // is accepted both with and without the port. This mirrors the loopback set.
  const addHost = (host) => {
    hosts.add(`${host}:${port}`)
    if (Number(port) === 80) hosts.add(host)
  }
  addHost('127.0.0.1')
  addHost('localhost')
  addHost('[::1]')
  if (lanAccess) {
    for (const address of lanAddresses(getNetworkInterfaces)) addHost(address)
    const hostname = String(osHostname() || '').trim().toLowerCase()
    if (hostname !== '') {
      addHost(hostname)
      addHost(`${hostname}.local`)
    }
    for (const extra of extraHosts) {
      const value = String(extra || '').trim().toLowerCase()
      if (value === '') continue
      hosts.add(value)
      // An explicit `--lan-origin http://host:80` produces `host:80`; at port 80
      // the browser sends `host`, so accept that form too.
      if (Number(port) === 80 && value.endsWith(':80')) hosts.add(value.slice(0, -3))
    }
  }
  return hosts
}

/**
 * Whether a request's Origin is an accepted same-origin http origin.
 *
 * @param {string|undefined} origin - the Origin header.
 * @param {number} port - the bound port.
 * @param {object} [options] - same shape as `allowedHosts`.
 * @returns {boolean} true only for a same-origin http origin on this port.
 */
export function isAllowedOrigin(origin, port, options = {}) {
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return false
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:') return false
    return allowedHosts(port, options).has(url.host.toLowerCase())
  } catch {
    return false
  }
}

/**
 * Routes that are only meaningful on the machine running Orca itself.
 *
 * A request from a non-loopback (`scope !== 'local'`) source hits one of these
 * and is refused with `403 local_only`, so a phone on the LAN can read and edit
 * prose but can never trigger AI dispatch, external quota (朱雀) or the local
 * tool channels (MCP / Orca bridge). `POST /api/novel/scaffold` is deliberately
 * absent: it only seeds a works template and carries the existing readOnly gate.
 */
export const LOCAL_ONLY_PATHS = Object.freeze([
  '/api/novel/bridge/status',
  '/api/novel/bridge/dispatch',
  '/api/novel/bridge/register',
  '/api/novel/zhuque',
  '/api/novel/chat-command',
])

/** Paths where only the write methods are local-only; GET stays readable on LAN. */
export const LOCAL_ONLY_WRITE_PATHS = Object.freeze([
  '/api/novel/active-project',
])

/** Whether a method+path pair is one of the local-only routes. */
export function isLocalOnlyRoute(method, pathname) {
  if (LOCAL_ONLY_PATHS.includes(pathname)) return true
  return (method === 'POST' || method === 'PUT') && LOCAL_ONLY_WRITE_PATHS.includes(pathname)
}

/** Constant-time comparison of two optional bridge secrets. */
function tokensEqual(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string') return false
  const left = Buffer.from(supplied, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function sendJson(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function sendText(res, status, text) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const value = Buffer.from(chunk)
    size += value.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('request too large')
      error.status = 413
      throw error
    }
    chunks.push(value)
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('invalid JSON body')
    error.status = 400
    throw error
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('body must be an object')
    error.status = 400
    throw error
  }
  return parsed
}

function listen(server, port, host) {
  return new Promise((resolvePromise, reject) => {
    const onError = (error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolvePromise()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

function closeHttpServer(server, timeoutMs) {
  if (!server) return Promise.resolve()
  return new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      try { server.closeAllConnections?.() } catch { /* best effort */ }
      resolvePromise()
    }, timeoutMs)
    timer.unref?.()
    server.close(() => {
      clearTimeout(timer)
      resolvePromise()
    })
  })
}

/** The first LAN IPv4 address, used only for the LAN reader origin. */
function firstLanAddress() {
  return lanAddresses()[0] ?? null
}

/** Parse an origin/URL string into a lowercase `host[:port]` allowlist entry. */
function hostEntryFromOrigin(value) {
  try {
    const url = new URL(String(value))
    // Only a plain http origin belongs on the Host allowlist; an https or
    // other scheme is not what the browser will send over this plain server.
    if (url.protocol !== 'http:') return null
    return url.port ? `${url.hostname}:${url.port}`.toLowerCase() : url.hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Start one workbench server.
 *
 * @param {object} options - server options.
 * @param {string} options.root - absolute workspace root.
 * @param {string} [options.host] - loopback bind address.
 * @param {number} [options.port] - 0 for an OS-assigned port.
 * @param {string} [options.workspaceId] - stable Orca workspace id.
 * @param {boolean} [options.lanAccess] - open the full workbench to LAN peers.
 * @param {boolean} [options.autoIncrementPort] - on EADDRINUSE, try the next port (up to 10 candidates).
 * @param {(req: object) => string} [options.resolveRemoteAddress] - remote-address seam (tests inject a fake peer).
 * @param {() => object} [options.getNetworkInterfaces] - network-interface source seam (tests inject fake NICs).
 * @param {boolean} [options.lan] - start the read-only LAN reader.
 * @param {number} [options.lanPort] - LAN reader port.
 * @param {string} [options.lanOrigin] - explicit origin for the LAN source JSON.
 * @param {string} [options.bridgeToken] - shared bridge secret.
 * @param {string} [options.bridgeUrl] - loopback bridge control URL to register at startup.
 * @param {string} [options.distDir] - standalone build output directory.
 * @param {string} [options.version] - reported version.
 * @returns {Promise<object>} the running server.
 */
export async function createWorkbenchServer(options = {}) {
  const root = resolve(options.root || process.cwd())
  const lanAccess = options.lanAccess === true
  const autoIncrementPort = options.autoIncrementPort === true
  // LAN access opens the full workbench; without it the bind stays on loopback.
  const host = options.host || (lanAccess ? '0.0.0.0' : '127.0.0.1')
  // A read-only instance opens a works repository without writing its ledger
  // cache, active-work file or server record. This is what an inspection pass
  // against someone else's checkout uses.
  const readOnly = options.readOnly === true
  // Binding a non-loopback address is only allowed when LAN access was asked for;
  // otherwise this stays a hard failure so the safety default cannot be widened
  // by a stray `--host`.
  if (!isLoopbackHost(host) && !lanAccess) throw new Error(`workbench server must bind to loopback, not ${host}`)
  // `listen` rejects the bracketed IPv6 literal while a URL needs it.
  const bindHost = host === '[::1]' ? '::1' : host
  // The reported url is always loopback so the local Orca split-pane (and every
  // existing caller) stays on 127.0.0.1 even when bound to 0.0.0.0 or a LAN IP.
  // A genuine IPv6 loopback bind keeps its bracketed form.
  const urlHost = bindHost === '::1' ? '[::1]' : '127.0.0.1'
  const port = Number.isInteger(options.port) ? options.port : 0
  const lanPort = Number.isInteger(options.lanPort) ? options.lanPort : 10000
  const workspaceId = typeof options.workspaceId === 'string' && options.workspaceId !== '' ? options.workspaceId : 'default'
  const version = options.version || '0.1.0'
  const distDir = options.distDir ? resolve(options.distDir) : DEFAULT_DIST_DIR
  const startedAt = Date.now()
  const getNetworkInterfaces = typeof options.getNetworkInterfaces === 'function'
    ? options.getNetworkInterfaces
    : networkInterfaces
  const resolveRemoteAddress = typeof options.resolveRemoteAddress === 'function'
    ? options.resolveRemoteAddress
    : (req) => (req?.socket ? req.socket.remoteAddress : undefined)
  const extraHosts = []
  if (typeof options.lanOrigin === 'string' && options.lanOrigin.trim() !== '') {
    const entry = hostEntryFromOrigin(options.lanOrigin)
    if (entry) extraHosts.push(entry)
  }

  const sse = createSseHub()
  const activeWork = createActiveWorkStore({ root })
  const bridge = createBridgeClient()
  const watchOptions = {
    workspaceRoot: root,
    onChange: (change) => {
      // A file changed outside this server: drop the cached index for its work
      // before telling the browser, so the next read rebuilds from disk.
      core.invalidateCaches(root, projectPathOf(change.path))
      sse.publishFileChange(change)
    },
    extraNotifyExtensions: ['.jsonl'],
  }
  let stopWatch = () => {}
  let watchRetry = null
  let watching = false
  // A checkout before its first work has no `works/` to watch. The scaffold route
  // can create it later, so a successful write (or scaffold) retries immediately
  // instead of leaving a two-second window where external writes are missed.
  function ensureWatch() {
    if (readOnly) return
    if (watching) return
    if (!existsSync(join(root, 'works'))) return
    watching = true
    stopWatch = startBackupWatch(watchOptions)
    if (watchRetry !== null) {
      clearInterval(watchRetry)
      watchRetry = null
    }
  }
  const core = createNovelCore({
    resolveWorkspaceRoot: () => root,
    workspaceId,
    readOnly,
    persistLedger: !readOnly,
    // The standalone browser still uses the existing `session_id` transport; it
    // passes the stable workspace id, so one tab's selection is the workspace's.
    scopeIdFromRequest: (req) => {
      try {
        return new URL(req.url || '/', 'http://novel.internal').searchParams.get('session_id') || workspaceId
      } catch {
        return workspaceId
      }
    },
    // `context` reports the same access metadata as `/api/health` so the front
    // end can disable local-only entries without a second round trip.
    getRequestMeta: (req) => ({
      scope: requestScope(req),
      lanEnabled: lanAccess,
      lanUrls: currentLanUrls(),
    }),
    onActiveProjectChange: async (_scopeId, record, scope) => {
      // Defence in depth: the LAN write path is already refused before the
      // handler, but a non-local request must never move the local Orca state.
      if (scope !== 'local') return
      if (!readOnly) await activeWork.write(record)
      await bridge.notifyActiveProject(record, _scopeId)
    },
    onFileMutated: (mutation) => {
      sse.noteWrite(mutation)
      ensureWatch()
    },
  })

  if (!readOnly) ensureWatch()
  if (!readOnly && !watching) {
    watchRetry = setInterval(ensureWatch, 2000)
    watchRetry.unref?.()
  }

  let actualPort = port
  function requestScope(req) {
    return isLoopbackAddress(resolveRemoteAddress(req)) ? 'local' : 'lan'
  }
  function currentLanUrls() {
    if (!lanAccess) return []
    return lanAddresses(getNetworkInterfaces).map((address) => `http://${address}:${actualPort}`)
  }
  function hostOptions() {
    return { lanAccess, extraHosts, getNetworkInterfaces }
  }
  const routeTable = new Map(Object.entries(CORE_ROUTE_PATHS).map(([name, path]) => [path, core.handlers[name]]))
  const scaffoldHandler = core.handlers.scaffold
  routeTable.set(CORE_ROUTE_PATHS.scaffold, async (req, res) => {
    await scaffoldHandler(req, res)
    ensureWatch()
  })
  let lanServer = null
  let lanBoundPort = null
  const resolveLanOrigin = () => {
    if (!lanBoundPort) return null
    const configured = (options.lanOrigin || process.env.NOVEL_WORKBENCH_READER_ORIGIN || '').trim().replace(/\/+$/, '')
    if (configured !== '') return configured
    const address = firstLanAddress()
    return address ? `http://${address}:${lanBoundPort}` : null
  }
  const lanUrl = () => resolveLanOrigin()

  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url || '/', 'http://novel.internal').pathname
      const requestHost = req.headers.host
      if (!allowedHosts(actualPort, hostOptions()).has(String(requestHost || '').toLowerCase())) {
        return sendJson(res, 403, { error: 'forbidden host' })
      }
      if (WRITE_METHODS.has(req.method) && req.headers.origin !== undefined) {
        if (!isAllowedOrigin(req.headers.origin, actualPort, hostOptions())) {
          return sendJson(res, 403, { error: 'forbidden origin' })
        }
      }
      // A non-loopback peer may read and edit prose, but the AI dispatch, external
      // quota and local tool channels stay on the machine running Orca.
      const scope = requestScope(req)
      if (scope !== 'local' && isLocalOnlyRoute(req.method, pathname)) {
        return sendJson(res, 403, { error: 'local_only', message: '该功能仅支持在本机 Orca 中操作' })
      }
      if (readOnly && WRITE_METHODS.has(req.method)) {
        return sendJson(res, 403, { error: '工作台处于只读模式，禁止写入操作', code: 'read_only' })
      }

      if (pathname === '/api/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { allow: 'GET, HEAD' })
          res.end()
          return
        }
        const health = {
          ok: true,
          workspaceId,
          port: actualPort,
          host: urlHost,
          url: `http://${urlHost}:${actualPort}`,
          lanUrl: lanUrl(),
          scope,
          lanEnabled: lanAccess,
          lanUrls: currentLanUrls(),
          uptimeMs: Date.now() - startedAt,
          sseClients: sse.count(),
          bridgeConnected: bridge.status().connected,
          readOnly: Boolean(readOnly),
          version,
        }
        // A LAN peer never sees the filesystem path or process id.
        if (scope !== 'lan') {
          health.pid = process.pid
          health.root = root
        }
        return sendJson(res, 200, health)
      }

      if (pathname === '/api/novel/events') {
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET' })
          res.end()
          return
        }
        const url = new URL(req.url || '/', 'http://novel.internal')
        sse.add({ req, res, clientId: url.searchParams.get('client_id') || null })
        return
      }

      if (pathname === '/api/novel/bridge/status') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { allow: 'GET, HEAD' })
          res.end()
          return
        }
        return sendJson(res, 200, bridge.status())
      }

      if (pathname === '/api/novel/bridge/register') {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req)
        if (!options.bridgeToken) return sendJson(res, 403, { error: 'bridge registration disabled' })
        const headerToken = typeof req.headers['x-novel-workbench-bridge-token'] === 'string' ? req.headers['x-novel-workbench-bridge-token'] : null
        const bodyToken = typeof body.bridgeToken === 'string' ? body.bridgeToken : null
        if (!tokensEqual(bodyToken ?? headerToken, options.bridgeToken)) {
          return sendJson(res, 403, { error: 'invalid bridge token' })
        }
        // A caller may authenticate with the header alone; the client below needs
        // the secret itself to sign every later callback.
        const result = await bridge.register({ ...body, bridgeToken: bodyToken ?? headerToken })
        return sendJson(res, 200, result)
      }

      if (pathname === '/api/novel/bridge/dispatch') {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req)
        return sendJson(res, 200, await bridge.dispatch(body))
      }

      const handler = routeTable.get(pathname)
      if (handler) return await handler(req, res)

      if (pathname === '/' || pathname === '/index.html') {
        return serveFile(res, join(distDir, 'index.html'), 'text/html; charset=utf-8', 'no-cache')
      }
      const asset = STATIC_ASSETS.get(pathname)
      if (asset) return serveFile(res, join(distDir, asset.file), asset.type, asset.cache)
      if (pathname === '/favicon.ico') {
        res.writeHead(204)
        res.end()
        return
      }

      if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' })
      sendText(res, 404, 'not found')
    } catch (error) {
      if (!res.headersSent) {
        const status = error?.status === 413 ? 413 : (error?.status === 400 ? 400 : 500)
        sendJson(res, status, status === 500 ? { error: 'internal error' } : { error: error?.message || 'bad request' })
      } else {
        res.end()
      }
    }
  })

  let url = ''
  let record = null
  try {
    // Bind with optional port auto-increment: a fixed LAN access port (default
    // 10001) that is already taken walks forward to the next candidate (at most
    // ten ports from the requested one) so a LAN bookmark still lands on this
    // instance. The LAN reader port is skipped when both listeners are on.
    if (autoIncrementPort && port > 0) {
      let bound = false
      let lastError = null
      for (let offset = 0; offset < 10; offset += 1) {
        const candidate = port + offset
        if (candidate > 65535) break
        if (options.lan === true && candidate === lanPort) continue
        try {
          await listen(server, candidate, bindHost)
          actualPort = server.address().port
          bound = true
          break
        } catch (error) {
          if (error?.code !== 'EADDRINUSE') throw error
          lastError = error
        }
      }
      if (!bound) throw lastError ?? Object.assign(new Error(`no available port from ${port}`), { code: 'EADDRINUSE' })
    } else {
      await listen(server, port, bindHost)
      actualPort = server.address().port
    }

    if (options.lan) {
      const lanHandler = createNovelReaderHandler({
        workspaceRoot: () => root,
        sourceOrigin: () => resolveLanOrigin() || '',
      })
      lanServer = createServer((req, res) => {
        try {
          const pathname = new URL(req.url || '/', 'http://novel.internal').pathname
          const readerPath = pathname === NOVEL_READER_PREFIX || pathname.startsWith(`${NOVEL_READER_PREFIX}/`)
          const sourcePath = pathname === NOVEL_SOURCE_PREFIX || pathname.startsWith(`${NOVEL_SOURCE_PREFIX}/`)
          if (!readerPath && !sourcePath) return sendText(res, 404, 'not found')
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow: 'GET, HEAD' })
            res.end()
            return
          }
          return lanHandler(req, res)
        } catch {
          return sendText(res, 404, 'not found')
        }
      })
      try {
        await listen(lanServer, lanPort, options.lanHost || '0.0.0.0')
      } catch (error) {
        // The CLI must not mistake a LAN port conflict for the main port.
        error.lanPort = true
        throw error
      }
      lanBoundPort = lanServer.address().port
    }

    url = `http://${urlHost}:${actualPort}`
    const lanUrls = currentLanUrls()
    record = {
      pid: process.pid,
      root,
      host: urlHost,
      port: actualPort,
      url,
      lanUrl: lanUrl(),
      lanEnabled: lanAccess,
      lanUrls,
      workspaceId,
      version,
      started_at: new Date(startedAt).toISOString(),
    }
    if (!readOnly) await atomicWriteJson(serverRecordPath(root), record)
  } catch (error) {
    if (watchRetry !== null) clearInterval(watchRetry)
    try { sse.close() } catch { /* best effort */ }
    try { stopWatch() } catch { /* best effort */ }
    bridge.close()
    await closeHttpServer(server, 1000)
    if (lanServer) await closeHttpServer(lanServer, 1000)
    throw error
  }

  if (typeof options.bridgeUrl === 'string' && options.bridgeUrl !== '') {
    await bridge.register({ bridgeUrl: options.bridgeUrl, bridgeToken: options.bridgeToken, workspaceId })
  }

  let closed = false
  async function close() {
    if (closed) return
    closed = true
    if (watchRetry !== null) clearInterval(watchRetry)
    try { sse.close() } catch { /* best effort */ }
    try { stopWatch() } catch { /* best effort */ }
    bridge.close()
    await closeHttpServer(server, 3000)
    await closeHttpServer(lanServer, 3000)
    if (!readOnly) await removeFile(serverRecordPath(root))
  }

  return {
    server,
    lanServer,
    root,
    host: urlHost,
    port: actualPort,
    url,
    lanUrl: lanUrl(),
    lanEnabled: lanAccess,
    lanUrls: currentLanUrls(),
    workspaceId,
    core,
    sse,
    bridge,
    activeWork,
    record,
    routePaths: [...routeTable.keys()],
    close,
  }
}

/**
 * Serve one file from the standalone build, or a clear build instruction.
 *
 * @param {object} res - response.
 * @param {string} path - absolute file path.
 * @param {string} type - content type.
 * @param {string} cache - cache-control value.
 * @returns {Promise<void>}
 */
async function serveFile(res, path, type, cache) {
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error('not a file')
    res.writeHead(200, {
      'content-type': type,
      'content-length': String(info.size),
      'cache-control': cache,
    })
    createReadStream(path).pipe(res)
  } catch {
    sendText(res, 503, 'standalone bundle is missing; run `pnpm build:novel-workbench`')
  }
}
