/**
 * v0.2.2 feature contracts: real wheel dispatch (coordinate / target, onWheel forwarding, no
 * false error on non-scrolling elements), structured read-only state (full text cap, whitelisted
 * attributes, password redaction, distanceToBottom), the post-action element-table settle
 * (settleMs + bounded double-rAF frame), and native drivers' clear refusals for the new
 * web-only parameters.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { UxAuditConfig } from '../src/core/config.ts'
import { normalizeSettings } from '../src/core/config.ts'
import type {
  ActionRequest,
  ActionResult,
  AuditDriver,
  DriverCallContext,
  ElementRef,
  ElementReadOptions,
  TargetDescriptor,
} from '../src/core/driver.ts'
import { ACTION_NAMES } from '../src/core/driver.ts'
import {
  elementWheelPointScript,
  MAX_READ_TEXT_CHARS,
  offsetsChanged,
  readStateScript,
  scrollOffsetsAtPointScript,
  settleFrameScript,
  type ScrollOffsetEntry,
} from '../src/core/dom-scripts.ts'
import { validateFlowSteps } from '../src/core/flow.ts'
import type { PwLocator, PwPage } from '../src/core/playwright-loader.ts'
import { AndroidDriver } from '../src/drivers/android.ts'
import { IosDriver } from '../src/drivers/ios.ts'
import { PlaywrightDriver, STABLE_FRAME_NODE_TIMEOUT_MS } from '../src/drivers/playwright.ts'
import { createUxAuditTools, MCP_TOOLS } from '../src/mcp/tools.ts'

const CALL: DriverCallContext = { signal: new AbortController().signal }
const silentLogger = { info() {}, warn() {} }

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'http://127.0.0.1/fixture',
  title: 'Fixture',
  url: 'http://127.0.0.1/fixture',
  viewport: '1440x900',
  docWidth: 1440,
  docHeight: 900,
  overflowX: 0,
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function playwrightDriver(kind: 'web' | 'cdp' = 'web'): PlaywrightDriver {
  return new PlaywrightDriver({
    kind,
    config: () => normalizeSettings({}),
    logger: silentLogger,
  })
}

type DriverInternals = {
  page: PwPage
  viewport: { width: number; height: number }
  shotWidth: number
  shotHeight: number
  emulation?: {
    send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
    detach(): Promise<void>
  }
}

function inject(subject: PlaywrightDriver, state: Partial<DriverInternals>): void {
  Object.assign(subject as unknown as DriverInternals, state)
}

type FakeDomGlobals = {
  document?: unknown
  window?: unknown
  getComputedStyle?: unknown
}

function withDomGlobals<T>(globals: {
  document?: unknown
  window?: { innerWidth: number; innerHeight: number; scrollX?: number; scrollY?: number }
  getComputedStyle?: (element: unknown) => Record<string, string>
}, fn: () => T): T {
  const target = globalThis as unknown as FakeDomGlobals
  const previous = { document: target.document, window: target.window, getComputedStyle: target.getComputedStyle }
  if (globals.document !== undefined) target.document = globals.document
  if (globals.window !== undefined) target.window = globals.window
  if (globals.getComputedStyle !== undefined) {
    target.getComputedStyle = globals.getComputedStyle
  } else {
    target.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' })
  }
  try {
    return fn()
  } finally {
    target.document = previous.document
    target.window = previous.window
    target.getComputedStyle = previous.getComputedStyle
  }
}

function fakeElement(overrides: {
  tagName?: string
  attributes?: Record<string, string>
  rect?: { x: number; y: number; width: number; height: number }
  textContent?: string
  innerText?: string
  scrollTop?: number
  scrollLeft?: number
  scrollHeight?: number
  scrollWidth?: number
  clientHeight?: number
  clientWidth?: number
  value?: string
  disabled?: boolean
  checked?: boolean
} = {}): unknown {
  const element: Record<string, unknown> = {
    tagName: overrides.tagName ?? 'DIV',
    attributes: overrides.attributes ?? {},
    rect: overrides.rect ?? { x: 10, y: 20, width: 100, height: 50 },
    textContent: overrides.textContent ?? 'hello',
    innerText: overrides.innerText ?? overrides.textContent ?? 'hello',
    scrollTop: overrides.scrollTop ?? 0,
    scrollLeft: overrides.scrollLeft ?? 0,
    scrollHeight: overrides.scrollHeight ?? 100,
    scrollWidth: overrides.scrollWidth ?? 100,
    clientHeight: overrides.clientHeight ?? 100,
    clientWidth: overrides.clientWidth ?? 100,
    ...(overrides.value === undefined ? {} : { value: overrides.value }),
    ...(overrides.disabled === undefined ? {} : { disabled: overrides.disabled }),
    ...(overrides.checked === undefined ? {} : { checked: overrides.checked }),
    getAttributeNames() {
      return Object.keys(element.attributes as Record<string, string>)
    },
    getAttribute(name: string) {
      return (element.attributes as Record<string, string>)[name] ?? null
    },
    getBoundingClientRect() {
      const rect = element.rect as { x: number; y: number; width: number; height: number }
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        left: rect.x,
        top: rect.y,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
      }
    },
  }
  return element
}

// ---------------------------------------------------------------------------------------------
// Requirement 1: real wheel dispatch
// ---------------------------------------------------------------------------------------------

type ScrollPageRecorder = {
  moves: { x: number; y: number }[]
  wheels: { x: number; y: number }[]
  scrollIntoViews: number
  evaluates: string[]
  offsets: ScrollOffsetEntry[]
  settled: boolean
  onWheel?: (x: number, y: number) => void
}

/** A wheel snapshot: a scrollable container and the window, matched by identity. */
function wheelSnapshot(top: number, windowLeft = 0, windowTop = 0): ScrollOffsetEntry[] {
  return [
    { key: 'div.list', left: 0, top },
    { key: 'window', left: windowLeft, top: windowTop },
  ]
}

