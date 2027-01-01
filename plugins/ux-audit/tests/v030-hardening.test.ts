/**
 * v0.3.0 hardening (#58): the six acceptance groups and the two viewport calibrations.
 *
 * Everything here runs against the highest available seam — the tool layer (`createUxAuditTools`),
 * the JSON-RPC dispatcher (`handleRpcMessage`), the budget primitives, the real Android/iOS/Playwright
 * drivers with a stubbed `processes.run` / fake page — so the behaviours are proven, not asserted
 * from prose. No browser, device or Xcode is required.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { raceWithAbortAndTimeout, withCallBudget } from '../src/core/abort.ts'
import { CONFIG_DEFAULTS, normalizeSettings } from '../src/core/config.ts'
import type {
  ActionRequest,
  AuditDriver,
  ColorScheme,
  DriverCallContext,
  ElementRef,
  ElementSnapshot,
  OpenTarget,
  ProbeReport,
  TargetDescriptor,
  TargetKind,
  ViewportRequest,
} from '../src/core/driver.ts'
import { MAX_ELEMENTS_PER_TABLE } from '../src/core/driver.ts'
import { UxAuditError, classifyToolError } from '../src/core/errors.ts'
import { setPlaywrightForTests, type PwBrowser, type PwPage } from '../src/core/playwright-loader.ts'
import { processes } from '../src/core/process.ts'
import { capture } from '../src/core/shots.ts'
import { AndroidDriver } from '../src/drivers/android.ts'
import { IosDriver } from '../src/drivers/ios.ts'
import { PlaywrightDriver } from '../src/drivers/playwright.ts'
import { handleRpcMessage, type CallToolResult, type RpcContext } from '../src/mcp/rpc.ts'
import { createUxAuditTools, type UxAuditTools } from '../src/mcp/tools.ts'

const silentLogger = { info() {}, warn() {} }
const CALL: DriverCallContext = { signal: new AbortController().signal }

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'http://127.0.0.1/fixture',
  title: 'Fixture',
  url: 'http://127.0.0.1/fixture',
  viewport: '1440x900',
  docWidth: 1600,
  docHeight: 1200,
  overflowX: 0,
}

/** A 1×1 PNG: enough to prove an image block carries real bytes. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

type Recorder = {
  descriptor: TargetDescriptor
  elements: ElementSnapshot
  probe: ProbeReport
  shotCount: number
  hang: Set<string>
  viewportCalls: ViewportRequest[]
  colorSchemeCalls: ColorScheme[]
  gotoCalls: string[]
  actRequests: ActionRequest[]
  syncCalls: [number, number][]
  opens: number
  closed: number
}

function newRecorder(): Recorder {
  return {
    descriptor: DESCRIPTOR,
    elements: {
      elements: [{ index: 0, role: 'button', name: '提交', selector: '#submit', rect: { x: 1, y: 2, width: 3, height: 4 } }],
      truncated: false,
    },
    probe: { findings: [], inconclusive: [], truncated: 0 },
    shotCount: 1,
    hang: new Set<string>(),
    viewportCalls: [],
    colorSchemeCalls: [],
    gotoCalls: [],
    actRequests: [],
    syncCalls: [],
    opens: 0,
    closed: 0,
  }
}

/** Reject with the signal's own reason (a UxAuditError) as soon as it aborts; never resolve. */
function hangUntilAborted(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    const fail = (): void => {
      reject(signal.reason instanceof Error ? signal.reason : new UxAuditError('ABORTED', 'aborted', { stage: 'test' }))
    }
    if (signal.aborted) {
      fail()
      return
    }
    signal.addEventListener('abort', fail, { once: true })
  })
}

/** A configurable fake driver recording every call, with per-method signal-aware hangs. */
function driverFor(rec: Recorder, kind: TargetKind = 'web', overrides: Partial<AuditDriver> = {}): AuditDriver {
  const base: AuditDriver = {
    kind,
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click', 'fill'],
      stressModes: ['rapid-click'],
      networkCounting: false,
    },
    async open(_target, _options, call) {
      rec.opens += 1
      if (rec.hang.has('open')) return hangUntilAborted(call.signal)
      return rec.descriptor
    },
    async screenshot(_options, call) {
      if (rec.hang.has('screenshot')) return hangUntilAborted(call.signal)
      const shots = Array.from({ length: rec.shotCount }, () => ({ data: PNG, mediaType: 'image/png' as const, width: 1, height: 1 }))
      return { shots, pageWidth: 1600, pageHeight: 1200, scale: 1, split: false }
    },
    syncShotFrame(width, height) {
      rec.syncCalls.push([width, height])
    },
    async readElements(call) {
      if (rec.hang.has('readElements')) return hangUntilAborted(call.signal)
      return rec.elements
    },
    async probe(_checks, call) {
      if (rec.hang.has('probe')) return hangUntilAborted(call.signal)
      return rec.probe
    },
    async act(request, _elements, call) {
      rec.actRequests.push(request)
      if (rec.hang.has('act')) return hangUntilAborted(call.signal)
      return { target: request.target ?? request.action, changed: true }
    },
    async stress(_request, _elements, call) {
      if (rec.hang.has('stress')) return hangUntilAborted(call.signal)
      return { observation: {}, findings: [], inconclusive: [] }
    },
    async checkExpectation() {
      return undefined
    },
    async goto(url, call) {
      if (rec.hang.has('goto')) return hangUntilAborted(call.signal)
      rec.gotoCalls.push(url)
    },
    async setViewport(size, call) {
      if (rec.hang.has('setViewport')) return hangUntilAborted(call.signal)
      rec.viewportCalls.push(size)
    },
    async setColorScheme(scheme, call) {
      if (rec.hang.has('colorScheme')) return hangUntilAborted(call.signal)
      rec.colorSchemeCalls.push(scheme)
    },
    describeTarget() {
      return rec.descriptor
    },
    async close() {
      rec.closed += 1
    },
  }
  return { ...base, ...overrides }
}

function makeTools(dataDir: string, rec: Recorder, factory?: (target: OpenTarget) => AuditDriver): UxAuditTools {
  const config = normalizeSettings({ dataDir })
  return createUxAuditTools({
    getConfig: () => config,
    logger: silentLogger,
    makeDriver: factory ?? ((target) => driverFor(rec, target.targetType)),
  })
}

/** Build a toolset whose driver's kind is fixed (so web vs cdp gates can be exercised). */
function kindTools(dataDir: string, rec: Recorder, kind: TargetKind): UxAuditTools {
  return makeTools(dataDir, rec, () => driverFor(rec, kind))
}

