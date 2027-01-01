/**
 * The MCP surface end to end, without a browser: the JSON-RPC dispatcher, the HTTP contract Orca's
 * bridge relies on, and the nine tools driven by a fake driver.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test } from 'node:test'

import { normalizeSettings } from '../src/core/config.ts'
import type { ActionRequest, AuditDriver, TargetDescriptor } from '../src/core/driver.ts'
import { DEFAULT_MCP_PORT, MAX_BODY_BYTES, startMcpHttpServer } from '../src/mcp/http-server.ts'
import { handleRpcMessage, negotiateProtocolVersion, type RpcContext } from '../src/mcp/rpc.ts'
import { createUxAuditTools, DESKTOP_UNSUPPORTED, INSTRUCTIONS, type SessionState, type UxAuditTools } from '../src/mcp/tools.ts'

/** Parse a structured tool-error result (isError:true) into its frozen JSON contract. */
function parseError(result: { content: readonly { type: string; text?: string }[] }): {
  ok: boolean
  code: string
  error: string
  hint?: string
} {
  return JSON.parse((result.content[0] as { text: string }).text) as {
    ok: boolean
    code: string
    error: string
    hint?: string
  }
}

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

type Recorder = {
  acts: string[]
  requests: ActionRequest[]
  closed: number
  probes: string[][]
  colorSchemes: string[]
  opens: string[]
  /** Texts whose `expect.visible` the fake driver reports as unsatisfied. */
  missingText: Set<string>
}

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
      recorder.requests.push(request)
      return { target: request.target ?? 'click', changed: true }
    },
    async setColorScheme(scheme) {
      recorder.colorSchemes.push(scheme)
    },
    async stress(request) {
      return { observation: { mode: request.mode }, findings: [], inconclusive: [] }
    },
    async checkExpectation(expect) {
      const text = expect.visible
      return text !== undefined && recorder.missingText.has(text) ? `expected "${text}" to be visible` : undefined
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

function newRecorder(): Recorder {
  return { acts: [], requests: [], closed: 0, probes: [], colorSchemes: [], opens: [], missingText: new Set() }
}

function makeTools(dataDir: string): { tools: UxAuditTools; recorder: Recorder } {
  const recorder = newRecorder()
  const config = normalizeSettings({ dataDir })
  const tools = createUxAuditTools({
    getConfig: () => config,
    logger: { info() {}, warn() {} },
    makeDriver: (target) => {
      recorder.opens.push(target.url ?? target.cdpUrl ?? target.targetType)
      return fakeDriver(recorder)
    },
  })
  return { tools, recorder }
}

/** A driver that returns `count` screenshots per capture, to exercise the inline cap. */
function manyShotTools(dataDir: string, count: number): UxAuditTools {
  const recorder = newRecorder()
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
    serverInfo: { name: 'ux-audit', version: '0.2.0' },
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

test('tools/list advertises exactly the nine tools, each closed to extra arguments', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-rpc-'))
  try {
    const { tools } = makeTools(dataDir)
    const response = await handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, contextFor(tools))
    assert.ok(response !== null && 'result' in response)
    const listed = (response.result as { tools: { name: string; inputSchema: { additionalProperties: boolean; required?: string[] } }[] }).tools
    assert.deepEqual(
      listed.map((tool) => tool.name),
      ['ux_open', 'ux_screenshot', 'ux_probe', 'ux_act', 'ux_stress', 'ux_run_flow', 'ux_run_suite', 'ux_report', 'ux_close'],
    )
    for (const tool of listed) {
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must refuse unknown arguments`)
    }
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_act')?.inputSchema.required, ['action'])
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_stress')?.inputSchema.required, ['mode'])
    assert.equal(
      listed.find((tool) => tool.name === 'ux_run_flow')?.inputSchema.required,
      undefined,
      'steps and flowPath are mutually exclusive, so the schema cannot require either',
    )
    assert.deepEqual(listed.find((tool) => tool.name === 'ux_report')?.inputSchema.required, ['findings'])
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('the tools run in order and return text plus inline images', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools, recorder } = makeTools(dataDir)
    const call = (name: string, args: Record<string, unknown>) => tools.callTool(name, args)

    const opened = await call('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture', viewport: 'desktop', inlineImages: true })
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
    const shotValue = JSON.parse((shot.content[0] as { text: string }).text) as {
      scale: number
      split: boolean
      shots: { deduped?: boolean }[]
    }
    assert.equal(shotValue.scale, 1)
    assert.equal(shotValue.split, false)
    assert.equal(shotValue.shots[0]?.deduped, true, 'an identical image already inlined in this run is deduped')
    assert.equal(shot.content.length, 1, 'deduped screenshot adds no image block')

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
    const desktop = parseError(result)
    assert.equal(desktop.ok, false)
    assert.equal(desktop.code, 'UNSUPPORTED_CAPABILITY')
    assert.equal(desktop.error, DESKTOP_UNSUPPORTED)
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
    const iosError = parseError(result)
    assert.equal(iosError.code, 'UNSUPPORTED_CAPABILITY')
    const message = iosError.error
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
    const clipError = parseError(clip)
    assert.equal(clipError.ok, false)
    assert.equal(clipError.code, 'INVALID_ARGUMENT')
    assert.match(clipError.error, /all of "x", "y", "width" and "height"/u)

    const probe = await tools.callTool('ux_probe', { checks: ['nope'] })
    assert.equal(probe.isError, true)
    const probeError = parseError(probe)
    assert.equal(probeError.ok, false)
    assert.equal(probeError.code, 'INVALID_ARGUMENT')
    assert.match(probeError.error, /unknown probe/u)

    const wrongRun = await tools.callTool('ux_probe', { runId: 'other' })
    assert.equal(wrongRun.isError, true)
    const wrongRunError = parseError(wrongRun)
    assert.equal(wrongRunError.ok, false)
    assert.equal(wrongRunError.code, 'NOT_FOUND')
    assert.match(wrongRunError.error, /run "other" is not open/u)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('at most four images are inlined, and the note says where the rest went', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const tools = manyShotTools(dataDir, 6)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture', inlineImages: true })
    const value = JSON.parse((opened.content[0] as { text: string }).text) as {
      shots: { path: string }[]
      note: string
    }
    assert.equal(opened.content.length, 1 + 4, 'the text block plus four image blocks')
    assert.equal(value.shots.length, 6, 'all saved shots are listed with their paths')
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
    const recorder = newRecorder()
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

test('ux_act forwards select, press-by-key and page scroll to the driver', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools, recorder } = makeTools(dataDir)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })

    const selected = await tools.callTool('ux_act', { action: 'select', target: '1', value: 'b' })
    assert.equal(selected.isError, undefined)
    assert.equal(recorder.requests.at(-1)?.action, 'select')
    assert.equal(recorder.requests.at(-1)?.value, 'b')

    await tools.callTool('ux_act', { action: 'press', key: 'Enter' })
    assert.equal(recorder.requests.at(-1)?.key, 'Enter', 'press reads the key field')

    await tools.callTool('ux_act', { action: 'scroll' })
    assert.equal(recorder.requests.at(-1)?.action, 'scroll')
    assert.equal(recorder.requests.at(-1)?.target, undefined, 'a scroll without a target scrolls the page')

    const flowed = await tools.callTool('ux_run_flow', {
      steps: [
        { name: '切到深色', action: 'colorScheme', colorScheme: 'dark', screenshot: 'none' },
        { name: '选中第二项', action: 'select', target: '1', value: 'b', screenshot: 'none' },
        { name: '回车', action: 'press', key: 'Enter', screenshot: 'none' },
      ],
    })
    assert.equal(JSON.parse((flowed.content[0] as { text: string }).text).failedAt, -1)
    assert.deepEqual(recorder.colorSchemes, ['dark'])
    assert.equal(recorder.requests.at(-1)?.key, 'Enter', 'a flow step reaches the driver with its key')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_open reports the profile and network mode, and refuses a HAR mode without a path', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools } = makeTools(dataDir)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const openValue = JSON.parse((opened.content[0] as { text: string }).text) as {
      profileMode: string
      networkMode: string
      colorScheme?: string
    }
    assert.equal(openValue.profileMode, 'ephemeral', 'no profileName means an isolated temporary profile')
    assert.equal(openValue.networkMode, 'live')

    const named = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'http://127.0.0.1/fixture',
      profileName: 'work',
      colorScheme: 'dark',
    })
    const namedValue = JSON.parse((named.content[0] as { text: string }).text) as {
      profileMode: string
      profileName: string
      colorScheme: string
    }
    assert.equal(namedValue.profileMode, 'named')
    assert.equal(namedValue.profileName, 'work')
    assert.equal(namedValue.colorScheme, 'dark')

    const noHar = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'http://127.0.0.1/fixture',
      networkMode: 'record',
    })
    assert.equal(noHar.isError, true)
    const noHarError = parseError(noHar)
    assert.equal(noHarError.ok, false)
    assert.equal(noHarError.code, 'INVALID_ARGUMENT')
    assert.match(noHarError.error, /needs a harPath/u)

    const cdp = await tools.callTool('ux_open', {
      targetType: 'cdp',
      cdpUrl: 'http://127.0.0.1:9222',
      networkMode: 'replay',
      harPath: '/tmp/x.har',
    })
    assert.equal(cdp.isError, true)
    const cdpError = parseError(cdp)
    assert.equal(cdpError.ok, false)
    assert.equal(cdpError.code, 'UNSUPPORTED_CAPABILITY')
    assert.match(cdpError.error, /only supported for targetType "web"/u)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_run_flow with flowPath and vars opens and closes its own run', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    const flowPath = join(flowsDir, 'login.json')
    writeFileSync(flowPath, JSON.stringify({
      name: 'login-{{env}}',
      url: '{{baseUrl}}/login',
      steps: [
        { name: '打开 {{baseUrl}}', action: 'goto', url: '{{baseUrl}}/login', screenshot: 'none' },
        { name: '等待', action: 'wait', ms: 1, screenshot: 'none' },
      ],
    }))
    const { tools, recorder } = makeTools(dataDir)
    const result = await tools.callTool('ux_run_flow', {
      flowPath,
      vars: { baseUrl: 'http://127.0.0.1:9999', env: 'prod' },
    })
    assert.equal(result.isError, undefined)
    const value = JSON.parse((result.content[0] as { text: string }).text) as {
      flowName: string
      autoClosed: boolean
      failedAt: number
      steps: unknown[]
    }
    assert.equal(value.flowName, 'login-prod', 'the flow name is interpolated')
    assert.equal(value.failedAt, -1)
    assert.equal(value.steps.length, 2)
    assert.equal(value.autoClosed, true)
    assert.deepEqual(recorder.opens, ['http://127.0.0.1:9999/login'], 'the URL reached the driver substituted')
    assert.equal(recorder.closed, 1, 'the dedicated run is closed at the end')
    assert.equal(tools.session.size(), 0)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_run_flow refuses both or neither of steps and flowPath, and a missing variable', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    const flowPath = join(flowsDir, 'vars.json')
    writeFileSync(flowPath, JSON.stringify({
      url: '{{baseUrl}}/x',
      steps: [{ name: '打开', action: 'goto', url: '{{baseUrl}}/x', screenshot: 'none' }],
    }))
    const { tools } = makeTools(dataDir)
    const both = await tools.callTool('ux_run_flow', {
      flowPath,
      steps: [{ name: '打开', action: 'goto', url: 'http://127.0.0.1/', screenshot: 'none' }],
    })
    assert.equal(both.isError, true)
    const bothError = parseError(both)
    assert.equal(bothError.ok, false)
    assert.equal(bothError.code, 'INVALID_ARGUMENT')
    assert.match(bothError.error, /exactly one of "steps"/u)

    const neither = await tools.callTool('ux_run_flow', {})
    assert.equal(neither.isError, true)
    const neitherError = parseError(neither)
    assert.equal(neitherError.ok, false)
    assert.equal(neitherError.code, 'INVALID_ARGUMENT')
    assert.match(neitherError.error, /exactly one of "steps"/u)

    const missing = await tools.callTool('ux_run_flow', { flowPath })
    assert.equal(missing.isError, true)
    const missingError = parseError(missing)
    assert.equal(missingError.ok, false)
    assert.equal(missingError.code, 'INVALID_ARGUMENT')
    assert.match(missingError.error, /missing flow variable "baseUrl"/u)

    const badAction = await tools.callTool('ux_run_flow', {
      steps: [{ name: '传送', action: 'teleport', screenshot: 'none' }],
    })
    assert.equal(badAction.isError, true)
    const badActionError = parseError(badAction)
    assert.equal(badActionError.ok, false)
    assert.equal(badActionError.code, 'INVALID_ARGUMENT')
    assert.match(badActionError.error, /action must be one of/u)
    assert.equal(tools.session.size(), 0, 'a rejected flow never leaves a run behind')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_run_suite runs files in order, keeps going after a failure, and counts skips', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-suite-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    writeFileSync(join(flowsDir, '01-ok.json'), JSON.stringify({
      url: 'http://127.0.0.1/one',
      steps: [{ name: '打开', action: 'goto', url: 'http://127.0.0.1/one', screenshot: 'none' }],
    }))
    writeFileSync(join(flowsDir, '02-bad.json'), JSON.stringify({
      url: 'http://127.0.0.1/two',
      steps: [{ name: '等待', action: 'wait', ms: 1, expect: { visible: 'never-there' }, screenshot: 'none' }],
    }))
    writeFileSync(join(flowsDir, '03-skip.json'), JSON.stringify({
      skip: true,
      skipReason: '还没准备好',
      url: 'http://127.0.0.1/three',
      steps: [{ name: '打开', action: 'goto', url: 'http://127.0.0.1/three', screenshot: 'none' }],
    }))
    writeFileSync(join(flowsDir, '04-har.json'), JSON.stringify({
      networkPolicy: 'har-replay',
      steps: [{ name: '打开', action: 'goto', url: 'http://127.0.0.1/four', screenshot: 'none' }],
    }))
    writeFileSync(join(flowsDir, 'notes.txt'), 'not a flow')

    const { tools, recorder } = makeTools(dataDir)
    recorder.missingText.add('never-there')
    const result = await tools.callTool('ux_run_suite', { flowsDir })
    assert.equal(result.isError, undefined)
    const value = JSON.parse((result.content[0] as { text: string }).text) as {
      total: number
      passed: number
      failed: number
      skipped: number
      results: {
        name: string
        status: string
        failedStep: { index: number; name: string; reason: string } | null
        error: string | null
        runId: string | null
        shotPaths: string[]
      }[]
    }
    assert.equal(value.total, 4, 'the .txt file is not a flow')
    assert.equal(value.passed, 1)
    assert.equal(value.failed, 2)
    assert.equal(value.skipped, 1)
    assert.deepEqual(value.results.map((item) => item.name), ['01-ok', '02-bad', '03-skip', '04-har'])
    assert.equal(value.results[1]?.failedStep?.index, 0, 'the failing step is named')
    assert.match(value.results[3]?.error ?? '', /needs a harPath/u, 'a har-replay flow without a HAR fails loudly')
    assert.deepEqual(
      recorder.opens,
      ['http://127.0.0.1/one', 'http://127.0.0.1/two'],
      'the skipped file and the unplannable one never start a browser',
    )
    assert.equal(tools.session.size(), 0, 'every suite entry closed its run')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_close needs a runId while several runs are live, and all: true closes them', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const { tools, recorder } = makeTools(dataDir)
    const first = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/a' })
    const second = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/b' })
    const firstId = (JSON.parse((first.content[0] as { text: string }).text) as { runId: string }).runId
    const secondId = (JSON.parse((second.content[0] as { text: string }).text) as { runId: string }).runId
    assert.notEqual(firstId, secondId)

    const ambiguous = await tools.callTool('ux_close', {})
    assert.equal(ambiguous.isError, true)
    const ambiguousError = parseError(ambiguous)
    assert.equal(ambiguousError.ok, false)
    assert.equal(ambiguousError.code, 'INVALID_ARGUMENT')
    assert.match(ambiguousError.error, /pass "runId"/u)

    const closed = await tools.callTool('ux_close', { all: true })
    const value = JSON.parse((closed.content[0] as { text: string }).text) as {
      closed: boolean
      closedRunIds: string[]
    }
    assert.equal(value.closed, true)
    assert.deepEqual(value.closedRunIds, [firstId, secondId])
    assert.equal(recorder.closed, 2, 'both drivers were closed')
    assert.equal(tools.session.size(), 0)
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

test('a non-web flow with a HAR network mode is refused before a browser starts', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    const flowPath = join(flowsDir, 'android-replay.json')
    writeFileSync(flowPath, JSON.stringify({
      targetType: 'android',
      appPackage: 'com.example.app',
      networkPolicy: 'har-replay',
      harFile: './capture.har',
      steps: [{ name: '打开', action: 'wait', ms: 1, screenshot: 'none' }],
    }))
    const { tools, recorder } = makeTools(dataDir)
    const result = await tools.callTool('ux_run_flow', { flowPath })
    assert.equal(result.isError, true)
    const resultError = parseError(result)
    assert.equal(resultError.ok, false)
    assert.equal(resultError.code, 'UNSUPPORTED_CAPABILITY')
    assert.match(resultError.error, /only supported for targetType "web"/u)
    assert.deepEqual(recorder.opens, [], 'the gate fires before session.open')
    assert.equal(tools.session.size(), 0)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a suite skips a parked flow without needing its variables or HAR', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-suite-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    writeFileSync(join(flowsDir, 'parked.json'), JSON.stringify({
      skip: true,
      skipReason: '等待录制',
      networkPolicy: 'har-replay',
      url: '{{baseUrl}}/parked',
      steps: [{ name: '打开', action: 'goto', url: '{{baseUrl}}/parked', screenshot: 'none' }],
    }))
    const { tools, recorder } = makeTools(dataDir)
    // No vars and no harFile: a non-skipped flow would fail on both. The skip must win.
    const result = await tools.callTool('ux_run_suite', { flowsDir })
    assert.equal(result.isError, undefined)
    const value = JSON.parse((result.content[0] as { text: string }).text) as {
      skipped: number
      results: { name: string; status: string; error: string | null }[]
    }
    assert.equal(value.skipped, 1)
    assert.equal(value.results[0]?.status, 'skipped')
    assert.equal(value.results[0]?.error, '等待录制', 'the skip reason is kept')
    assert.deepEqual(recorder.opens, [], 'a skipped flow never opens a browser')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_run_flow refuses profileName/headed when it reuses a run, and ux_open reports an absolute harPath', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-tools-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    const flowPath = join(flowsDir, 'reuse.json')
    writeFileSync(flowPath, JSON.stringify({
      url: 'http://127.0.0.1/reuse',
      steps: [{ name: '打开', action: 'goto', url: 'http://127.0.0.1/reuse', screenshot: 'none' }],
    }))
    const { tools } = makeTools(dataDir)
    const opened = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'http://127.0.0.1/reuse',
      networkMode: 'record',
      harPath: 'relative/capture.har',
    })
    const openedValue = JSON.parse((opened.content[0] as { text: string }).text) as { runId: string; harPath: string }
    assert.ok(isAbsolute(openedValue.harPath), 'the reported HAR path is normalised to an absolute one')
    assert.ok(openedValue.harPath.endsWith(join('relative', 'capture.har')))

    for (const extra of [{ profileName: 'work' }, { headed: true }]) {
      const refused = await tools.callTool('ux_run_flow', { flowPath, runId: openedValue.runId, ...extra })
      assert.equal(refused.isError, true)
      const refusedError = parseError(refused)
      assert.equal(refusedError.ok, false)
      assert.equal(refusedError.code, 'INVALID_ARGUMENT')
      assert.match(refusedError.error, /only apply when ux_run_flow creates its own run/u)
    }
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a suite entry failed by a P0 probe names that finding as its reason', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-suite-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    writeFileSync(join(flowsDir, 'p0.json'), JSON.stringify({
      url: 'http://127.0.0.1/p0',
      steps: [{ name: '检查溢出', action: 'wait', ms: 1, probe: ['overflow'], screenshot: 'none' }],
    }))
    const { tools } = makeTools(dataDir)
    const result = await tools.callTool('ux_run_suite', { flowsDir })
    const value = JSON.parse((result.content[0] as { text: string }).text) as {
      failed: number
      results: { status: string; failedStep: { index: number; name: string; reason: string } | null }[]
    }
    assert.equal(value.failed, 1)
    assert.equal(value.results[0]?.status, 'failed')
    assert.equal(value.results[0]?.failedStep?.reason, '内容被裁切且无法滚动查看', 'the P0 title becomes the reason')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