function scrollPage(recorder: ScrollPageRecorder, options: {
  wheelPoint?: { x: number; y: number } | null
  viewport?: { width: number; height: number }
} = {}): PwPage {
  const viewport = options.viewport ?? { width: 1440, height: 900 }
  const wheelPoint = options.wheelPoint === undefined ? { x: 50, y: 60 } : options.wheelPoint
  const locator = {
    async count() {
      return 1
    },
    first() {
      return locator
    },
    async scrollIntoViewIfNeeded() {
      recorder.scrollIntoViews += 1
    },
    async evaluate(fn: (element: unknown) => unknown) {
      recorder.evaluates.push(fn.name)
      if (fn.name === 'elementWheelPointScript') return wheelPoint
      return undefined
    },
    async click() {},
    async fill() {},
    async hover() {},
    async isVisible() {
      return true
    },
    nth() {
      return locator
    },
    async selectOption() {
      return []
    },
  } as unknown as PwLocator
  const page = {
    async evaluate(fn: (...args: unknown[]) => unknown, arg?: unknown) {
      recorder.evaluates.push(fn.name)
      if (fn.name === 'scrollOffsetsAtPointScript') return [...recorder.offsets]
      if (fn.name === 'settleFrameScript') {
        recorder.settled = true
        return undefined
      }
      // readMetrics
      return { width: viewport.width, height: viewport.height, overflowX: 0 }
    },
    async content() {
      return ''
    },
    async title() {
      return 'Fixture'
    },
    url() {
      return 'http://127.0.0.1/fixture'
    },
    async goto() {},
    async setViewportSize() {},
    viewportSize() {
      return viewport
    },
    locator() {
      return locator
    },
    getByRole() {
      return locator
    },
    getByText() {
      return locator
    },
    async emulateMedia() {},
    keyboard: { async press() {} },
    mouse: {
      async move(x: number, y: number) {
        recorder.moves.push({ x, y })
      },
      async down() {},
      async up() {},
      async click() {},
      async wheel(deltaX: number, deltaY: number) {
        const point = recorder.moves.at(-1)
        recorder.wheels.push({ x: deltaX, y: deltaY })
        if (point !== undefined) recorder.onWheel?.(point.x, point.y)
      },
    },
    on() {},
    off() {},
    async waitForTimeout() {
      await new Promise((resolve) => setTimeout(resolve, 1))
    },
    context() {
      return {}
    },
  } as unknown as PwPage
  return page
}

function newScrollRecorder(offsets: ScrollOffsetEntry[] = wheelSnapshot(0)): ScrollPageRecorder {
  return { moves: [], wheels: [], scrollIntoViews: 0, evaluates: [], offsets, settled: false }
}

test('scroll with x/y moves the mouse to the mapped viewport point and wheels there', async () => {
  const subject = playwrightDriver()
  const recorder = newScrollRecorder()
  // Simulate a scrollable container under the point: its offset changes after the wheel.
  recorder.onWheel = () => {
    recorder.offsets = wheelSnapshot(120)
  }
  inject(subject, {
    page: scrollPage(recorder),
    viewport: { width: 1440, height: 900 },
    // A 1280x800 screenshot of a 1440x900 viewport: 640,400 maps to 720,450.
    shotWidth: 1280,
    shotHeight: 800,
  })
  const result = await subject.act({ action: 'scroll', x: 640, y: 400, direction: 'down', amount: 120 }, [], CALL)
  assert.deepEqual(recorder.moves, [{ x: 720, y: 450 }], 'the wheel lands at the converted screenshot point')
  assert.deepEqual(recorder.wheels, [{ x: 0, y: 120 }], 'mouse.wheel gets the direction delta')
  assert.equal(result.changed, true, 'an offset that moved counts as changed')
  assert.equal(result.target, 'wheel:(640,400)')
  assert.equal(recorder.settled, true, 'act waits the stable frame before the table is sampled')
})

test('scroll with a target wheels at the visible hit centre and covers a scrolling container', async () => {
  const subject = playwrightDriver()
  const recorder = newScrollRecorder()
  recorder.onWheel = () => {
    recorder.offsets = wheelSnapshot(200)
  }
  const elements: readonly ElementRef[] = [
    { index: 0, role: 'list', name: '列表', selector: '#list', ref: '[data-ux-idx="1"]', rect: { x: 0, y: 0, width: 200, height: 400 } },
  ]
  inject(subject, {
    page: scrollPage(recorder, { wheelPoint: { x: 50, y: 60 } }),
    viewport: { width: 1440, height: 900 },
    shotWidth: 1440,
    shotHeight: 900,
  })
  const result = await subject.act({ action: 'scroll', target: '0', direction: 'down', amount: 200 }, elements, CALL)
  assert.equal(recorder.scrollIntoViews, 1, 'the target is scrolled into view first')
  assert.deepEqual(recorder.moves, [{ x: 50, y: 60 }], 'the wheel lands on the element centre')
  assert.deepEqual(recorder.wheels, [{ x: 0, y: 200 }])
  assert.equal(result.changed, true)
})

test('a non-scrolling target still receives the wheel (onWheel forwarding) without an error', async () => {
  const subject = playwrightDriver()
  const recorder = newScrollRecorder()
  const forwarded: { x: number; y: number }[] = []
  recorder.onWheel = (x, y) => {
    forwarded.push({ x, y })
  }
  const elements: readonly ElementRef[] = [
    { index: 0, role: 'button', name: '浮层', selector: '#overlay', ref: '[data-ux-idx="1"]', rect: { x: 40, y: 50, width: 20, height: 20 } },
  ]
  inject(subject, {
    page: scrollPage(recorder, { wheelPoint: { x: 50, y: 60 } }),
    viewport: { width: 1440, height: 900 },
    shotWidth: 1440,
    shotHeight: 900,
  })
  const result = await subject.act({ action: 'scroll', target: '0', direction: 'down', amount: 100 }, elements, CALL)
  assert.deepEqual(forwarded, [{ x: 50, y: 60 }], 'the wheel event reaches the non-scrolling element')
  assert.equal(result.changed, false, 'an unchanged scrollTop is reported honestly, not as an error')
})

