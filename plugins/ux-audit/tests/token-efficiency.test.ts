/**
 * Token-efficiency contract (P0+P1): slim defaults, screenshot dedup/inline caps, mobile preview
 * conversion with safe fallback, probe pagination/truncation and the 1024px Web capture frame.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONFIG_DEFAULTS, normalizeSettings, type UxAuditConfig } from '../src/core/config.ts'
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
import { AndroidDriver } from '../src/drivers/android.ts'
import { IosDriver } from '../src/drivers/ios.ts'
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

/** Minimal PNG header carrying IHDR dimensions for readEncodedSize (no pixel decoding in tests). */
function pngHeader(width: number, height: number): Buffer {
  const data = Buffer.alloc(33)
  data.writeUInt32BE(0x89504e47, 0)
  data.write('IHDR', 12, 'ascii')
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  return data
}

/** Minimal JPEG header with a SOF0 marker so readEncodedSize reports the requested dimensions. */
function jpegHeader(width: number, height: number): Buffer {
  const data = Buffer.alloc(12)
  data[0] = 0xff
  data[1] = 0xd8
  data[2] = 0xff
  data[3] = 0xc0
  data.writeUInt16BE(0x0011, 4)
  data[6] = 8
  data.writeUInt16BE(height, 7)
  data.writeUInt16BE(width, 9)
  return data
}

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
  frames: { width: number; height: number }[]
  probe: ProbeReport
  shots: { data: Buffer; mediaType: 'image/png' | 'image/jpeg'; width: number; height: number }[]
  checkExpectation: () => Promise<string | undefined>
}

