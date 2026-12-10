/**
 * A zero-dependency JSON-RPC 2.0 dispatcher for the MCP subset this plugin serves.
 *
 * The official SDK would add `zod` + `ajv` + the transport layer (~700 KB) to a plugin that
 * already vendors a browser engine, for four methods. This module is the whole protocol surface:
 * `initialize`, `ping`, `tools/list` and `tools/call`, plus the notification rule that a message
 * without an `id` is answered with nothing at all.
 *
 * `tools/call` returns the MCP result verbatim — a text block plus up to four base64 image blocks
 * — so the multimodal payload never passes through a lossy intermediate shape.
 *
 * @module ux-audit/mcp/rpc
 */

/** A text block in a tool result. */
export type TextContent = { readonly type: 'text'; readonly text: string }

/** An image block in a tool result; `data` is base64. */
export type ImageContent = { readonly type: 'image'; readonly data: string; readonly mimeType: string }

/** One content block. */
export type ContentBlock = TextContent | ImageContent

/** What one `tools/call` answers with. */
export type CallToolResult = {
  readonly content: readonly ContentBlock[]
  readonly isError?: boolean
}

/** One tool as `tools/list` advertises it. */
export type McpTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: {
    readonly type: 'object'
    readonly additionalProperties: false
    readonly properties: Record<string, unknown>
    readonly required?: readonly string[]
  }
}

/** The protocol revisions this server can speak. */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'] as const

/** The revision answered when the client names none, or an unknown one. */
export const DEFAULT_PROTOCOL_VERSION = '2025-03-26'

/** Everything the dispatcher needs from the tool layer. */
export type RpcContext = {
  readonly serverInfo: { readonly name: string; readonly version: string }
  readonly instructions: string
  readonly tools: readonly McpTool[]
  /** Run one tool; `signal` aborts when the HTTP client disconnects. */
  callTool(
    name: string,
    args: Record<string, unknown>,
    options: { readonly signal: AbortSignal },
  ): Promise<CallToolResult>
}

/** A JSON-RPC error response. */
type RpcError = { readonly jsonrpc: '2.0'; readonly id: string | number | null; readonly error: { readonly code: number; readonly message: string } }

/** A JSON-RPC success response. */
type RpcSuccess = { readonly jsonrpc: '2.0'; readonly id: string | number | null; readonly result: unknown }

function errorResponse(id: string | number | null, code: number, message: string): RpcError {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function successResponse(id: string | number | null, result: unknown): RpcSuccess {
  return { jsonrpc: '2.0', id, result }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Negotiate the protocol revision.
 *
 * The server answers with a revision it can speak: the client's, when supported, else its own
 * default. A client that named nothing gets the default.
 *
 * @param requested - the `protocolVersion` the client sent.
 * @returns the revision to answer with.
 */
export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : DEFAULT_PROTOCOL_VERSION
}

/**
 * Handle one JSON-RPC message.
 *
 * @param message - the parsed request.
 * @param ctx - the tool layer and server identity.
 * @param options - the request's cancellation, forwarded to the tool.
 * @returns the response, or `null` for a notification (the HTTP layer answers `202`).
 */
export async function handleRpcMessage(
  message: unknown,
  ctx: RpcContext,
  options: { readonly signal?: AbortSignal } = {},
): Promise<RpcSuccess | RpcError | null> {
  if (!isRecord(message)) return errorResponse(null, -32600, 'Invalid Request')
  const method = message.method
  if (typeof method !== 'string' || method === '') return errorResponse(null, -32600, 'Invalid Request')
  const rawId = message.id
  const id = typeof rawId === 'string' || typeof rawId === 'number' ? rawId : null
  const isNotification = rawId === undefined || rawId === null
  const params = isRecord(message.params) ? message.params : {}

  if (isNotification) {
    // `notifications/initialized` and every other notification: acknowledged, never answered.
    return null
  }

  if (method === 'initialize') {
    return successResponse(id, {
      protocolVersion: negotiateProtocolVersion(params.protocolVersion),
      capabilities: { tools: {} },
      serverInfo: { name: ctx.serverInfo.name, version: ctx.serverInfo.version },
      instructions: ctx.instructions,
    })
  }

  if (method === 'ping') return successResponse(id, {})

  if (method === 'tools/list') return successResponse(id, { tools: ctx.tools })

  if (method === 'tools/call') {
    const name = params.name
    if (typeof name !== 'string' || name === '') {
      return errorResponse(id, -32602, 'Invalid params: "name" must be a non-empty string')
    }
    const args = params.arguments
    if (args !== undefined && !isRecord(args)) {
      return errorResponse(id, -32602, 'Invalid params: "arguments" must be an object')
    }
    try {
      const result = await ctx.callTool(name, (args ?? {}) as Record<string, unknown>, {
        signal: options.signal ?? new AbortController().signal,
      })
      return successResponse(id, result)
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error)
      return successResponse(id, { content: [{ type: 'text', text: messageText }], isError: true })
    }
  }

  return errorResponse(id, -32601, `Method not found: ${method}`)
}
