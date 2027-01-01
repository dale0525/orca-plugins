/**
 * The 0.2.1 contract front-load: the parameters, pass-through, flow preconditioning, report
 * inconclusive fields and idle-timeout wording that the parallel workers build on.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { normalizeSettings } from '../src/core/config.ts'
import type {
  ActionRequest,
  AuditDriver,
  DriverCallContext,
  ElementReadOptions,
  OpenOptions,
  ProbeOptions,
  TargetDescriptor,
} from '../src/core/driver.ts'
import { AuditSession } from '../src/core/session.ts'
import { createUxAuditTools, MCP_TOOLS } from '../src/mcp/tools.ts'

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'https://example.com/',
  title: 'Example',
  url: 'https://example.com/',
  viewport: '1440x900',
  docWidth: 1440,
  docHeight: 900,
  overflowX: 0,
}

/** A 1×1 PNG: enough to prove the image path carries real bytes. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const CALL: DriverCallContext = { signal: new AbortController().signal }

type Recorded = {
  openOptions: OpenOptions[]
  probeOptions: (ProbeOptions | undefined)[]
  readOptions: (ElementReadOptions | undefined)[]
  actRequests: ActionRequest[]
  viewports: string[]
  gotos: string[]
}

function newRecorded(): Recorded {
  return { openOptions: [], probeOptions: [], readOptions: [], actRequests: [], viewports: [], gotos: [] }
}

/** A fake web driver that records the arguments each seam receives. */
function makeFake(recorded: Recorded): AuditDriver {
  return {
    kind: 'web',
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: false,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click', 'select'],
      stressModes: ['rapid-click'],
      networkCounting: false,
    },
    async open(_target, options) {
      recorded.openOptions.push(options)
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
    async readElements(_call, options) {
      recorded.readOptions.push(options)
      return {
        elements: [
          { index: 0, role: 'button', name: '按钮', selector: '#btn', rect: { x: 1, y: 2, width: 3, height: 4 } },
        ],
        truncated: false,
      }
    },
    async probe(_checks, _call, options) {
      recorded.probeOptions.push(options)
      return { findings: [], inconclusive: [], truncated: 0 }
    },
    async act(request) {
      recorded.actRequests.push(request)
      return { target: request.target ?? 'x', changed: true }
    },
    async stress() {
      return { observation: {}, findings: [], inconclusive: [] }
    },
    async checkExpectation() {
      return undefined
    },
    async setViewport(size) {
      recorded.viewports.push(typeof size === 'string' ? size : `${size.width}x${size.height}`)
    },
    async goto(url) {
      recorded.gotos.push(url)
    },
    describeTarget() {
      return DESCRIPTOR
    },
    async close() {},
  }
}

