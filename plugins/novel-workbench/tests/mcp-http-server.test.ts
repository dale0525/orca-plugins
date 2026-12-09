import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startMcpHttpServer } from '../src/mcp-http-server.ts'

const STYLE_SAMPLES = fileURLToPath(new URL('./fixtures/synthetic-samples', import.meta.url))

function makeRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  mkdirSync(join(root, 'works', 'demo'), { recursive: true })
  mkdirSync(join(root, 'packages', 'workbench-server'), { recursive: true })
  writeFileSync(join(root, 'works', 'demo', 'project.yaml'), 'project_id: project_demo\ncurrent_stage: 01_novel\n')
  mkdirSync(join(root, 'works', 'demo', 'canon'), { recursive: true })
  writeFileSync(join(root, 'works', 'demo', 'canon', 'book.yaml'), 'title: 测试作品\n')
  mkdirSync(join(root, 'works', 'demo', '01_novel', 'events', 'unit_u01'), { recursive: true })
  writeFileSync(join(root, 'works', 'demo', '01_novel', 'events', 'unit_u01', '001.md'), '他推门进去，屋里没有人。\n')
  return root
}

function post(
  port: number,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  const data = typeof body === 'string' ? body : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...headers,
      },
    }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { text += chunk })
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }))
    })
    request.on('error', reject)
    request.write(data)
    request.end()
  })
}

function payloadOf(response: { body: string }): Record<string, any> {
  const message = JSON.parse(response.body)
  assert.ok(Array.isArray(message.result?.content), 'tool result must carry text content')
  return JSON.parse(message.result.content[0].text)
}

function callTool(port: number, name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  return post(port, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  }).then(payloadOf)
}

test('streamable HTTP serves initialize, notifications, tools and workspace routing', async (t) => {
  const root = makeRoot('dsh-mcp-http-')
  const server = await startMcpHttpServer({ port: 0, getWorkspaceRoot: () => root })
  assert.ok(server, 'server must listen on a free port')
  t.after(async () => {
    await server?.close()
    rmSync(root, { recursive: true, force: true })
  })

  const initialized = await post(server.port, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
  })
  assert.equal(initialized.status, 200)
  const initMessage = JSON.parse(initialized.body)
  assert.deepEqual(initMessage.result.serverInfo, { name: 'novel-workbench', version: '0.1.0' })
  assert.deepEqual(initMessage.result.capabilities, { tools: {} })

  const notified = await post(server.port, { jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(notified.status, 202)
  assert.equal(notified.body, '')

  const listed = await post(server.port, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.equal(listed.status, 200)
  assert.equal(JSON.parse(listed.body).result.tools.length, 8)

  const active = await post(server.port, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_active_work', arguments: {} },
  })
  const activePayload = payloadOf(active)
  assert.equal(activePayload.available_works[0].path, 'works/demo')

  const sameOrigin = await post(server.port, { jsonrpc: '2.0', id: 4, method: 'ping' }, {
    Origin: `http://127.0.0.1:${server.port}`,
  })
  assert.equal(sameOrigin.status, 200)

  const invalidHost = await post(server.port, { jsonrpc: '2.0', id: 5, method: 'ping' }, {
    Host: 'evil.example',
  })
  assert.equal(invalidHost.status, 403)

  const crossOrigin = await post(server.port, { jsonrpc: '2.0', id: 6, method: 'ping' }, {
    Origin: 'http://evil.example',
  })
  assert.equal(crossOrigin.status, 403)

  const parseError = await post(server.port, 'not json')
  assert.equal(parseError.status, 400)
  assert.equal(JSON.parse(parseError.body).error.code, -32700)

  await server.close()
  await assert.rejects(post(server.port, { jsonrpc: '2.0', id: 7, method: 'ping' }))
})

test('a non-works workspace keeps the handshake alive and refuses only tool calls', async (t) => {
  const server = await startMcpHttpServer({ port: 0, getWorkspaceRoot: () => null })
  assert.ok(server)
  t.after(async () => { await server?.close() })

  const initialized = await post(server.port, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  })
  assert.equal(initialized.status, 200)

  const ping = await post(server.port, { jsonrpc: '2.0', id: 2, method: 'ping' })
  assert.equal(ping.status, 200)

  const listed = await post(server.port, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
  assert.equal(JSON.parse(listed.body).result.tools.length, 8)

  const refused = await post(server.port, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'get_active_work', arguments: {} },
  })
  const refusedMessage = JSON.parse(refused.body)
  assert.equal(refusedMessage.result.isError, true)
  assert.equal(payloadOf(refused).error, 'not_novel_works_workspace')
})