function parse(result: { content: readonly { type: string; text?: string }[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
}

type ErrorBody = { ok: boolean; code: string; error: string; hint?: string }

/** Assert a tool result is the frozen `isError` structured-error JSON and return the body. */
function assertError(result: CallToolResult, code?: string, pattern?: RegExp): ErrorBody {
  assert.equal(result.isError, true)
  const body = JSON.parse((result.content[0] as { text: string }).text) as ErrorBody
  assert.equal(body.ok, false)
  assert.equal(typeof body.code, 'string')
  if (code !== undefined) assert.equal(body.code, code)
  if (pattern !== undefined) assert.match(body.error, pattern)
  return body
}

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

// ---------------------------------------------------------------------------------------------
// 1. Structured error JSON: codes, classification, and the RPC catch fallback
// ---------------------------------------------------------------------------------------------

test('parameter, capability and not-found failures carry structured codes', async () => {
  const dataDir = tmp('ux-audit-v030-err-')
  try {
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)

    // INVALID_ARGUMENT: a half-specified viewport on ux_open (both or neither).
    const half = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', width: 100 })
    assertError(half, 'INVALID_ARGUMENT', /both "width" and "height"/u)

    // Open a live run for the remaining cases.
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    assert.equal(opened.isError, undefined)
    const runId = parse(opened).runId as string

    // NOT_FOUND: acting on an unknown run.
    const ghost = await tools.callTool('ux_act', { runId: 'ghost', action: 'click', target: '0' })
    assertError(ghost, 'NOT_FOUND', /is not open/u)

    // INVALID_ARGUMENT: goto to a disallowed scheme.
    const badGoto = await tools.callTool('ux_act', { runId, action: 'goto', url: 'javascript:alert(1)' })
    assertError(badGoto, 'INVALID_ARGUMENT', /only supports http\/https\/file\/about:blank/u)

    await tools.callTool('ux_close', { runId })
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('UNSUPPORTED_CAPABILITY is returned for a non-web target and a driver missing the method', async () => {
  const androidDir = tmp('ux-audit-v030-cap-a-')
  const missingDir = tmp('ux-audit-v030-cap-m-')
  try {
    // android run: viewport is a web/cdp-only action.
    const androidRec = newRecorder()
    const androidTools = makeTools(androidDir, androidRec, () => driverFor(androidRec, 'android'))
    await androidTools.callTool('ux_open', { targetType: 'android', appPackage: 'com.example' })
    const onAndroid = await androidTools.callTool('ux_act', { action: 'viewport', viewport: 'mobile' })
    assertError(onAndroid, 'UNSUPPORTED_CAPABILITY', /only supported for targetType "web" or "cdp"/u)
    await androidTools.dispose()

    // web driver whose setViewport is absent: the tool layer must refuse rather than crash.
    const missingRec = newRecorder()
    const missingTools = makeTools(missingDir, missingRec, () => driverFor(missingRec, 'web', { setViewport: undefined }))
    await missingTools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const noMethod = await missingTools.callTool('ux_act', { action: 'viewport', viewport: 'mobile' })
    assertError(noMethod, 'UNSUPPORTED_CAPABILITY', /does not support action "viewport"/u)
    await missingTools.dispose()
  } finally {
    rmSync(androidDir, { recursive: true, force: true })
    rmSync(missingDir, { recursive: true, force: true })
  }
})

test('TIMEOUT and ABORTED are distinct structured codes', async () => {
  const dataDir = tmp('ux-audit-v030-err2-')
  try {
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })

    // TIMEOUT: a probe that hangs, bounded by a tiny call budget.
    rec.hang.add('probe')
    const timedOut = await tools.callTool('ux_probe', { checks: ['overflow'], timeBudgetMs: 25 })
    assertError(timedOut, 'TIMEOUT', /timed out/u)
    rec.hang.delete('probe')
    // The run is still usable after a timed-out probe.
    const afterTimeout = await tools.callTool('ux_probe', { checks: ['overflow'] })
    assert.equal(afterTimeout.isError, undefined)

    // ABORTED: an already-cancelled call never starts work.
    const ac = new AbortController()
    ac.abort(new UxAuditError('ABORTED', 'client cancelled', { stage: 'ux_open' }))
    const aborted = await tools.callTool('ux_probe', {}, { signal: ac.signal })
    assertError(aborted, 'ABORTED')

    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('classifyToolError maps UxAuditError by code and plain Errors by their message', () => {
  assert.deepEqual(classifyToolError(new UxAuditError('NOT_FOUND', 'gone')).code, 'NOT_FOUND')
  assert.deepEqual(classifyToolError(new UxAuditError('TIMEOUT', 'slow')).code, 'TIMEOUT')
  assert.deepEqual(classifyToolError(new Error('run "x" is not open')).code, 'NOT_FOUND')
  assert.deepEqual(classifyToolError(new Error('DESKTOP_UNSUPPORTED')).code, 'UNSUPPORTED_CAPABILITY')
  assert.deepEqual(classifyToolError(new Error('something exploded')).code, 'INTERNAL_ERROR')
  // A Chinese "空闲超时" hint must not turn a not-found into a timeout.
  assert.deepEqual(classifyToolError(new Error('run "x" is not open （空闲超时 idleTimeoutSec 可调整）')).code, 'NOT_FOUND')
})

test('the rpc tools/call catch fallback also returns structured JSON', async () => {
  const makeCtx = (thrower: () => never): RpcContext => ({
    serverInfo: { name: 'ux-audit', version: '0.3.0' },
    instructions: '',
    tools: [],
    callTool: async () => thrower(),
  })

  const notFound = await handleRpcMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x', arguments: {} } },
    makeCtx(() => { throw new UxAuditError('NOT_FOUND', 'missing thing') }),
  )
  assert.ok(notFound !== null && 'result' in notFound)
  assertError((notFound as { result: CallToolResult }).result, 'NOT_FOUND', /missing thing/u)

  const internal = await handleRpcMessage(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'x', arguments: {} } },
    makeCtx(() => { throw new Error('boom') }),
  )
  assert.ok(internal !== null && 'result' in internal)
  assertError((internal as { result: CallToolResult }).result, 'INTERNAL_ERROR', /boom/u)
})

// ---------------------------------------------------------------------------------------------
// 2. Same-run viewport/colour/goto (web & cdp) and the two coordinate-frame calibrations
// ---------------------------------------------------------------------------------------------

for (const kind of ['web', 'cdp'] as const) {
  test(`ux_act viewport/colorScheme/goto on a ${kind} run and their argument guards`, async () => {
    const dataDir = tmp(`ux-audit-v030-vp-${kind}-`)
    try {
      const rec = newRecorder()
      const tools = kindTools(dataDir, rec, kind)
      const openArgs = kind === 'cdp'
        ? { targetType: 'cdp', cdpUrl: 'http://127.0.0.1:9222' }
        : { targetType: 'web', url: 'http://127.0.0.1/x' }
      const opened = await tools.callTool('ux_open', openArgs)
      assert.equal(opened.isError, undefined)
      const runId = parse(opened).runId as string

      // Preset viewports, screenshot none so only the calibration sync happens.
      const mobile = await tools.callTool('ux_act', { runId, action: 'viewport', viewport: 'mobile', screenshot: 'none' })
      assert.equal(mobile.isError, undefined)
      assert.equal(rec.viewportCalls.at(-1), 'mobile')
      assert.deepEqual(rec.syncCalls.at(-1), [390, 844], 'mobile calibration seeds the frame immediately')

      const desktop = await tools.callTool('ux_act', { runId, action: 'viewport', viewport: 'desktop', screenshot: 'none' })
      assert.equal(desktop.isError, undefined)
      assert.equal(rec.viewportCalls.at(-1), 'desktop')
      assert.deepEqual(rec.syncCalls.at(-1), [1440, 900])

      // Explicit width/height.
      const explicit = await tools.callTool('ux_act', { runId, action: 'viewport', width: 800, height: 600, screenshot: 'none' })
      assert.equal(explicit.isError, undefined)
      assert.deepEqual(rec.viewportCalls.at(-1), { width: 800, height: 600 })
      assert.deepEqual(rec.syncCalls.at(-1), [800, 600])

      // Preset and explicit are mutually exclusive.
      const both = await tools.callTool('ux_act', { runId, action: 'viewport', viewport: 'mobile', width: 800, height: 600 })
      assertError(both, 'INVALID_ARGUMENT', /not both/u)

      // Only width (or only height) is refused.
      const halfWidth = await tools.callTool('ux_act', { runId, action: 'viewport', width: 800 })
      assertError(halfWidth, 'INVALID_ARGUMENT', /both "width" and "height", or neither/u)

      // Over the host edge is intercepted.
      const tooWide = await tools.callTool('ux_act', { runId, action: 'viewport', width: 9000, height: 600 })
      assertError(tooWide, 'INVALID_ARGUMENT', /between 1 and 8192/u)

      // colorScheme.
      for (const scheme of ['light', 'dark'] as const) {
        const switched = await tools.callTool('ux_act', { runId, action: 'colorScheme', colorScheme: scheme })
        assert.equal(switched.isError, undefined)
        assert.equal(rec.colorSchemeCalls.at(-1), scheme)
      }

      // goto: valid schemes reach the driver.
      for (const url of ['https://example.com/a', 'http://example.com/b', 'file:///tmp/x.html', 'about:blank']) {
        const navigated = await tools.callTool('ux_act', { runId, action: 'goto', url })
        assert.equal(navigated.isError, undefined, url)
        assert.equal(rec.gotoCalls.at(-1), url)
      }
      for (const url of ['javascript:alert(1)', 'data:text/html,<b>x</b>']) {
        const refused = await tools.callTool('ux_act', { runId, action: 'goto', url })
        assertError(refused, 'INVALID_ARGUMENT', /only supports http\/https\/file\/about:blank/u)
      }

      // Extra fields on the wrong action are refused.
      assertError(await tools.callTool('ux_act', { runId, action: 'click', target: '0', viewport: 'mobile' }), 'INVALID_ARGUMENT', /only valid for action "viewport"/u)
      assertError(await tools.callTool('ux_act', { runId, action: 'click', target: '0', colorScheme: 'dark' }), 'INVALID_ARGUMENT', /only valid for action "colorScheme"/u)
      assertError(await tools.callTool('ux_act', { runId, action: 'click', target: '0', url: 'https://x' }), 'INVALID_ARGUMENT', /only valid for action "goto"/u)

      await tools.callTool('ux_close', { runId })
      await tools.dispose()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
}

for (const kind of ['web', 'cdp'] as const) {
  test(`ux_open screenshot:"none" seeds the coordinate frame on a ${kind} run`, async () => {
    const dataDir = tmp(`ux-audit-v030-open-none-${kind}-`)
    try {
      const rec = newRecorder()
      const tools = kindTools(dataDir, rec, kind)
      const openArgs = kind === 'cdp'
        ? { targetType: 'cdp', cdpUrl: 'http://127.0.0.1:9222' }
        : { targetType: 'web', url: 'http://127.0.0.1/x' }

      const opened = await tools.callTool('ux_open', { ...openArgs, screenshot: 'none' })
      assert.equal(opened.isError, undefined)
      assert.deepEqual(rec.syncCalls.at(-1), [1440, 900], 'default viewport is desktop 1440x900')

      const sized = await tools.callTool('ux_open', { ...openArgs, width: 800, height: 600, screenshot: 'none' })
      assert.equal(sized.isError, undefined)
      assert.deepEqual(rec.syncCalls.at(-1), [800, 600])

      await tools.callTool('ux_close', { all: true })
      await tools.dispose()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
}

// ---------------------------------------------------------------------------------------------
// 3. Return-body hard caps and context slimming
// ---------------------------------------------------------------------------------------------

/** Build a `<hierarchy>` dump with `count` trivial nodes. */
function androidXml(count: number): string {
  const nodes = Array.from(
    { length: count },
    (_value, index) => `<node index="${index}" text="行${index}" content-desc="" resource-id="id${index}" class="android.widget.TextView" clickable="false" enabled="true" bounds="[0,${index}][100,${index + 10}]" />`,
  ).join('')
  return `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes}</hierarchy>`
}

function withStubRun<T>(stub: (args: readonly string[]) => string, body: () => Promise<T>): Promise<T> {
  const original = processes.run
  processes.run = async (_command, args) => ({ stdout: Buffer.from(stub(args)), stderr: '' })
  return body().finally(() => { processes.run = original })
}

test('Android readElements truncates >120 hard to 120 and flags it; exactly 120 is not truncated', async () => {
  const driver = new AndroidDriver({ config: () => ({ adbPath: '' } as never), logger: silentLogger })
  const over = await withStubRun((args) => (args.includes('uiautomator') ? androidXml(150) : ''), () => driver.readElements(CALL))
  assert.equal(over.elements.length, MAX_ELEMENTS_PER_TABLE)
  assert.equal(over.truncated, true)

  const exactDriver = new AndroidDriver({ config: () => ({ adbPath: '' } as never), logger: silentLogger })
  const exact = await withStubRun((args) => (args.includes('uiautomator') ? androidXml(120) : ''), () => exactDriver.readElements(CALL))
  assert.equal(exact.elements.length, 120)
  assert.equal(exact.truncated, false)
})

test('iOS readElements truncates >120 hard to 120 and flags it; exactly 120 is not truncated', async () => {
  const makeIos = (): IosDriver => {
    const driver = new IosDriver({ config: () => ({ adbPath: '' } as never), logger: silentLogger })
    const internals = driver as unknown as { hasIdb: boolean; udid: string | undefined }
    internals.hasIdb = true
    internals.udid = 'UDID'
    return driver
  }
  const idbJson = (count: number): string => JSON.stringify(
    Array.from({ length: count }, (_value, index) => ({ type: 'Button', label: `行${index}`, frame: { x: 0, y: index, width: 10, height: 10 } })),
  )

  const over = await withStubRun(() => idbJson(150), () => makeIos().readElements(CALL))
  assert.equal(over.elements.length, MAX_ELEMENTS_PER_TABLE)
  assert.equal(over.truncated, true)

  const exact = await withStubRun(() => idbJson(120), () => makeIos().readElements(CALL))
  assert.equal(exact.elements.length, 120)
  assert.equal(exact.truncated, false)
})

test('ux_probe caps findings at maxFindings and folds the cut into truncated', async () => {
  const dataDir = tmp('ux-audit-v030-probe-')
  try {
    const rec = newRecorder()
    rec.probe = {
      findings: Array.from({ length: 5 }, (_value, index) => ({
        probe: 'overflow',
        severity: index % 2 === 0 ? 'P0' : 'P1',
        title: `问题 ${index}`,
        detail: {},
      })),
      inconclusive: [],
      truncated: 2,
    }
    const tools = makeTools(dataDir, rec)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const probed = await tools.callTool('ux_probe', { checks: ['overflow'], maxFindings: 3 })
    const value = parse(probed)
    assert.equal((value.findings as unknown[]).length, 3, 'wire findings are capped')
    assert.equal(value.truncated, true, 'truncated is a boolean cut flag')
    assert.equal(value.totalFindings, 5)
    assert.equal(value.nextOffset, 3, 'the next page starts at the first omitted finding')
    assert.deepEqual(value.counts, { P0: 3, P1: 2 }, 'counts are over the full, untruncated report')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_act includeElements:false omits the table and reports elementsOmitted', async () => {
  const dataDir = tmp('ux-audit-v030-omit-')
  try {
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const runId = parse(opened).runId as string
    const acted = await tools.callTool('ux_act', { runId, action: 'click', target: '0', includeElements: false, screenshot: 'none' })
    const value = parse(acted)
    assert.deepEqual(value.elements, [])
    assert.equal(value.elementsOmitted, true)
    assert.equal(value.truncated, false)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('screenshot:"none" and inlineImages defaults only persist, never inline', async () => {
  const dataDir = tmp('ux-audit-v030-shots-')
  try {
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)

    // ux_open default: persisted metadata, no inline image.
    const defaultOpen = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const defaultValue = parse(defaultOpen)
    assert.equal((defaultValue.shots as unknown[]).length, 1, 'shot metadata still carries the saved path')
    assert.equal((defaultValue.shotPaths as unknown[]).length, 1)
    assert.equal(defaultOpen.content.length, 1, 'default open inlines no image block')

    // ux_open inlineImages:true: one inline shot.
    const inlineOpen = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x2', inlineImages: true })
    const inlineValue = parse(inlineOpen)
    assert.equal((inlineValue.shots as unknown[]).length, 1)
    assert.equal(inlineOpen.content.length, 2, 'text block + one image block')

    // ux_open screenshot:"none": no capture at all.
    const noneOpen = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/y', screenshot: 'none' })
    const noneValue = parse(noneOpen)
    assert.deepEqual(noneValue.shots, [])
    assert.deepEqual(noneValue.shotPaths, [])
    assert.equal(noneOpen.content.length, 1, 'only the text block')

    // ux_open inlineImages:false: metadata present, no inline image.
    const noInline = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/z', inlineImages: false })
    const noInlineValue = parse(noInline)
    assert.equal((noInlineValue.shots as unknown[]).length, 1, 'shot metadata is still returned')
    assert.equal((noInlineValue.shotPaths as unknown[]).length, 1, 'the shot is written to disk')
    assert.equal(noInline.content.length, 1, 'no image block')

    const firstRun = parse(inlineOpen).runId as string
    for (const [tool, args] of [
      ['ux_act', { runId: firstRun, action: 'click', target: '0', screenshot: 'none' }],
      ['ux_stress', { runId: firstRun, mode: 'rapid-click', selector: '0', screenshot: 'none' }],
    ] as const) {
      const result = await tools.callTool(tool, args)
      const value = parse(result)
      assert.deepEqual(value.shots, [], `${tool} none yields no shots`)
      assert.deepEqual(value.shotPaths, [], `${tool} none writes no shots`)
      assert.equal(result.content.length, 1)
    }

    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// 4. ux_run_suite filtering and the anti-misrun guard
// ---------------------------------------------------------------------------------------------

/** Write one minimal flow file (url + a single no-op wait step). */
function writeFlow(dir: string, name: string): void {
  writeFileSync(join(dir, name), JSON.stringify({
    name: name.replace(/\.json$/u, ''),
    url: `http://127.0.0.1/${name}`,
    steps: [{ name: '等待', action: 'wait', ms: 1, screenshot: 'none' }],
  }))
}

test('ux_run_suite include/exclude filter by substring and glob, exclude wins, counts are reported', async () => {
  const dataDir = tmp('ux-audit-v030-suite-')
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    for (const name of ['a-login.json', 'b-login.json', 'c-checkout.json', 'd-misc.json']) writeFlow(flowsDir, name)
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)

    const substring = parse(await tools.callTool('ux_run_suite', { flowsDir, include: ['login'] })) as {
      discoveredCount: number
      filteredOutCount: number
      results: { name: string }[]
    }
    assert.equal(substring.discoveredCount, 4)
    assert.equal(substring.filteredOutCount, 2)
    assert.deepEqual(substring.results.map((item) => item.name).sort(), ['a-login', 'b-login'])

    const glob = parse(await tools.callTool('ux_run_suite', { flowsDir, include: ['?-login.json'] })) as { results: { name: string }[] }
    assert.deepEqual(glob.results.map((item) => item.name).sort(), ['a-login', 'b-login'], '? glob matches one character')

    const excludeWins = parse(await tools.callTool('ux_run_suite', { flowsDir, include: ['*-login.json'], exclude: ['b-*'] })) as {
      filteredOutCount: number
      results: { name: string }[]
    }
    assert.deepEqual(excludeWins.results.map((item) => item.name), ['a-login'], 'exclude takes precedence over include')
    assert.equal(excludeWins.filteredOutCount, 3)

    const zero = parse(await tools.callTool('ux_run_suite', { flowsDir, include: ['does-not-exist'] })) as {
      total: number
      status: string
      results: unknown[]
      filteredOutCount: number
    }
    assert.equal(zero.total, 0)
    assert.equal(zero.status, 'passed')
    assert.deepEqual(zero.results, [])
    assert.equal(zero.filteredOutCount, 4)

    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_run_suite refuses a large flowsDir past maxFlows but runs with a larger explicit maxFlows', async () => {
  const dataDir = tmp('ux-audit-v030-maxflows-')
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    for (let index = 0; index < 11; index += 1) writeFlow(flowsDir, `f${String(index).padStart(2, '0')}.json`)
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)

    const guarded = await tools.callTool('ux_run_suite', { flowsDir })
    const body = assertError(guarded, 'INVALID_ARGUMENT', /exceeds maxFlows 10/u)
    assert.equal(typeof body.hint, 'string', 'an actionable hint is attached')

    const allowed = parse(await tools.callTool('ux_run_suite', { flowsDir, maxFlows: 20 })) as { total: number; status: string }
    assert.equal(allowed.total, 11)
    assert.equal(allowed.status, 'passed')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// 5. Per-step budgets, cancellation and AbortSignal propagation
// ---------------------------------------------------------------------------------------------

/** A minimal AbortSignal stand-in that tracks live abort listeners. */
function fakeSignal(): { signal: AbortSignal; size: () => number; abort: (reason?: unknown) => void } {
  const listeners = new Set<() => void>()
  const state: { aborted: boolean; reason: unknown } = { aborted: false, reason: undefined }
  const signal = {
    get aborted() { return state.aborted },
    get reason() { return state.reason },
    addEventListener(type: string, callback: () => void) { if (type === 'abort') listeners.add(callback) },
    removeEventListener(type: string, callback: () => void) { if (type === 'abort') listeners.delete(callback) },
  }
  return {
    signal: signal as unknown as AbortSignal,
    size: () => listeners.size,
    abort(reason?: unknown) {
      state.aborted = true
      state.reason = reason
      for (const listener of [...listeners]) listener()
    },
  }
}

test('withCallBudget distinguishes TIMEOUT from ABORTED and clears its parent listener', async () => {
  await assert.rejects(
    withCallBudget(undefined, 15, 'op', (signal) => hangUntilAborted(signal)),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )

  const fake = fakeSignal()
  const pending = withCallBudget(fake.signal, 0, 'op', (signal) => hangUntilAborted(signal))
  fake.abort(new UxAuditError('ABORTED', 'cancelled', { stage: 'op' }))
  await assert.rejects(pending, (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED')
  assert.equal(fake.size(), 0, 'the parent abort listener is removed')
})

test('raceWithAbortAndTimeout distinguishes TIMEOUT from ABORTED, swallows the loser, and cleans up', async () => {
  const fake = fakeSignal()
  await assert.rejects(
    raceWithAbortAndTimeout(new Promise<never>(() => {}), fake.signal, 12, 'op'),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  assert.equal(fake.size(), 0, 'the abort listener is removed after a timeout')

  const fakeAbort = fakeSignal()
  const racing = raceWithAbortAndTimeout(new Promise<never>(() => {}), fakeAbort.signal, 5000, 'op')
  fakeAbort.abort(new UxAuditError('ABORTED', 'cancelled', { stage: 'op' }))
  await assert.rejects(racing, (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED')
  assert.equal(fakeAbort.size(), 0)

  // A promise that rejects *after* the race is lost must not surface as an unhandled rejection.
  const rejections: unknown[] = []
  const onRejection = (reason: unknown): void => { rejections.push(reason) }
  process.on('unhandledRejection', onRejection)
  try {
    let rejectLater: (reason: unknown) => void = () => {}
    const slow = new Promise<never>((_resolve, reject) => { rejectLater = reject })
    await assert.rejects(raceWithAbortAndTimeout(slow, undefined, 10, 'op'), (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT')
    rejectLater(new Error('late loser'))
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.deepEqual(rejections, [], 'the losing racer rejection was swallowed')
  } finally {
    process.off('unhandledRejection', onRejection)
  }
})

test('raceWithAbortAndTimeout clears its timer on settle', async () => {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  let created = 0
  let cleared = 0
  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) => {
    created += 1
    return realSetTimeout(handler, timeout, ...args)
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    cleared += 1
    return realClearTimeout(id)
  }) as unknown as typeof clearTimeout
  try {
    await assert.rejects(raceWithAbortAndTimeout(new Promise<never>(() => {}), undefined, 8, 'op'), (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT')
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
  assert.ok(created >= 1)
  assert.equal(cleared, created, 'every timer created is cleared')
})

for (const [tool, hang] of [
  ['ux_open', 'open'],
  ['ux_act', 'act'],
  ['ux_probe', 'probe'],
  ['ux_screenshot', 'screenshot'],
] as const) {
  test(`${tool} hits TIMEOUT under a tiny timeBudgetMs and leaves the run lock usable`, async () => {
    const dataDir = tmp(`ux-audit-v030-budget-${tool}-`)
    try {
      const rec = newRecorder()
      const tools = makeTools(dataDir, rec)

      let runId: string | undefined
      if (tool !== 'ux_open') {
        const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
        runId = parse(opened).runId as string
      }

      rec.hang.add(hang)
      const args: Record<string, unknown> = { timeBudgetMs: 25 }
      if (tool === 'ux_act') Object.assign(args, { runId, action: 'click', target: '0' })
      if (tool === 'ux_probe') Object.assign(args, { runId, checks: ['overflow'] })
      if (tool === 'ux_screenshot') Object.assign(args, { runId })
      if (tool === 'ux_open') Object.assign(args, { targetType: 'web', url: 'http://127.0.0.1/x' })

      const timedOut = await tools.callTool(tool, args)
      assertError(timedOut, 'TIMEOUT', /timed out/u)
      rec.hang.delete(hang)

      if (tool === 'ux_open') {
        // The failed open left no run behind; a subsequent normal open succeeds.
        const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
        assert.equal(opened.isError, undefined)
        runId = parse(opened).runId as string
      }

      // The run lock still works: a normal call and a close both succeed.
      const healthy = await tools.callTool('ux_probe', { runId, checks: ['overflow'] })
      assert.equal(healthy.isError, undefined, 'a later normal call is served')
      const closed = await tools.callTool('ux_close', { runId })
      assert.equal(closed.isError, undefined)
      await tools.dispose()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
}

test('ux_run_flow startup (session.open) is bounded by the flow budget', async () => {
  const dataDir = tmp('ux-audit-v030-flow-open-')
  try {
    const flowPath = join(dataDir, 'slow-open.json')
    writeFileSync(flowPath, JSON.stringify({
      url: 'http://127.0.0.1/slow-open',
      steps: [{ name: '等待', action: 'wait', ms: 1, screenshot: 'none' }],
    }))
    const rec = newRecorder()
    rec.hang.add('open')
    const tools = makeTools(dataDir, rec)
    const timedOut = await tools.callTool('ux_run_flow', { flowPath, timeBudgetMs: 40 })
    assertError(timedOut, 'TIMEOUT', /timed out/u)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('shots.capture times out or aborts when Page.captureScreenshot / size evaluate hang', async () => {
  // Size evaluate hangs; an external abort surfaces as ABORTED.
  const abortController = new AbortController()
  const hangingEvalPage = {
    evaluate: () => new Promise<never>(() => {}),
    viewportSize: () => ({ width: 800, height: 600 }),
    context: () => ({ newCDPSession: async () => ({ send: async () => ({ data: '' }), detach: async () => {} }) }),
  } as unknown as PwPage
  const abortedCapture = capture(hangingEvalPage, { fullPage: false, targetLongEdge: 1280, signal: abortController.signal })
  abortController.abort(new UxAuditError('ABORTED', 'stopped', { stage: 'screenshot' }))
  await assert.rejects(abortedCapture, (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED')

  // Page.captureScreenshot hangs; a small capture budget surfaces as TIMEOUT.
  const hangingShotPage = {
    evaluate: async () => ({ width: 800, height: 600 }),
    viewportSize: () => ({ width: 800, height: 600 }),
    context: () => ({ newCDPSession: async () => ({ send: () => new Promise<never>(() => {}), detach: async () => {} }) }),
  } as unknown as PwPage
  await assert.rejects(
    capture(hangingShotPage, { fullPage: false, targetLongEdge: 1280, timeoutMs: 20 }),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
})

test('iOS forwards the call signal to processes.run and never starts a command once aborted', async () => {
  const makeDriver = (): IosDriver => {
    const driver = new IosDriver({ config: () => ({ adbPath: '' } as never), logger: silentLogger })
    const internals = driver as unknown as { hasIdb: boolean; udid: string | undefined }
    internals.hasIdb = true
    internals.udid = 'UDID'
    return driver
  }

  const seen: { signal: AbortSignal | undefined }[] = []
  const original = processes.run
  processes.run = async (_command, _args, options) => {
    seen.push({ signal: options?.signal })
    return { stdout: Buffer.from('[]'), stderr: '' }
  }
  try {
    const controller = new AbortController()
    const snapshot = await makeDriver().readElements({ signal: controller.signal })
    assert.equal(snapshot.elements.length, 0)
    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.signal, controller.signal, 'the exact signal is passed through to processes.run')
  } finally {
    processes.run = original
  }

  let called = 0
  processes.run = async () => {
    called += 1
    return { stdout: Buffer.from('[]'), stderr: '' }
  }
  try {
    const aborted = new AbortController()
    aborted.abort(new UxAuditError('ABORTED', 'cancelled', { stage: 'readElements' }))
    await assert.rejects(
      makeDriver().readElements({ signal: aborted.signal }),
      (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED',
    )
    assert.equal(called, 0, 'no child command is issued when already aborted')
  } finally {
    processes.run = original
  }
})

test('playwright setViewport rejects out-of-range or non-integer sizes as INVALID_ARGUMENT', async () => {
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  for (const size of [
    { width: 9000, height: 800 },
    { width: 800, height: 8193 },
    { width: 0, height: 800 },
    { width: 800, height: 0 },
    { width: 800, height: 1000.5 },
  ] as const) {
    await assert.rejects(
      driver.setViewport(size, CALL),
      (error: unknown) => error instanceof UxAuditError && error.code === 'INVALID_ARGUMENT',
      `${size.width}x${size.height}`,
    )
  }
})

// ---------------------------------------------------------------------------------------------
// 6. R1 regression: the real bugs the first hardening pass missed (ignore-signal work, late
//    connections, orphaned runs, coordinate-frame residue, hanging evaluate, expired budget,
//    catastrophic globs, and the business error codes).
// ---------------------------------------------------------------------------------------------

test('R1/P1-1 withCallBudget forces a TIMEOUT even when the work ignores its signal', async () => {
  const started = Date.now()
  await assert.rejects(
    withCallBudget(undefined, 5, 'op', () => new Promise<never>((resolve) => setTimeout(() => resolve('late' as never), 500))),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  const elapsed = Date.now() - started
  assert.ok(elapsed <= 100, `budget enforced in ${elapsed}ms (expected ≤100ms)`)
})

test('R1/P1-2 a pre-cancelled signal or spent deadline yields zero unhandledRejection', async () => {
  const rejections: unknown[] = []
  const onRejection = (reason: unknown): void => { rejections.push(reason) }
  process.on('unhandledRejection', onRejection)
  try {
    // (a) pre-cancelled signal: the synchronous throw happens before any handler existed in the
    // old code, so the caller's still-pending promise rejected later as unhandled.
    const preCancelled = new AbortController()
    preCancelled.abort(new UxAuditError('ABORTED', 'cancelled', { stage: 'op' }))
    const lateA = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('late-a')), 10))
    assert.throws(
      () => raceWithAbortAndTimeout(lateA, preCancelled.signal, 500, 'op'),
      (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED',
    )

    // (b) spent deadline with a still-live signal: resolveRemainingTimeoutMs throws TIMEOUT while
    // the original promise is still pending.
    const parent = new AbortController()
    let childSignal: AbortSignal | undefined
    const holding = withCallBudget(parent.signal, 100_000, 'op', async (signal) => {
      childSignal = signal
      await new Promise((resolve) => setTimeout(resolve, 50))
      return 'done'
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(childSignal !== undefined)
    const realNow = Date.now
    let shifted = realNow() + 1_000_000
    Date.now = () => { shifted += 1_000_000; return shifted }
    try {
      const lateB = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('late-b')), 10))
      assert.throws(
        () => raceWithAbortAndTimeout(lateB, childSignal, 1000, 'op'),
        (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
      )
    } finally {
      Date.now = realNow
      parent.abort(new UxAuditError('ABORTED', 'cleanup', { stage: 'op' }))
    }
    await holding.catch(() => undefined)

    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.deepEqual(rejections, [], 'no losing promise surfaced as an unhandled rejection')
  } finally {
    process.off('unhandledRejection', onRejection)
  }
})

test('R1/P1-3 ux_open closes the run it created when the first capture fails or times out', async () => {
  const dataDir = tmp('ux-audit-r1-orphan-')
  try {
    // (a) the first capture throws.
    const failRec = newRecorder()
    const failTools = makeTools(dataDir, failRec, () => driverFor(failRec, 'web', {
      async screenshot() { throw new Error('first shot exploded') },
    }))
    const failed = await failTools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    assertError(failed)
    assert.equal(failTools.session.size(), 0, 'no orphan run after a failed first capture')
    await failTools.dispose()

    // (b) the first capture hangs and the open budget runs out.
    const hangRec = newRecorder()
    hangRec.hang.add('screenshot')
    const hangTools = makeTools(dataDir, hangRec)
    const timedOut = await hangTools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', timeBudgetMs: 25 })
    assertError(timedOut, 'TIMEOUT', /timed out/u)
    // The inner cleanup runs asynchronously once the abort reaches the hanging capture.
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(hangTools.session.size(), 0, 'no orphan run after a timed-out first capture')
    await hangTools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R1/P1-4 openCdp disconnects a browser whose CDP connect resolves after the race lost', async () => {
  let closeCount = 0
  const lateBrowser: PwBrowser = {
    contexts: () => [],
    close: async () => { closeCount += 1 },
  }
  setPlaywrightForTests({
    chromium: {
      launchPersistentContext: async () => { throw new Error('not used by the cdp path') },
      connectOverCDP: () => new Promise<PwBrowser>((resolve) => setTimeout(() => resolve(lateBrowser), 30)),
    },
  })
  try {
    const driver = new PlaywrightDriver({ kind: 'cdp', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    const controller = new AbortController()
    // Lose the connect race after 10ms (the connection resolves at 30ms).
    setTimeout(() => controller.abort(new UxAuditError('ABORTED', 'stop', { stage: 'open' })), 10)
    await assert.rejects(
      driver.open({ targetType: 'cdp', cdpUrl: 'http://127.0.0.1:9222' } as OpenTarget, { viewport: 'desktop' } as never, { signal: controller.signal }),
      (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED',
    )
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(closeCount, 1, 'the late browser is disconnected exactly once')
  } finally {
    setPlaywrightForTests(undefined)
  }
})

test('R1/P1-5 a full-page capture then mobile + syncShotFrame maps the centre to itself', async () => {
  const clicks: [number, number][] = []
  let viewport = { width: 1440, height: 900 }
  const fakePage = {
    evaluate: async () => ({ width: 1600, height: 1200, overflowX: 0 }),
    content: async () => '<html></html>',
    title: async () => 'fixture',
    url: () => 'http://127.0.0.1/fixture',
    setViewportSize: async (size: { width: number; height: number }) => { viewport = { ...size } },
    viewportSize: () => viewport,
    context: () => ({
      newCDPSession: async () => ({
        send: async () => ({ data: PNG.toString('base64') }),
        detach: async () => undefined,
      }),
    }),
    mouse: {
      click: async (x: number, y: number) => { clicks.push([x, y]) },
      move: async () => undefined,
      down: async () => undefined,
      up: async () => undefined,
    },
    keyboard: { press: async () => undefined },
  } as unknown as PwPage

  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage

  // Establish a scaled desktop viewport frame (1280×800) the way the tool layer would after a shot.
  await driver.screenshot({ fullPage: false, targetLongEdge: CONFIG_DEFAULTS.targetLongEdge }, CALL)
  driver.syncShotFrame(1280, 800)
  // A full-page capture must not move that frame.
  await driver.screenshot({ fullPage: true, targetLongEdge: CONFIG_DEFAULTS.targetLongEdge }, CALL)
  // Switch to mobile with no new screenshot, then sync — the frame must reset to 390×844.
  await driver.setViewport('mobile', CALL)
  driver.syncShotFrame(390, 844)
  await driver.act({ action: 'click', x: 195, y: 422 }, [], CALL)

  assert.deepEqual(clicks.at(-1), [195, 422], 'the mobile centre maps to (195, 422), not (59, 445)')
})

test('R1/P1-1 probe returns TIMEOUT in budget when page.evaluate hangs', async () => {
  const fakePage = {
    evaluate: () => new Promise<never>(() => {}),
    // The rest is unused because the evaluate hangs first.
    content: async () => '',
    title: async () => '',
    url: () => '',
    viewportSize: () => ({ width: 800, height: 600 }),
    context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage; viewport: { width: number; height: number } }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }

  const started = Date.now()
  await assert.rejects(
    withCallBudget(undefined, 15, 'probe', (signal) => driver.probe(['overflow'], { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  assert.ok(Date.now() - started <= 100, 'the probe honoured the 15ms budget')
})

test('R1/P1-6 ux_run_flow with an already-expired budget times out without opening a run', async () => {
  const dataDir = tmp('ux-audit-r1-flow-expired-')
  try {
    const flowPath = join(dataDir, 'flow.json')
    writeFileSync(flowPath, JSON.stringify({
      url: 'http://127.0.0.1/flow',
      steps: [{ name: '等待', action: 'wait', ms: 1, screenshot: 'none' }],
    }))
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)
    const realNow = Date.now
    // An ever-advancing clock makes startedAt + timeBudget fall behind `now` by the time the open
    // is reached, exercising the expired-deadline guard.
    let clock = realNow() + 10_000_000
    Date.now = () => { clock += 1_000_000; return clock }
    try {
      const result = await tools.callTool('ux_run_flow', { flowPath, timeBudgetMs: 1000 })
      assertError(result, 'TIMEOUT', /exhausted|timed out|time budget/u)
    } finally {
      Date.now = realNow
    }
    assert.equal(rec.opens, 0, 'session.open was never reached for an expired budget')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R1/P1-7 ux_run_suite glob is bounded and matches only relative paths / names', async () => {
  const dataDir = tmp('ux-audit-r1-suite-glob-')
  try {
    // Parent dir is named "smoke"; a child flow must not be selected by include: ['smoke'].
    const flowsDir = join(dataDir, 'smoke', 'flows')
    mkdirSync(flowsDir, { recursive: true })
    writeFlow(flowsDir, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa.json')

    const rec = newRecorder()
    const tools = makeTools(dataDir, rec)

    // Many-star pattern against a long all-"a" name: a backtracking regex would stall.
    const started = Date.now()
    const globbed = parse(await tools.callTool('ux_run_suite', {
      flowsDir,
      include: ['a*a*a*a*a*a*a*a*b'],
    })) as { total: number; filteredOutCount: number }
    const elapsed = Date.now() - started
    assert.equal(globbed.total, 0, 'the non-matching glob selects nothing')
    assert.equal(globbed.filteredOutCount, 1)
    assert.ok(elapsed < 50, `bounded glob took ${elapsed}ms (expected <50ms)`)

    // The absolute path contains "smoke", but the parent directory must not leak into matching.
    const smoke = parse(await tools.callTool('ux_run_suite', {
      flowsDir,
      include: ['smoke'],
    })) as { total: number; filteredOutCount: number; results: unknown[] }
    assert.equal(smoke.total, 0, 'a parent dir named "smoke" does not select an unrelated flow')
    assert.equal(smoke.filteredOutCount, 1)
    assert.deepEqual(smoke.results, [])

    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R1/P2-1 errors.ts classifies replay miss, refusal, missing action, full slots', () => {
  // Replay miss reads like "missing"; it must be NAVIGATION_FAILED, not INVALID_ARGUMENT/NOT_FOUND.
  assert.equal(
    classifyToolError(new Error('ux_audit: replay could not serve http://x from h (missing: GET http://x)')).code,
    'NAVIGATION_FAILED',
  )
  assert.equal(classifyToolError(new Error('connect ECONNREFUSED 127.0.0.1:9222')).code, 'NAVIGATION_FAILED')
  assert.equal(classifyToolError(new Error('net::ERR_CONNECTION_REFUSED')).code, 'NAVIGATION_FAILED')
  // Missing action → INVALID_ARGUMENT.
  assert.equal(classifyToolError(new Error('ux_audit: "action" is required.')).code, 'INVALID_ARGUMENT')
  assert.equal(classifyToolError(new Error('ux_audit: ux_act needs an action.')).code, 'INVALID_ARGUMENT')
  // Full session slot → SESSION_BUSY.
  assert.equal(
    classifyToolError(new Error('ux_audit: 20 runs are already active (a, b); call ux_close on the ones you are done with before opening another.')).code,
    'SESSION_BUSY',
  )
  assert.equal(classifyToolError(new Error('too many runs open')).code, 'SESSION_BUSY')
})

// ---------------------------------------------------------------------------------------------
// 7. R2 regression: the last three P1s the second audit still saw (side effects after a spent
//    budget/abort, orphan runs from a late readElements, a leaked late CDP session) and the P2
//    NAVIGATION_FAILED over-match.
// ---------------------------------------------------------------------------------------------

test('R2/P1-1 act does not click after the budget expires while a prior page read is in flight', async () => {
  const clicks: [number, number][] = []
  const fakePage = {
    content: () => new Promise<string>((resolve) => setTimeout(() => resolve('<html></html>'), 40)),
    viewportSize: () => ({ width: 800, height: 600 }),
    mouse: {
      click: async (x: number, y: number) => { clicks.push([x, y]) },
      move: async () => undefined,
    },
    keyboard: { press: async () => undefined },
    evaluate: async () => undefined,
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
  ;(driver as unknown as { shotWidth: number; shotHeight: number }).shotWidth = 800
  ;(driver as unknown as { shotWidth: number; shotHeight: number }).shotHeight = 600

  // The budget (15ms) expires while `page.content()` (40ms) is still in flight; the click must
  // never fire once control returns.
  await assert.rejects(
    withCallBudget(undefined, 15, 'act', (signal) => driver.act({ action: 'click', x: 10, y: 20 }, [], { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(clicks, [], 'the click must not run after the budget already timed out')
})

test('R2/P1-1 probe does not press Tab after the call is aborted mid-walk', async () => {
  const controller = new AbortController()
  const presses: string[] = []
  const fakePage = {
    evaluate: async (fn: { name?: string }) => {
      if (fn.name === 'markInitialFocusScript') return undefined
      if (fn.name === 'modalProbeScript') {
        controller.abort(new UxAuditError('ABORTED', 'cancelled', { stage: 'probe' }))
        return { present: false, focusInside: true, selector: '', activeElement: '' }
      }
      return undefined
    },
    keyboard: { press: async (key: string) => { presses.push(key) } },
    viewportSize: () => ({ width: 800, height: 600 }),
    content: async () => '',
    context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }

  await assert.rejects(
    driver.probe(['focus'], { signal: controller.signal }),
    (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED',
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(presses, [], 'no Tab is pressed once the call is aborted')
})

test('R2/P1-1 a hung probe evaluate returns TIMEOUT in budget and ux_close is immediate afterwards', async () => {
  const dataDir = tmp('ux-audit-r2-probe-hang-')
  try {
    const rec = newRecorder()
    const hangingPage = {
      evaluate: () => new Promise<never>(() => {}),
      content: () => new Promise<never>(() => {}),
      title: async () => '',
      url: () => 'http://127.0.0.1/x',
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: { click: async () => undefined, move: async () => undefined },
      keyboard: { press: async () => undefined },
      context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
    } as unknown as PwPage
    const pw = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    ;(pw as unknown as { page: PwPage }).page = hangingPage
    ;(pw as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
    ;(pw as unknown as { open: unknown }).open = async () => DESCRIPTOR
    ;(pw as unknown as { readElements: unknown }).readElements = async () => rec.elements
    ;(pw as unknown as { close: unknown }).close = async () => { rec.closed += 1 }
    ;(pw as unknown as { screenshot: unknown }).screenshot = async () => ({ shots: [], pageWidth: 800, pageHeight: 600, scale: 1, split: false })

    const tools = makeTools(dataDir, rec, () => pw)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    assert.equal(opened.isError, undefined)

    const probe = await tools.callTool('ux_probe', { checks: ['overflow'], timeBudgetMs: 30 })
    assertError(probe, 'TIMEOUT', /timed out/u)

    // The hung page evaluation must not lodge in the run's exclusive queue: the close that follows
    // has to begin at once, not wait for the abandoned probe.
    const started = Date.now()
    const closed = await tools.callTool('ux_close', {})
    const elapsed = Date.now() - started
    assert.equal(closed.isError, undefined)
    assert.ok(elapsed < 100, `ux_close after a hung probe took ${elapsed}ms (expected <100ms)`)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R2/P1-3 ux_open closes a run whose readElements resolves after the open budget expired', async () => {
  const dataDir = tmp('ux-audit-r2-orphan-open-')
  try {
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec, () => driverFor(rec, 'web', {
      async readElements() {
        await new Promise((resolve) => setTimeout(resolve, 35))
        return rec.elements
      },
    }))
    const opened = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'http://127.0.0.1/x',
      screenshot: 'none',
      timeBudgetMs: 7,
    })
    assertError(opened, 'TIMEOUT', /timed out|time budget/u)
    // Let the late readElements finish; the cancelled open must close its driver and never register.
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(tools.session.size(), 0, 'no orphan run after a late readElements')
    assert.equal(rec.closed, 1, 'the driver from the cancelled open was closed exactly once')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R2/P1-3 ux_run_flow closes a run whose readElements resolves after the flow budget expired', async () => {
  const dataDir = tmp('ux-audit-r2-orphan-flow-')
  try {
    const flowPath = join(dataDir, 'flow.json')
    writeFileSync(flowPath, JSON.stringify({
      url: 'http://127.0.0.1/flow',
      steps: [{ name: '等待', action: 'wait', ms: 1, screenshot: 'none' }],
    }))
    const rec = newRecorder()
    const tools = makeTools(dataDir, rec, () => driverFor(rec, 'web', {
      async readElements() {
        await new Promise((resolve) => setTimeout(resolve, 35))
        return rec.elements
      },
    }))
    const result = await tools.callTool('ux_run_flow', { flowPath, timeBudgetMs: 7 })
    assertError(result, 'TIMEOUT', /timed out|time budget|exhausted/u)
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(tools.session.size(), 0, 'no orphan run after a late readElements in ux_run_flow')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R2/P1-shots capture detaches a CDP session that resolves after the capture race lost', async () => {
  let detachCount = 0
  const lateSession = {
    send: async () => ({}),
    detach: async () => { detachCount += 1 },
  }
  const fakePage = {
    evaluate: async () => ({ width: 800, height: 600 }),
    viewportSize: () => ({ width: 800, height: 600 }),
    context: () => ({
      newCDPSession: () => new Promise((resolve) => setTimeout(() => resolve(lateSession), 30)),
    }),
  } as unknown as PwPage
  await assert.rejects(
    capture(fakePage, { fullPage: false, targetLongEdge: 1280, timeoutMs: 10 }),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(detachCount, 1, 'the late CDP session is detached exactly once')
})

test('R2/P2-1 unknown probe "navigation" and a missing run named navigation are not NAVIGATION_FAILED', () => {
  assert.equal(classifyToolError(new Error('ux_audit: unknown probe "navigation"')).code, 'INVALID_ARGUMENT')
  assert.equal(
    classifyToolError(new Error('ux_audit: run "navigation" is not open (active runs: none).')).code,
    'NOT_FOUND',
  )
  // The narrowed rule still catches genuine navigation/network failures.
  assert.equal(classifyToolError(new Error('net::ERR_NAME_NOT_RESOLVED')).code, 'NAVIGATION_FAILED')
  assert.equal(classifyToolError(new Error('ux_audit: navigation failed to http://x')).code, 'NAVIGATION_FAILED')
})

// ---------------------------------------------------------------------------------------------
// 8. R3 regression: the two remaining P1-1 tails — performAction had no signal/timeout (so a
//    spent budget still pressed Enter and a hung `content` still held the run lock), and probe's
//    aggregate race timed out without cancelling the inner signal (so Tab was still pressed).
// ---------------------------------------------------------------------------------------------

test('R3/P1-1 act press does not press Enter after the budget expires while content is in flight', async () => {
  const presses: string[] = []
  const fakePage = {
    content: () => new Promise<string>((resolve) => setTimeout(() => resolve('<html></html>'), 35)),
    viewportSize: () => ({ width: 800, height: 600 }),
    keyboard: { press: async (key: string) => { presses.push(key) } },
    mouse: { click: async () => undefined, move: async () => undefined },
    evaluate: async () => undefined,
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
  ;(driver as unknown as { shotWidth: number; shotHeight: number }).shotWidth = 800
  ;(driver as unknown as { shotWidth: number; shotHeight: number }).shotHeight = 600

  // The budget (8ms) expires while `page.content()` (35ms) is still in flight; Enter must never fire.
  await assert.rejects(
    withCallBudget(undefined, 8, 'act', (signal) => driver.act({ action: 'press', key: 'Enter' }, [], { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(presses, [], 'Enter must not be pressed after the budget already timed out')
})

test('R3/P1-1 ux_act on a hanging content returns TIMEOUT in budget and ux_close is immediate', async () => {
  const dataDir = tmp('ux-audit-r3-act-hang-')
  try {
    const rec = newRecorder()
    const hangingPage = {
      content: () => new Promise<never>(() => {}),
      evaluate: () => new Promise<never>(() => {}),
      title: async () => '',
      url: () => 'http://127.0.0.1/x',
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: { click: async () => undefined, move: async () => undefined },
      keyboard: { press: async () => undefined },
      locator: () => ({ count: async () => 0 }),
      getByRole: () => ({ count: async () => 0 }),
      getByText: () => ({ count: async () => 0 }),
      context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
    } as unknown as PwPage
    const pw = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    ;(pw as unknown as { page: PwPage }).page = hangingPage
    ;(pw as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
    ;(pw as unknown as { open: unknown }).open = async () => DESCRIPTOR
    ;(pw as unknown as { readElements: unknown }).readElements = async () => rec.elements
    ;(pw as unknown as { close: unknown }).close = async () => { rec.closed += 1 }
    ;(pw as unknown as { screenshot: unknown }).screenshot = async () => ({ shots: [], pageWidth: 800, pageHeight: 600, scale: 1, split: false })

    const tools = makeTools(dataDir, rec, () => pw)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    assert.equal(opened.isError, undefined)
    const runId = parse(opened).runId as string

    const acted = await tools.callTool('ux_act', { runId, action: 'click', target: '0', screenshot: 'none', timeBudgetMs: 30 })
    assertError(acted, 'TIMEOUT', /timed out|time budget/u)

    // A still-hung `content` must not hold the run's exclusive queue: the close that follows is fast.
    const started = Date.now()
    const closed = await tools.callTool('ux_close', { runId })
    const elapsed = Date.now() - started
    assert.equal(closed.isError, undefined)
    assert.ok(elapsed < 100, `ux_close after a hung act took ${elapsed}ms (expected <100ms)`)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R3/P1-1 a probe aggregate timeout aborts the inner signal so no Tab is pressed', async () => {
  const presses: string[] = []
  const fakePage = {
    evaluate: async (fn: { name?: string }) => {
      if (fn.name === 'markInitialFocusScript') {
        await new Promise((resolve) => setTimeout(resolve, 30))
        return undefined
      }
      if (fn.name === 'modalProbeScript') {
        await new Promise((resolve) => setTimeout(resolve, 30))
        return { present: false, focusInside: true, selector: '', activeElement: '' }
      }
      return undefined
    },
    keyboard: { press: async (key: string) => { presses.push(key) } },
    viewportSize: () => ({ width: 800, height: 600 }),
    content: async () => '',
    context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }

  // Reproduce R3's "10s timer shrunk to 50ms, inner call.signal never aborted": hold a live budget
  // whose recorded deadline is far out, then shift Date.now so probe() computes only ~40ms left. The
  // two focus evaluates take 30ms each (60ms total), so a healthy aggregate must abort the inner
  // signal at ~40ms and stop before the Tab walk ever begins.
  const realNow = Date.now
  const base = realNow()
  const holdCtrl = new AbortController()
  try {
    const hold = withCallBudget(holdCtrl.signal, 100_000, 'probe-hold', (signal) => {
      Date.now = () => base + 100_000 - 40
      return driver.probe(['focus'], { signal })
    })
    await assert.rejects(
      hold,
      (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
    )
  } finally {
    Date.now = realNow
    holdCtrl.abort(new UxAuditError('ABORTED', 'cleanup', { stage: 'probe-hold' }))
  }
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(presses, [], 'no Tab is pressed after the aggregate timeout')
})

// ---------------------------------------------------------------------------------------------
// 9. R4 regression: the two remaining reproducible P1s — selectOption's option read could outlive
//    the budget and still write, and swipe bound nothing per step (a spent budget still dragged,
//    and an aborted drag could leave the mouse button pressed).
// ---------------------------------------------------------------------------------------------

test('R4/P1-1 select does not write selectOption when the option read outlives the budget', async () => {
  const writes: string[] = []
  const locator = {
    count: async () => 1,
    first() { return this },
    evaluate: () => new Promise<{ select: boolean; options: { value: string; label: string }[] }>((resolve) => {
      setTimeout(() => resolve({ select: true, options: [{ value: 'a', label: 'A' }] }), 35)
    }),
    selectOption: async () => { writes.push('write') },
  }
  const fakePage = {
    content: async () => '<html></html>',
    locator: () => locator,
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => ({ width: 800, height: 600 }),
    mouse: { click: async () => undefined, move: async () => undefined },
    keyboard: { press: async () => undefined },
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
  ;(driver as unknown as { shotWidth: number; shotHeight: number }).shotWidth = 800
  ;(driver as unknown as { shotWidth: number; shotHeight: number }).shotHeight = 600

  const elements: ElementRef[] = [{ index: 0, role: 'combobox', name: 'choice', selector: '#sel', rect: { x: 0, y: 0, width: 10, height: 10 } }]
  // Budget (8ms) expires during the 35ms option read; the write must never happen.
  await assert.rejects(
    withCallBudget(undefined, 8, 'act', (signal) => driver.act({ action: 'select', target: '0', value: 'a' }, elements, { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(writes, [], 'selectOption must not write after the option read outlived the budget')
})

test('R4/P1-1 swipe never downs/ups when the first move outlives the budget, and releases up in finally when a drag is aborted', async () => {
  const makeDriver = (mouse: Record<string, unknown>): PlaywrightDriver => {
    const fakePage = {
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse,
      evaluate: async () => ({ width: 800, height: 600, overflowX: 0 }),
      content: async () => '',
    } as unknown as PwPage
    const d = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    ;(d as unknown as { page: PwPage }).page = fakePage
    ;(d as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
    return d
  }

  // (a) The first move (from the finger landing) takes 30ms; the 8ms budget aborts before any press.
  let downsA = 0
  let upsA = 0
  const mouseA = {
    move: () => new Promise<void>((resolve) => setTimeout(resolve, 30)),
    down: async () => { downsA += 1 },
    up: async () => { upsA += 1 },
    click: async () => undefined,
  }
  await assert.rejects(
    withCallBudget(undefined, 8, 'act', (signal) => makeDriver(mouseA).act({ action: 'swipe', x: 10, y: 20, direction: 'up' }, [], { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(downsA, 0, 'swipe must not press down when the first move outlived the budget')
  assert.equal(upsA, 0, 'swipe must not release up when it never pressed down')

  // (b) The press lands, then the drag move is aborted: `finally` must still release the button.
  let moveCalls = 0
  let downsB = 0
  let upsB = 0
  const mouseB = {
    move: () => {
      moveCalls += 1
      return moveCalls === 1 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, 30))
    },
    down: async () => { downsB += 1 },
    up: async () => { upsB += 1 },
    click: async () => undefined,
  }
  await assert.rejects(
    withCallBudget(undefined, 8, 'act', (signal) => makeDriver(mouseB).act({ action: 'swipe', x: 10, y: 20, direction: 'up' }, [], { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(downsB, 1, 'the press landed exactly once')
  assert.equal(upsB, 1, 'an aborted drag must release the held button exactly once')
})

// ---------------------------------------------------------------------------------------------
// 10. R5 regression: the same un-bounded-await pattern across scroll/hotkey/coordinate-click and
//     the viewport/colorScheme/title paths, now closed by the shared `runPw` helper.
// ---------------------------------------------------------------------------------------------

test('R5/P1-1 scroll does not scrollIntoView or wheel when target resolution outlives the budget', async () => {
  const scrollIntoViewCalls: string[] = []
  const wheelCalls: [number, number][] = []
  const locator = {
    count: () => new Promise<number>((resolve) => setTimeout(() => resolve(1), 35)),
    first() { return this },
    scrollIntoViewIfNeeded: async () => { scrollIntoViewCalls.push('scrollIntoView') },
    evaluate: async () => ({ x: 10, y: 10 }),
  }
  const fakePage = {
    viewportSize: () => ({ width: 800, height: 600 }),
    locator: () => locator,
    evaluate: async () => [{ x: 0, y: 0 }],
    mouse: {
      move: async () => undefined,
      wheel: async (x: number, y: number) => { wheelCalls.push([x, y]) },
      click: async () => undefined,
    },
    content: async () => '',
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
  const elements: ElementRef[] = [{ index: 0, role: 'list', name: 'list', selector: '#list', rect: { x: 0, y: 0, width: 100, height: 100 } }]

  // Budget (8ms) expires during the 35ms target count; no scrollIntoView and no wheel may follow.
  await assert.rejects(
    withCallBudget(undefined, 8, 'act', (signal) => driver.act({ action: 'scroll', target: '0', direction: 'down', amount: 100 }, elements, { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(scrollIntoViewCalls, [], 'scrollIntoView must not run after the budget expired')
  assert.deepEqual(wheelCalls, [], 'mouse.wheel must not run after the budget expired')
})

test('R5/P1-1 a hung hotkey press returns TIMEOUT in budget and ux_close is immediate', async () => {
  const dataDir = tmp('ux-audit-r5-hotkey-hang-')
  try {
    const rec = newRecorder()
    const hangingPage = {
      keyboard: { press: () => new Promise<never>(() => {}) },
      evaluate: async () => ({ width: 800, height: 600, overflowX: 0 }),
      content: async () => '',
      title: async () => '',
      url: () => 'http://127.0.0.1/x',
      viewportSize: () => ({ width: 800, height: 600 }),
      mouse: { click: async () => undefined, move: async () => undefined },
      context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
    } as unknown as PwPage
    const pw = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    ;(pw as unknown as { page: PwPage }).page = hangingPage
    ;(pw as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
    ;(pw as unknown as { open: unknown }).open = async () => DESCRIPTOR
    ;(pw as unknown as { readElements: unknown }).readElements = async () => rec.elements
    ;(pw as unknown as { close: unknown }).close = async () => { rec.closed += 1 }
    ;(pw as unknown as { screenshot: unknown }).screenshot = async () => ({ shots: [], pageWidth: 800, pageHeight: 600, scale: 1, split: false })

    const tools = makeTools(dataDir, rec, () => pw)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    assert.equal(opened.isError, undefined)
    const runId = parse(opened).runId as string

    const acted = await tools.callTool('ux_act', { runId, action: 'hotkey', keys: ['Control', 'a'], screenshot: 'none', timeBudgetMs: 30 })
    assertError(acted, 'TIMEOUT', /timed out|time budget/u)

    const started = Date.now()
    const closed = await tools.callTool('ux_close', { runId })
    const elapsed = Date.now() - started
    assert.equal(closed.isError, undefined)
    assert.ok(elapsed < 100, `ux_close after a hung hotkey took ${elapsed}ms (expected <100ms)`)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R5/P1-1 a hung coordinate click returns TIMEOUT in budget and ux_close is immediate', async () => {
  const dataDir = tmp('ux-audit-r5-click-hang-')
  try {
    const rec = newRecorder()
    const hangingPage = {
      content: async () => '<html></html>',
      mouse: { click: () => new Promise<never>(() => {}), move: async () => undefined },
      keyboard: { press: async () => undefined },
      evaluate: async () => ({ width: 800, height: 600, overflowX: 0 }),
      title: async () => '',
      url: () => 'http://127.0.0.1/x',
      viewportSize: () => ({ width: 800, height: 600 }),
      context: () => ({ newCDPSession: async () => ({ send: async () => ({}), detach: async () => undefined }) }),
    } as unknown as PwPage
    const pw = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    ;(pw as unknown as { page: PwPage }).page = hangingPage
    ;(pw as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
    ;(pw as unknown as { shotWidth: number; shotHeight: number }).shotWidth = 800
    ;(pw as unknown as { shotWidth: number; shotHeight: number }).shotHeight = 600
    ;(pw as unknown as { open: unknown }).open = async () => DESCRIPTOR
    ;(pw as unknown as { readElements: unknown }).readElements = async () => rec.elements
    ;(pw as unknown as { close: unknown }).close = async () => { rec.closed += 1 }
    ;(pw as unknown as { screenshot: unknown }).screenshot = async () => ({ shots: [], pageWidth: 800, pageHeight: 600, scale: 1, split: false })

    const tools = makeTools(dataDir, rec, () => pw)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    assert.equal(opened.isError, undefined)
    const runId = parse(opened).runId as string

    const acted = await tools.callTool('ux_act', { runId, action: 'click', x: 10, y: 20, screenshot: 'none', timeBudgetMs: 30 })
    assertError(acted, 'TIMEOUT', /timed out|time budget/u)

    const started = Date.now()
    const closed = await tools.callTool('ux_close', { runId })
    const elapsed = Date.now() - started
    assert.equal(closed.isError, undefined)
    assert.ok(elapsed < 100, `ux_close after a hung coordinate click took ${elapsed}ms (expected <100ms)`)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('R5/P1-1 setViewport/setColorScheme/title hangs all return TIMEOUT within budget', async () => {
  const mkDriver = (page: Record<string, unknown>): PlaywrightDriver => {
    const d = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
    ;(d as unknown as { page: PwPage }).page = page as unknown as PwPage
    ;(d as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
    ;(d as unknown as { label: string }).label = 'http://127.0.0.1/x'
    return d
  }

  // setViewportSize hangs.
  const vp = mkDriver({
    setViewportSize: () => new Promise<never>(() => {}),
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => ({ width: 800, height: 600, overflowX: 0 }),
  })
  await assert.rejects(
    withCallBudget(undefined, 20, 'setViewport', (signal) => vp.setViewport({ width: 800, height: 600 }, { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )

  // emulateMedia hangs.
  const cs = mkDriver({
    emulateMedia: () => new Promise<never>(() => {}),
    evaluate: async () => ({ width: 800, height: 600, overflowX: 0 }),
  })
  await assert.rejects(
    withCallBudget(undefined, 20, 'setColorScheme', (signal) => cs.setColorScheme('dark', { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )

  // page.title() hangs while metrics resolve: refreshDescriptor must still return TIMEOUT in budget.
  const td = mkDriver({
    evaluate: async () => ({ width: 800, height: 600, overflowX: 0 }),
    title: () => new Promise<never>(() => {}),
    url: () => 'http://127.0.0.1/x',
  })
  await assert.rejects(
    withCallBudget(undefined, 20, 'refreshDescriptor', (signal) =>
      (td as unknown as { refreshDescriptor: (s?: AbortSignal) => Promise<unknown> }).refreshDescriptor(signal)),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )
})

// ---------------------------------------------------------------------------------------------
// 11. R6 regression: stress now aborts mid-read (never clicks after cancellation), and an aborted
//     viewport change no longer half-applies the coordinate frame.
// ---------------------------------------------------------------------------------------------

test('R6/P1-1 stress stops before any click when cancelled during a slow read', async () => {
  const clicks: string[] = []
  const locator = {
    count: () => new Promise<number>((resolve) => setTimeout(() => resolve(1), 30)),
    first() { return this },
    evaluate: async () => ({ disabled: false, busy: false }),
    click: async () => { clicks.push('click') },
    fill: async () => undefined,
  }
  const fakePage = {
    locator: () => locator,
    getByRole: () => ({ count: async () => 0 }),
    getByText: () => ({ count: async () => 0 }),
    evaluate: async () => [],
    on: () => undefined,
    off: () => undefined,
    waitForTimeout: async () => undefined,
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new UxAuditError('ABORTED', 'ux_audit: cancelled during stress', { stage: 'stress' }))
  }, 8)
  try {
    await assert.rejects(
      driver.stress({ mode: 'rapid-click', selector: '#btn', times: 3 }, [], { signal: controller.signal }),
      (error: unknown) => error instanceof UxAuditError && error.code === 'ABORTED',
    )
    // The abandoned read resolves ~30ms later; it must not leak a click.
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(clicks, [], 'no click may fire after the stress run was cancelled during the read')
  } finally {
    clearTimeout(timer)
  }
})

test('R6/P1-2 an aborted viewport change leaves the previous coordinate frame unmapped', async () => {
  const fakePage = {
    setViewportSize: () => new Promise<never>(() => {}),
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => ({ width: 800, height: 600 }),
  } as unknown as PwPage
  const driver = new PlaywrightDriver({ kind: 'web', config: () => CONFIG_DEFAULTS, logger: silentLogger })
  ;(driver as unknown as { page: PwPage }).page = fakePage
  ;(driver as unknown as { viewport: { width: number; height: number } }).viewport = { width: 800, height: 600 }
  ;(driver as unknown as { shotWidth: number }).shotWidth = 400
  ;(driver as unknown as { shotHeight: number }).shotHeight = 300

  // 800x600 page, 400x300 capture frame: a shot point of (200,150) maps to (400,300).
  await assert.rejects(
    withCallBudget(undefined, 20, 'setViewport', (signal) => driver.setViewport('mobile', { signal })),
    (error: unknown) => error instanceof UxAuditError && error.code === 'TIMEOUT',
  )

  // The failed mobile switch (390x844) must not leak into the live mapping.
  assert.deepEqual((driver as unknown as { viewport: { width: number; height: number } }).viewport, { width: 800, height: 600 })
  assert.equal((driver as unknown as { shotWidth: number }).shotWidth, 400)
  assert.equal((driver as unknown as { shotHeight: number }).shotHeight, 300)
  assert.deepEqual(
    (driver as unknown as { pointToViewport: (x: number, y: number) => { x: number; y: number } }).pointToViewport(200, 150),
    { x: 400, y: 300 },
  )
})