test('scroll with a target that has no visible area explains the miss', async () => {
  const subject = playwrightDriver()
  const recorder = newScrollRecorder()
  const elements: readonly ElementRef[] = [
    { index: 0, role: 'button', name: '隐藏', selector: '#hidden', ref: '[data-ux-idx="1"]', rect: { x: 0, y: 0, width: 10, height: 10 } },
  ]
  inject(subject, {
    page: scrollPage(recorder, { wheelPoint: null }),
    viewport: { width: 1440, height: 900 },
    shotWidth: 1440,
    shotHeight: 900,
  })
  await assert.rejects(
    subject.act({ action: 'scroll', target: '0', direction: 'down' }, elements, CALL),
    /has no visible area/u,
  )
})

test('elementWheelPointScript clips to the viewport and returns null with no visible area', () => {
  withDomGlobals({ window: { innerWidth: 800, innerHeight: 600 } }, () => {
    const clipped = fakeElement({ rect: { x: 700, y: 500, width: 400, height: 400 } }) as Element
    assert.deepEqual(elementWheelPointScript(clipped), { x: 750, y: 550 }, 'centre of the visible part')
    const offscreen = fakeElement({ rect: { x: 900, y: 700, width: 100, height: 50 } }) as Element
    assert.equal(elementWheelPointScript(offscreen), null)
  })
})

function fakeScrollNode(tag: string, id: string, left: number, top: number, parent: Element | null): Element {
  return {
    tagName: tag,
    getAttribute(name: string) {
      return name === 'id' ? id : null
    },
    scrollLeft: left,
    scrollTop: top,
    parentElement: parent,
  } as unknown as Element
}

test('scrollOffsetsAtPointScript snapshots the hit element, its ancestors and the window by identity', () => {
  const parent = fakeScrollNode('MAIN', 'parent', 5, 7, null)
  const hit = fakeScrollNode('DIV', 'hit', 1, 2, parent)
  withDomGlobals({
    document: { elementFromPoint: () => hit },
    window: { innerWidth: 800, innerHeight: 600, scrollX: 3, scrollY: 4 },
  }, () => {
    assert.deepEqual(scrollOffsetsAtPointScript({ x: 10, y: 20 }), [
      { key: 'div#hit', left: 1, top: 2 },
      { key: 'main#parent', left: 5, top: 7 },
      { key: 'window', left: 3, top: 4 },
    ])
  })
})

test('offsetsChanged compares by identity so a longer chain with unchanged offsets is not changed', () => {
  const before = wheelSnapshot(0)
  // A re-render inserted an extra wrapper at the hit position: the chain is longer, nothing scrolled.
  const after: ScrollOffsetEntry[] = [
    { key: 'span.wrapper', left: 0, top: 0 },
    { key: 'div.list', left: 0, top: 0 },
    { key: 'window', left: 0, top: 0 },
  ]
  assert.equal(offsetsChanged(before, after), false)
  assert.equal(offsetsChanged(before, [...after, { key: 'section.extra', left: 0, top: 0 }]), false)
})

test('offsetsChanged still reports a real movement of a matched element or the window', () => {
  const before = wheelSnapshot(0)
  assert.equal(offsetsChanged(before, wheelSnapshot(120)), true, 'the container scrolled')
  assert.equal(offsetsChanged(before, wheelSnapshot(0, 0, 40)), true, 'the window scrolled')
  const longer: ScrollOffsetEntry[] = [
    { key: 'div.list', left: 0, top: 0 },
    { key: 'section.extra', left: 0, top: 0 },
    { key: 'window', left: 0, top: 99 },
  ]
  assert.equal(offsetsChanged(before, longer), true, 'a real window move is caught despite the longer chain')
})

test('scroll without x/y and without a target still wheels the page at its centre', async () => {
  const subject = playwrightDriver()
  const recorder = newScrollRecorder()
  recorder.onWheel = () => {
    recorder.offsets = wheelSnapshot(0, 0, 400)
  }
  inject(subject, {
    page: scrollPage(recorder),
    viewport: { width: 1440, height: 900 },
    shotWidth: 1440,
    shotHeight: 900,
  })
  const result = await subject.act({ action: 'scroll', direction: 'down' }, [], CALL)
  assert.deepEqual(recorder.moves, [{ x: 720, y: 450 }], 'the default wheel lands at the viewport centre')
  assert.deepEqual(recorder.wheels, [{ x: 0, y: 400 }])
  assert.equal(result.target, 'scroll:down')
  assert.equal(result.changed, true)
})

test('scroll with only one of x/y is a clear error', async () => {
  const subject = playwrightDriver()
  inject(subject, {
    page: scrollPage(newScrollRecorder()),
    viewport: { width: 1440, height: 900 },
    shotWidth: 1440,
    shotHeight: 900,
  })
  await assert.rejects(
    subject.act({ action: 'scroll', x: 10 }, [], CALL),
    /both "x" and "y"/u,
  )
})

test('CDP scroll dispatches Input.dispatchMouseEvent mouseWheel instead of page.mouse.wheel', async () => {
  const subject = playwrightDriver('cdp')
  const recorder = newScrollRecorder()
  const sent: { method: string; params: Record<string, unknown> | undefined }[] = []
  const page = scrollPage(recorder)
  // Fail loudly if the CDP path falls back to Playwright's own wheel.
  ;(page.mouse as unknown as { wheel(): Promise<void> }).wheel = async () => {
    throw new Error('page.mouse.wheel must not be used on the CDP path')
  }
  inject(subject, {
    page,
    viewport: { width: 1440, height: 900 },
    shotWidth: 1440,
    shotHeight: 900,
    emulation: {
      async send(method: string, params?: Record<string, unknown>) {
        sent.push({ method, params })
        recorder.offsets = wheelSnapshot(0, 0, 90)
        return {}
      },
      async detach() {},
    },
  })
  const result = await subject.act({ action: 'scroll', x: 10, y: 20, direction: 'down', amount: 90 }, [], CALL)
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.method, 'Input.dispatchMouseEvent')
  assert.deepEqual(sent[0]?.params, {
    type: 'mouseWheel',
    x: 10,
    y: 20,
    deltaX: 0,
    deltaY: 90,
  })
  assert.deepEqual(recorder.moves, [{ x: 10, y: 20 }], 'the mouse moves to the target before the wheel')
  assert.equal(result.changed, true)
})

// ---------------------------------------------------------------------------------------------
// Requirement 1 (native): unsupported coordinate wheel params are explained, not swallowed
// ---------------------------------------------------------------------------------------------

