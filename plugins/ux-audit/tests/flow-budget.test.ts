/**
 * Flow/suite wall-clock budgets, partial results and resume (#1) plus screenshot metadata (#12),
 * driven entirely by a fake driver so no browser or device is involved.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { normalizeSettings } from '../src/core/config.ts'
import type { ActionRequest, AuditDriver, DriverShotOptions, TargetDescriptor } from '../src/core/driver.ts'
import { createUxAuditTools, type UxAuditTools } from '../src/mcp/tools.ts'

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'http://127.0.0.1/fixture',
  title: 'Fixture',
  url: 'http://127.0.0.1/fixture',
  viewport: '1440x900',
  docWidth: 1600,
  docHeight: 1200,
  overflowX: 0,
}

/** A 1×1 PNG: enough to prove the image block carries real bytes. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

type Recorder = { acts: ActionRequest[]; closed: number }

function fakeDriver(recorder: Recorder): AuditDriver {
  return {
    kind: 'web',
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click', 'fill', 'press'],
      stressModes: ['rapid-click'],
      networkCounting: false,
    },
    async open() {
      return DESCRIPTOR
    },
    async screenshot(options: DriverShotOptions) {
      if (options.fullPage === true) {
        return {
          shots: [
            { data: PNG, mediaType: 'image/png' as const, width: 100, height: 500, segment: { index: 1, total: 2, top: 0 } },
            { data: PNG, mediaType: 'image/png' as const, width: 100, height: 500, segment: { index: 2, total: 2, top: 500 } },
          ],
          pageWidth: 800,
          pageHeight: 1000,
          scale: 0.5,
          split: true,
        }
      }
      return {
        shots: [{ data: PNG, mediaType: 'image/png' as const, width: 1, height: 1 }],
        pageWidth: 800,
        pageHeight: 1000,
        scale: 1,
        split: false,
      }
    },
    async readElements() {
      return {
        elements: [{ index: 0, role: 'button', name: '提交', selector: '#submit', rect: { x: 1, y: 2, width: 3, height: 4 } }],
        truncated: false,
      }
    },
    async probe() {
      return { findings: [], inconclusive: [], truncated: 0 }
    },
    async act(request) {
      recorder.acts.push(request)
      return { target: request.target ?? 'click', changed: true }
    },
    async stress() {
      return { observation: {}, findings: [], inconclusive: [] }
    },
    async checkExpectation() {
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
  const recorder: Recorder = { acts: [], closed: 0 }
  const config = normalizeSettings({ dataDir })
  const tools = createUxAuditTools({
    getConfig: () => config,
    logger: { info() {}, warn() {} },
    makeDriver: () => fakeDriver(recorder),
  })
  return { tools, recorder }
}

function parse(result: { content: { type: string; text?: string }[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
}

test('a short flow with no budget pressure reports status passed and no truncation', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-budget-'))
  try {
    const { tools } = makeTools(dataDir)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const result = await tools.callTool('ux_run_flow', {
      steps: [
        { name: '点击', action: 'click', target: '0', screenshot: 'none' },
        { name: '等待', action: 'wait', ms: 1, screenshot: 'none' },
      ],
    })
    const value = parse(result as never)
    assert.equal(value.status, 'passed')
    assert.equal(value.truncatedByTimeBudget, false)
    assert.equal(value.nextStepIndex, null)
    assert.equal(value.autoClosed, false, 'an inline flow reuses the caller’s run')
    assert.equal((value.steps as unknown[]).length, 2)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a tiny budget stops a multi-step flow as partial, keeps the run open, and persists what ran', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-budget-'))
  try {
    const flowPath = join(dataDir, 'slow.json')
    writeFileSync(flowPath, JSON.stringify({
      name: 'slow-flow',
      url: 'http://127.0.0.1/slow',
      steps: [
        { name: '第一步慢等待', action: 'wait', ms: 600, screenshot: 'none' },
        { name: '第二步', action: 'wait', ms: 1, screenshot: 'none' },
      ],
    }))
    const { tools, recorder } = makeTools(dataDir)
    const result = await tools.callTool('ux_run_flow', { flowPath, timeBudgetMs: 300 })
    const value = parse(result as never)

    assert.equal(value.status, 'partial', 'a truncated flow is never passed')
    assert.equal(value.truncatedByTimeBudget, true)
    assert.equal(value.nextStepIndex, 1, 'the next unexecuted step is named')
    assert.equal((value.steps as { index: number }[]).length, 1, 'the completed step is kept')
    assert.equal((value.steps as { index: number }[])[0]?.index, 0)
    assert.equal(value.autoClosed, false, 'the self-created run must stay open for resume')
    assert.equal(tools.session.size(), 1, 'the run was not closed')
    assert.equal(recorder.closed, 0)

    const runId = value.runId as string
    assert.ok(runId.length > 0)

    const partialPath = value.partialPath as string
    assert.ok(partialPath.endsWith('.json'), 'a partial file path is returned')
    const persisted = JSON.parse(readFileSync(partialPath, 'utf8')) as { nextStepIndex: number; truncatedByTimeBudget: boolean }
    assert.equal(persisted.nextStepIndex, 1)
    assert.equal(persisted.truncatedByTimeBudget, true)

    // Resume from the reported index on the same open run: the remaining step runs and passes.
    const resumed = await tools.callTool('ux_run_flow', { runId, flowPath, fromStep: 1 })
    const resumedValue = parse(resumed as never)
    assert.equal(resumedValue.status, 'passed')
    assert.equal(resumedValue.truncatedByTimeBudget, false)
    assert.equal(resumedValue.nextStepIndex, null)
    assert.equal((resumedValue.steps as { index: number }[]).length, 1, 'only the resumed step ran')
    assert.equal((resumedValue.steps as { index: number }[])[0]?.index, 1)

    await tools.callTool('ux_close', { runId })
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('fromStep past the end is an explicit error', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-budget-'))
  try {
    const { tools } = makeTools(dataDir)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const result = await tools.callTool('ux_run_flow', {
      steps: [{ name: '等待', action: 'wait', ms: 1, screenshot: 'none' }],
      fromStep: 3,
    })
    assert.equal(result.isError, true)
    const fromStepError = parse(result as never)
    assert.equal(fromStepError.ok, false)
    assert.equal(fromStepError.code, 'INVALID_ARGUMENT')
    assert.match(String(fromStepError.error), /"fromStep" 3 is out of range/u)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a suite stops at a file boundary under budget, leaving the rest in remainingFlows', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-suite-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    writeFileSync(join(flowsDir, '01-slow.json'), JSON.stringify({
      url: 'http://127.0.0.1/one',
      steps: [{ name: '慢等待', action: 'wait', ms: 800, screenshot: 'none' }],
    }))
    writeFileSync(join(flowsDir, '02-ok.json'), JSON.stringify({
      url: 'http://127.0.0.1/two',
      steps: [{ name: '打开', action: 'wait', ms: 1, screenshot: 'none' }],
    }))
    writeFileSync(join(flowsDir, '03-ok.json'), JSON.stringify({
      url: 'http://127.0.0.1/three',
      steps: [{ name: '打开', action: 'wait', ms: 1, screenshot: 'none' }],
    }))
    const { tools } = makeTools(dataDir)
    const result = await tools.callTool('ux_run_suite', { flowsDir, timeBudgetMs: 400 })
    const value = parse(result as never)

    assert.equal(value.status, 'partial', 'the suite reports a top-level partial status')
    assert.equal(value.truncatedByTimeBudget, true)
    assert.equal(value.total, 3)
    assert.equal(value.passed, 1, 'the first file ran to completion')
    assert.equal(value.partial, 0, 'the partial count is present and zero')
    assert.equal(value.nextFlowIndex, 1)
    assert.deepEqual(value.remainingFlows, [join(flowsDir, '02-ok.json'), join(flowsDir, '03-ok.json')])
    const results = value.results as { name: string; status: string }[]
    assert.equal(results.length, 1)
    assert.equal(results[0]?.name, '01-slow')
    assert.equal(results[0]?.status, 'passed')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a suite file truncated by its own budget is counted as partial and points nextFlowIndex at itself', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-suite-'))
  try {
    const flowsDir = join(dataDir, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    writeFileSync(join(flowsDir, '01-long.json'), JSON.stringify({
      url: 'http://127.0.0.1/one',
      steps: [
        { name: '慢等待', action: 'wait', ms: 600, screenshot: 'none' },
        { name: '后续', action: 'wait', ms: 1, screenshot: 'none' },
      ],
    }))
    const { tools } = makeTools(dataDir)
    const result = await tools.callTool('ux_run_suite', { flowsDir, timeBudgetMs: 300 })
    const value = parse(result as never)

    assert.equal(value.truncatedByTimeBudget, true)
    assert.equal(value.partial, 1, 'the truncated file is counted as partial')
    assert.equal(value.failed, 0)
    assert.equal(value.nextFlowIndex, 0, 'resume starts at the truncated file')
    const results = value.results as { status: string; nextStepIndex?: number; runId?: string }[]
    assert.equal(results[0]?.status, 'partial')
    assert.equal(results[0]?.nextStepIndex, 1)
    assert.ok((results[0]?.runId ?? '').length > 0)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_screenshot reports clip, band plan and per-shot segment metadata', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-shot-'))
  try {
    const { tools } = makeTools(dataDir)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })

    const full = await tools.callTool('ux_screenshot', { fullPage: true })
    const fullValue = parse(full as never)
    assert.equal(fullValue.split, true)
    assert.deepEqual(fullValue.bands, [{ top: 0, height: 500 }, { top: 500, height: 500 }])
    const shots = fullValue.shots as { segment?: { index: number; total: number; top: number } }[]
    assert.equal(shots.length, 2)
    assert.deepEqual(shots[0]?.segment, { index: 1, total: 2, top: 0 })
    assert.deepEqual(shots[1]?.segment, { index: 2, total: 2, top: 500 })

    const clipped = await tools.callTool('ux_screenshot', { x: 10, y: 20, width: 100, height: 50 })
    const clipValue = parse(clipped as never)
    assert.deepEqual(clipValue.clip, { x: 10, y: 20, width: 100, height: 50 })
    assert.equal(clipValue.bands, undefined, 'a clip has no band plan')
    const clipShots = clipValue.shots as { segment?: unknown }[]
    assert.equal(clipShots.length, 1)
    assert.equal(clipShots[0]?.segment, undefined)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