function propertiesOf(name: string): Record<string, Record<string, unknown>> {
  const tool = MCP_TOOLS.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} is advertised`)
  return tool.inputSchema.properties as Record<string, Record<string, unknown>>
}

test('the new contract parameters are advertised on their tools', () => {
  const open = propertiesOf('ux_open')
  assert.ok('dumpTimeoutMs' in open, 'ux_open advertises dumpTimeoutMs')
  assert.ok('settleMs' in open, 'ux_open advertises settleMs')
  assert.equal(open.dumpTimeoutMs?.minimum, 1)

  const shot = propertiesOf('ux_screenshot')
  assert.ok('settleMs' in shot, 'ux_screenshot advertises settleMs')

  const probe = propertiesOf('ux_probe')
  for (const key of ['settleMs', 'minTouchTargetCssPx', 'minTouchTargetDp', 'refresh']) {
    assert.ok(key in probe, `ux_probe advertises ${key}`)
  }
  assert.equal(probe.minTouchTargetCssPx?.minimum, 1)
  assert.equal(probe.minTouchTargetDp?.minimum, 1)

  const act = propertiesOf('ux_act')
  assert.ok('optionIndex' in act, 'ux_act advertises optionIndex')
  assert.ok('refresh' in act, 'ux_act advertises refresh')
  assert.equal(act.optionIndex?.minimum, 0)
})

test('ux_open, ux_probe and ux_act forward the new options to the driver', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-contract-'))
  try {
    const recorded = newRecorded()
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({
      getConfig: () => config,
      logger: { info() {}, warn() {} },
      makeDriver: () => makeFake(recorded),
    })

    const opened = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'https://example.com/',
      dumpTimeoutMs: 5000,
      settleMs: 1,
    })
    assert.equal(opened.isError, undefined, (opened.content[0] as { text: string } | undefined)?.text)
    assert.equal(recorded.openOptions.at(-1)?.dumpTimeoutMs, 5000, 'dumpTimeoutMs reaches session.open')

    await tools.callTool('ux_probe', { checks: ['overflow'], minTouchTargetCssPx: 48, minTouchTargetDp: 44, refresh: true, settleMs: 1 })
    assert.deepEqual(
      recorded.probeOptions.at(-1),
      { minTouchTargetCssPx: 48, minTouchTargetDp: 44, refresh: true },
      'ProbeOptions reach driver.probe',
    )

    await tools.callTool('ux_act', { action: 'select', target: '0', value: 'b', optionIndex: 2, refresh: true, includeElements: true })
    assert.equal(recorded.actRequests.at(-1)?.optionIndex, 2, 'optionIndex reaches ActionRequest')
    assert.equal(recorded.actRequests.at(-1)?.refresh, true, 'refresh reaches ActionRequest')
    assert.deepEqual(recorded.readOptions.at(-1), { refresh: true }, 'act re-reads with refresh: true')

    await tools.callTool('ux_act', { action: 'click', target: '0', includeElements: true })
    assert.equal(recorded.actRequests.at(-1)?.optionIndex, undefined)
    assert.deepEqual(recorded.readOptions.at(-1), { refresh: false }, 'act without refresh passes refresh: false')

    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a web flow with preconditioning steps before goto needs no top-level url', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-contract-flow-'))
  try {
    const flowPath = join(dataDir, 'flow.json')
    writeFileSync(flowPath, JSON.stringify({
      targetType: 'web',
      steps: [
        { name: '先设视口', action: 'viewport', viewport: 'mobile', screenshot: 'none' },
        { name: '再打开页面', action: 'goto', url: 'https://example.com/', screenshot: 'none' },
      ],
    }))
    const recorded = newRecorded()
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({
      getConfig: () => config,
      logger: { info() {}, warn() {} },
      makeDriver: () => makeFake(recorded),
    })
    const result = await tools.callTool('ux_run_flow', { flowPath })
    assert.equal(result.isError, undefined, (result.content[0] as { text: string } | undefined)?.text)
    const value = JSON.parse((result.content[0] as { text: string }).text) as { failedAt: number }
    assert.equal(value.failedAt, -1, 'both preconditioning steps run')
    assert.deepEqual(recorded.viewports, ['mobile'])
    assert.deepEqual(recorded.gotos, ['https://example.com/'])
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_report keeps title, selector and note on inconclusive items', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-contract-report-'))
  try {
    const recorded = newRecorded()
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({
      getConfig: () => config,
      logger: { info() {}, warn() {} },
      makeDriver: () => makeFake(recorded),
    })
    await tools.callTool('ux_open', { targetType: 'web', url: 'https://example.com/' })
    const reported = await tools.callTool('ux_report', {
      findings: [],
      inconclusive: [
        { probe: 'contrast', reason: 'gradient', count: 1, title: '渐变按钮对比度', selector: '#gradient', note: '需人工确认' },
      ],
    })
    assert.equal(reported.isError, undefined, (reported.content[0] as { text: string } | undefined)?.text)
    const value = JSON.parse((reported.content[0] as { text: string }).text) as { findingsPath: string }
    const findingsJson = JSON.parse(readFileSync(value.findingsPath, 'utf8')) as {
      inconclusive: Record<string, unknown>[]
    }
    assert.deepEqual(findingsJson.inconclusive[0], {
      probe: 'contrast',
      reason: 'gradient',
      count: 1,
      title: '渐变按钮对比度',
      selector: '#gradient',
      note: '需人工确认',
    })
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('session resolve explains that an idle timeout may have closed the run', async () => {
  const recorded = newRecorded()
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), { info() {}, warn() {} }, () => makeFake(recorded))
  assert.throws(() => session.resolve(), /no audit session is open/u)
  assert.throws(() => session.resolve(), /空闲超时/u)
  await session.open(
    { targetType: 'web', url: 'https://example.com/' },
    { viewport: 'desktop', headed: false, targetLongEdge: 1280 },
    CALL,
  )
  assert.throws(() => session.resolve('missing-run'), /run "missing-run" is not open/u)
  assert.throws(() => session.resolve('missing-run'), /空闲超时/u)
  await session.dispose()
})
