/**
 * The DOM probe's contrast walk, run against a hand-built DOM.
 *
 * `domProbeScript` is serialised into the page, so it is exercised through `runDomProbes` with a
 * page whose `evaluate` calls the script directly against fake globals. That keeps the real
 * ancestor-opacity logic, the stop-at-opaque-background walk, and the 1×1 Canvas colour resolver
 * under test without a browser.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PwPage } from '../src/core/playwright-loader.ts'
import { runDomProbes } from '../src/core/probes.ts'

type Style = Record<string, string>

interface FakeElement {
  tagName: string
  parentElement: FakeElement | null
  childNodes: { nodeType: number; textContent: string }[]
  style: Style
  textContent: string
  scrollWidth: number
  clientWidth: number
  width: number
  height: number
  disabled: boolean
  attributes: Record<string, string>
  getAttribute(name: string): string | null
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; top: number; left: number; right: number; bottom: number }
  contains(other: FakeElement): boolean
  closest(selector: string): FakeElement | null
}

function element(
  tag: string,
  style: Style,
  text = '',
  children: FakeElement[] = [],
  init: { disabled?: boolean; attributes?: Record<string, string> } = {},
): FakeElement {
  const node: FakeElement = {
    tagName: tag.toUpperCase(),
    parentElement: null,
    childNodes: text === '' ? [] : [{ nodeType: 3, textContent: text }],
    style,
    textContent: text,
    scrollWidth: 100,
    clientWidth: 100,
    width: 100,
    height: 20,
    disabled: init.disabled ?? false,
    attributes: init.attributes ?? {},
    getAttribute(name) {
      return node.attributes[name] ?? null
    },
    getBoundingClientRect() {
      return { x: 0, y: 0, width: node.width, height: node.height, top: 0, left: 0, right: node.width, bottom: node.height }
    },
    contains(other) {
      let current: FakeElement | null = other
      while (current !== null) {
        if (current === node) return true
        current = current.parentElement
      }
      return false
    },
    closest(selector) {
      let current: FakeElement | null = node
      while (current !== null) {
        if (selector.includes('disabled') && current.disabled) return current
        current = current.parentElement
      }
      return null
    },
  }
  for (const child of children) child.parentElement = node
  return node
}

/** A canvas colour map: a CSS colour string → the raw [r,g,b,a] pixels it should resolve to. */
type CanvasColorMap = Record<string, [number, number, number, number]>

interface PageSpec {
  elements: FakeElement[]
  root: FakeElement
  canvasColorMap?: CanvasColorMap
}

/**
 * Build a fake `PwPage` whose `evaluate` runs the probe script against a hand-built DOM and a fake
 * 1×1 canvas. `oklch()`/`color-mix()` strings resolve from `canvasColorMap`; any other string is
 * treated as an illegal value (the fake context leaves `fillStyle` unchanged), matching a real
 * canvas' sentinel behaviour.
 */
function makePage(spec: PageSpec): PwPage {
  const { elements, root, canvasColorMap = {} } = spec
  const SENTINEL = 'rgb(1, 2, 3)'
  const isValidColor = (value: string): boolean =>
    value === SENTINEL || canvasColorMap[value.toLowerCase()] !== undefined || /^rgba?\(/u.test(value)
  const context = {
    _fillStyle: SENTINEL,
    clearRect() {},
    fillRect() {},
    set fillStyle(value: string) {
      if (isValidColor(String(value))) this._fillStyle = String(value)
    },
    get fillStyle(): string {
      return this._fillStyle
    },
    getImageData() {
      const value = this._fillStyle.toLowerCase()
      const mapped = canvasColorMap[value]
      if (mapped !== undefined) {
        return { data: Uint8ClampedArray.from([mapped[0], mapped[1], mapped[2], Math.round(mapped[3] * 255)]) }
      }
      const rgb = /^rgba?\(([^)]+)\)/u.exec(value)
      if (rgb !== null && rgb[1] !== undefined) {
        const parts = rgb[1].split(/[,/\s]+/u).filter((part) => part !== '').map(Number)
        return { data: Uint8ClampedArray.from([parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, Math.round((parts[3] ?? 1) * 255)]) }
      }
      return { data: Uint8ClampedArray.from([0, 0, 0, 0]) }
    },
  }
  const fakeCanvas = { width: 0, height: 0, getContext: () => context }
  const fakeDocument = {
    querySelectorAll: (selector: string) => (selector === '*' ? elements : []),
    documentElement: root,
    createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas : {}),
  }
  const styleOf = (node: FakeElement) => ({
    backgroundImage: node.style.backgroundImage ?? 'none',
    backdropFilter: node.style.backdropFilter ?? 'none',
    filter: node.style.filter ?? 'none',
    mixBlendMode: node.style.mixBlendMode ?? 'normal',
    backgroundColor: node.style.backgroundColor ?? 'rgba(0, 0, 0, 0)',
    opacity: node.style.opacity ?? '1',
    visibility: node.style.visibility ?? 'visible',
    display: node.style.display ?? 'block',
    overflowX: node.style.overflowX ?? 'visible',
    overflowY: node.style.overflowY ?? 'visible',
    textOverflow: node.style.textOverflow ?? 'clip',
    fontSize: node.style.fontSize ?? '16px',
    color: node.style.color ?? 'rgb(0, 0, 0)',
    clip: node.style.clip ?? 'auto',
    clipPath: node.style.clipPath ?? 'none',
    position: node.style.position ?? 'static',
    pointerEvents: node.style.pointerEvents ?? 'auto',
  })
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
      globals.getComputedStyle = (node: FakeElement) => styleOf(node)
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