function androidDriver(): AndroidDriver {
  return new AndroidDriver({
    config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
    logger: silentLogger,
  })
}

function iosDriver(): IosDriver {
  return new IosDriver({
    config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
    logger: silentLogger,
  })
}

test('Android refuses coordinate wheel scroll params with a readable hint', async () => {
  const subject = androidDriver()
  await assert.rejects(
    subject.act({ action: 'scroll', x: 100, y: 200 }, [], CALL),
    /Android 不支持按坐标派发滚轮/u,
  )
})

test('iOS refuses coordinate wheel scroll params with a readable hint', async () => {
  const subject = iosDriver()
  await assert.rejects(
    subject.act({ action: 'scroll', x: 100, y: 200 }, [], CALL),
    /iOS 驱动不支持滚轮滚动/u,
  )
})

test('native drivers refuse the read action with a readable hint', async () => {
  await assert.rejects(
    androidDriver().act({ action: 'read' }, [], CALL),
    /不支持结构化只读状态/u,
  )
  await assert.rejects(
    iosDriver().act({ action: 'read' }, [], CALL),
    /不支持结构化只读状态/u,
  )
})

// ---------------------------------------------------------------------------------------------
// Requirement 2: structured read-only state
// ---------------------------------------------------------------------------------------------

function readDriver(element: unknown, rootElement: unknown, bodyElement: unknown): PlaywrightDriver {
  const subject = playwrightDriver()
  const locatorFor = (node: unknown): PwLocator => {
    const locator = {
      async count() {
        return 1
      },
      first() {
        return locator
      },
      async evaluate(fn: (el: Element, arg: unknown) => unknown, arg?: unknown) {
        return withDomGlobals({
          document: { scrollingElement: rootElement, body: bodyElement },
          window: { innerWidth: 800, innerHeight: 600 },
        }, () => fn(node as Element, arg))
      },
      async scrollIntoViewIfNeeded() {},
      async click() {},
      async fill() {},
      async hover() {},
      async isVisible() {
        return true
      },
      nth() {
        return locator
      },
      async selectOption() {
        return []
      },
    } as unknown as PwLocator
    return locator
  }
  const ceil = () => {
    const locator = locatorFor(null)
    return locator
  }
  const page = {
    async evaluate(fn: (...args: unknown[]) => unknown, arg?: unknown) {
      if (fn.name === 'settleFrameScript') return undefined
      return { width: 800, height: 600, overflowX: 0 }
    },
    async content() {
      return ''
    },
    async title() {
      return 'Fixture'
    },
    url() {
      return 'http://127.0.0.1/fixture'
    },
    async goto() {},
    async setViewportSize() {},
    viewportSize() {
      return { width: 800, height: 600 }
    },
    locator(selector: string) {
      if (selector === ':root') return locatorFor(rootElement)
      return locatorFor(element)
    },
    getByRole() {
      return locatorFor(null)
    },
    getByText() {
      return locatorFor(null)
    },
    async emulateMedia() {},
    keyboard: { async press() {} },
    mouse: { async move() {}, async down() {}, async up() {}, async click() {}, async wheel() {} },
    on() {},
    off() {},
    async waitForTimeout() {},
    context() {
      return {}
    },
  } as unknown as PwPage
  // getByRole/getByText must report zero matches so CSS selector/target resolution reaches page.locator.
  const zeroLocator = {
    async count() {
      return 0
    },
    first() {
      return zeroLocator
    },
  } as unknown as PwLocator
  ;(page as unknown as { getByRole(): PwLocator }).getByRole = () => zeroLocator
  ;(page as unknown as { getByText(): PwLocator }).getByText = () => zeroLocator
  void ceil
  inject(subject, { page, viewport: { width: 800, height: 600 }, shotWidth: 800, shotHeight: 600 })
  return subject
}

test('read returns full text, whitelisted attributes, geometry and scroll metrics', async () => {
  const longText = 'x'.repeat(70)
  const element = fakeElement({
    tagName: 'A',
    attributes: {
      title: '标题',
      role: 'link',
      class: 'card primary',
      href: '/detail',
      placeholder: '提示',
      'aria-label': '查看详情',
      'data-id': '42',
    },
    textContent: longText,
    innerText: longText,
    scrollTop: 120,
    scrollLeft: 10,
    scrollHeight: 1000,
    scrollWidth: 500,
    clientHeight: 300,
    clientWidth: 200,
    rect: { x: 10, y: 20, width: 100, height: 50 },
  })
  const subject = readDriver(element, fakeElement(), fakeElement())
  const result = await subject.act({ action: 'read', target: '#panel' }, [], CALL)
  const read = result.read
  assert.ok(read !== undefined, 'read action returns the structured state')
  assert.equal(read.target, 'css="#panel"')
  assert.equal(read.text.textContent, longText, 'text is not cut at the 60-char element-table cap')
  assert.equal(read.text.innerText, longText)
  assert.equal(read.text.truncated, false)
  assert.equal(read.attributes.title, '标题')
  assert.equal(read.attributes.role, 'link')
  assert.equal(read.attributes.class, 'card primary')
  assert.equal(read.attributes.href, '/detail')
  assert.equal(read.attributes.placeholder, '提示')
  assert.equal(read.attributes.value, null)
  assert.equal(read.attributes.disabled, null)
  assert.equal(read.attributes.checked, null)
  assert.deepEqual(read.attributes.aria, { 'aria-label': '查看详情' })
  assert.deepEqual(read.attributes.data, { 'data-id': '42' })
  assert.deepEqual(read.metrics, {
    scrollTop: 120,
    scrollLeft: 10,
    scrollHeight: 1000,
    scrollWidth: 500,
    clientHeight: 300,
    clientWidth: 200,
    distanceToBottom: 580,
  })
  assert.deepEqual(read.rect, { x: 10, y: 20, width: 100, height: 50 })
  assert.equal(read.visible, true)
  assert.equal(read.inViewport, true)
  assert.equal(result.changed, false, 'read is read-only')
})

