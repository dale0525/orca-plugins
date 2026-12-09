/**
 * Detection highlights over the prose surface.
 *
 * The property this file exists to protect: wrapping prose in a highlight span must not
 * change what the surface serializes to. `readProse` is what the save writes and what
 * the detector is sent, so a span that leaked into either would corrupt the document or
 * shift every offset after it.
 *
 * The range mapping cannot be tested here — the fake DOM has no Range and no text nodes
 * to sit in — so `applyProseHighlight` is only checked for being harmless without one.
 * The real mapping is verified in a browser, which is the only place it exists.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { CLIENT_DIR, fakeProseRegion } from './workbench-v2-harness.mjs'
import { spliceProseAnchorGrammar, spliceWordCountRule } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'

// The client fragments are concatenated and evaluated as one script, not imported as a
// module — `build.mjs` serves them that way and the tests read them the same way. The
// word-count and anchor-grammar slots are spliced exactly as the build splices them, or
// the functions below would run against a different marker grammar than the browser's.
const surface = new Function(
  'h',
  spliceProseAnchorGrammar(spliceWordCountRule(
    readFileSync(join(CLIENT_DIR, 'prose-surface.js'), 'utf8') +
      readFileSync(join(CLIENT_DIR, 'document.js'), 'utf8'),
  )) + `
return { readProse, blockVisibleText, rangeFromBlockOffsets, clearProseHighlights, applyProseHighlight, PROSE_HIGHLIGHT_CLASS, splitProseBody, joinProseBody, shouldDrawProseSpan }
`,
)(() => null)

/** A block element holding the given children, in the shape the surface uses. */
function fakeBlock(children) {
  const block = {
    nodeType: 1,
    tagName: 'P',
    attributes: { 'data-dn-block': 'paragraph' },
    children: [],
    childNodes: [],
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null },
    setAttribute(name, value) { this.attributes[name] = value },
  }
  block.children = children
  block.childNodes = children
  children.forEach((child) => { child.parentNode = block })
  return block
}

/** A text node. */
function fakeText(value) {
  return { nodeType: 3, nodeValue: value, parentNode: null }
}

/** A chip, which the reader skips and the detector never sees. */
function fakeChip() {
  const chip = fakeBlock([])
  chip.tagName = 'SPAN'
  chip.attributes = { 'data-dn-anchor': 'char', 'data-dn-anchor-id': 'chen_xu', 'data-dn-anchor-label': '陈叙' }
  return chip
}

/** A soft line break. */
function fakeBreak() {
  const br = fakeBlock([])
  br.tagName = 'BR'
  br.attributes = {}
  return br
}

/** A surface holding the given blocks. */
function fakeSurface(blocks) {
  const root = fakeBlock([])
  root.tagName = 'DIV'
  root.attributes = {}
  root.children = blocks
  root.childNodes = blocks
  blocks.forEach((block) => { block.parentNode = root })
  return root
}

test('a chip contributes no characters and a break contributes one', () => {
  const block = fakeBlock([fakeText('他'), fakeChip(), fakeText('拒绝了'), fakeBreak(), fakeText('转身就走')])
  assert.equal(surface.blockVisibleText(block), '他拒绝了\n转身就走')
})

test('a highlight span does not change what the surface serializes to', () => {
  const plain = fakeSurface([fakeBlock([fakeText('他拒绝了。')])])
  const wrapped = fakeSurface([
    fakeBlock([(() => {
      const mark = fakeBlock([fakeText('他拒绝了。')])
      mark.tagName = 'SPAN'
      mark.attributes = { class: 'dn-prose-highlight', 'data-dn-highlight-id': 's1', 'data-dn-highlight-revised': 'false' }
      return mark
    })()]),
  ])
  assert.deepEqual(surface.readProse(wrapped), surface.readProse(plain))
  assert.deepEqual(surface.readProse(wrapped), ['他拒绝了。'])
})

test('a span carrying data-dn-anchor is NOT transparent, which is why a highlight must not carry it', () => {
  // The negative half of the property above: the transparency comes from the span being
  // an ordinary element, not from it being a span.
  const mark = fakeBlock([fakeText('他拒绝了。')])
  mark.tagName = 'SPAN'
  mark.attributes = { class: 'dn-prose-highlight', 'data-dn-anchor': 'char', 'data-dn-anchor-id': 'x' }
  assert.notDeepEqual(surface.readProse(fakeSurface([fakeBlock([mark])])), ['他拒绝了。'])
})

test('clearing highlights on a surface without any is a no-op', () => {
  const region = fakeProseRegion(['他拒绝了。'])
  assert.equal(surface.clearProseHighlights(region), 0)
  assert.deepEqual(surface.readProse(region), ['他拒绝了。'])
})

