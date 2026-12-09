/**
 * The standalone local workbench server.
 *
 * One instance is bound to exactly one checkout/worktree. It mounts the same
 * eighteen core handlers the Orca plugin mounts, adds health/SSE/bridge endpoints, serves the
 * standalone browser shell, and keeps every write behind a loopback Host/Origin
 * check. The LAN reader is a second, read-only server; it never sees the API.
 */

import { createReadStream, existsSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNovelCore, CORE_ROUTE_PATHS } from '../../core/src/novel-http-core.mjs'
import { startBackupWatch } from '../../core/src/story-backup-watch.mjs'
import { createNovelReaderHandler, NOVEL_READER_PREFIX, NOVEL_SOURCE_PREFIX } from '../../core/src/novel-reader.mjs'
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

/** The Host header values this instance accepts. */
export function allowedHosts(port) {
  const hosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ])
  if (Number(port) === 80) {
    hosts.add('127.0.0.1')
    hosts.add('localhost')
    hosts.add('[::1]')
  }
  return hosts
}

/** Whether a request's Origin is the same loopback origin. */
export function isAllowedOrigin(origin, port) {
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return false
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:') return false
    return allowedHosts(port).has(url.host)
  } catch {
    return false
  }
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

/** The first non-internal IPv4 address, used only for the LAN reader origin. */
function firstLanAddress() {
  for (const entries of Object.values(networkInterfaces() ?? {})) {
    for (const entry of entries ?? []) {
      const isV4 = entry.family === 'IPv4' || entry.family === 4
      if (isV4 && !entry.internal && entry.address) return entry.address
    }
  }
  return null
}

/**
 * Start one workbench server.
 *
 * @param {object} options - server options.
 * @param {string} options.root - absolute workspace root.
 * @param {string} [options.host] - loopback bind address.
 * @param {number} [options.port] - 0 for an OS-assigned port.
 * @param {string} [options.workspaceId] - stable Orca workspace id.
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
  const host = options.host || '127.0.0.1'
  // A read-only instance opens a works repository without writing its ledger
  // cache, active-work file or server record. This is what an inspection pass
  // against someone else's checkout uses.
  const readOnly = options.readOnly === true
  if (!isLoopbackHost(host)) throw new Error(`workbench server must bind to loopback, not ${host}`)
  // `listen` rejects the bracketed IPv6 literal while a URL needs it.
  const bindHost = host === '[::1]' ? '::1' : host
  const urlHost = bindHost === '::1' ? '[::1]' : bindHost
  const port = Number.isInteger(options.port) ? options.port : 0
  const workspaceId = typeof options.workspaceId === 'string' && options.workspaceId !== '' ? options.workspaceId : 'default'
  const version = options.version || '0.1.0'
  const distDir = options.distDir ? resolve(options.distDir) : DEFAULT_DIST_DIR
  const startedAt = Date.now()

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
    onActiveProjectChange: async (_scopeId, record) => {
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
      if (!allowedHosts(actualPort).has(String(requestHost || '').toLowerCase())) {
        return sendJson(res, 403, { error: 'forbidden host' })
      }
      if (WRITE_METHODS.has(req.method) && req.headers.origin !== undefined) {
        if (!isAllowedOrigin(req.headers.origin, actualPort)) {
          return sendJson(res, 403, { error: 'forbidden origin' })
        }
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
        return sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          root,
          workspaceId,
          port: actualPort,
          host: urlHost,
          url: `http://${urlHost}:${actualPort}`,
          lanUrl: lanUrl(),
          uptimeMs: Date.now() - startedAt,
          sseClients: sse.count(),
          bridgeConnected: bridge.status().connected,
          readOnly: Boolean(readOnly),
          version,
        })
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
    await listen(server, port, bindHost)
    actualPort = server.address().port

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
        await listen(lanServer, Number.isInteger(options.lanPort) ? options.lanPort : 10000, options.lanHost || '0.0.0.0')
      } catch (error) {
        // The CLI must not mistake a LAN port conflict for the main port.
        error.lanPort = true
        throw error
      }
      lanBoundPort = lanServer.address().port
    }

    url = `http://${urlHost}:${actualPort}`
    record = {
      pid: process.pid,
      root,
      host: urlHost,
      port: actualPort,
      url,
      lanUrl: lanUrl(),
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