test('read truncates very long text at the 2000-char cap and flags it', async () => {
  assert.equal(MAX_READ_TEXT_CHARS, 2000)
  const huge = 'a'.repeat(MAX_READ_TEXT_CHARS + 100)
  const element = fakeElement({ textContent: huge, innerText: huge })
  const subject = readDriver(element, fakeElement(), fakeElement())
  const result = await subject.act({ action: 'read', target: '#panel' }, [], CALL)
  const read = result.read
  assert.ok(read !== undefined)
  assert.equal(read.text.truncated, true)
  assert.equal(read.text.textContent.length, 2000)
  assert.equal(read.text.innerText.length, 2000)
})

test('read honours an explicit maxTextLength override', async () => {
  const huge = 'b'.repeat(2500)
  const element = fakeElement({ textContent: huge, innerText: huge })
  const subject = readDriver(element, fakeElement(), fakeElement())
  const result = await subject.act({ action: 'read', target: '#panel', maxTextLength: 3000 }, [], CALL)
  const read = result.read
  assert.ok(read !== undefined)
  assert.equal(read.text.truncated, false, '3000 covers the 2500-char field')
  assert.equal(read.text.textContent.length, 2500)
  assert.equal(read.text.innerText.length, 2500)
})

test('read redacts a password input value and never echoes the plaintext', async () => {
  const element = fakeElement({
    tagName: 'INPUT',
    attributes: { type: 'password', 'aria-label': '密码' },
    value: 'hunter2-secret',
    disabled: false,
    checked: false,
  })
  const subject = readDriver(element, fakeElement(), fakeElement())
  const result = await subject.act({ action: 'read', target: '#pw' }, [], CALL)
  const read = result.read
  assert.ok(read !== undefined)
  assert.equal(read.attributes.value, '[REDACTED]')
  assert.equal(read.attributes.disabled, false)
  assert.equal(read.attributes.checked, false)
  assert.ok(!JSON.stringify(result).includes('hunter2-secret'), 'the plaintext password must not appear')
})

test('read matches type="PASSWORD" case-insensitively and leaves a non-password input value intact', async () => {
  const uppercase = fakeElement({
    tagName: 'INPUT',
    attributes: { type: 'PASSWORD' },
    value: 'upper-secret',
  })
  const upperResult = await readDriver(uppercase, fakeElement(), fakeElement())
    .act({ action: 'read', target: '#pw' }, [], CALL)
  assert.equal(upperResult.read?.attributes.value, '[REDACTED]')
  assert.ok(!JSON.stringify(upperResult).includes('upper-secret'))

  const plain = fakeElement({
    tagName: 'INPUT',
    attributes: { type: 'text' },
    value: 'visible-value',
  })
  const plainResult = await readDriver(plain, fakeElement(), fakeElement())
    .act({ action: 'read', target: '#name' }, [], CALL)
  assert.equal(plainResult.read?.attributes.value, 'visible-value', 'only password inputs are redacted')
})

test('read returns exactly the whitelist and never leaks style/id/onclick/src attributes', async () => {
  const element = fakeElement({
    tagName: 'A',
    attributes: {
      id: 'secret-id',
      style: 'color:red',
      onclick: 'steal()',
      src: '/private-script.js',
      title: '标题',
      role: 'link',
      class: 'card',
      href: '/detail',
      placeholder: '提示',
      'aria-label': '标签',
      'data-id': '7',
    },
  })
  const result = await readDriver(element, fakeElement(), fakeElement())
    .act({ action: 'read', target: '#panel' }, [], CALL)
  const attributes = result.read?.attributes as Record<string, unknown>
  assert.deepEqual(Object.keys(attributes), [
    'title',
    'role',
    'class',
    'href',
    'placeholder',
    'disabled',
    'checked',
    'value',
    'aria',
    'data',
  ])
  const serialised = JSON.stringify(result)
  for (const leaked of ['secret-id', 'color:red', 'steal()', '/private-script.js']) {
    assert.ok(!serialised.includes(leaked), `non-whitelisted attribute ${leaked} must not be returned`)
  }
  assert.deepEqual(attributes.aria, { 'aria-label': '标签' })
  assert.deepEqual(attributes.data, { 'data-id': '7' })
})

test('the attribute-name fallback walks NamedNodeMap-like entries instead of object keys', () => {
  const attributes = [
    { name: 'aria-label', value: '标签' },
    { name: 'data-id', value: '7' },
    { name: 'style', value: 'color:red' },
  ]
  const element = {
    tagName: 'DIV',
    attributes,
    getAttribute(name: string) {
      return attributes.find((attribute) => attribute.name === name)?.value ?? null
    },
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }),
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 10,
    scrollWidth: 10,
    clientHeight: 10,
    clientWidth: 10,
    textContent: 'x',
    innerText: 'x',
  }
  withDomGlobals({
    document: { scrollingElement: fakeElement(), body: fakeElement() },
    window: { innerWidth: 800, innerHeight: 600 },
  }, () => {
    const snapshot = readStateScript(element as unknown as Element, {
      textLimit: MAX_READ_TEXT_CHARS,
      documentRoot: false,
    })
    assert.deepEqual(snapshot.attributes.aria, { 'aria-label': '标签' })
    assert.deepEqual(snapshot.attributes.data, { 'data-id': '7' })
  })
})

test('distanceToBottom clamps at zero when scrolled past the bottom', () => {
  const element = fakeElement({ scrollTop: 900, scrollHeight: 1000, clientHeight: 300 })
  withDomGlobals({
    document: { scrollingElement: fakeElement(), body: fakeElement() },
    window: { innerWidth: 800, innerHeight: 600 },
  }, () => {
    const snapshot = readStateScript(element as Element, { textLimit: MAX_READ_TEXT_CHARS, documentRoot: false })
    assert.equal(snapshot.metrics.distanceToBottom, 0)
  })
})

test('read reports visible:false for a display:none or zero-area element', () => {
  withDomGlobals({
    document: { scrollingElement: fakeElement(), body: fakeElement() },
    window: { innerWidth: 800, innerHeight: 600 },
    getComputedStyle: () => ({ display: 'none', visibility: 'visible', opacity: '1' }),
  }, () => {
    const hidden = readStateScript(fakeElement() as Element, { textLimit: MAX_READ_TEXT_CHARS, documentRoot: false })
    assert.equal(hidden.visible, false)
    assert.equal(hidden.inViewport, false)
    const zero = readStateScript(
      fakeElement({ rect: { x: 10, y: 20, width: 0, height: 0 } }) as Element,
      { textLimit: MAX_READ_TEXT_CHARS, documentRoot: false },
    )
    assert.equal(zero.visible, false)
    assert.equal(zero.inViewport, false)
  })
})

