/**
 * Shared JSON-RPC 2.0 dispatcher for the stdio and Streamable HTTP transports.
 *
 * It returns a response object for requests and `null` for every notification,
 * so neither transport can accidentally write to a notification.
 */

import { TOOLS, callTool as defaultCallTool } from './tools.mjs'
import { ToolError } from './lib.mjs'

export const SERVER_INFO = { name: 'novel-workbench', version: '0.1.0' }
const PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18'])
const DEFAULT_PROTOCOL = '2024-11-05'

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function resultResponse(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function errorResponse(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function textContent(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

/**
 * Dispatch one parsed JSON-RPC message.
 *
 * @param {unknown} message - a parsed JSON value.
 * @param {{ callTool?: (name: string, args: object) => Promise<unknown> }} [ctx] - transport hooks.
 * @returns {Promise<object|null>} the response, or null for a notification.
 */
export async function handleRpcMessage(message, ctx = {}) {
  if (!isPlainObject(message)) {
    return errorResponse(null, -32600, 'Invalid Request')
  }
  const { id, method, params } = message
  const isNotification = id === undefined
  if (typeof method !== 'string') {
    return isNotification ? null : errorResponse(id, -32600, 'Invalid Request')
  }
  if (isNotification) return null

  if (method === 'initialize') {
    const requested = isPlainObject(params) && typeof params.protocolVersion === 'string'
      ? params.protocolVersion
      : ''
    return resultResponse(id, {
      protocolVersion: PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
  }
  if (method === 'ping') return resultResponse(id, {})
  if (method === 'tools/list') return resultResponse(id, { tools: TOOLS })
  if (method === 'tools/call') {
    if (
      !isPlainObject(params)
      || typeof params.name !== 'string'
      || params.name.trim() === ''
      || (params.arguments !== undefined && !isPlainObject(params.arguments))
    ) {
      return errorResponse(id, -32602, 'Invalid params')
    }
    const args = params.arguments ?? {}
    const runner = typeof ctx.callTool === 'function' ? ctx.callTool : defaultCallTool
    try {
      return resultResponse(id, textContent(await runner(params.name, args)))
    } catch (error) {
      const payload = error instanceof ToolError
        ? { ...error.details, error: error.code, message: error.message }
        : { error: 'internal_error', message: String(error?.message ?? error) }
      return resultResponse(id, { isError: true, ...textContent(payload) })
    }
  }
  return errorResponse(id, -32601, `Method not found: ${method}`)
}