test('an explicit workspace_root overrides a missing active workspace', async (t) => {
  const root = makeRoot('dsh-mcp-http-override-')
  const server = await startMcpHttpServer({ port: 0, getWorkspaceRoot: () => null })
  assert.ok(server)
  t.after(async () => {
    await server?.close()
    rmSync(root, { recursive: true, force: true })
  })

  const active = await post(server.port, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'get_active_work', arguments: { workspace_root: root } },
  })
  assert.equal(active.status, 200)
  assert.equal(payloadOf(active).available_works[0].path, 'works/demo')
})

test('GET on /mcp is refused with 405', async (t) => {
  const server = await startMcpHttpServer({ port: 0, getWorkspaceRoot: () => null })
  assert.ok(server)
  t.after(async () => { await server?.close() })

  const status = await new Promise<number>((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1',
      port: server.port,
      path: '/mcp',
      method: 'GET',
    }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode ?? 0))
    })
    request.on('error', reject)
    request.end()
  })
  assert.equal(status, 405)
})

test('no active workspace and no configured fallback returns not_novel_works_workspace', async (t) => {
  const server = await startMcpHttpServer({ port: 0, getWorkspaceRoot: () => null })
  assert.ok(server)
  t.after(async () => { await server?.close() })

  const response = await post(server.port, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'get_active_work', arguments: {} },
  })
  assert.equal(response.status, 200)
  const message = JSON.parse(response.body)
  assert.equal(message.result.isError, true)
  const payload = JSON.parse(message.result.content[0].text)
  assert.equal(payload.error, 'not_novel_works_workspace')
})

test('a listen failure rejects instead of resolving null so mcpError is observable', async (t) => {
  const blocker = createServer()
  await new Promise<void>((resolvePromise) => blocker.listen(0, '127.0.0.1', resolvePromise))
  const port = (blocker.address() as { port: number }).port
  t.after(() => new Promise<void>((resolvePromise) => blocker.close(() => resolvePromise())))
  await assert.rejects(
    startMcpHttpServer({ port, getWorkspaceRoot: () => null }),
    (error: NodeJS.ErrnoException) => error.code === 'EADDRINUSE',
  )
})

test('extract_mentor_sample works without a works repository and blank parameters keep defaults', async (t) => {
  const server = await startMcpHttpServer({
    port: 0,
    getWorkspaceRoot: () => null,
    getToolDefaults: () => ({ samples_dir: STYLE_SAMPLES }),
  })
  assert.ok(server)
  t.after(async () => { await server?.close() })

  const extracted = await callTool(server.port, 'extract_mentor_sample', { genre: ['xianxia'], samples_dir: '' })
  assert.equal(extracted.mode, 'axes')
  assert.ok(Array.isArray(extracted.sources) && extracted.sources.length > 0, 'the blank samples_dir must not erase the default')

  const degraded = await callTool(server.port, 'extract_mentor_sample', {
    genre: ['xianxia'],
    samples_dir: join(tmpdir(), 'dsh-no-such-samples'),
  })
  assert.ok(degraded.warnings.some((warning: string) => warning.includes('样本目录不存在')))
})

test('audit_event_prose is served end to end and refuses traversal and outside mentors', async (t) => {
  const root = makeRoot('dsh-mcp-http-audit-')
  const server = await startMcpHttpServer({ port: 0, getWorkspaceRoot: () => root })
  assert.ok(server)
  t.after(async () => {
    await server?.close()
    rmSync(root, { recursive: true, force: true })
  })

  const normal = await callTool(server.port, 'audit_event_prose', {
    path: 'works/demo/01_novel/events/unit_u01/001.md',
  })
  assert.equal(normal.summary.path, 'works/demo/01_novel/events/unit_u01/001.md')

  for (const args of [
    { path: 'works/demo/../../etc/passwd' },
    { path: 'works/demo/01_novel/events/unit_u01/001.md', project_path: 'works/../demo' },
    { path: 'works/demo/01_novel/events/unit_u01/001.md', mentor: ['/etc/passwd'] },
  ]) {
    const refused = await post(server.port, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'audit_event_prose', arguments: args },
    })
    const message = JSON.parse(refused.body)
    assert.equal(message.result.isError, true)
    assert.ok(['path_outside_works', 'invalid_path', 'invalid_project_path'].includes(payloadOf(refused).error))
  }
})
