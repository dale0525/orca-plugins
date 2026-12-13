/**
 * The DOM probe's contrast walk, run against a hand-built DOM.
 *
 * `domProbeScript` is serialised into the page, so it is exercised through `runDomProbes` with a
 * page whose `evaluate` calls the script directly against fake globals. That keeps the real
 * ancestor-opacity logic under test without a browser.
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
  getAttribute(name: string): string | null
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; top: number; left: number; right: number; bottom: number }
  contains(other: FakeElement): boolean
}

function element(tag: string, style: Style, text = '', children: FakeElement[] = []): FakeElement {
  const node: FakeElement = {
    tagName: tag.toUpperCase(),
    parentElement: null,
    childNodes: text === '' ? [] : [{ nodeType: 3, textContent: text }],
    style,
    textContent: text,
    scrollWidth: 100,
    clientWidth: 100,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 }),
    contains: (other) => other === node || children.includes(other),
  }
  for (const child of children) child.parentElement = node
  return node
}

/** Run the real probe script over a DOM of `html > div(opacity) > span(text colour)`. */
async function contrastReport(divOpacity: string, textColor: string): Promise<{ findings: number; inconclusive: number }> {
  const span = element('span', { color: textColor }, 'text')
  const div = element('div', { opacity: divOpacity }, '', [span])
  const html = element('html', { backgroundColor: 'rgb(255, 255, 255)' }, '', [div])
  const all = [html, div, span]
  const documentElement = html

  const page = {
    async evaluate(script: (arg: unknown) => unknown, arg: unknown) {
      const globals = globalThis as unknown as {
        document?: unknown
        getComputedStyle?: unknown
        window?: unknown
      }
      const previous = { document: globals.document, getComputedStyle: globals.getComputedStyle, window: globals.window }
      globals.document = {
        querySelectorAll: (selector: string) => (selector === '*' ? all : []),
        documentElement,
      }
      globals.window = { innerWidth: 1280, innerHeight: 800 }
      globals.getComputedStyle = (node: FakeElement) => ({
        backgroundImage: 'none',
        backdropFilter: 'none',
        filter: 'none',
        mixBlendMode: 'normal',
        backgroundColor: node.style.backgroundColor ?? 'rgba(0, 0, 0, 0)',
        opacity: node.style.opacity ?? '1',
        visibility: 'visible',
        display: 'block',
        overflowX: 'visible',
        textOverflow: 'clip',
        fontSize: '16px',
        color: node.style.color ?? 'rgb(0, 0, 0)',
      })
      try {
        return script(arg)
      } finally {
        globals.document = previous.document
        globals.getComputedStyle = previous.getComputedStyle
        globals.window = previous.window
      }
    },
  } as unknown as PwPage

  const report = await runDomProbes(page, ['contrast'])
  return { findings: report.findings.length, inconclusive: report.inconclusive.length }
}

test('an ancestor with opacity: 0 is skipped, not reported as a fake 1:1 contrast', async () => {
  const { findings, inconclusive } = await contrastReport('0', 'rgb(0, 0, 0)')
  assert.equal(findings, 0, 'text inside a fully transparent subtree is invisible, not low-contrast')
  assert.equal(inconclusive, 0, 'and it is not an unknown either')
})

test('a faded but visible ancestor is still measured', async () => {
  // A guard against a blanket skip: grey text on white is a genuine P1, and must still be found.
  const { findings } = await contrastReport('1', 'rgb(200, 200, 200)')
  assert.equal(findings, 1, 'grey-on-white stays a low-contrast finding')
})
