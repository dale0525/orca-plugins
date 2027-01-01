/**
 * Token-efficiency contract (P0+P1): slim defaults, screenshot dedup/inline caps, mobile preview
 * conversion with safe fallback, probe pagination/truncation and the 1024px Web capture frame.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONFIG_DEFAULTS, normalizeSettings } from '../src/core/config.ts'
import type {
  ActionRequest,
  AuditDriver,
  DriverCallContext,
  ElementReadOptions,
  ElementSnapshot,
  ProbeReport,
  TargetDescriptor,
  TargetKind,
} from '../src/core/driver.ts'
import { processes } from '../src/core/process.ts'
import { buildMobilePreview, computeScale, mapShotPoint, nextShotFrame } from '../src/core/shots.ts'
import type { PwPage } from '../src/core/playwright-loader.ts'
import { capture } from '../src/core/shots.ts'
import { createUxAuditTools } from '../src/mcp/tools.ts'

const CALL: DriverCallContext = { signal: new AbortController().signal }

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** A tiny valid 1×1 JPEG used as a stub converter output. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICBAICBAYEBAQGCAYGBgYICggICAgICgwKCgoKCgoMDAwMDAwMDA4ODg4ODhAQEBAQEhISEhISEhISEv/bAEMBAwMDBQQFCAQECBMNCw0TExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTE//dAAQAAf/aAAwDAQACEQMRAD8A+mKKKK+HP6rP/9k=',
  'base64',
)

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'http://127.0.0.1/fixture',
  title: 'Fixture',
  url: 'http://127.0.0.1/fixture',
  viewport: '1440x900',
  docWidth: 1440,
  docHeight: 900,
  overflowX: 0,
}

type Recorder = {
  reads: (ElementReadOptions | undefined)[]
  acts: ActionRequest[]
  screenshots: number
  probe: ProbeReport
  shots: { data: Buffer; mediaType: 'image/png' | 'image/jpeg'; width: number; height: number }[]
  checkExpectation: () => Promise<string | undefined>
}

function recorder(): Recorder {
  return {
    reads: [],
    acts: [],
    screenshots: 0,
    probe: { findings: [], inconclusive: [], truncated: 0 },
    shots: [{ data: PNG, mediaType: 'image/png', width: 1, height: 1 }],
    checkExpectation: async () => undefined,
  }
}

function makeDriver(rec: Recorder, kind: TargetKind = 'web'): AuditDriver {
  return {
    kind,
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click'],
      stressModes: ['rapid-click'],
      networkCounting: false,
    },
    async open() {
      return DESCRIPTOR
    },
    async screenshot() {
      rec.screenshots += 1
      return {
        shots: rec.shots.map((shot) => ({ ...shot })),
        pageWidth: 1440,
        pageHeight: 900,
        scale: 1,
        split: rec.shots.length > 1,
      }
    },
    async readElements(_call, options) {
      rec.reads.push(options)
      return {
        elements: [{ index: 0, role: 'button', name: '提交', selector: '#submit', rect: { x: 1, y: 2, width: 3, height: 4 } }],
        truncated: false,
      }
    },
    async probe() {
      return rec.probe
    },
    async act(request) {
      rec.acts.push(request)
      return { target: request.target ?? request.action, changed: true }
    },
    async stress() {
      return { observation: {}, findings: [], inconclusive: [] }
    },
    async checkExpectation() {
      return rec.checkExpectation()
    },
    describeTarget() {
      return DESCRIPTOR
    },
    async close() {},
  }
}

function makeTools(dataDir: string, rec: Recorder, kind: TargetKind = 'web'): ReturnType<typeof createUxAuditTools> {
  const config = normalizeSettings({ dataDir })
  return createUxAuditTools({
    getConfig: () => config,
    logger: { info() {}, warn() {} },
    makeDriver: () => makeDriver(rec, kind),
  })
}

function parse(result: { content: readonly { type: string; text?: string }[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
}

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('token defaults: 1024 long edge, 50 probe findings, slim ux_open/ux_act/ux_stress', async () => {
  assert.equal(CONFIG_DEFAULTS.targetLongEdge, 1024)
  assert.equal(CONFIG_DEFAULTS.maxFindings, 50)
  const dataDir = tmp('ux-audit-token-defaults-')
  try {
    const rec = recorder()
    const tools = makeTools(dataDir, rec)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const openValue = parse(opened)
    assert.equal(opened.content.length, 1, 'ux_open defaults to no inline image')
    assert.equal((openValue.shots as unknown[]).length, 1, 'the saved shot path is still returned')
    assert.equal((openValue.shotPaths as unknown[]).length, 1)

    const runId = openValue.runId as string
    rec.reads.length = 0
    const acted = await tools.callTool('ux_act', { runId, action: 'click', target: '0' })
    const actValue = parse(acted)
    assert.equal(acted.content.length, 1)
    assert.deepEqual(actValue.elements, [])
    assert.equal(actValue.elementsOmitted, true)
    assert.equal(actValue.truncated, false)
    assert.deepEqual(actValue.shots, [])
    assert.equal(rec.reads.length, 0, 'ux_act default skips the element-table read')
    assert.equal(rec.screenshots, 1, 'ux_act default screenshot:none skips capture')

    const explicit = await tools.callTool('ux_act', {
      runId,
      action: 'click',
      target: '0',
      includeElements: true,
      screenshot: 'viewport',
      inlineImages: true,
      maxTextLength: 1234,
    })
    const explicitValue = parse(explicit)
    assert.equal(explicit.content.length, 2, 'explicit screenshot + inlineImages returns one image block')
    assert.equal((explicitValue.elements as unknown[]).length, 1)
    assert.equal(rec.reads.at(-1)?.refresh, false)
    assert.equal(rec.acts.at(-1)?.maxTextLength, 1234, 'maxTextLength reaches the read action')
    assert.equal(rec.screenshots, 2)

    const stressedDefault = await tools.callTool('ux_stress', { runId, mode: 'rapid-click', selector: '0' })
    assert.equal(stressedDefault.content.length, 1, 'ux_stress defaults to no inline image')
    const stressedExplicit = await tools.callTool('ux_stress', {
      runId,
      mode: 'rapid-click',
      selector: '0',
      inlineImages: true,
    })
    assert.equal(stressedExplicit.content.length, 2, 'explicit inlineImages:true still inlines')

    const openInline = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'http://127.0.0.1/y',
      inlineImages: true,
    })
    assert.equal(openInline.content.length, 2, 'explicit ux_open inlineImages:true still inlines')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_screenshot dedups identical content per run by SHA-256 and only inlines unseen hashes', async () => {
  const dataDir = tmp('ux-audit-token-dedup-')
  try {
    const rec = recorder()
    const tools = makeTools(dataDir, rec)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const runId = parse(opened).runId as string

    const first = await tools.callTool('ux_screenshot', { runId })
    const firstValue = parse(first)
    assert.equal(first.content.length, 2, 'first unseen image is inlined')
    const firstShot = (firstValue.shots as { path: string; deduped?: boolean }[])[0]
    assert.ok(firstShot?.path.endsWith('.png'))
    assert.equal(firstShot?.deduped, undefined)

    const second = await tools.callTool('ux_screenshot', { runId })
    const secondValue = parse(second)
    const secondShot = (secondValue.shots as { path: string; deduped?: boolean }[])[0]
    assert.equal(second.content.length, 1, 'duplicate image adds no image block')
    assert.equal(secondShot?.deduped, true)
    assert.ok(secondShot?.path.endsWith('.png'), 'path is still returned for a deduped shot')
    assert.match(String(secondValue.note), /deduped/u)

    const saveOnly = await tools.callTool('ux_screenshot', { runId, inlineImages: false })
    assert.equal(saveOnly.content.length, 1)
    assert.equal((parse(saveOnly).shots as { deduped?: boolean }[])[0]?.deduped, undefined)

    rec.shots = [{ data: Buffer.concat([PNG, Buffer.from([1])]), mediaType: 'image/png', width: 1, height: 1 }]
    const different = await tools.callTool('ux_screenshot', { runId })
    assert.equal(different.content.length, 2, 'a new content hash is inlined again')

    // Dedup is per run: a second run can inline the same bytes again.
    const opened2 = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/y' })
    const runId2 = parse(opened2).runId as string
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1, height: 1 }]
    const otherRun = await tools.callTool('ux_screenshot', { runId: runId2 })
    assert.equal(otherRun.content.length, 2, 'a new run has its own dedup set')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('fullPage keeps every band on disk but inlines only the first band by default', async () => {
  const dataDir = tmp('ux-audit-token-fullpage-')
  try {
    const rec = recorder()
    const bands = [0, 1, 2, 3].map((index) => ({
      data: Buffer.concat([PNG, Buffer.from([index])]),
      mediaType: 'image/png' as const,
      width: 1024,
      height: 1024,
      segment: { index: index + 1, total: 4, top: index * 1024 },
    }))
    rec.shots = bands
    const tools = makeTools(dataDir, rec)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const runId = parse(opened).runId as string

    const full = await tools.callTool('ux_screenshot', { runId, fullPage: true })
    const value = parse(full)
    const shots = value.shots as { path: string; segment?: unknown }[]
    assert.equal(full.content.length, 2, 'text + only the first band image block')
    assert.equal(shots.length, 4, 'all four bands are listed with paths')
    assert.ok(shots.every((shot) => shot.path.length > 0))
    assert.equal(shots.filter((shot) => shot.segment !== undefined).length, 4)
    assert.match(String(value.note), /只内联了前 1 张截图/u)

    rec.shots = bands.map((band, index) => ({
      ...band,
      data: Buffer.concat([band.data, Buffer.from([100 + index])]),
    }))
    const overridden = await tools.callTool('ux_screenshot', {
      runId,
      fullPage: true,
      maxInlineImages: 4,
      inlineImages: true,
    })
    const overriddenValue = parse(overridden)
    assert.equal(overridden.content.length, 1 + 4, 'explicit maxInlineImages overrides the default cap')
    assert.equal((overriddenValue.shots as unknown[]).length, 4)
    assert.equal(
      (overriddenValue.shots as { deduped?: boolean }[]).filter((shot) => shot.deduped === true).length,
      0,
      'four distinct bands are all inlined',
    )
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('Android/iOS inline previews convert to <=1024 JPEG q70 while disk keeps the original PNG', async () => {
  const dataDir = tmp('ux-audit-token-mobile-preview-')
  const original = processes.run
  try {
    const calls: string[][] = []
    processes.run = async (command, args) => {
      calls.push([command, ...args])
      if (command === 'sips' && args[0] === '--version') return { stdout: Buffer.from('sips'), stderr: '' }
      if (command === 'sips') {
        const outIndex = args.indexOf('--out')
        const outPath = args[outIndex + 1]
        assert.ok(outPath !== undefined)
        writeFileSync(outPath, JPEG)
        return { stdout: Buffer.from(''), stderr: '' }
      }
      throw new Error(`unexpected converter command ${command}`)
    }
    const rec = recorder()
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 }]
    const tools = makeTools(dataDir, rec, 'android')
    const opened = await tools.callTool('ux_open', {
      targetType: 'android',
      appPackage: 'com.example',
      inlineImages: true,
    })
    assert.equal(opened.content.length, 2)
    assert.equal((opened.content[1] as { mimeType: string }).mimeType, 'image/jpeg', 'inline preview is JPEG')
    const value = parse(opened)
    const shot = (value.shots as { path: string; mediaType: string; width: number }[])[0]
    assert.ok(shot?.path.endsWith('.png'), 'the saved original stays a PNG')
    assert.equal(shot?.mediaType, 'image/png')
    assert.equal(shot?.width, 1440)
    assert.deepEqual(readFileSync(shot?.path as string), PNG, 'disk bytes are the untouched full-resolution PNG')
    const convert = calls.find((call) => call[0] === 'sips' && call[1] !== '--version')
    assert.ok(convert !== undefined)
    assert.ok(convert.includes('-Z') && convert.includes('1024'), 'long edge is capped at 1024')
    assert.ok(convert.includes('formatOptions') && convert.includes('70'), 'JPEG quality is 70')
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('mobile inline preview falls back to the original image when no converter exists and caps at one image', async () => {
  const dataDir = tmp('ux-audit-token-mobile-fallback-')
  const original = processes.run
  try {
    processes.run = async () => {
      throw new Error('no sips or ffmpeg')
    }
    assert.equal(await buildMobilePreview({ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 }), undefined)
    const rec = recorder()
    rec.shots = [
      { data: PNG, mediaType: 'image/png', width: 1440, height: 2560 },
      { data: Buffer.concat([PNG, Buffer.from([9])]), mediaType: 'image/png', width: 1440, height: 2560 },
    ]
    const tools = makeTools(dataDir, rec, 'ios')
    const opened = await tools.callTool('ux_open', { targetType: 'ios', bundleId: 'com.example', inlineImages: true })
    const value = parse(opened)
    assert.equal(opened.content.length, 2, 'fallback still returns at most one image block')
    assert.equal((opened.content[1] as { mimeType: string }).mimeType, 'image/png', 'fallback is the original PNG')
    const shots = value.shots as { path: string; mediaType: string }[]
    assert.equal(shots.length, 2, 'all captured shots are still saved and listed')
    assert.ok(shots.every((shot) => shot.mediaType === 'image/png'))
    assert.deepEqual(readFileSync(shots[0]?.path as string), PNG)
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_probe paginates findings, keeps full counts/totalFindings and truncates messages/inconclusive', async () => {
  const dataDir = tmp('ux-audit-token-probe-')
  try {
    const rec = recorder()
    const longMessage = 'm'.repeat(600)
    rec.probe = {
      findings: Array.from({ length: 120 }, (_value, index) => ({
        probe: 'overflow',
        severity: index % 2 === 0 ? 'P0' : 'P1',
        title: `问题 ${index}`,
        detail: index === 0 ? { message: longMessage } : { text: 'ok' },
      })),
      inconclusive: Array.from({ length: 25 }, (_value, index) => ({
        probe: 'contrast',
        reason: `无法判定 ${index}`,
        count: 1,
      })),
      truncated: 0,
    }
    const tools = makeTools(dataDir, rec)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })

    const first = parse(await tools.callTool('ux_probe', { checks: ['overflow'] }))
    assert.equal((first.findings as unknown[]).length, 50, 'default page size is 50')
    assert.equal(first.totalFindings, 120)
    assert.deepEqual(first.counts, { P0: 60, P1: 60 }, 'counts cover the full report')
    assert.equal(first.truncated, true)
    assert.equal(first.nextOffset, 50)
    assert.equal(first.offset, 0)
    assert.equal((first.inconclusive as unknown[]).length, 20)
    assert.equal(first.inconclusiveTotal, 25)
    assert.equal(first.inconclusiveTruncated, true)
    const firstFinding = (first.findings as { detail: { message: string } }[])[0]
    assert.ok(firstFinding?.detail.message.endsWith('…[truncated]'))
    assert.equal(firstFinding?.detail.message.length, 500 + '…[truncated]'.length)

    const second = parse(await tools.callTool('ux_probe', { checks: ['overflow'], offset: 50 }))
    assert.equal((second.findings as unknown[]).length, 50)
    assert.equal(second.offset, 50)
    assert.equal(second.nextOffset, 100)
    assert.equal(second.truncated, true)

    const last = parse(await tools.callTool('ux_probe', { checks: ['overflow'], offset: 100, maxInconclusive: 5 }))
    assert.equal((last.findings as unknown[]).length, 20)
    assert.equal(last.nextOffset, undefined)
    assert.equal(last.truncated, false)
    assert.equal((last.inconclusive as unknown[]).length, 5)
    assert.equal(last.inconclusiveTotal, 25)
    assert.equal(last.inconclusiveTruncated, true)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_run_flow defaults to screenshotMode last + no inline images, with none/fail/all overrides', async () => {
  const dataDir = tmp('ux-audit-token-flow-')
  try {
    const rec = recorder()
    const tools = makeTools(dataDir, rec)
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x' })
    const runId = parse(opened).runId as string

    const steps = [
      { name: '一', action: 'wait', ms: 1 },
      { name: '二', action: 'wait', ms: 1 },
      { name: '三', action: 'wait', ms: 1 },
    ]
    const last = await tools.callTool('ux_run_flow', { runId, steps })
    const lastValue = parse(last)
    assert.equal(last.content.length, 1, 'flow defaults to no inline image')
    assert.equal((lastValue.shots as unknown[]).length, 1, 'only the last executed step is captured')
    const lastSteps = lastValue.steps as { shotPaths: string[] }[]
    assert.deepEqual(lastSteps[0]?.shotPaths, [])
    assert.deepEqual(lastSteps[1]?.shotPaths, [])
    assert.equal(lastSteps[2]?.shotPaths.length, 1)

    const none = parse(await tools.callTool('ux_run_flow', { runId, steps, screenshotMode: 'none' }))
    assert.deepEqual(none.shots, [])
    assert.ok((none.steps as { shotPaths: string[] }[]).every((step) => step.shotPaths.length === 0))

    const all = await tools.callTool('ux_run_flow', { runId, steps, screenshotMode: 'all', inlineImages: true })
    const allValue = parse(all)
    assert.equal((allValue.shots as unknown[]).length, 3)
    assert.equal(all.content.length, 1 + 3, 'inlineImages:true inlines the captured step shots')
    assert.ok((allValue.steps as { shotPaths: string[] }[]).every((step) => step.shotPaths.length === 1))

    rec.checkExpectation = async () => 'expected missing to be visible'
    const fail = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'fail',
      steps: [
        { name: '过', action: 'wait', ms: 1 },
        { name: '败', action: 'assert', expect: { visible: 'missing' } },
      ],
    })
    const failValue = parse(fail)
    assert.equal((failValue.shots as unknown[]).length, 1, 'only the failing step is captured')
    const failSteps = failValue.steps as { shotPaths: string[]; ok: boolean }[]
    assert.equal(failSteps[0]?.shotPaths.length, 0)
    assert.equal(failSteps[1]?.ok, false)
    assert.equal(failSteps[1]?.shotPaths.length, 1)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('1024px Web preview scale keeps screenshot→viewport coordinate mapping exact and uses JPEG q70', async () => {
  const scale = computeScale(1440, 900, CONFIG_DEFAULTS.targetLongEdge)
  assert.ok(Math.abs(scale - 1024 / 1440) < 1e-9)
  const frame = nextShotFrame({ width: 0, height: 0 }, {
    viewportOnly: true,
    shot: { width: 1024, height: 640 },
  })
  assert.deepEqual(frame, { width: 1024, height: 640 })
  assert.deepEqual(mapShotPoint(512, 320, frame, { width: 1440, height: 900 }), { x: 720, y: 450 })
  assert.deepEqual(mapShotPoint(1024, 640, frame, { width: 1440, height: 900 }), { x: 1440, y: 900 })

  let sent: Record<string, unknown> | undefined
  const fakePage = {
    evaluate: async () => ({ width: 1440, height: 900 }),
    viewportSize: () => ({ width: 1440, height: 900 }),
    context: () => ({
      newCDPSession: async () => ({
        send: async (_method: string, params: Record<string, unknown>) => {
          sent = params
          return { data: PNG.toString('base64') }
        },
        detach: async () => undefined,
      }),
    }),
  } as unknown as PwPage
  const result = await capture(fakePage, { fullPage: false, targetLongEdge: CONFIG_DEFAULTS.targetLongEdge })
  assert.equal(sent?.format, 'jpeg')
  assert.equal(sent?.quality, 70)
  const clip = sent?.clip as { scale: number }
  assert.ok(Math.abs(clip.scale - 1024 / 1440) < 1e-9, 'CDP captures at the 1024px long edge')
  assert.equal(result.scale, scale)
})