test('marking is a no-op without a browser Range rather than a crash', () => {
  // The fake DOM has no document.createRange. A view rendering under test must not throw
  // just because a stored verdict exists.
  const region = fakeProseRegion(['他拒绝了。'])
  assert.equal(surface.applyProseHighlight(region, [{ blockIndex: 0, start: 0, end: 5, id: 's1', revised: false }]), 0)
  assert.deepEqual(surface.readProse(region), ['他拒绝了。'])
})

test('a bare text node is read as prose, not as an empty block', () => {
  // The failure this pins: walking the node's children reports zero characters for a
  // paragraph full of prose, so a marking pass over a freshly written event found
  // nothing to mark and drew nothing — with no error anywhere.
  const text = fakeText('他拒绝继续背锅，把证据留在了抽屉里。')
  assert.equal(surface.blockVisibleText(text), '他拒绝继续背锅，把证据留在了抽屉里。')
})

test('a bare text node counts as a block, as it does for readProse', () => {
  // An event written from empty puts its first characters directly under the editable
  // root. readProse reads that as a paragraph, so a marking pass that counted elements
  // only would shift every block index by one on exactly those documents.
  const text = fakeText('他拒绝了。')
  const region = fakeSurface([])
  region.children = [text]
  region.childNodes = [text]
  text.parentNode = region
  assert.deepEqual(surface.readProse(region), ['他拒绝了。'])
  // Without a Range in this DOM the call is a no-op, but it must reach the block
  // rather than bail out on `blockIndex 0` being an element check.
  assert.equal(surface.applyProseHighlight(region, [{ blockIndex: 0, start: 0, end: 5, id: 's1', revised: false }]), 0)
})

test('a verdict label is a note, not prose, so the serialization ignores it', () => {
  // The label holds no text of its own and must contribute nothing to the body. It
  // cannot borrow `data-dn-anchor` to achieve that: the anchor kinds are a closed set
  // validated against the document, and a fabricated kind is written into the file as a
  // literal marker — `〖flag:zq0〗` — corrupting the manuscript and shifting every
  // offset after it.
  const block = fakeBlock([(() => {
    const label = fakeBlock([])
    label.tagName = 'SPAN'
    label.attributes = { class: 'dn-prose-flag-label', 'data-dn-highlight-label': 'AI' }
    return label
  })(), fakeText('他拒绝了。')])
  assert.deepEqual(surface.readProse(fakeSurface([block])), ['他拒绝了。'])
})

test('an offset range outside the block yields no range', () => {
  const block = fakeBlock([fakeText('短')])
  assert.equal(surface.rangeFromBlockOffsets(block, 0, 99), null, 'past the end is refused, not clamped')
  assert.equal(surface.rangeFromBlockOffsets(block, 3, 3), null, 'an empty range draws nothing')
})

test('blocks rejoin into a body with blank lines, not the commas String(array) makes', () => {
  // The failure this pins: `String(readProse(root))` — passing the block ARRAY where a
  // string was expected — joins on commas. The text sent to the detector then reads
  // 「…回到示例公寓。,步伐刚迈进玄关…」, so the provider scored prose that had been
  // rewritten between the paragraphs it was asked to judge. Nothing errored: the
  // request succeeded and the verdict looked plausible.
  const blocks = ['把示例律师上车送走，示例主角回到示例公寓。', '步伐刚迈进玄关。']
  assert.equal(surface.joinProseBody({ lead: '', trail: '', blocks }), blocks.join('\n\n'))
  assert.notEqual(String(blocks), surface.joinProseBody({ lead: '', trail: '', blocks }))
})

test('a body survives a split-then-rejoin round trip', () => {
  const body = '第一段。\n\n第二段。\n\n第三段。'
  const parts = surface.splitProseBody(body)
  assert.deepEqual(parts.blocks, ['第一段。', '第二段。', '第三段。'])
  assert.equal(surface.joinProseBody(parts), body)
})

test('a span with no verdict is not drawn, only the flagged ones are', () => {
  // The failure this pins: `applyProseHighlight` drew every span it was handed and let
  // the label decide only whether to add a chip. So a human paragraph — the 82% of the
  // body the detector cleared — got a highlight of its own, and the writer saw the
  // first paragraph marked as if it were AI. A highlight is a claim; only a flagged
  // span makes it.
  const flagged = { blockIndex: 0, start: 0, end: 4, id: 'a', revised: false, label: '疑似 AI' }
  const human = { blockIndex: 1, start: 0, end: 4, id: 'b', revised: false, label: '' }
  assert.equal(surface.shouldDrawProseSpan(flagged), true)
  assert.equal(surface.shouldDrawProseSpan(human), false)
})