function recorder(): Recorder {
  return {
    reads: [],
    acts: [],
    screenshots: 0,
    frames: [],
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
    syncShotFrame(width, height) {
      rec.frames.push({ width, height })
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
        writeFileSync(outPath, jpegHeader(576, 1024))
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
    assert.deepEqual(rec.frames.at(-1), { width: 576, height: 1024 }, 'syncShotFrame follows the displayed 576x1024 preview')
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
    assert.deepEqual(rec.frames.at(-1), { width: 1440, height: 2560 }, 'fallback keeps the original frame dimensions')
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('buildMobilePreview cleans its temp directory when conversion output is invalid', async () => {
  const original = processes.run
  const before = readdirSync(tmpdir()).filter((name) => name.startsWith('ux-audit-preview-')).length
  try {
    processes.run = async (command, args) => {
      if (command === 'sips' && args[0] === '--version') return { stdout: Buffer.from('sips'), stderr: '' }
      if (command === 'sips') {
        const outPath = args[args.indexOf('--out') + 1]
        assert.ok(outPath !== undefined)
        writeFileSync(outPath, Buffer.from('not a jpeg'))
        return { stdout: Buffer.from(''), stderr: '' }
      }
      throw new Error(`unexpected converter command ${command}`)
    }
    const preview = await buildMobilePreview({ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 })
    assert.equal(preview, undefined, 'invalid converter output falls back safely')
    const after = readdirSync(tmpdir()).filter((name) => name.startsWith('ux-audit-preview-')).length
    assert.equal(after, before, 'the temporary preview directory was cleaned up')
  } finally {
    processes.run = original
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

test('mobile preview hash is registered only after a successful inline, so a failed preview can be retried', async () => {
  const dataDir = tmp('ux-audit-token-hash-retry-')
  const original = processes.run
  try {
    const rec = recorder()
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 }]
    const tools = makeTools(dataDir, rec, 'android')
    const opened = await tools.callTool('ux_open', { targetType: 'android', appPackage: 'com.example' })
    const runId = parse(opened).runId as string
    const controller = new AbortController()
    let failNextConversion = true
    processes.run = async (command, args) => {
      if (command === 'sips' && args[0] === '--version') return { stdout: Buffer.from('sips'), stderr: '' }
      if (command === 'sips') {
        if (failNextConversion) {
          failNextConversion = false
          controller.abort()
          throw new Error('conversion cancelled')
        }
        const outPath = args[args.indexOf('--out') + 1]
        assert.ok(outPath !== undefined)
        writeFileSync(outPath, jpegHeader(576, 1024))
        return { stdout: Buffer.from(''), stderr: '' }
      }
      throw new Error(`unexpected converter command ${command}`)
    }

    const failed = await tools.callTool('ux_screenshot', { runId, inlineImages: true }, { signal: controller.signal })
    assert.equal(failed.isError, true, 'the aborted preview fails the call')
    assert.equal(parse(failed).code, 'ABORTED')

    const retried = await tools.callTool('ux_screenshot', { runId, inlineImages: true })
    assert.equal(retried.isError, undefined)
    assert.equal(retried.content.length, 2, 'a failed preview did not poison the run hash set')
    const retriedShot = (parse(retried).shots as { deduped?: boolean }[])[0]
    assert.equal(retriedShot?.deduped, undefined)

    const duplicate = await tools.callTool('ux_screenshot', { runId, inlineImages: true })
    assert.equal(duplicate.content.length, 1, 'the successfully inlined image now dedups')
    assert.equal((parse(duplicate).shots as { deduped?: boolean }[])[0]?.deduped, true)
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('cancelled flow skips screenshots and still returns partial results', async () => {
  const dataDir = tmp('ux-audit-token-flow-cancel-')
  try {
    const rec = recorder()
    const base = makeDriver(rec)
    const controller = new AbortController()
    let shotsAfterCancel = 0
    const driver: AuditDriver = {
      ...base,
      async act(request) {
        rec.acts.push(request)
        controller.abort()
        return { target: 'cancelled', changed: true }
      },
      async screenshot() {
        shotsAfterCancel += 1
        throw new Error('screenshot must not run after cancellation')
      },
    }
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({
      getConfig: () => config,
      logger: { info() {}, warn() {} },
      makeDriver: () => driver,
    })
    const opened = await tools.callTool('ux_open', {
      targetType: 'web',
      url: 'http://127.0.0.1/x',
      screenshot: 'none',
    })
    const runId = parse(opened).runId as string
    const result = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'last',
      steps: [
        { name: '触发取消', action: 'click', target: '0' },
        { name: '后续步骤', action: 'wait', ms: 1 },
      ],
    }, { signal: controller.signal })
    assert.equal(result.isError, undefined, 'partial flow result is returned, not an ABORTED error')
    const value = parse(result)
    assert.equal(value.status, 'partial')
    assert.equal(value.aborted, true)
    assert.equal(value.nextStepIndex, 1)
    assert.equal((value.steps as unknown[]).length, 1)
    assert.deepEqual(value.shots, [])
    assert.equal(shotsAfterCancel, 0, 'neither the loop nor the last-mode fallback captured after cancel')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('Android 1440x2560 inline preview center maps back to device (720,1280)', async () => {
  const original = processes.run
  const calls: string[][] = []
  processes.run = async (command, args) => {
    calls.push([command, ...args])
    if (args.includes('screencap')) return { stdout: pngHeader(1440, 2560), stderr: '' }
    return { stdout: Buffer.from(''), stderr: '' }
  }
  try {
    const driver = new AndroidDriver({
      config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
      logger: { info() {}, warn() {} },
    })
    const internals = driver as unknown as {
      screen: { rotation: number; effWidth: number; effHeight: number; density: number }
      serial: string
    }
    internals.screen = { rotation: 0, effWidth: 1440, effHeight: 2560, density: 420 }
    internals.serial = 'emulator-5554'
    const shot = await driver.screenshot({ targetLongEdge: 1024 }, CALL)
    assert.equal(shot.shots[0]?.width, 1440)
    assert.equal(shot.shots[0]?.height, 2560)
    // The tool layer syncs to the 576x1024 preview after building the inline image.
    driver.syncShotFrame(576, 1024)
    await driver.act({ action: 'click', x: 288, y: 512 }, [], CALL)
    const tap = calls.find((call) => call.includes('tap'))
    assert.ok(tap !== undefined)
    assert.deepEqual(tap.slice(-3), ['tap', '720', '1280'])
    // A later raw screenshot still reports the full device dimensions, not the preview frame.
    const next = await driver.screenshot({ targetLongEdge: 1024 }, CALL)
    assert.equal(next.shots[0]?.width, 1440)
    assert.equal(next.shots[0]?.height, 2560)
  } finally {
    processes.run = original
  }
})

test('iOS 1440x2560 inline preview center maps back to simulator capture (720,1280)', async () => {
  const original = processes.run
  const calls: string[][] = []
  processes.run = async (command, args) => {
    calls.push([command, ...args])
    if (command === 'xcrun' && args.includes('screenshot')) return { stdout: pngHeader(1440, 2560), stderr: '' }
    if (command === 'idb' && args.includes('describe-all')) {
      return {
        stdout: Buffer.from(JSON.stringify([{ type: 'Button', label: '提交', frame: { x: 250, y: 400, width: 200, height: 200 } }])),
        stderr: '',
      }
    }
    return { stdout: Buffer.from(''), stderr: '' }
  }
  try {
    const driver = new IosDriver({
      config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
      logger: { info() {}, warn() {} },
    })
    const internals = driver as unknown as { hasIdb: boolean; udid: string }
    internals.hasIdb = true
    internals.udid = 'UDID'
    const shot = await driver.screenshot({ targetLongEdge: 1024 }, CALL)
    assert.equal(shot.shots[0]?.width, 1440)
    assert.equal(shot.shots[0]?.height, 2560)
    driver.syncShotFrame(576, 1024)
    await driver.act({ action: 'click', x: 288, y: 512 }, [], CALL)
    const tap = calls.find((call) => call[0] === 'idb' && call.includes('tap'))
    assert.ok(tap !== undefined)
    assert.deepEqual(tap.slice(-2), ['720', '1280'])
    // Driver element rects stay in the raw source space; tool output projects them once.
    const tree = await driver.readElements(CALL)
    assert.deepEqual(tree.elements[0]?.rect, { x: 250, y: 400, width: 200, height: 200 })
    const projected = driver.projectElements?.(tree.elements) ?? tree.elements
    assert.deepEqual(projected[0]?.rect, { x: 100, y: 160, width: 80, height: 80 })
    await driver.act({ action: 'click', target: '0' }, tree.elements, CALL)
    const elementTap = calls.filter((call) => call[0] === 'idb' && call.includes('tap')).at(-1)
    assert.ok(elementTap !== undefined)
    assert.deepEqual(elementTap.slice(-2), ['350', '500'])
  } finally {
    processes.run = original
  }
})

test('DPR, clip and fullPage captures keep the synced viewport frame exact', async () => {
  function capturePage(
    doc: { width: number; height: number },
    viewport: { width: number; height: number },
    dpr = 1,
  ): { page: PwPage; sent: Record<string, unknown>[] } {
    const sent: Record<string, unknown>[] = []
    const page = {
      evaluate: async () => ({ ...doc, devicePixelRatio: dpr }),
      viewportSize: () => viewport,
      context: () => ({
        newCDPSession: async () => ({
          send: async (_method: string, params: Record<string, unknown>) => {
            sent.push(params)
            const clip = params.clip as { width: number; height: number; scale: number }
            const width = Math.max(1, Math.round(clip.width * clip.scale * dpr))
            const height = Math.max(1, Math.round(clip.height * clip.scale * dpr))
            return { data: pngHeader(width, height).toString('base64') }
          },
          detach: async () => undefined,
        }),
      }),
    } as unknown as PwPage
    return { page, sent }
  }

  // A real DPR=2 capture encodes 720x450 CSS pixels as 1440x900 pixels; the frame follows the
  // encoded image and maps the preview centre back to CSS viewport coordinates.
  const dpr = capturePage({ width: 720, height: 450 }, { width: 720, height: 450 }, 2)
  const dprResult = await capture(dpr.page, { fullPage: false, targetLongEdge: 1024 })
  assert.equal(dprResult.scale, 1)
  assert.equal(dprResult.shots[0]?.width, 1440)
  assert.equal(dprResult.shots[0]?.height, 900)
  const dprFrame = nextShotFrame({ width: 0, height: 0 }, {
    viewportOnly: true,
    shot: { width: dprResult.shots[0]?.width ?? 0, height: dprResult.shots[0]?.height ?? 0 },
  })
  assert.deepEqual(dprFrame, { width: 1440, height: 900 })
  assert.deepEqual(mapShotPoint(720, 450, dprFrame, { width: 720, height: 450 }), { x: 360, y: 225 })

  // A clip capture has its own geometry and must leave the synced viewport frame untouched.
  const clip = capturePage({ width: 1440, height: 900 }, { width: 1440, height: 900 })
  const clipResult = await capture(clip.page, {
    clip: { x: 100, y: 50, width: 720, height: 450 },
    targetLongEdge: 1024,
  })
  assert.equal(clipResult.scale, 1)
  assert.equal((clip.sent[0]?.clip as { x: number }).x, 100)
  const viewportFrame = nextShotFrame({ width: 0, height: 0 }, {
    viewportOnly: true,
    shot: { width: 1024, height: 640 },
  })
  const afterClip = nextShotFrame(viewportFrame, {
    viewportOnly: false,
    shot: { width: clipResult.shots[0]?.width ?? 0, height: clipResult.shots[0]?.height ?? 0 },
  })
  assert.deepEqual(afterClip, { width: 1024, height: 640 })
  assert.deepEqual(mapShotPoint(512, 320, afterClip, { width: 1440, height: 900 }), { x: 720, y: 450 })

  // A split full-page capture likewise leaves the viewport frame untouched.
  const full = capturePage({ width: 6000, height: 5000 }, { width: 1440, height: 900 })
  const fullResult = await capture(full.page, { fullPage: true, targetLongEdge: 1024 })
  assert.equal(fullResult.split, true)
  assert.ok(fullResult.shots.length > 1)
  const afterFull = nextShotFrame(viewportFrame, {
    viewportOnly: false,
    shot: { width: fullResult.shots[0]?.width ?? 0, height: fullResult.shots[0]?.height ?? 0 },
  })
  assert.deepEqual(afterFull, { width: 1024, height: 640 })
  assert.deepEqual(mapShotPoint(512, 320, afterFull, { width: 1440, height: 900 }), { x: 720, y: 450 })
})


test('Android preview -> deduped reshot keeps the displayed frame so the preview centre still maps to (720,1280)', async () => {
  const dataDir = tmp('ux-audit-token-dedupe-frame-')
  const original = processes.run
  try {
    processes.run = async (command, args) => {
      if (command === 'sips' && args[0] === '--version') return { stdout: Buffer.from('sips'), stderr: '' }
      if (command === 'sips') {
        const outPath = args[args.indexOf('--out') + 1]
        assert.ok(outPath !== undefined)
        writeFileSync(outPath, jpegHeader(576, 1024))
        return { stdout: Buffer.from(''), stderr: '' }
      }
      throw new Error(`unexpected converter command ${command}`)
    }
    const rec = recorder()
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 }]
    const base = makeDriver(rec, 'android')
    const taps: { x: number; y: number }[] = []
    let frame = { width: 0, height: 0 }
    const driver: AuditDriver = {
      ...base,
      syncShotFrame(width, height) {
        frame = { width, height }
        rec.frames.push(frame)
      },
      async act(request) {
        rec.acts.push(request)
        if (request.x !== undefined && request.y !== undefined) {
          taps.push({
            x: Math.round((request.x * 1440) / frame.width),
            y: Math.round((request.y * 2560) / frame.height),
          })
        }
        return { target: request.target ?? request.action, changed: true }
      },
    }
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
    const opened = await tools.callTool('ux_open', { targetType: 'android', appPackage: 'com.example', inlineImages: true })
    const runId = parse(opened).runId as string
    assert.equal(opened.content.length, 2)
    assert.deepEqual(rec.frames.at(-1), { width: 576, height: 1024 })
    const again = await tools.callTool('ux_screenshot', { runId, inlineImages: true })
    assert.equal(again.content.length, 1, 'the identical screenshot is deduped')
    assert.equal((parse(again).shots as { deduped?: boolean }[])[0]?.deduped, true)
    assert.deepEqual(rec.frames.at(-1), { width: 576, height: 1024 }, 'dedupe did not reset the displayed frame')
    await tools.callTool('ux_act', { runId, action: 'click', x: 288, y: 512, screenshot: 'none' })
    assert.deepEqual(taps.at(-1), { x: 720, y: 1280 })
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('iOS repeated screenshots and tree reads keep raw rects without double scaling', async () => {
  const original = processes.run
  const taps: string[][] = []
  processes.run = async (command, args) => {
    if (command === 'xcrun' && args.includes('screenshot')) return { stdout: pngHeader(1440, 2560), stderr: '' }
    if (command === 'idb' && args.includes('describe-all')) {
      return {
        stdout: Buffer.from(JSON.stringify([{ type: 'Button', label: '提交', frame: { x: 250, y: 400, width: 200, height: 200 } }])),
        stderr: '',
      }
    }
    if (command === 'idb' && args.includes('tap')) taps.push(args)
    return { stdout: Buffer.from(''), stderr: '' }
  }
  try {
    const driver = new IosDriver({
      config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
      logger: { info() {}, warn() {} },
    })
    const internals = driver as unknown as { hasIdb: boolean; udid: string }
    internals.hasIdb = true
    internals.udid = 'UDID'
    await driver.screenshot({ targetLongEdge: 1024 }, CALL)
    driver.syncShotFrame(576, 1024)
    const first = await driver.readElements(CALL)
    assert.deepEqual(first.elements[0]?.rect, { x: 250, y: 400, width: 200, height: 200 })
    assert.deepEqual(driver.projectElements?.(first.elements)[0]?.rect, { x: 100, y: 160, width: 80, height: 80 })
    // A second raw screenshot must not reset the displayed frame or re-scale the raw rects.
    await driver.screenshot({ targetLongEdge: 1024 }, CALL)
    const second = await driver.readElements(CALL)
    assert.deepEqual(second.elements[0]?.rect, { x: 250, y: 400, width: 200, height: 200 })
    assert.deepEqual(driver.projectElements?.(second.elements)[0]?.rect, { x: 100, y: 160, width: 80, height: 80 })
    await driver.act({ action: 'click', target: '0' }, second.elements, CALL)
    assert.deepEqual(taps.at(-1)?.slice(-2), ['350', '500'])
  } finally {
    processes.run = original
  }
})

test('cancelled flow mid-screenshot still returns partial results', async () => {
  const dataDir = tmp('ux-audit-token-flow-shot-cancel-')
  try {
    const rec = recorder()
    const base = makeDriver(rec)
    const controller = new AbortController()
    let shots = 0
    const driver: AuditDriver = {
      ...base,
      async screenshot() {
        shots += 1
        controller.abort()
        const error = new Error('aborted mid-screenshot')
        error.name = 'AbortError'
        throw error
      },
    }
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    const runId = parse(opened).runId as string
    const result = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'all',
      steps: [
        { name: '第一步', action: 'wait', ms: 1 },
        { name: '第二步', action: 'wait', ms: 1 },
      ],
    }, { signal: controller.signal })
    assert.equal(result.isError, undefined)
    const value = parse(result)
    assert.equal(value.status, 'partial')
    assert.equal(value.aborted, true)
    assert.equal(value.nextStepIndex, 1)
    assert.equal((value.steps as unknown[]).length, 1)
    assert.deepEqual(value.shots, [])
    assert.equal(shots, 1, 'remaining steps were not captured')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('cancelled mobile inline conversion still returns partial flow results without images', async () => {
  const dataDir = tmp('ux-audit-token-flow-inline-cancel-')
  const original = processes.run
  try {
    const rec = recorder()
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 }]
    const controller = new AbortController()
    processes.run = async (command, args) => {
      if (command === 'sips' && args[0] === '--version') return { stdout: Buffer.from('sips'), stderr: '' }
      if (command === 'sips') {
        controller.abort()
        const error = new Error('aborted mid-conversion')
        error.name = 'AbortError'
        throw error
      }
      throw new Error(`unexpected command ${command}`)
    }
    const tools = makeTools(dataDir, rec, 'android')
    const opened = await tools.callTool('ux_open', { targetType: 'android', appPackage: 'com.example', screenshot: 'none' })
    const runId = parse(opened).runId as string
    const result = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'last',
      inlineImages: true,
      steps: [{ name: '完成一步', action: 'wait', ms: 1 }],
    }, { signal: controller.signal })
    assert.equal(result.isError, undefined, 'cancellation mid-inline returns a partial result')
    const value = parse(result)
    assert.equal(value.status, 'partial')
    assert.equal(value.aborted, true)
    assert.equal(result.content.length, 1, 'no image block after cancelled conversion')
    assert.equal((value.shots as unknown[]).length, 1, 'saved shot metadata is still reported')
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('cancelled preview commit neither registers hash nor overwrites the shot frame', async () => {
  const dataDir = tmp('ux-audit-token-commit-race-')
  const original = processes.run
  try {
    const rec = recorder()
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1440, height: 2560 }]
    const controller = new AbortController()
    let armed = false
    let queued = false
    let converted!: () => void
    const convertedPromise = new Promise<void>((resolve) => { converted = resolve })
    let releaseBlock!: () => void
    const blocked = new Promise<void>((resolve) => { releaseBlock = resolve })
    let blockerAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { blockerAcquired = resolve })
    let tools: ReturnType<typeof createUxAuditTools>
    let runId = ''
    const base = makeDriver(rec, 'android')
    const driver: AuditDriver = {
      ...base,
      async screenshot(options, call) {
        if (armed && !queued) {
          queued = true
          void tools.session.exclusive(runId, async () => {
            blockerAcquired()
            await blocked
          })
        }
        return base.screenshot(options, call)
      },
    }
    processes.run = async (command, args) => {
      if (command === 'sips' && args[0] === '--version') return { stdout: Buffer.from('sips'), stderr: '' }
      if (command === 'sips') {
        const outPath = args[args.indexOf('--out') + 1]
        assert.ok(outPath !== undefined)
        writeFileSync(outPath, jpegHeader(576, 1024))
        converted()
        return { stdout: Buffer.from(''), stderr: '' }
      }
      throw new Error(`unexpected command ${command}`)
    }
    const config = normalizeSettings({ dataDir })
    tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
    const opened = await tools.callTool('ux_open', { targetType: 'android', appPackage: 'com.example' })
    runId = parse(opened).runId as string
    const framesBefore = rec.frames.length
    armed = true
    const pending = tools.callTool('ux_screenshot', { runId, inlineImages: true }, { signal: controller.signal })
    await acquired
    await convertedPromise
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    releaseBlock()
    const abortedResult = await pending
    assert.equal(abortedResult.isError, true)
    assert.equal(parse(abortedResult).code, 'ABORTED')
    await tools.session.exclusive(runId, async () => undefined)
    assert.equal(rec.frames.length, framesBefore, 'cancelled commit did not touch the shot frame')
    const retried = await tools.callTool('ux_screenshot', { runId, inlineImages: true })
    assert.equal(retried.isError, undefined)
    assert.equal(retried.content.length, 2, 'the aborted preview was not registered as deduped')
    assert.equal((parse(retried).shots as { deduped?: boolean }[])[0]?.deduped, undefined)
    assert.deepEqual(rec.frames.at(-1), { width: 576, height: 1024 })
    await tools.dispose()
  } finally {
    processes.run = original
    rmSync(dataDir, { recursive: true, force: true })
  }
})


test('cancelling the last flow step capture returns partial with nextStepIndex null', async () => {
  for (const screenshotMode of ['last', 'all'] as const) {
    const dataDir = tmp(`ux-audit-token-last-step-${screenshotMode}-`)
    try {
      const rec = recorder()
      const base = makeDriver(rec)
      const controller = new AbortController()
      const driver: AuditDriver = {
        ...base,
        async screenshot() {
          controller.abort()
          const error = new Error('aborted during final capture')
          error.name = 'AbortError'
          throw error
        },
      }
      const config = normalizeSettings({ dataDir })
      const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
      const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
      const runId = parse(opened).runId as string
      const result = await tools.callTool('ux_run_flow', {
        runId,
        screenshotMode,
        steps: [{ name: '末步点击', action: 'click', target: '0' }],
      }, { signal: controller.signal })
      assert.equal(result.isError, undefined)
      const value = parse(result)
      assert.equal(value.status, 'partial')
      assert.equal(value.aborted, true)
      assert.equal(value.nextStepIndex, null, `${screenshotMode}: no unexecuted step remains`)
      assert.equal((value.steps as unknown[]).length, 1)
      assert.equal(rec.acts.length, 1, 'the completed click ran once')
      await tools.dispose()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  }
})

test('a non-cancellation IO error is not swallowed when the signal is already aborted', async () => {
  const dataDir = tmp('ux-audit-token-io-error-')
  try {
    const rec = recorder()
    const base = makeDriver(rec)
    const controller = new AbortController()
    const driver: AuditDriver = {
      ...base,
      async screenshot() {
        controller.abort()
        const error = Object.assign(new Error('EACCES: permission denied, open shot.png'), { code: 'EACCES' })
        throw error
      },
    }
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    const runId = parse(opened).runId as string
    const result = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'all',
      steps: [{ name: '等待', action: 'wait', ms: 1 }],
    }, { signal: controller.signal })
    assert.equal(result.isError, true, 'the real EACCES failure must surface')
    const text = (result.content[0] as { text?: string }).text ?? ''
    assert.match(text, /EACCES/)
    assert.equal(text.includes('"status":"partial"'), false)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('Web flow inline viewport syncs the frame, maps the preview centre and dedupes a reshot', async () => {
  const dataDir = tmp('ux-audit-token-web-flow-frame-')
  try {
    const rec = recorder()
    rec.shots = [{ data: PNG, mediaType: 'image/png', width: 1024, height: 640 }]
    const base = makeDriver(rec, 'web')
    let frame = { width: 0, height: 0 }
    const mapped: { x: number; y: number }[] = []
    const driver: AuditDriver = {
      ...base,
      syncShotFrame(width, height) {
        frame = { width, height }
        rec.frames.push(frame)
      },
      async act(request) {
        rec.acts.push(request)
        if (request.x !== undefined && request.y !== undefined) {
          mapped.push(mapShotPoint(request.x, request.y, frame, { width: 1440, height: 900 }))
        }
        return { target: request.target ?? request.action, changed: true }
      },
    }
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    const runId = parse(opened).runId as string
    const flow = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'last',
      inlineImages: true,
      steps: [{ name: '等待', action: 'wait', ms: 1 }],
    })
    assert.equal(flow.isError, undefined)
    assert.equal(flow.content.length, 2, 'the viewport image is inlined')
    assert.deepEqual(rec.frames.at(-1), { width: 1024, height: 640 })
    await tools.callTool('ux_act', { runId, action: 'click', x: 512, y: 320, screenshot: 'none' })
    assert.deepEqual(mapped.at(-1), { x: 720, y: 450 })
    const again = await tools.callTool('ux_screenshot', { runId, inlineImages: true })
    assert.equal(again.content.length, 1, 'the flow image hash was registered')
    assert.equal((parse(again).shots as { deduped?: boolean }[])[0]?.deduped, true)
    assert.deepEqual(rec.frames.at(-1), { width: 1024, height: 640 })
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('Web flow across viewports syncs the frame to the last inlined viewport image', async () => {
  const dataDir = tmp('ux-audit-token-web-flow-viewports-')
  try {
    const rec = recorder()
    const base = makeDriver(rec, 'web')
    let viewport = { width: 1440, height: 900 }
    let frame = { width: 0, height: 0 }
    const mapped: { x: number; y: number }[] = []
    const driver: AuditDriver = {
      ...base,
      async setViewport(size) {
        viewport = typeof size === 'string'
          ? (size === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 })
          : size
      },
      async screenshot() {
        rec.screenshots += 1
        const desktop = viewport.width === 1440
        return {
          shots: [{
            data: desktop ? PNG : Buffer.concat([PNG, Buffer.from([1])]),
            mediaType: 'image/png',
            width: desktop ? 1024 : 390,
            height: desktop ? 640 : 844,
          }],
          pageWidth: viewport.width,
          pageHeight: viewport.height,
          scale: 1,
          split: false,
        }
      },
      syncShotFrame(width, height) {
        frame = { width, height }
        rec.frames.push(frame)
      },
      async act(request) {
        rec.acts.push(request)
        if (request.x !== undefined && request.y !== undefined) {
          mapped.push(mapShotPoint(request.x, request.y, frame, viewport))
        }
        return { target: request.target ?? request.action, changed: true }
      },
    }
    const config = normalizeSettings({ dataDir })
    const tools = createUxAuditTools({ getConfig: () => config, logger: { info() {}, warn() {} }, makeDriver: () => driver })
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    const runId = parse(opened).runId as string
    const flow = await tools.callTool('ux_run_flow', {
      runId,
      screenshotMode: 'all',
      inlineImages: true,
      steps: [
        { name: '桌面', action: 'wait', ms: 1, screenshot: 'viewport' },
        { name: '切移动端', action: 'viewport', viewport: 'mobile', screenshot: 'viewport' },
      ],
    })
    assert.equal(flow.isError, undefined)
    assert.equal(flow.content.length, 3, 'both viewport images are inlined')
    assert.deepEqual(rec.frames.at(-1), { width: 390, height: 844 }, 'the final frame follows the last viewport image')
    await tools.callTool('ux_act', { runId, action: 'click', x: 195, y: 422, screenshot: 'none' })
    assert.deepEqual(mapped.at(-1), { x: 195, y: 422 })
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('concurrent identical screenshots inline only once and dedupe the other', async () => {
  const dataDir = tmp('ux-audit-token-concurrent-dedupe-')
  try {
    const rec = recorder()
    const tools = makeTools(dataDir, rec, 'web')
    const opened = await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/x', screenshot: 'none' })
    const runId = parse(opened).runId as string
    const [first, second] = await Promise.all([
      tools.callTool('ux_screenshot', { runId, inlineImages: true }),
      tools.callTool('ux_screenshot', { runId, inlineImages: true }),
    ])
    assert.equal(first.isError, undefined)
    assert.equal(second.isError, undefined)
    const results = [first, second]
    assert.equal(results.filter((result) => result.content.length === 2).length, 1, 'exactly one call inlines')
    assert.equal(
      results.filter((result) => (parse(result).shots as { deduped?: boolean }[])[0]?.deduped === true).length,
      1,
      'the other call is marked deduped',
    )
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
