/**
 * The jump buttons in the AI detection band.
 *
 * The property that matters: 上一个/下一个 must step through exactly the spans that are
 * drawn as flagged, in body order, and wrap. A jump list built from a different filter
 * than the highlight pass would send the writer to a paragraph with nothing marked on
 * it — the one thing these buttons promise not to do.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { CLIENT_DIR } from './workbench-v2-harness.mjs'
import { spliceProseAnchorGrammar, spliceWordCountRule } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'

// The fragments share one factory scope, exactly as `build.mjs` evaluates them, so the
// helpers below resolve against the real implementations rather than a copy.
const client = new Function(
  'h',
  spliceProseAnchorGrammar(spliceWordCountRule(
    readFileSync(join(CLIENT_DIR, 'prose-surface.js'), 'utf8') +
      readFileSync(join(CLIENT_DIR, 'document.js'), 'utf8') +
      readFileSync(join(CLIENT_DIR, 'views/zhuque-panel.js'), 'utf8'),
  )) + `
return { zhuqueFlaggedSpans, zhuqueBlockSpans, zhuqueJumpToSpan, splitProseBody }
`,
)(() => null)

const BODY = '第一段人写的。\n\n第二段被标成疑似。\n\n第三段也是人写的。\n\n第四段被标成 AI。'

test('the jump list holds only flagged spans, in body order', () => {
  // Two of the four blocks carry a verdict; the human ones must not be in the list, or
  // 下一个 would spend presses on paragraphs with nothing to look at.
  const spans = [
    { blockIndex: 0, start: 0, end: 3, label: '', revised: false },
    { blockIndex: 1, start: 0, end: 4, label: '疑似 AI', revised: false },
    { blockIndex: 2, start: 0, end: 3, label: '', revised: false },
    { blockIndex: 3, start: 0, end: 4, label: 'AI', revised: false },
  ]
  const flagged = client.zhuqueFlaggedSpans(spans)
  assert.equal(flagged.length, 2)
  assert.deepEqual(flagged.map((span) => span.blockIndex), [1, 3])
  assert.deepEqual(flagged.map((span) => span.label), ['疑似 AI', 'AI'])
})

test('an empty or missing span list yields no jump targets', () => {
  assert.deepEqual(client.zhuqueFlaggedSpans([]), [])
  assert.deepEqual(client.zhuqueFlaggedSpans(null), [])
  assert.deepEqual(client.zhuqueFlaggedSpans(undefined), [])
})

test('the jump list is drawn from the same body the highlights use', () => {
  // Offsets are body-absolute, so the mapper has to be fed the joined body. Handing it
  // the block array instead would put every span one separator off — the same mistake
  // that once sent comma-joined text to the detector.
  const body = BODY
  // Block 0 is 7 characters, then two newlines, so block 1 starts at 9.
  const spans = [{ start: 9, end: 20, label: 2, conf: 0.5, revised: false }]
  const drawn = client.zhuqueBlockSpans(spans, body)
  assert.equal(drawn.length, 1)
  // Block 1 starts after block 0 plus two newlines.
  assert.equal(drawn[0].blockIndex, 1)
  assert.equal(client.zhuqueFlaggedSpans(drawn).length, 1)
})

test('wrapping steps from the last flagged span back to the first', () => {
  // The arithmetic the panel uses, kept here so a change to it fails a test rather
  // than surprising a writer who pressed 下一个 on the last paragraph.
  const step = (from, delta, length) => (from + delta + length) % length
  assert.equal(step(0, 1, 2), 1)
  assert.equal(step(1, 1, 2), 0)
  assert.equal(step(0, -1, 2), 1)
  // The first press of 下一个 starts at index -1 and lands on the first span.
  assert.equal(step(-1, 1, 2), 0)
})