test('read reports visibility and inViewport separately, and reads the document root when target is omitted', async () => {
  const hidden = fakeElement({ rect: { x: 900, y: 700, width: 100, height: 50 } })
  const subject = readDriver(hidden, fakeElement(), fakeElement())
  const offscreen = await subject.act({ action: 'read', target: '#far' }, [], CALL)
  assert.equal(offscreen.read?.visible, true)
  assert.equal(offscreen.read?.inViewport, false, 'an element outside the viewport is not inViewport')

  const root = fakeElement({
    tagName: 'HTML',
    attributes: { class: 'root' },
    scrollTop: 500,
    scrollHeight: 2000,
    clientHeight: 800,
    rect: { x: 0, y: 0, width: 800, height: 600 },
  })
  const body = fakeElement({
    tagName: 'BODY',
    textContent: '文档全文',
    innerText: '文档全文',
  })
  const docSubject = readDriver(fakeElement(), root, body)
  const docResult = await docSubject.act({ action: 'read' }, [], CALL)
  assert.equal(docResult.read?.target, 'document')
  assert.equal(docResult.read?.text.textContent, '文档全文', 'document text comes from body')
  assert.equal(docResult.read?.metrics.distanceToBottom, 2000 - 800 - 500)
})

test('read rejects a target that matches nothing with the standard explanation', async () => {
  const subject = playwrightDriver()
  const zero = {
    async count() {
      return 0
    },
    first() {
      return zero
    },
  } as unknown as PwLocator
  const page = {
    async evaluate() {
      return { width: 800, height: 600, overflowX: 0 }
    },
    async content() {
      return ''
    },
    async title() {
      return 'Fixture'
    },
    url() {
      return 'http://127.0.0.1/fixture'
    },
    async goto() {},
    async setViewportSize() {},
    viewportSize() {
      return { width: 800, height: 600 }
    },
    locator() {
      return zero
    },
    getByRole() {
      return zero
    },
    getByText() {
      return zero
    },
    async emulateMedia() {},
    keyboard: { async press() {} },
    mouse: { async move() {}, async down() {}, async up() {}, async click() {}, async wheel() {} },
    on() {},
    off() {},
    async waitForTimeout() {},
    context() {
      return {}
    },
  } as unknown as PwPage
  inject(subject, { page, viewport: { width: 800, height: 600 }, shotWidth: 800, shotHeight: 600 })
  await assert.rejects(
    subject.act({ action: 'read', target: '#missing' }, [], CALL),
    /nothing matched "#missing"/u,
  )
})

test('the read action script is deterministic and never evaluates caller-supplied code', () => {
  assert.ok(ACTION_NAMES.includes('read'))
  assert.ok(validateFlowSteps([{ name: '读状态', action: 'read', target: '#panel' }]).length === 1)
  const tools = MCP_TOOLS.find((tool) => tool.name === 'ux_act')
  const properties = tools?.inputSchema.properties as Record<string, unknown>
  assert.deepEqual(properties.expression, undefined, 'no expression/script argument is advertised')
  assert.deepEqual(properties.script, undefined)
  assert.equal(typeof readStateScript, 'function')
})

test('ux_run_flow advertises read among its step actions', () => {
  const flowTool = MCP_TOOLS.find((tool) => tool.name === 'ux_run_flow')
  assert.match(String(flowTool?.description), /swipe\/read/u)
  assert.match(String(flowTool?.description), /read step carries/u)
})

// ---------------------------------------------------------------------------------------------
// Requirement 2/3: tool pass-through + flow step output
// ---------------------------------------------------------------------------------------------

