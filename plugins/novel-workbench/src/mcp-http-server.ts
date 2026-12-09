import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { handleRpcMessage } from '../mcp/rpc.mjs'
import { callTool } from '../mcp/tools.mjs'
import { ToolError } from '../mcp/lib.mjs'

/** Fixed loopback port advertised by `contributes.mcpServers[].url`. */
export const DEFAULT_MCP_PORT = 41740
const MAX_BODY_BYTES = 16 * 1024 * 1024

export type McpHttpServer = {
  url: string
  port: number
  close: () => Promise<void>
}

export type McpHttpServerOptions = {
  /** `0` picks a free port; `null` disables the endpoint. */
  port?: number | null
  getWorkspaceRoot: () => string | null
  /** Last-resort local scan when the synchronous getter has nothing yet. */
  discoverWorkspaceRoot?: () => Promise<string | null>
  getToolDefaults?: () => Record<string, unknown> | Promise<Record<string, unknown>>
  log?: (message: string) => void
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
    request.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { code: 'too_large' }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

export async function startMcpHttpServer(options: McpHttpServerOptions): Promise<McpHttpServer | null> {
  const requestedPort = options.port === undefined ? DEFAULT_MCP_PORT : options.port
  if (requestedPort === null) return null
  const log = options.log ?? (() => {})

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      log(`request failed: ${String(error)}`)
      if (!response.headersSent) respondJson(response, 500, { error: 'internal_error' })
      else response.end()
    })
  })

  const port = await new Promise<number>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening)
      log(`listen on 127.0.0.1:${requestedPort} failed: ${String(error)}`)
      reject(error)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      const address = server.address()
      if (address === null || typeof address === 'string') {
        log('listener reported no TCP address')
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

  const allowedHosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ])
  const allowedOrigins = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ])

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

    let workspaceRoot = options.getWorkspaceRoot()
    if (!workspaceRoot && typeof options.discoverWorkspaceRoot === 'function') {
      workspaceRoot = await options.discoverWorkspaceRoot()
    }
    const defaults = typeof options.getToolDefaults === 'function' ? await options.getToolDefaults() : {}
    const ctx = {
      callTool: async (name: string, args: Record<string, unknown>) => {
        const explicit = typeof args?.workspace_root === 'string' && args.workspace_root.trim() !== ''
        if (name !== 'extract_mentor_sample' && !explicit && !workspaceRoot) {
          throw new ToolError(
            'not_novel_works_workspace',
            'The active Orca workspace is not a novel works repository and no local works repository was discovered',
          )
        }
        const merged: Record<string, unknown> = { ...defaults, ...args }
        for (const [key, value] of Object.entries(defaults)) {
          const current = merged[key]
          if (current === undefined || current === null || (typeof current === 'string' && current.trim() === '')) {
            merged[key] = value
          }
        }
        if (!explicit && workspaceRoot) merged.workspace_root = workspaceRoot
        return callTool(name, merged)
      },
    }
    const result = await handleRpcMessage(message, ctx)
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
      server.closeAllConnections?.()
    }),
  }
}
