/**
 * Regression tests for the v0.2.1 review fixes: treeError propagation, Android stale-tree
 * assertions/probes, focus identity + restore ordering, document-scroll overlap exemption,
 * truncation ancestor tightening, settleMs bounds, abort vs time budget, flow-step optionIndex,
 * single-band full-page metadata, partial harError and dump-timeout clamping.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { UxAuditConfig } from '../src/core/config.ts'
import { normalizeSettings } from '../src/core/config.ts'
import type { ActionRequest, AuditDriver, DriverShotOptions, TargetDescriptor } from '../src/core/driver.ts'
import type { ReplayMiss } from '../src/core/har.ts'
import { validateFlowSteps } from '../src/core/flow.ts'
import { interpolateFlow } from '../src/core/flow-file.ts'
import type { PwPage } from '../src/core/playwright-loader.ts'
import { processes } from '../src/core/process.ts'
import type { OverlapCandidate } from '../src/core/probes.ts'
import {
  classifyOverlapPair,
  elementInDocumentScroll,
  focusStateScript,
  markInitialFocusScript,
  restoreFocusScript,
  runDomProbes,
  runFocusProbe,
} from '../src/core/probes.ts'
import { AndroidDriver, resolveDumpTimeoutMs } from '../src/drivers/android.ts'
import { createUxAuditTools, type UxAuditTools } from '../src/mcp/tools.ts'

const CALL = { signal: new AbortController().signal }
const silentLogger = { info() {}, warn() {} }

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

function parse(result: { content: { type: string; text?: string }[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
}

type FakeDriverOptions = {
  readElements?: () => { elements: unknown[]; truncated: boolean; treeError?: string }
  screenshot?: (options: DriverShotOptions) => unknown
  act?: (request: ActionRequest) => void
  getLastHarSaveError?: () => string | undefined
  getReplayMisses?: () => readonly ReplayMiss[]
}

function fakeDriver(options: FakeDriverOptions = {}): AuditDriver {
  return {
    kind: 'web',
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click', 'fill', 'select', 'press'],
      stressModes: ['rapid-click'],
      networkCounting: false,
    },
    async open() {
      return DESCRIPTOR
    },
    async screenshot(shotOptions: DriverShotOptions) {
      if (options.screenshot !== undefined) return options.screenshot(shotOptions) as never
      return {
        shots: [{ data: PNG, mediaType: 'image/png' as const, width: 1, height: 1 }],
        pageWidth: 800,
        pageHeight: 600,
        scale: 1,
        split: false,
      }
    },
    async readElements() {
      if (options.readElements !== undefined) return options.readElements() as never
      return {
        elements: [{ index: 0, role: 'button', name: '提交', selector: '#submit', rect: { x: 1, y: 2, width: 3, height: 4 } }],
        truncated: false,
      }
    },
    async probe() {
      return { findings: [], inconclusive: [], truncated: 0 }
    },
    async act(request: ActionRequest) {
      options.act?.(request)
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
    async close() {},
    ...(options.getLastHarSaveError === undefined ? {} : { getLastHarSaveError: options.getLastHarSaveError }),
    ...(options.getReplayMisses === undefined ? {} : { getReplayMisses: options.getReplayMisses }),
  }
}

function makeTools(dataDir: string, driverOptions: FakeDriverOptions = {}): UxAuditTools {
  const config = normalizeSettings({ dataDir })
  return createUxAuditTools({
    getConfig: () => config,
    logger: silentLogger,
    makeDriver: () => fakeDriver(driverOptions),
  })
}

// ---------------------------------------------------------------------------------------------
// P1-1: treeError reaches the MCP response
// ---------------------------------------------------------------------------------------------

test('ux_open and ux_act expose treeError instead of only an empty element table', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const tools = makeTools(dataDir, {
      readElements: () => ({ elements: [], truncated: false, treeError: '元素树读取失败：could not get idle state' }),
    })
    const open = parse(await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' }) as never)
    assert.match(String(open.treeError), /could not get idle state/, 'open surfaces the tree failure reason')

    const act = parse(await tools.callTool('ux_act', { action: 'click', target: '0', includeElements: true }) as never)
    assert.match(String(act.treeError), /could not get idle state/, 'act surfaces the tree failure reason')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P1-2 + P2-3: Android stale tree never passes an assertion or yields definite probe findings
// ---------------------------------------------------------------------------------------------

const DUMP_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="确定" content-desc="" resource-id="com.example.app:id/ok" class="android.widget.Button" clickable="true" enabled="true" focusable="true" focused="false" bounds="[0,0][100,100]" />
</hierarchy>
UI hierchary dumped to: /dev/tty
`

function stubDump(stdout: string): { restore: () => void; calls: () => number } {
  const original = processes.run
  let calls = 0
  processes.run = async (_command, args) => {
    if (args.includes('uiautomator') && args.includes('dump')) {
      calls += 1
      return { stdout: Buffer.from(stdout), stderr: '' }
    }
    return { stdout: Buffer.from(''), stderr: '' }
  }
  return { restore: () => { processes.run = original }, calls: () => calls }
}

function androidDriver(): AndroidDriver {
  return new AndroidDriver({
    config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
    logger: silentLogger,
  })
}

test('android checkExpectation fails on a stale tree instead of passing on old nodes', async () => {
  const good = stubDump(DUMP_XML)
  const driver = androidDriver()
  let elements: { index: number }[] = []
  try {
    const snapshot = await driver.readElements(CALL)
    assert.equal(snapshot.elements.length, 1)
    elements = snapshot.elements
    // An action dirties the tree so the next read must re-dump.
    await driver.act({ action: 'click', target: '0' }, snapshot.elements, CALL)
  } finally {
    good.restore()
  }
  const bad = stubDump('ERROR: could not get idle state.')
  try {
    // The stale nodes still contain "确定"; asserting on them must fail rather than pass.
    const reason = await driver.checkExpectation({ text: '确定' }, CALL)
    assert.ok(reason !== undefined, 'a tree-dependent assertion must not silently pass')
    assert.ok(reason.includes('元素树读取失败'), 'the failure names the tree error')
    assert.ok(reason.includes('当前仅能读取前台活跃窗口'), 'the foreground-window limit is named')
    assert.equal(elements.length, 1)
  } finally {
    bad.restore()
  }
})

test('android probe skips tree-dependent checks on a stale tree and retries a failed dump', async () => {
  const good = stubDump(DUMP_XML)
  const driver = androidDriver()
  try {
    await driver.readElements(CALL)
  } finally {
    good.restore()
  }
  const bad = stubDump('ERROR: could not get idle state.')
  try {
    const report = await driver.probe(['touch-target', 'overflow'], CALL, { refresh: true })
    assert.equal(report.findings.length, 0, 'stale nodes must not produce definite findings')
    const reasons = report.inconclusive.map((item) => item.probe)
    assert.ok(reasons.includes('touch-target'), 'the skipped tree probe is reported inconclusive')
    assert.ok(reasons.includes('overflow'), 'every skipped tree probe is reported inconclusive')

    // The failed dump must not be cached as a clean snapshot: the next read retries it.
    const callsBefore = bad.calls()
    await driver.readElements(CALL)
    assert.equal(bad.calls(), callsBefore + 1, 'a failed dump is retried on the next read')
  } finally {
    bad.restore()
  }
})

// ---------------------------------------------------------------------------------------------
// P1-3 + P2-4: focus restore ordering and unique identity
// ---------------------------------------------------------------------------------------------

interface FakeNode {
  tagName: string
  attributes: Map<string, string>
  focused: boolean
  blurred: boolean
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  focus(): void
  blur(): void
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tagName: tag,
    attributes: new Map(),
    focused: false,
    blurred: false,
    getAttribute(name) {
      return node.attributes.get(name) ?? null
    },
    setAttribute(name, value) {
      node.attributes.set(name, value)
    },
    removeAttribute(name) {
      node.attributes.delete(name)
    },
    focus() {
      node.focused = true
    },
    blur() {
      node.blurred = true
    },
  }
  return node
}

function withFakeFocusGlobals<T>(doc: unknown, fn: () => T): T {
  const globals = globalThis as unknown as { document?: unknown; getComputedStyle?: unknown }
  const previous = { document: globals.document, getComputedStyle: globals.getComputedStyle }
  globals.document = doc
  globals.getComputedStyle = () => ({
    outlineStyle: 'auto',
    outlineWidth: '1px',
    outlineColor: 'rgb(0, 0, 0)',
    boxShadow: 'none',
    borderColor: 'rgb(0, 0, 0)',
    borderWidth: '0px',
    backgroundColor: 'rgb(255, 255, 255)',
  })
  try {
    return fn()
  } finally {
    globals.document = previous.document
    globals.getComputedStyle = previous.getComputedStyle
  }
}

test('focus identity is unique per element for same-tag controls without ids', () => {
  const first = fakeNode('BUTTON')
  const second = fakeNode('BUTTON')
  const body = fakeNode('BODY')
  const doc = {
    activeElement: first,
    body,
    querySelector: () => null,
  }
  withFakeFocusGlobals(doc, () => {
    const firstId = focusStateScript().identity
    doc.activeElement = second
    const secondId = focusStateScript().identity
    doc.activeElement = first
    const firstAgain = focusStateScript().identity
    doc.activeElement = body
    const bodyId = focusStateScript().identity

    assert.notEqual(firstId, '')
    assert.notEqual(secondId, '')
    assert.notEqual(firstId, secondId, 'two no-id buttons must not share an identity')
    assert.equal(firstId, firstAgain, 'an element keeps its identity across visits')
    assert.equal(bodyId, 'BODY', 'the body keeps its fixed identity')
  })
})

test('focus restores the marked element after the blurred baseline and strips probe attributes', () => {
  const original = fakeNode('INPUT')
  const walked = fakeNode('BUTTON')
  const body = fakeNode('BODY')
  const all = [original, walked, body]
  const doc = {
    activeElement: original,
    body,
    querySelectorAll: (selector: string) => {
      if (selector === '[data-ux-focus-restore]') return all.filter((node) => node.getAttribute('data-ux-focus-restore') !== null)
      if (selector === '[data-ux-focus-id]') return all.filter((node) => node.getAttribute('data-ux-focus-id') !== null)
      return []
    },
  }
  withFakeFocusGlobals(doc, () => {
    markInitialFocusScript()
    assert.equal(original.getAttribute('data-ux-focus-restore'), '1')
    // Simulate the walk: focus ids assigned, focus moved.
    original.setAttribute('data-ux-focus-id', 'f1')
    walked.setAttribute('data-ux-focus-id', 'f2')
    doc.activeElement = walked

    restoreFocusScript()
    assert.equal(original.focused, true, 'the original element gets focus back')
    assert.equal(original.getAttribute('data-ux-focus-restore'), null, 'the restore marker is removed')
    assert.equal(original.getAttribute('data-ux-focus-id'), null, 'focus ids leave no residue')
    assert.equal(walked.getAttribute('data-ux-focus-id'), null, 'walked focus ids leave no residue')
  })
})

test('focus probe reads the blurred baseline before restoring the original focus', async () => {
  const order: string[] = []
  const page = {
    async evaluate(fn: { name: string }) {
      order.push(fn.name)
      switch (fn.name) {
        case 'modalProbeScript':
          return { present: false, selector: '', focusInside: false, activeElement: '' }
        case 'focusStateScript':
          return { identity: 'BODY', selector: '', insideModal: false, style: '' }
        case 'focusableCountScript':
          return 0
        case 'blurredStylesScript':
          return []
        default:
          return undefined
      }
    },
    keyboard: { async press() {} },
  } as unknown as PwPage
  const report = await runFocusProbe(page)
  const blurredAt = order.indexOf('blurredStylesScript')
  const restoreAt = order.indexOf('restoreFocusScript')
  assert.equal(order[0], 'markInitialFocusScript', 'the original focus is marked before the walk')
  assert.ok(blurredAt >= 0 && restoreAt >= 0)
  assert.ok(blurredAt < restoreAt, 'the baseline blur runs before restore so it cannot undo it')
  assert.ok(report.inconclusive.some((item) => item.reason.includes('真实 Tab')), 'the Tab side-effect note is kept')
})

// ---------------------------------------------------------------------------------------------
// P1-4: overlap document-scroll fixed/sticky exemption
// ---------------------------------------------------------------------------------------------

function overlapCandidate(overrides: Partial<OverlapCandidate> = {}): OverlapCandidate {
  return {
    a: '#a',
    b: '#b',
    ratio: 0.9,
    aPointerEventsNone: false,
    bPointerEventsNone: false,
    aHidden: false,
    bHidden: false,
    aBackgroundLocked: false,
    bBackgroundLocked: false,
    aPosition: 'static',
    bPosition: 'static',
    aInScrollable: false,
    bInScrollable: false,
    smaller: 'a',
    topAtSmallerCenter: 'b',
    ...overrides,
  }
}

test('overlap: document-level scroll exempts a fixed/sticky occluder', () => {
  assert.equal(elementInDocumentScroll(true, false), true)
  assert.equal(elementInDocumentScroll(true, true), false, 'a fixed subtree does not scroll with the document')
  assert.equal(elementInDocumentScroll(false, false), false)

  const fixed = overlapCandidate({ smaller: 'a', topAtSmallerCenter: 'b', bPosition: 'fixed', aInScrollable: true })
  assert.equal(classifyOverlapPair(fixed).report, false)
  const sticky = overlapCandidate({ smaller: 'a', topAtSmallerCenter: 'b', bPosition: 'sticky', aInScrollable: true })
  assert.equal(classifyOverlapPair(sticky).report, false)
  const notScrolling = overlapCandidate({ smaller: 'a', topAtSmallerCenter: 'b', bPosition: 'fixed', aInScrollable: false })
  assert.equal(classifyOverlapPair(notScrolling).report, true, 'a fixed occluder over non-scrolling content is still a steal')
})

// A tiny hand-built DOM so the real in-page script runs without a browser.
interface DomNode {
  tagName: string
  parentElement: DomNode | null
  childNodes: { nodeType: number; textContent: string }[]
  textContent: string
  scrollWidth: number
  clientWidth: number
  scrollHeight: number
  clientHeight: number
  attributes: Record<string, string>
  rect: { x: number; y: number; width: number; height: number }
  style: Record<string, string>
  getAttribute(name: string): string | null
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; top: number; left: number; right: number; bottom: number }
  contains(other: DomNode): boolean
  closest(): DomNode | null
}

function domNode(tag: string, init: Partial<DomNode> & { attributes?: Record<string, string>; style?: Record<string, string> } = {}): DomNode {
  const node: DomNode = {
    tagName: tag,
    parentElement: null,
    childNodes: [],
    textContent: '',
    scrollWidth: 100,
    clientWidth: 100,
    scrollHeight: 100,
    clientHeight: 100,
    attributes: {},
    rect: { x: 0, y: 0, width: 100, height: 20 },
    style: {},
    ...init,
    getAttribute(name) {
      return node.attributes[name] ?? null
    },
    getBoundingClientRect() {
      const { x, y, width, height } = node.rect
      return { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }
    },
    contains(other) {
      let current: DomNode | null = other
      while (current !== null) {
        if (current === node) return true
        current = current.parentElement
      }
      return false
    },
    closest() {
      return null
    },
  }
  return node
}

function makeDomPage(spec: {
  nodes: DomNode[]
  root: DomNode
  body: DomNode
  interactive?: DomNode[]
  elementFromPoint?: () => DomNode | null
}): PwPage {
  const { nodes, root, body, interactive = [], elementFromPoint = () => null } = spec
  const styleOf = (node: DomNode) => ({
    backgroundImage: 'none',
    backdropFilter: 'none',
    filter: 'none',
    mixBlendMode: 'normal',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    opacity: '1',
    visibility: 'visible',
    display: 'block',
    overflowX: 'visible',
    overflowY: 'visible',
    textOverflow: 'clip',
    fontSize: '16px',
    color: 'rgb(0, 0, 0)',
    clip: 'auto',
    clipPath: 'none',
    position: 'static',
    pointerEvents: 'auto',
    ...node.style,
  })
  const fakeDocument = {
    documentElement: root,
    body,
    querySelectorAll: (selector: string) => {
      if (selector === '*') return nodes
      if (selector.includes('dialog')) return []
      if (selector.includes('a[href]')) return interactive
      return []
    },
    querySelector: () => null,
    elementFromPoint: () => elementFromPoint(),
  }
  const page = {
    async evaluate(script: (arg: unknown) => unknown, arg: unknown) {
      const globals = globalThis as unknown as {
        document?: unknown
        getComputedStyle?: unknown
        window?: unknown
      }
      const previous = { document: globals.document, getComputedStyle: globals.getComputedStyle, window: globals.window }
      globals.document = fakeDocument
      globals.window = { innerWidth: 1280, innerHeight: 800 }
      globals.getComputedStyle = (node: DomNode) => styleOf(node)
      try {
        return await script(arg)
      } finally {
        globals.document = previous.document
        globals.getComputedStyle = previous.getComputedStyle
        globals.window = previous.window
      }
    },
  } as unknown as PwPage
  return page
}

function overlapPage(docScrollable: boolean): PwPage {
  const root = domNode('HTML', { scrollWidth: 1280, clientWidth: 1280, scrollHeight: docScrollable ? 2000 : 800, clientHeight: 800 })
  const body = domNode('BODY', { scrollHeight: docScrollable ? 2000 : 800, clientHeight: 800 })
  const header = domNode('HEADER', {
    parentElement: body,
    attributes: { id: 'hdr' },
    style: { position: 'fixed' },
    rect: { x: 0, y: 0, width: 1280, height: 200 },
  })
  const button = domNode('BUTTON', {
    parentElement: body,
    attributes: { id: 'btn' },
    style: { position: 'static' },
    rect: { x: 100, y: 100, width: 100, height: 40 },
  })
  return makeDomPage({
    nodes: [root, body, button, header],
    root,
    body,
    interactive: [button, header],
    elementFromPoint: () => header,
  })
}

test('overlap: the in-page script treats a scrollable document as scrolling content', async () => {
  const scrolling = await runDomProbes(overlapPage(true), ['overlap'])
  assert.equal(scrolling.findings.length, 0, 'a fixed header over a scrollable document is exempt')

  const fixedDoc = await runDomProbes(overlapPage(false), ['overlap'])
  assert.equal(fixedDoc.findings.length, 1, 'the same overlap on a non-scrolling page is still reported')
})

// ---------------------------------------------------------------------------------------------
// P2-5: truncation ancestor title/aria-label tightening
// ---------------------------------------------------------------------------------------------

function truncationPage(ancestorAttrs: Record<string, string>, spanAttrs: Record<string, string> = {}): PwPage {
  const root = domNode('HTML', { scrollWidth: 1280, clientWidth: 1280 })
  const ancestor = domNode('DIV', { parentElement: root, attributes: ancestorAttrs })
  const span = domNode('SPAN', {
    parentElement: ancestor,
    textContent: '一段很长很长很长很长的文本',
    attributes: spanAttrs,
    style: { textOverflow: 'ellipsis' },
    scrollWidth: 300,
    clientWidth: 100,
    rect: { x: 0, y: 0, width: 100, height: 20 },
  })
  return makeDomPage({ nodes: [root, ancestor, span], root, body: root })
}

test('truncation: a short ancestor title no longer silences a truncated element', async () => {
  const short = await runDomProbes(truncationPage({ title: '提示' }), ['truncation'])
  assert.equal(short.findings.length, 1, 'a short generic ancestor title must not exempt truncation')

  const full = await runDomProbes(truncationPage({ title: '一段很长很长很长很长的文本' }), ['truncation'])
  assert.equal(full.findings.length, 0, 'an ancestor title exposing the full text still exempts')

  const own = await runDomProbes(truncationPage({}, { 'aria-label': 'x' }), ['truncation'])
  assert.equal(own.findings.length, 0, 'the element’s own aria-label always exempts')
})

// ---------------------------------------------------------------------------------------------
// P2-1: settleMs upper bound unified to 10000
// ---------------------------------------------------------------------------------------------

test('settleMs is advertised and validated up to 10000', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const tools = makeTools(dataDir)
    const schemas = new Map(tools.tools.map((tool) => [tool.name, tool.inputSchema as { properties?: Record<string, { maximum?: number }> }]))
    for (const name of ['ux_open', 'ux_screenshot', 'ux_probe']) {
      assert.equal(schemas.get(name)?.properties?.settleMs?.maximum, 10000, `${name} advertises the 10000 ceiling`)
    }
    const over = await tools.callTool('ux_probe', { checks: ['overflow'], settleMs: 10001 })
    assert.equal(over.isError, true)
    const overError = parse(over as never)
    assert.equal(overError.ok, false)
    assert.equal(overError.code, 'INVALID_ARGUMENT')
    assert.match(String(overError.error), /"settleMs" must be an integer between 0 and 10000/u)
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P2-9: dumpTimeoutMs upper bound
// ---------------------------------------------------------------------------------------------

test('dumpTimeoutMs is advertised up to 60000 and clamped driver-side', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const tools = makeTools(dataDir)
    const open = tools.tools.find((tool) => tool.name === 'ux_open')
    const schema = open?.inputSchema as { properties?: Record<string, { maximum?: number }> }
    assert.equal(schema.properties?.dumpTimeoutMs?.maximum, 60000)
    assert.equal(resolveDumpTimeoutMs(undefined), 12000)
    assert.equal(resolveDumpTimeoutMs(5000), 5000)
    assert.equal(resolveDumpTimeoutMs(999999), 60000, 'the driver clamps to 60000')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P2-8: abort is not reported as truncatedByTimeBudget
// ---------------------------------------------------------------------------------------------

test('an external abort is reported as aborted, not truncatedByTimeBudget', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const tools = makeTools(dataDir)
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5)
    const result = await tools.callTool('ux_run_flow', {
      timeBudgetMs: 0,
      steps: [
        { name: '等待1', action: 'wait', ms: 30, screenshot: 'none' },
        { name: '等待2', action: 'wait', ms: 1, screenshot: 'none' },
      ],
    }, { signal: controller.signal })
    clearTimeout(timer)
    const value = parse(result as never)
    assert.equal(value.status, 'partial')
    assert.equal(value.truncatedByTimeBudget, false, 'an abort is not a time-budget truncation')
    assert.equal(value.aborted, true)
    assert.equal(value.nextStepIndex, 1)
    assert.equal(value.truncationReason, 'aborted')
    const partialPath = value.partialPath as string
    assert.ok(partialPath.endsWith('.json'))
    const persisted = JSON.parse(readFileSync(partialPath, 'utf8')) as { aborted: boolean; truncatedByTimeBudget: boolean; reason: string }
    assert.equal(persisted.aborted, true)
    assert.equal(persisted.truncatedByTimeBudget, false)
    assert.equal(persisted.reason, 'aborted')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P2-6: flow step optionIndex validation / interpolation / forwarding
// ---------------------------------------------------------------------------------------------

test('flow step optionIndex is validated, preserved by interpolation and forwarded to the driver', async () => {
  assert.doesNotThrow(() => validateFlowSteps([{ name: '选择', action: 'select', target: '#city', optionIndex: 0 }]))
  assert.throws(() => validateFlowSteps([{ name: '选择', action: 'select', optionIndex: -1 }]), /optionIndex/u)
  assert.throws(() => validateFlowSteps([{ name: '选择', action: 'select', optionIndex: 1.5 }]), /optionIndex/u)

  const interpolated = interpolateFlow(
    { steps: [{ name: '选择', action: 'select', target: '{{sel}}', optionIndex: 2 }] } as never,
    { sel: '#city' },
  )
  assert.equal(interpolated.steps[0]?.target, '#city')
  assert.equal(interpolated.steps[0]?.optionIndex, 2, 'interpolation preserves optionIndex')

  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const acts: ActionRequest[] = []
    const tools = makeTools(dataDir, { act: (request) => { acts.push(request) } })
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    await tools.callTool('ux_run_flow', {
      steps: [{ name: '选择', action: 'select', target: '0', optionIndex: 2, screenshot: 'none' }],
    })
    assert.equal(acts.at(-1)?.optionIndex, 2, 'the flow step optionIndex reaches driver.act')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P2-10: single-band full-page metadata
// ---------------------------------------------------------------------------------------------

test('a single-band fullPage screenshot still returns a complete band plan', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const tools = makeTools(dataDir, {
      screenshot: (options) => options.fullPage === true
        ? {
          shots: [{ data: PNG, mediaType: 'image/png', width: 800, height: 600 }],
          pageWidth: 800,
          pageHeight: 600,
          scale: 1,
          split: false,
        }
        : {
          shots: [{ data: PNG, mediaType: 'image/png', width: 1, height: 1 }],
          pageWidth: 800,
          pageHeight: 600,
          scale: 1,
          split: false,
        },
    })
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const full = parse(await tools.callTool('ux_screenshot', { fullPage: true }) as never)
    assert.equal(full.split, false)
    assert.deepEqual(full.bands, [{ top: 0, height: 600 }], 'a single-band full page still reports its band plan')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// P2-2: partial flow still surfaces harError
// ---------------------------------------------------------------------------------------------

test('a partial flow surfaces harError instead of dropping it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-review-'))
  try {
    const tools = makeTools(dataDir, {
      getLastHarSaveError: () => 'HAR 写入失败：disk full',
      getReplayMisses: () => [],
    })
    await tools.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const result = await tools.callTool('ux_run_flow', {
      timeBudgetMs: 60,
      steps: [
        { name: '慢等待', action: 'wait', ms: 120, screenshot: 'none' },
        { name: '后续', action: 'wait', ms: 1, screenshot: 'none' },
      ],
    })
    const value = parse(result as never)
    assert.equal(value.status, 'partial')
    assert.equal(value.truncatedByTimeBudget, true)
    assert.equal(value.harError, 'HAR 写入失败：disk full', 'the HAR error travels with the partial result')
    await tools.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