function parse(result: { content: { type: string; text?: string }[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
}

type FakeRecorded = {
  actRequests: ActionRequest[]
  events: { kind: 'act' | 'read'; at: number }[]
  readState: ActionResult['read']
}

function fakeToolsDriver(recorded: FakeRecorded): AuditDriver {
  return {
    kind: 'web',
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click', 'scroll', 'read'],
      stressModes: ['rapid-click'],
      networkCounting: false,
    },
    async open() {
      return DESCRIPTOR
    },
    async screenshot() {
      return {
        shots: [{ data: PNG, mediaType: 'image/png' as const, width: 1, height: 1 }],
        pageWidth: 800,
        pageHeight: 600,
        scale: 1,
        split: false,
      }
    },
    async readElements(_call: DriverCallContext, _options?: ElementReadOptions) {
      recorded.events.push({ kind: 'read', at: Date.now() })
      return { elements: [], truncated: false }
    },
    async probe() {
      return { findings: [], inconclusive: [], truncated: 0 }
    },
    async act(request: ActionRequest) {
      recorded.actRequests.push(request)
      recorded.events.push({ kind: 'act', at: Date.now() })
      if (request.action === 'read') {
        return { target: request.target ?? 'document', changed: false, read: recorded.readState }
      }
      return { target: request.target ?? request.action, changed: true }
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
  }
}

function makeUiTools(dataDir: string, recorded: FakeRecorded) {
  const config = normalizeSettings({ dataDir })
  return createUxAuditTools({
    getConfig: () => config,
    logger: silentLogger,
    makeDriver: () => fakeToolsDriver(recorded),
  })
}

function emptyRecorded(): FakeRecorded {
  return { actRequests: [], events: [], readState: undefined }
}

test('ux_act advertises settleMs within 0..10000 and rejects out-of-range values', async () => {
  const tools = MCP_TOOLS.find((tool) => tool.name === 'ux_act')
  const properties = tools?.inputSchema.properties as Record<string, Record<string, unknown>>
  assert.equal(properties.settleMs?.minimum, 0)
  assert.equal(properties.settleMs?.maximum, 10000)

  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-v022-'))
  try {
    const recorded = emptyRecorded()
    const toolkit = makeUiTools(dataDir, recorded)
    await toolkit.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    for (const bad of [-1, 10001, 1.5, '5']) {
      const rejected = await toolkit.callTool('ux_act', { action: 'click', target: '0', settleMs: bad })
      assert.equal(rejected.isError, true, `settleMs ${String(bad)} is rejected`)
      const rejectedError = parse(rejected as never)
      assert.equal(rejectedError.ok, false)
      assert.equal(rejectedError.code, 'INVALID_ARGUMENT')
      assert.match(String(rejectedError.error), /"settleMs" must be an integer between 0 and 10000/u)
    }
    const accepted = await toolkit.callTool('ux_act', { action: 'click', target: '0', settleMs: 0 })
    assert.equal(accepted.isError, undefined)
    // The upper bound itself is valid. Shorten the wait so the test does not really sleep 10s,
    // while still proving the accepted value reaches the settle delay unchanged.
    const realSetTimeout = globalThis.setTimeout
    const requested: number[] = []
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const value = Number(ms)
      requested.push(value)
      // Only shorten the 10s settle wait; every other timer (the call budget, the idle timer) must
      // run at its real duration so it is not torn down before the call can finish.
      return realSetTimeout(callback, value === 10000 ? 0 : value, ...args)
    }) as unknown as typeof setTimeout
    try {
      const upper = await toolkit.callTool('ux_act', { action: 'read', target: '0', settleMs: 10000 })
      assert.equal(upper.isError, undefined, (upper.content[0] as { text: string } | undefined)?.text)
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    assert.ok(requested.includes(10000), 'settleMs 10000 is admitted and passed to the wait')
    await toolkit.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_act waits settleMs after the action and before re-reading the element table', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-v022-'))
  try {
    const recorded = emptyRecorded()
    const toolkit = makeUiTools(dataDir, recorded)
    await toolkit.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    recorded.events.length = 0
    const acted = await toolkit.callTool('ux_act', { action: 'click', target: '0', settleMs: 30, includeElements: true })
    assert.equal(acted.isError, undefined, (acted.content[0] as { text: string } | undefined)?.text)
    const actEvent = recorded.events.find((event) => event.kind === 'act')
    const readEvent = recorded.events.find((event) => event.kind === 'read')
    assert.ok(actEvent !== undefined && readEvent !== undefined, 'both the action and the table read ran')
    assert.ok(actEvent.at <= readEvent.at, 'the table is read after the action')
    assert.ok(
      readEvent.at - actEvent.at >= 15,
      `settleMs 30 waited before the read (elapsed ${readEvent.at - actEvent.at}ms)`,
    )
    await toolkit.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('ux_act read returns the structured state and flow steps carry it in their outcome', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ux-audit-v022-'))
  try {
    const recorded = emptyRecorded()
    recorded.readState = {
      target: '#panel',
      text: { textContent: '全文', innerText: '全文', truncated: false },
      attributes: {
        title: null,
        role: null,
        class: 'panel',
        href: null,
        placeholder: null,
        disabled: null,
        checked: null,
        value: null,
        aria: {},
        data: {},
      },
      metrics: {
        scrollTop: 0,
        scrollLeft: 0,
        scrollHeight: 100,
        scrollWidth: 100,
        clientHeight: 100,
        clientWidth: 100,
        distanceToBottom: 0,
      },
      rect: { x: 0, y: 0, width: 100, height: 100 },
      visible: true,
      inViewport: true,
    }
    const toolkit = makeUiTools(dataDir, recorded)
    await toolkit.callTool('ux_open', { targetType: 'web', url: 'http://127.0.0.1/fixture' })
    const acted = parse(await toolkit.callTool('ux_act', { action: 'read', target: '#panel' }) as never)
    const read = acted.read as { target: string; text: { textContent: string } }
    assert.equal(read.target, '#panel')
    assert.equal(read.text.textContent, '全文')

    const flowed = parse(await toolkit.callTool('ux_run_flow', {
      steps: [
        { name: '读状态', action: 'read', target: '#panel', screenshot: 'none' },
      ],
    }) as never)
    assert.equal(flowed.failedAt, -1)
    const steps = flowed.steps as { read?: { target: string } }[]
    assert.equal(steps[0]?.read?.target, '#panel', 'the flow step outcome includes the read state')
    await toolkit.dispose()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// Requirement 3: bounded double-rAF stable frame
// ---------------------------------------------------------------------------------------------

test('settleFrameScript resolves after two animation frames', async () => {
  const target = globalThis as unknown as {
    requestAnimationFrame?: (cb: () => void) => number
    cancelAnimationFrame?: (id: number) => void
  }
  const previous = { raf: target.requestAnimationFrame, cancel: target.cancelAnimationFrame }
  const queue: (() => void)[] = []
  target.requestAnimationFrame = (callback: () => void) => {
    queue.push(callback)
    return queue.length
  }
  try {
    let resolved = false
    const pending = settleFrameScript(100).then(() => {
      resolved = true
    })
    await Promise.resolve()
    assert.equal(resolved, false)
    queue.shift()?.()
    await Promise.resolve()
    assert.equal(resolved, false, 'one frame is not enough for a double-rAF')
    queue.shift()?.()
    await pending
    assert.equal(resolved, true)
  } finally {
    target.requestAnimationFrame = previous.raf
    target.cancelAnimationFrame = previous.cancel
  }
})

test('settleFrameScript falls back to its timeout when animation frames never fire', async () => {
  const target = globalThis as unknown as {
    requestAnimationFrame?: (cb: () => void) => number
    cancelAnimationFrame?: (id: number) => void
  }
  const previous = { raf: target.requestAnimationFrame, cancel: target.cancelAnimationFrame }
  target.requestAnimationFrame = () => 1
  target.cancelAnimationFrame = () => undefined
  try {
    const started = Date.now()
    await settleFrameScript(20)
    const elapsed = Date.now() - started
    assert.ok(elapsed >= 10 && elapsed < 500, `the timeout bounded the wait (${elapsed}ms)`)
  } finally {
    target.requestAnimationFrame = previous.raf
    target.cancelAnimationFrame = previous.cancel
  }
})

test('settleFrameScript resolves immediately when requestAnimationFrame is missing or throws', async () => {
  const target = globalThis as unknown as {
    requestAnimationFrame?: (cb: () => void) => number
    cancelAnimationFrame?: (id: number) => void
  }
  const previous = { raf: target.requestAnimationFrame, cancel: target.cancelAnimationFrame }
  try {
    delete target.requestAnimationFrame
    const missingStarted = Date.now()
    await settleFrameScript(100)
    assert.ok(Date.now() - missingStarted < 50, 'a missing rAF resolves at once, not at the timeout')

    target.requestAnimationFrame = () => {
      throw new Error('blocked by policy')
    }
    const throwingStarted = Date.now()
    await settleFrameScript(100)
    assert.ok(Date.now() - throwingStarted < 50, 'a throwing rAF resolves at once instead of rejecting')
  } finally {
    target.requestAnimationFrame = previous.raf
    target.cancelAnimationFrame = previous.cancel
  }
})

/** A page whose post-action frame wait can hang or throw, to test the Node-side bound. */
function frameWaitPage(onStableFrame: () => Promise<unknown> | unknown): { page: PwPage; events: string[] } {
  const events: string[] = []
  const locator = {
    async count() {
      return 1
    },
    first() {
      return locator
    },
    async evaluate(fn: (el: Element, arg: unknown) => unknown, arg?: unknown) {
      return withDomGlobals({
        document: { scrollingElement: fakeElement(), body: fakeElement() },
        window: { innerWidth: 800, innerHeight: 600 },
      }, () => fn(fakeElement() as Element, arg))
    },
  } as unknown as PwLocator
  const page = {
    async evaluate(fn: (...args: unknown[]) => unknown) {
      if (fn.name === 'settleFrameScript') {
        events.push('settleFrameScript')
        return await onStableFrame()
      }
      return { width: 800, height: 600, overflowX: 0 }
    },
    async content() {
      return ''
    },
    async title() {
      return 'Fixture'
    },
    url() {
      return 'http://127.0.0.1/fixture'
    },
    async goto() {},
    async setViewportSize() {},
    viewportSize() {
      return { width: 800, height: 600 }
    },
    locator() {
      return locator
    },
    getByRole() {
      return locator
    },
    getByText() {
      return locator
    },
    async emulateMedia() {},
    keyboard: { async press() {} },
    mouse: {
      async move() {},
      async down() {},
      async up() {},
      async click() {
        events.push('mouse.click')
      },
      async wheel() {},
    },
    on() {},
    off() {},
    async waitForTimeout() {},
    context() {
      return {}
    },
  } as unknown as PwPage
  return { page, events }
}

test('the stable-frame wait keeps its Node-side bound when the page timer is throttled', async () => {
  const { page, events } = frameWaitPage(() => new Promise<void>(() => undefined))
  const subject = playwrightDriver()
  inject(subject, { page, viewport: { width: 800, height: 600 }, shotWidth: 800, shotHeight: 600 })
  const started = Date.now()
  await subject.act({ action: 'click', x: 100, y: 200 }, [], CALL)
  const elapsed = Date.now() - started
  assert.equal(events.includes('settleFrameScript'), true, 'the page-side wait was attempted')
  assert.ok(elapsed >= STABLE_FRAME_NODE_TIMEOUT_MS - 20, `the Node bound was honoured (${elapsed}ms)`)
  assert.ok(elapsed < 1000, `a throttled page cannot drag the action out (${elapsed}ms)`)
})

test('a destroyed page during the stable frame does not fail the action', async () => {
  const { page } = frameWaitPage(() => {
    throw new Error('Execution context was destroyed, most likely because of a navigation')
  })
  const subject = playwrightDriver()
  inject(subject, { page, viewport: { width: 800, height: 600 }, shotWidth: 800, shotHeight: 600 })
  const result = await subject.act({ action: 'click', x: 100, y: 200 }, [], CALL)
  assert.equal(result.target, 'click:(100,200)', 'the action still resolves')
})

test('a web interaction waits the stable frame, while read does not', async () => {
  const events: string[] = []
  const locator = {
    async count() {
      return 1
    },
    first() {
      return locator
    },
    async evaluate(fn: (el: Element, arg: unknown) => unknown, arg?: unknown) {
      return withDomGlobals({
        document: { scrollingElement: fakeElement(), body: fakeElement() },
        window: { innerWidth: 800, innerHeight: 600 },
      }, () => fn(fakeElement() as Element, arg))
    },
  } as unknown as PwLocator
  const page = {
    async evaluate(fn: (...args: unknown[]) => unknown) {
      if (fn.name === 'settleFrameScript') {
        events.push('settleFrameScript')
        return undefined
      }
      return { width: 800, height: 600, overflowX: 0 }
    },
    async content() {
      events.push('content')
      return ''
    },
    async title() {
      return 'Fixture'
    },
    url() {
      return 'http://127.0.0.1/fixture'
    },
    async goto() {},
    async setViewportSize() {},
    viewportSize() {
      return { width: 800, height: 600 }
    },
    locator() {
      return locator
    },
    getByRole() {
      return locator
    },
    getByText() {
      return locator
    },
    async emulateMedia() {},
    keyboard: { async press() {} },
    mouse: {
      async move() {},
      async down() {},
      async up() {},
      async click() {
        events.push('mouse.click')
      },
      async wheel() {},
    },
    on() {},
    off() {},
    async waitForTimeout() {},
    context() {
      return {}
    },
  } as unknown as PwPage
  const subject = playwrightDriver()
  inject(subject, { page, viewport: { width: 800, height: 600 }, shotWidth: 800, shotHeight: 600 })
  await subject.act({ action: 'click', x: 100, y: 200 }, [], CALL)
  const clickEvent = events.indexOf('mouse.click')
  const frameEvent = events.indexOf('settleFrameScript')
  assert.ok(clickEvent >= 0 && frameEvent >= 0, 'the click waits the stable frame')
  assert.ok(frameEvent > clickEvent, 'the stable frame runs after the interaction')

  events.length = 0
  await subject.act({ action: 'read', target: '#panel' }, [], CALL)
  assert.ok(!events.includes('settleFrameScript'), 'read does not wait for a render frame')
})
