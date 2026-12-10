/**
 * The MCP surface end to end, without a browser: the JSON-RPC dispatcher, the HTTP contract Orca's
 * bridge relies on, and the eight tools driven by a fake driver.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { normalizeSettings } from '../src/core/config.ts'
import type { AuditDriver, TargetDescriptor } from '../src/core/driver.ts'
import { DEFAULT_MCP_PORT, MAX_BODY_BYTES, startMcpHttpServer } from '../src/mcp/http-server.ts'
import { handleRpcMessage, negotiateProtocolVersion, type RpcContext } from '../src/mcp/rpc.ts'
import { createUxAuditTools, DESKTOP_UNSUPPORTED, INSTRUCTIONS, type SessionState, type UxAuditTools } from '../src/mcp/tools.ts'

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'http://127.0.0.1/fixture',
  title: 'Fixture',
  url: 'http://127.0.0.1/fixture',
  viewport: '1440x900',
  docWidth: 1600,
  docHeight: 1200,
  overflowX: 160,
}

/** A 1×1 PNG: enough to prove the image block carries real bytes. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

type Recorder = { acts: string[]; closed: number; probes: string[][] }

function fakeDriver(recorder: Recorder): AuditDriver {
  return {
    kind: 'web',
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow', 'console'],
      actions: ['click', 'fill', 'press', 'scroll', 'hover', 'hotkey', 'swipe'],
      stressModes: ['rapid-click', 'long-input', 'empty-submit'],
      networkCounting: true,
    },
    async open() {
      return DESCRIPTOR
    },
    async screenshot() {
      return {
        shots: [{ data: PNG, mediaType: 'image/png', width: 1, height: 1 }],
        pageWidth: 1600,
        pageHeight: 1200,
        scale: 1,
        split: false,
      }
    },
    async readElements() {
      return {
        elements: [
          { index: 0, role: 'button', name: '提交', selector: '#submit', ref: '[data-ux-idx="1"]', rect: { x: 10, y: 20, width: 80, height: 32 } },
          { index: 1, role: 'textbox', name: '名称', selector: '#name', ref: '[data-ux-idx="2"]', rect: { x: 10, y: 60, width: 200, height: 32 } },
        ],
        truncated: false,
      }
    },
    async probe(checks) {
      recorder.probes.push([...checks])
      return {
        findings: [{ probe: 'overflow', severity: 'P0', title: '内容被裁切且无法滚动查看', selector: 'html', detail: { excess: 160 } }],
        inconclusive: [{ probe: 'contrast', reason: 'gradient', count: 1 }],
        truncated: 0,
      }
    },
    async act(request) {
      recorder.acts.push(request.action)
      return { target: request.target ?? 'click', changed: true }
    },
    async stress(request) {
      return { observation: { mode: request.mode }, findings: [], inconclusive: [] }
    },
    async checkExpectation() {
      return undefined
    },
    async goto() {
      return undefined
    },
    async setViewport() {
      return undefined
    },
    describeTarget() {
      return DESCRIPTOR
    },
    async close() {
      recorder.closed += 1
    },
  }
}

function makeTools(dataDir: string): { tools: UxAuditTools; recorder: Recorder } {
  const recorder: Recorder = { acts: [], closed: 0, probes: [] }
  const config = normalizeSettings({ dataDir })
  const tools = createUxAuditTools({
    getConfig: () => config,
    logger: { info() {}, warn() {} },
    makeDriver: () => fakeDriver(recorder),
  })
  return { tools, recorder }
}

/** A driver that returns `count` screenshots per capture, to exercise the inline cap. */
function manyShotTools(dataDir: string, count: number): UxAuditTools {
  const recorder: Recorder = { acts: [], closed: 0, probes: [] }
  const base = fakeDriver(recorder)
  const config = normalizeSettings({ dataDir })
  return createUxAuditTools({
    getConfig: () => config,
    logger: { info() {}, warn() {} },
    makeDriver: () => ({
      ...base,
      async screenshot() {
        return {
          shots: Array.from({ length: count }, () => ({ data: PNG, mediaType: 'image/png' as const, width: 1, height: 1 })),
          pageWidth: 1600,
          pageHeight: 1200,
          scale: 1,
          split: false,
        }
      },
    }),
  })
}

function contextFor(tools: UxAuditTools): RpcContext {
  return {
    serverInfo: { name: 'ux-audit', version: '0.1.0' },
    instructions: tools.instructions,
    tools: tools.tools,
    callTool: (name, args, options) => tools.callTool(name, args, options),
  }
}

