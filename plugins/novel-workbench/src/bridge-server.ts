import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { normalizeActiveProject, type ActiveProject } from './workspace-detect.ts'

const MAX_BODY_BYTES = 1024 * 1024
const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]']

export type BridgeServerOptions = {
  token: string
  version?: string
  plugin?: string
  onDispatch: (payload: Record<string, unknown>) => Promise<unknown> | unknown
  onActiveProject: (workspaceId: string | null, activeProject: ActiveProject | null) => Promise<void> | void
  onAgents?: () => unknown[]
  getDispatchTarget?: () => string
  getLinkedBotName?: () => string
  log?: (message: string) => void
}

export type BridgeServer = {
  url: string
  port: number
  close: () => Promise<void>
}

function tokenMatches(supplied: unknown, expected: string): boolean {
  if (typeof supplied !== 'string' || expected.length === 0) return false
  const left = Buffer.from(supplied, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const value = Buffer.from(chunk)
    size += value.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('request too large') as Error & { status: number }
      error.status = 413
      throw error
    }
    chunks.push(value)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('invalid JSON body') as Error & { status: number }
    error.status = 400
    throw error
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('body must be an object') as Error & { status: number }
    error.status = 400
    throw error
  }
  return parsed as Record<string, unknown>
}

export function startBridgeServer(options: BridgeServerOptions): Promise<BridgeServer> {
  const token = options.token
  const plugin = options.plugin || 'novel-workbench'
  const version = options.version || '0.1.0'
  const log = options.log ?? (() => {})
  let boundPort = 0

  const server = createServer(async (req, res) => {
    try {
      const host = String(req.headers.host || '')
      if (boundPort === 0 || !LOOPBACK_HOSTNAMES.some((name) => `${name}:${boundPort}` === host)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden_host' })
      }
      if (!tokenMatches(req.headers['x-novel-workbench-bridge-token'], token)) {
        return sendJson(res, 401, { ok: false, error: 'unauthorized' })
      }
      const pathname = new URL(req.url || '/', 'http://novel-bridge.internal').pathname
      if (pathname === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { allow: 'GET, HEAD' })
          res.end()
          return
        }
        return sendJson(res, 200, {
          ok: true,
          plugin,
          version,
          agents: typeof options.onAgents === 'function' ? options.onAgents() : [],
          dispatchTarget: typeof options.getDispatchTarget === 'function' ? options.getDispatchTarget() : undefined,
          linkedBotName: typeof options.getLinkedBotName === 'function' ? options.getLinkedBotName() : undefined,
        })
      }
      if (pathname === '/dispatch') {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req)
        const result = await options.onDispatch(body)
        return sendJson(res, 200, result ?? { ok: false, fallback: 'clipboard', reason: 'empty_dispatch' })
      }
      if (pathname === '/active-project') {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req)
        const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : null
        const activeProject = normalizeActiveProject(body.activeProject ?? body.project ?? null)
        await options.onActiveProject(workspaceId, activeProject)
        return sendJson(res, 200, { ok: true })
      }
      return sendJson(res, 404, { ok: false, error: 'not found' })
    } catch (error) {
      const status = (error as { status?: number })?.status === 413
        ? 413
        : ((error as { status?: number })?.status === 400 ? 400 : 500)
      log(`bridge request failed: ${String(error)}`)
      if (!res.headersSent) return sendJson(res, status, { ok: false, error: 'bridge request failed' })
      res.end()
    }
  })

  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      server.unref()
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('bridge server did not bind a TCP port'))
        return
      }
      boundPort = address.port
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
        close: () => new Promise<void>((done) => {
          try { server.closeAllConnections?.() } catch { /* best effort */ }
          server.close(() => done())
        }),
      })
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })
}