/** Run the contrast probe over `html > div > span(text)`. */
async function contrastReport(
  divStyle: Style,
  textColor: string,
  map: CanvasColorMap = {},
): Promise<{ findings: number; inconclusive: number }> {
  const span = element('span', { color: textColor }, 'text')
  const div = element('div', divStyle, '', [span])
  const html = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [div])
  const report = await runDomProbes(makePage({ elements: [html, div, span], root: html, canvasColorMap: map }), ['contrast'])
  return { findings: report.findings.length, inconclusive: report.inconclusive.length }
}

test('an ancestor with opacity: 0 is skipped, not reported as a fake 1:1 contrast', async () => {
  const { findings, inconclusive } = await contrastReport({ opacity: '0' }, 'rgb(0, 0, 0)')
  assert.equal(findings, 0, 'text inside a fully transparent subtree is invisible, not low-contrast')
  assert.equal(inconclusive, 0, 'and it is not an unknown either')
})

test('a faded but visible ancestor is still measured', async () => {
  // A guard against a blanket skip: grey text on white is a genuine P1, and must still be found.
  const { findings } = await contrastReport({ opacity: '1' }, 'rgb(200, 200, 200)')
  assert.equal(findings, 1, 'grey-on-white stays a low-contrast finding')
})

test('an opaque background stops the walk before an outer background image', async () => {
  // The text sits on the div's solid white; the html's gradient is hidden behind it, so a naive
  // walk-up would call the whole thing inconclusive. The stop-at-opaque rule keeps it measurable.
  const span = element('span', { color: 'rgb(200, 200, 200)' }, 'text')
  const div = element('div', { backgroundColor: 'rgb(255, 255, 255)' }, '', [span])
  const html = element('html', { backgroundImage: 'linear-gradient(#000, #000)' }, '', [div])
  const report = await runDomProbes(makePage({ elements: [html, div, span], root: html }), ['contrast'])
  assert.equal(report.findings.length, 1, 'the solid background under the text is measured')
  assert.equal(report.inconclusive.length, 0, 'the outer gradient must not force inconclusive')
})

test('text drawn directly on a gradient is inconclusive with a selector clue', async () => {
  const span = element('span', { color: 'rgb(0, 0, 0)' }, 'text')
  const div = element('div', { backgroundImage: 'linear-gradient(#fff, #000)' }, '', [span])
  const html = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [div])
  const report = await runDomProbes(makePage({ elements: [html, div, span], root: html }), ['contrast'])
  assert.equal(report.findings.length, 0)
  assert.equal(report.inconclusive.length, 1)
  assert.match(String(report.inconclusive[0]?.reason ?? ''), /background-image|渐变|图片/u)
  assert.match(String(report.inconclusive[0]?.reason ?? ''), /div/u, 'the selector is named in the sample')
})

test('an oklch() colour is resolved through the canvas to a real contrast', async () => {
  // `oklch(...)` computes to a string rgb() parsing cannot read; the canvas resolves it to a real
  // grey which is low-contrast on white. A sentinel-blind probe would have called it unsupported.
  const { findings, inconclusive } = await contrastReport(
    { backgroundColor: 'rgb(255, 255, 255)' },
    'oklch(0.6 0.02 30)',
    { 'oklch(0.6 0.02 30)': [150, 150, 150, 1] },
  )
  assert.equal(findings, 1, 'the resolved grey is measured as low-contrast')
  assert.equal(inconclusive, 0, 'and is not left inconclusive')
})

test('an illegal colour string is reported unsupported, not read as the sentinel', async () => {
  const { findings, inconclusive } = await contrastReport(
    { backgroundColor: 'rgb(255, 255, 255)' },
    'not-a-real-color',
    {},
  )
  assert.equal(findings, 0)
  assert.equal(inconclusive, 1, 'a value the canvas rejects stays inconclusive')
})

test('disabled controls are exempt from the contrast minimum (WCAG)', async () => {
  const span = element('span', { color: 'rgb(200, 200, 200)' }, 'A')
  const button = element('button', { backgroundColor: 'rgb(255, 255, 255)' }, '', [span], { disabled: true })
  const html = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [button])
  const report = await runDomProbes(makePage({ elements: [html, button, span], root: html }), ['contrast'])
  assert.equal(report.findings.length, 0, 'a disabled control is not held to contrast')
})

test('a decorative symbol with no letters or digits is not a contrast finding', async () => {
  const separator = element('span', { color: 'rgb(220, 220, 220)' }, '—')
  const html = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [separator])
  const report = await runDomProbes(makePage({ elements: [html, separator], root: html }), ['contrast'])
  assert.equal(report.findings.length, 0, 'a separator glyph is not measured')

  // Positive control: the same low contrast on a real word is still reported.
  const word = element('span', { color: 'rgb(220, 220, 220)' }, 'A')
  const html2 = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [word])
  const report2 = await runDomProbes(makePage({ elements: [html2, word], root: html2 }), ['contrast'])
  assert.equal(report2.findings.length, 1)
})

test('aria-hidden watermark text is not a contrast finding', async () => {
  const watermark = element('span', { color: 'rgb(230, 230, 230)' }, 'draft', [], { attributes: { 'aria-hidden': 'true' } })
  const html = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [watermark])
  const report = await runDomProbes(makePage({ elements: [html, watermark], root: html }), ['contrast'])
  assert.equal(report.findings.length, 0, 'aria-hidden decorative text is skipped')
})
