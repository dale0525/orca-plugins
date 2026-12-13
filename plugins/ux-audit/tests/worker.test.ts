/**
 * The worker lifecycle as Orca drives it: activation binds the advertised endpoint, the status bar
 * follows the state, a busy port degrades visibly instead of crashing, settings edits apply
 * without a restart, and deactivation releases the port.
 */
import assert from 'node:assert/strict'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mockHost, mountWorker, type MockHost, type TestWorker } from 'orca/testing'

import * as workerModule from '../src/worker.ts'
import { statusBarText } from '../src/worker.ts'

const STATUS_BAR_ID = 'ux-audit-status'

type StatusBarCall = { id: string; text?: string; tone?: string; tooltip?: string }

function statusBarCalls(worker: TestWorker): StatusBarCall[] {
  return worker.host.callsOf('statusBar.update') as StatusBarCall[]
}

function lastStatus(worker: TestWorker): StatusBarCall {
  const calls = statusBarCalls(worker)
  assert.ok(calls.length > 0, 'the worker keeps the status bar current')
  const last = calls.at(-1)
  assert.ok(last !== undefined)
  return last
}

/** Reserve a port, then release it so the worker can bind exactly that number. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  assert.ok(address !== null && typeof address !== 'string')
  const port = address.port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

function holdPort(port: number): Promise<Server> {
  const server = createServer()
  return new Promise<Server>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

function post(port: number, message: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(message))
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      // A fresh socket per request: a pooled one can be closed by `restartMcp` between calls,
      // which the client reports as a reset rather than as a real answer.
      agent: false,
      headers: { 'content-type': 'application/json', 'content-length': String(payload.length), connection: 'close' },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('error', reject)
    request.write(payload)
    request.end()
  })
}

test('activation binds the advertised endpoint and answers the MCP handshake', async () => {
  const port = await freePort()
  const previous = process.env.UX_AUDIT_MCP_PORT
  process.env.UX_AUDIT_MCP_PORT = String(port)
  const worker = await mountWorker(workerModule)
  try {
    assert.deepEqual(worker.refusals, [], 'the worker asks for nothing it did not declare')
    assert.equal(lastStatus(worker).id, STATUS_BAR_ID)
    assert.equal(lastStatus(worker).text, 'UX 审计')
    assert.equal(lastStatus(worker).tone, 'neutral')

    const initialized = await post(port, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    assert.equal(initialized.status, 200)
    const initResult = JSON.parse(initialized.body) as { result: { instructions: string; serverInfo: { name: string } } }
    assert.equal(initResult.result.serverInfo.name, 'ux-audit')
    assert.ok(initResult.result.instructions.includes('ux_open'))

    const listed = await post(port, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const tools = (JSON.parse(listed.body) as { result: { tools: { name: string }[] } }).result.tools
    assert.equal(tools.length, 9)

    const status = await worker.command('uxAudit.showStatus')
    assert.ok(typeof status === 'string')
    assert.ok(status.includes(`http://127.0.0.1:${port}/mcp`), status)
    assert.ok(status.includes('会话：空闲'), status)

    assert.equal(await worker.command('uxAudit.closeSession'), '当前没有打开的审计会话')

    const restarted = await worker.command('uxAudit.restartMcp')
    assert.ok(String(restarted).includes('重新监听'), String(restarted))
    assert.equal((await post(port, { jsonrpc: '2.0', id: 3, method: 'ping' })).status, 200)
  } finally {
    await worker.deactivate()
    if (previous === undefined) delete process.env.UX_AUDIT_MCP_PORT
    else process.env.UX_AUDIT_MCP_PORT = previous
  }
})

test('the status bar names one platform or counts several live runs', () => {
  assert.equal(statusBarText({ phase: 'idle', count: 0, kind: null }), 'UX 审计')
  assert.equal(statusBarText({ phase: 'error', count: 0, kind: null }), 'UX 端口冲突')
  assert.equal(statusBarText({ phase: 'active', count: 1, kind: 'web' }), 'UX 审计中 (web)')
  assert.equal(statusBarText({ phase: 'active', count: 3, kind: null }), 'UX 审计中 (3 个会话)')
})

test('a port already in use degrades to a danger status bar and recovers on restart', async () => {
  const port = await freePort()
  const blocker = await holdPort(port)
  const previous = process.env.UX_AUDIT_MCP_PORT
  process.env.UX_AUDIT_MCP_PORT = String(port)
  const worker = await mountWorker(workerModule)
  try {
    assert.equal(lastStatus(worker).text, 'UX 端口冲突')
    assert.equal(lastStatus(worker).tone, 'danger')
    assert.ok(worker.host.callsOf('notifications.show').length > 0, 'the person is told, not left guessing')
    assert.deepEqual(worker.refusals, [])

    const status = await worker.command('uxAudit.showStatus')
    assert.ok(typeof status === 'string' && status.includes('未监听'), String(status))

    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    const restarted = await worker.command('uxAudit.restartMcp')
    assert.ok(String(restarted).includes('重新监听'), String(restarted))
    assert.equal(lastStatus(worker).text, 'UX 审计')
    assert.equal(lastStatus(worker).tone, 'neutral')
    assert.equal((await post(port, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)
  } finally {
    await worker.deactivate()
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    if (previous === undefined) delete process.env.UX_AUDIT_MCP_PORT
    else process.env.UX_AUDIT_MCP_PORT = previous
  }
})

test('a settings change is picked up without a restart', async () => {
  const port = await freePort()
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-worker-settings-'))
  const first = join(root, 'first')
  const second = join(root, 'second')
  const previous = process.env.UX_AUDIT_MCP_PORT
  process.env.UX_AUDIT_MCP_PORT = String(port)
  const host = mockHost({ settings: { dataDir: first } }) as MockHost & {
    bridge: { call(method: string, params: unknown): Promise<unknown> }
  }
  const worker = await mountWorker(workerModule, { host })
  try {
    const before = await worker.command('uxAudit.showStatus')
    assert.ok(typeof before === 'string' && before.includes(first), String(before))

    // Orca's Settings page writes through the host, which tells every `settings.onDidChange`
    // listener; the worker re-reads its configuration from there.
    await host.bridge.call('settings.set', { key: 'dataDir', value: second })
    await new Promise((resolve) => setTimeout(resolve, 20))

    const after = await worker.command('uxAudit.showStatus')
    assert.ok(typeof after === 'string' && after.includes(second), String(after))
    assert.ok(typeof after === 'string' && !after.includes(first), String(after))
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.UX_AUDIT_MCP_PORT
    else process.env.UX_AUDIT_MCP_PORT = previous
  }
})

test('deactivation releases the port', async () => {
  const port = await freePort()
  const previous = process.env.UX_AUDIT_MCP_PORT
  process.env.UX_AUDIT_MCP_PORT = String(port)
  const worker = await mountWorker(workerModule)
  try {
    assert.equal((await post(port, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)
  } finally {
    await worker.deactivate()
    if (previous === undefined) delete process.env.UX_AUDIT_MCP_PORT
    else process.env.UX_AUDIT_MCP_PORT = previous
  }
  await assert.rejects(() => post(port, { jsonrpc: '2.0', id: 1, method: 'ping' }), /ECONNREFUSED|socket hang up/u)
  const rebound = await startOn(port)
  await new Promise<void>((resolve) => rebound.close(() => resolve()))
})

/** Bind the port again, proving `deactivate()` released it rather than merely hiding it. */
function startOn(port: number): Promise<Server> {
  return holdPort(port)
}
