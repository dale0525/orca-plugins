#!/usr/bin/env node
/**
 * Novel Workbench MCP stdio entry.
 *
 * This file owns newline-delimited JSON-RPC framing only. The shared dispatcher
 * in ./rpc.mjs serves both this transport and the worker's Streamable HTTP
 * endpoint; the six tools and workspace containment live in ./tools.mjs and
 * ./lib.mjs.
 */

import { handleRpcMessage } from './rpc.mjs'

const MAX_FRAME_BYTES = 16 * 1024 * 1024

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handleLine(line) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    sendError(null, -32700, 'Parse error')
    return
  }
  const response = await handleRpcMessage(message)
  if (response !== null) send(response)
}

let chain = Promise.resolve()
let buffer = ''
let discarding = false

function enqueue(line) {
  if (line.trim() === '') return
  chain = chain
    .then(() => handleLine(line))
    .catch((error) => {
      process.stderr.write(`[novel-workbench-mcp] ${String(error?.stack ?? error)}\n`)
    })
}

function consume() {
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) {
      if (discarding) {
        buffer = ''
        return
      }
      if (!discarding && Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) {
        sendError(null, -32600, 'Request too large')
        buffer = ''
        discarding = true
      }
      return
    }
    const raw = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    if (discarding) {
      discarding = false
      continue
    }
    if (Buffer.byteLength(raw, 'utf8') > MAX_FRAME_BYTES) {
      sendError(null, -32600, 'Request too large')
      continue
    }
    enqueue(raw.replace(/\r$/, ''))
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  consume()
})
process.stdin.on('end', () => {
  if (buffer.trim() !== '' && !discarding) enqueue(buffer.trim())
})
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error?.code !== 'EPIPE') throw error
  })
}
