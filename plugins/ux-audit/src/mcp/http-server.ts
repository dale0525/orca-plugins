/**
 * The loopback Streamable HTTP endpoint Orca's MCP bridge talks to.
 *
 * Fixed at `http://127.0.0.1:41741/mcp` because the address is declared statically in
 * `contributes.mcpServers[].url`: a port the person could change in Settings would desynchronise
 * from what Orca injected into the Bot's tool list, and the failure would be silent.
 *
 * The shape is what Orca's `mcp-connect-bridge.js` expects, measured:
 *
 *  - a request with an `id` → `200` + `application/json` + the JSON-RPC response;
 *  - a notification (`notifications/initialized`) → `202` with an empty body;
 *  - `GET /mcp` (its SSE probe) and `DELETE /mcp` (its session teardown) → `405` + `Allow: POST`,
 *    which the bridge treats as "nothing more here" and continues.
 *
 * Two guards are not optional on a fixed loopback port: the `Host` header must name this port (a
 * DNS-rebinding page would otherwise reach it) and an `Origin`, when present, must be same-origin.
 * The body cap keeps one malformed request from exhausting the worker's memory.
 *
 * @module ux-audit/mcp/http-server
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

/** The fixed loopback port advertised by `contributes.mcpServers[].url`. */
export const DEFAULT_MCP_PORT = 41741

/** Largest request body accepted; a tool call carries no payload worth more than this. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024

/** A running endpoint. */
export type McpHttpServer = {
  readonly url: string
  readonly port: number
  close(): Promise<void>
}

/** What the endpoint needs to answer requests. */
export type McpHttpServerOptions = {
  /** `0` picks a free port; `null` disables the endpoint. */
  readonly port?: number | null
  /** Dispatch one parsed JSON-RPC message; `null` means "notification, nothing to answer". */
  handleMessage(message: unknown, options: { readonly signal: AbortSignal }): Promise<unknown>
  readonly log?: (message: string) => void
}

type JsonRpcError = { jsonrpc: '2.0'; id: null; error: { code: number; message: string } }

function jsonRpcError(code: number, message: string): JsonRpcError {
  return { jsonrpc: '2.0', id: null, error: { code, message } }
}

function respondJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Content-Length', Buffer.byteLength(text))
  response.end(text)
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let tooLarge = false
    request.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        // Keep draining instead of destroying the socket: the client then reads a clean `413`
        // rather than a connection reset it cannot tell apart from a crash.
        tooLarge = true
        chunks.length = 0
        return
      }
      if (!tooLarge) chunks.push(chunk)
    })
    request.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('request body too large'), { code: 'too_large' }))
        return
      }
      resolve(Buffer.concat(chunks))
    })
    request.on('error', reject)
  })
}

/**
 * Start the endpoint.
 *
 * @param options - port, dispatcher and logger.
 * @returns the running server, or `null` when the port was disabled.
 * @throws when the port cannot be bound (e.g. `EADDRINUSE`), so the worker can degrade visibly.
 */
export async function startMcpHttpServer(options: McpHttpServerOptions): Promise<McpHttpServer | null> {
  const requestedPort = options.port === undefined ? DEFAULT_MCP_PORT : options.port
  if (requestedPort === null) return null
  const log = options.log ?? (() => undefined)

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      log(`request failed: ${String(error)}`)
      if (!response.headersSent) respondJson(response, 500, { error: 'internal_error' })
      else response.end()
    })
  })

  const port = await new Promise<number>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.removeListener('listening', onListening)
      log(`listen on 127.0.0.1:${requestedPort} failed: ${String(error)}`)
      reject(error)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('listener reported no TCP address'))
        return
      }
      resolve(address.port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(requestedPort, '127.0.0.1')
  })

  server.on('error', (error) => log(`listener error: ${String(error)}`))

  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`])

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const host = typeof request.headers.host === 'string' ? request.headers.host.toLowerCase() : ''
    if (!allowedHosts.has(host)) {
      respondJson(response, 403, { error: 'forbidden_host' })
      return
    }
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin.toLowerCase() : null
    if (origin !== null && !allowedOrigins.has(origin)) {
      respondJson(response, 403, { error: 'forbidden_origin' })
      return
    }

    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
    if (url.pathname !== '/mcp') {
      respondJson(response, 404, { error: 'not_found' })
      return
    }
    if (request.method !== 'POST') {
      response.statusCode = 405
      response.setHeader('Allow', 'POST')
      response.end()
      return
    }

    let body: Buffer
    try {
      body = await readBody(request)
    } catch (error) {
      if ((error as { code?: string })?.code === 'too_large') {
        respondJson(response, 413, { error: 'request_too_large' })
        return
      }
      respondJson(response, 400, jsonRpcError(-32700, 'Parse error'))
      return
    }

    let message: unknown
    try {
      message = JSON.parse(body.toString('utf8'))
    } catch {
      respondJson(response, 400, jsonRpcError(-32700, 'Parse error'))
      return
    }

    // A client that disconnects mid-tool gets its work cancelled instead of finishing unseen.
    const controller = new AbortController()
    response.on('close', () => {
      if (!response.writableEnded) controller.abort()
    })

    const result = await options.handleMessage(message, { signal: controller.signal })
    if (result === null) {
      response.statusCode = 202
      response.end()
      return
    }
    respondJson(response, 200, result)
  }

  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      // Keep-alive sockets would otherwise hold the port for their idle timeout, and a restart
      // would find it still bound.
      server.closeAllConnections?.()
    }),
  }
}