type HttpResult = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function send(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer; chunked?: boolean } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(options.body)
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: options.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        // Without a `content-length` Node uses `Transfer-Encoding: chunked`.
        ...(body === undefined || options.chunked === true ? {} : { 'content-length': String(body.length) }),
        ...options.headers,
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
    if (body !== undefined) request.write(body)
    request.end()
  })
}

test('the protocol version is negotiated and defaults when unknown', () => {
  assert.equal(negotiateProtocolVersion('2024-11-05'), '2024-11-05')
  assert.equal(negotiateProtocolVersion('2025-06-18'), '2025-06-18')
  assert.equal(negotiateProtocolVersion('1999-01-01'), '2025-03-26')
  assert.equal(negotiateProtocolVersion(undefined), '2025-03-26')
})

test('initialize answers with the version, capabilities, server info and instructions', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-rpc-'))
  try {
    const { tools } = makeTools(dataDir)
    const response = await handleRpcMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      contextFor(tools),
    )
    assert.ok(response !== null && 'result' in response)
    const result = response.result as { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string }; instructions: string }
    assert.equal(result.protocolVersion, '2025-03-26')
    assert.deepEqual(result.capabilities.tools, {})
    assert.equal(result.serverInfo.name, 'ux-audit')
    assert.equal(result.instructions, INSTRUCTIONS)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a notification is answered with nothing and an unknown method with -32601', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-rpc-'))
  try {
    const { tools } = makeTools(dataDir)
    const ctx = contextFor(tools)
    assert.equal(await handleRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx), null)
    const unknown = await handleRpcMessage({ jsonrpc: '2.0', id: 9, method: 'resources/list' }, ctx)
    assert.ok(unknown !== null && 'error' in unknown)
    assert.equal(unknown.error.code, -32601)
    const invalid = await handleRpcMessage([1, 2], ctx)
    assert.ok(invalid !== null && 'error' in invalid)
    assert.equal(invalid.error.code, -32600)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('tools/list advertises exactly the eight tools, each closed to extra arguments', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-rpc-'))
  try {
    const { tools } = makeTools(dataDir)
    const response = await handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, contextFor(tools))
    assert.ok(response !== null && 'result' in response)
    const listed = (response.result as { tools: { name: string; inputSchema: { additionalProperties: boolean; required?: string[] } }[] }).tools
    assert.deepEqual(
      listed.map((tool) => tool.name),
      ['ux_open', 'ux_screenshot', 'ux_probe', 'ux_act', 'ux_stress', 'ux_run_flow', 'ux_report', 'ux_close'],
    )
    for (const tool of listed) {
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must refuse unknown arguments`)
    }
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_act')?.inputSchema.required, ['action'])
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_stress')?.inputSchema.required, ['mode'])
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_run_flow')?.inputSchema.required, ['steps'])
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_report')?.inputSchema.required, ['findings'])
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('the eight tools run in order and return text plus inline images', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools, recorder } = makeTools(dataDir)
    const call = (name: string, args: Record<string, unknown>) => tools.callTool(name, args)

    const opened = await call('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture', viewport: 'desktop' })
    assert.equal(opened.isError, undefined)
    assert.equal(opened.content[0]?.type, 'text')
    const openValue = JSON.parse((opened.content[0] as { text: string }).text) as {
      runId: string
      targetType: string
      elements: { index: number }[]
      shots: { path: string; bytes: number }[]
      note: string
      overflowX: number
    }
    assert.match(openValue.runId, /^\d{14}-[0-9a-f]{8}$/u)
    assert.equal(openValue.targetType, 'web')
    assert.equal(openValue.elements.length, 2)
    assert.equal(openValue.overflowX, 160)
    assert.equal(opened.content.length, 2, 'the text block plus one image')
    assert.equal(opened.content[1]?.type, 'image')
    assert.equal((opened.content[1] as { mimeType: string }).mimeType, 'image/png')
    assert.ok(openValue.shots[0]?.path.endsWith('.png'))
    assert.equal(openValue.shots[0]?.bytes, PNG.length)

    const shot = await call('ux_screenshot', { format: 'png' })
    assert.equal(shot.content[1]?.type, 'image')
    const shotValue = JSON.parse((shot.content[0] as { text: string }).text) as { scale: number; split: boolean }
    assert.equal(shotValue.scale, 1)
    assert.equal(shotValue.split, false)

    const probed = await call('ux_probe', { checks: ['overflow', 'console'] })
    const probeValue = JSON.parse((probed.content[0] as { text: string }).text) as {
      findings: unknown[]
      inconclusive: unknown[]
      counts: Record<string, number>
    }
    assert.equal(probeValue.findings.length, 1)
    assert.equal(probeValue.counts.P0, 1)
    assert.deepEqual(recorder.probes.at(-1), ['overflow', 'console'])

    const acted = await call('ux_act', { action: 'click', target: '0' })
    const actValue = JSON.parse((acted.content[0] as { text: string }).text) as { changed: boolean; target: string }
    assert.equal(actValue.changed, true)
    assert.deepEqual(recorder.acts, ['click'])

    const stressed = await call('ux_stress', { mode: 'rapid-click', selector: '0' })
    const stressValue = JSON.parse((stressed.content[0] as { text: string }).text) as { observation: { mode: string } }
    assert.equal(stressValue.observation.mode, 'rapid-click')

    const flowed = await call('ux_run_flow', {
      steps: [{ name: '再点一次', action: 'click', target: '0', screenshot: 'none' }],
    })
    const flowValue = JSON.parse((flowed.content[0] as { text: string }).text) as {
      failedAt: number
      steps: { ok: boolean }[]
    }
    assert.equal(flowValue.failedAt, -1)
    assert.equal(flowValue.steps[0]?.ok, true)

    const reported = await call('ux_report', {
      findings: [{ severity: 'P0', title: '提交按钮无响应', probe: 'stress:rapid-click', evidence: { clicks: 10 } }],
      inconclusive: [{ probe: 'contrast', reason: 'gradient', count: 1 }],
    })
    const reportValue = JSON.parse((reported.content[0] as { text: string }).text) as {
      reportPath: string
      findingsPath: string
      counts: Record<string, number>
    }
    assert.equal(reportValue.counts.P0, 1)
    assert.ok(readFileSync(reportValue.reportPath, 'utf8').includes('提交按钮无响应'))
    const findingsJson = JSON.parse(readFileSync(reportValue.findingsPath, 'utf8')) as { findings: { detail: { clicks: number } }[] }
    assert.equal(findingsJson.findings[0]?.detail.clicks, 10)

    const closed = await call('ux_close', {})
    const closeValue = JSON.parse((closed.content[0] as { text: string }).text) as { closed: boolean; runId: string }
    assert.equal(closeValue.closed, true)
    assert.equal(closeValue.runId, openValue.runId)
    assert.equal(recorder.closed, 1)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_open refuses desktop with the orca-computer-use pointer', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools } = makeTools(dataDir)
    const result = await tools.callTool('ux_open', { targetType: 'desktop' })
    assert.equal(result.isError, true)
    assert.equal((result.content[0] as { text: string }).text, DESKTOP_UNSUPPORTED)
    assert.ok(DESKTOP_UNSUPPORTED.includes('orca-computer-use'))
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_open explains why iOS is unavailable instead of pretending', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    // No driver seam here: the real iOS driver's platform gate is what is under test.
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} } })
    const result = await tools.callTool('ux_open', { targetType: 'ios' })
    assert.equal(result.isError, true)
    const message = (result.content[0] as { text: string }).text
    assert.ok(message.includes('iOS'), message)
    assert.ok(message.includes('macOS') || message.includes('Xcode'), message)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('argument validation rejects a half-specified clip and an unknown probe', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools } = makeTools(dataDir)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const clip = await tools.callTool('ux_screenshot', { x: 0, y: 0 })
    assert.equal(clip.isError, true)
    assert.match((clip.content[0] as { text: string }).text, /all of "x", "y", "width" and "height"/u)

    const probe = await tools.callTool('ux_probe', { checks: ['nope'] })
    assert.equal(probe.isError, true)
    assert.match((probe.content[0] as { text: string }).text, /unknown probe/u)

    const wrongRun = await tools.callTool('ux_probe', { runId: 'other' })
    assert.equal(wrongRun.isError, true)
    assert.match((wrongRun.content[0] as { text: string }).text, /is not the active run/u)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('at most four images are inlined, and the note says where the rest went', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const tools = manyShotTools(dataDir, 6)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const value = JSON.parse((opened.content[0] as { text: string }).text) as {
      shots: { path: string }[]
      note: string
    }
    assert.equal(opened.content.length, 1 + 4, 'the text block plus four image blocks')
    assert.equal(value.shots.length, 4)
    assert.ok(value.note.includes('只内联了前 4 张截图'), value.note)
    assert.ok(value.note.includes(value.shots.map((shot) => shot.path).join(', ')), 'the note names the saved paths')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('an idle timeout closes the run and reports the session as inactive', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const recorder: Recorder = { acts: [], closed: 0, probes: [] }
    const states: SessionState[] = []
    // The settings form cannot express a sub-second timeout; the session takes the raw number.
    const config = { ...normalizeSettings({ dataDir }), idleTimeoutSec: 0.05 }
    const tools = createUxAuditTools({
      getConfig: () => config,
      logger: { info() {}, warn() {} },
      makeDriver: () => fakeDriver(recorder),
      onSessionChange: (state) => states.push(state),
    })
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    assert.equal(states.at(-1)?.active, true, 'opening reports a running session')
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(recorder.closed, 1, 'the idle timer closed the driver')
    assert.equal(states.at(-1)?.active, false, 'the status bar leaves the running state')
    assert.equal(states.at(-1)?.kind, null)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('the HTTP endpoint matches the contract Orca’s MCP bridge relies on', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-http-'))
  const { tools } = makeTools(dataDir)
  const server = await startMcpHttpServer({
    port: 0,
    handleMessage: (message, options) => handleRpcMessage(message, contextFor(tools), options),
  })
  assert.ok(server !== null)
  try {
    assert.equal(DEFAULT_MCP_PORT, 41741, 'the advertised port is fixed by the manifest')

    const initialized = await send(server.port, '/mcp', {
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    })
    assert.equal(initialized.status, 200)
    assert.match(String(initialized.headers['content-type']), /application\/json/u)

    const notification = await send(server.port, '/mcp', {
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    assert.equal(notification.status, 202)
    assert.equal(notification.body, '')

    const get = await send(server.port, '/mcp', { method: 'GET' })
    assert.equal(get.status, 405)
    assert.equal(get.headers.allow, 'POST')
    const del = await send(server.port, '/mcp', { method: 'DELETE' })
    assert.equal(del.status, 405)
    assert.equal(del.headers.allow, 'POST')

    assert.equal((await send(server.port, '/other', { body: '{}' })).status, 404)
    assert.equal((await send(server.port, '/mcp', { headers: { host: 'evil.example' }, body: '{}' })).status, 403)
    assert.equal(
      (await send(server.port, '/mcp', { headers: { origin: 'http://evil.example' }, body: '{}' })).status,
      403,
    )
    assert.equal((await send(server.port, '/mcp', { headers: { origin: `http://127.0.0.1:${server.port}` }, body: '{}' })).status, 200)
    // A lookalike host or origin must not slip through: the guard compares exact set members.
    assert.equal(
      (await send(server.port, '/mcp', { headers: { host: `127.0.0.1.evil.com:${server.port}` }, body: '{}' })).status,
      403,
    )
    assert.equal(
      (await send(server.port, '/mcp', { headers: { origin: `http://127.0.0.1.evil.com:${server.port}` }, body: '{}' })).status,
      403,
    )

    const broken = await send(server.port, '/mcp', { body: '{not json' })
    assert.equal(broken.status, 400)
    assert.equal((JSON.parse(broken.body) as { error: { code: number } }).error.code, -32700)

    const tooLarge = await send(server.port, '/mcp', { body: Buffer.alloc(MAX_BODY_BYTES + 1, 0x20) })
    assert.equal(tooLarge.status, 413)

    // The cap counts received bytes, so a chunked body without a content-length is capped too.
    const chunked = await send(server.port, '/mcp', { chunked: true, body: Buffer.alloc(MAX_BODY_BYTES + 1, 0x20) })
    assert.equal(chunked.status, 413)

    // The listener survives the rejected payload.
    const ping = await send(server.port, '/mcp', { body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) })
    assert.equal(ping.status, 200)
    assert.deepEqual(JSON.parse(ping.body), { jsonrpc: '2.0', id: 2, result: {} })
  } finally {
    await server.close()
    await tools.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('close() releases the port so it can be bound again immediately', async () => {
  const server = await startMcpHttpServer({
    port: 0,
    handleMessage: async () => ({ jsonrpc: '2.0', id: 1, result: {} }),
  })
  assert.ok(server !== null)
  const port = server.port
  await server.close()
  const rebound = await startMcpHttpServer({
    port,
    handleMessage: async () => ({ jsonrpc: '2.0', id: 1, result: {} }),
  })
  assert.ok(rebound !== null)
  await rebound.close()
})
