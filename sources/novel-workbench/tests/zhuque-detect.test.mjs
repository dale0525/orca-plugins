/**
 * Zhuque detection: the pure parts.
 *
 * The offset convention is the reason this file exists. The provider reports
 * `position: [start, length]`; reading the second number as an end offset shifts every
 * segment after the first and raises nothing. The first test pins that reading against
 * a response captured from the live endpoint.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { ZHUQUE_LABEL, ratioOf, relocateSegments, relocatedSpan, segmentRecord } from '../../../plugins/novel-workbench/runtime/core/src/zhuque-detect.mjs'

const body = 'A'.repeat(1000) + 'B'.repeat(1000) + 'C'.repeat(1000)

test('position is [start, length], not [start, end]', () => {
  // The live response's second segment: [1000, 1000] over a 3000-character body.
  const record = segmentRecord({ text: 'B'.repeat(1000), label: 1, conf: 0.9, position: [1000, 1000] }, 0, body)
  assert.equal(record.start, 1000)
  assert.equal(record.end, 2000)
  assert.equal(record.text, 'B'.repeat(1000))
  // Reading [1] as an end would have produced end === 1000, an empty span.
  assert.notEqual(record.end, 1000)
})

test('a segment keeps 20 characters of context either side', () => {
  const record = segmentRecord({ text: 'X'.repeat(10), label: 0, conf: 0.1, position: [500, 10] }, 0, body)
  assert.equal(record.before.length, 20)
  assert.equal(record.after.length, 20)
  assert.equal(record.before, body.slice(480, 500))
})

test('a selection detection stores body-absolute offsets', () => {
  const record = segmentRecord({ text: 'abc', label: 1, conf: 0.8, position: [10, 3] }, 200, body)
  assert.equal(record.start, 210)
  assert.equal(record.end, 213)
})

test('label codes map to the three the panel draws', () => {
  assert.equal(segmentRecord({ text: 'x', label: 0, position: [0, 1] }, 0, body).label, ZHUQUE_LABEL.human)
  assert.equal(segmentRecord({ text: 'x', label: 1, position: [0, 1] }, 0, body).label, ZHUQUE_LABEL.ai)
  assert.equal(segmentRecord({ text: 'x', label: 2, position: [0, 1] }, 0, body).label, ZHUQUE_LABEL.suspected)
})

test('an untouched segment keeps its verdict', () => {
  const text = '他拒绝继续背锅。'
  const source = '开头。' + text + '结尾。'
  const record = segmentRecord({ text, label: 1, conf: 0.92, position: [3, text.length] }, 0, source)
  const spans = relocateSegments([record], source)
  assert.equal(spans.length, 1)
  assert.equal(spans[0].revised, false)
  assert.equal(spans[0].label, ZHUQUE_LABEL.ai)
  assert.equal(source.slice(spans[0].start, spans[0].end), text)
})

test('an edited segment is relocated by its neighbours and marked revised', () => {
  const before = '前面这二十来个字是不动的上下文'
  const after = '后面这二十来个字也是不动的'
  const original = '这一段被整段重写了。'
  const record = {
    start: before.length,
    end: before.length + original.length,
    label: 1,
    conf: 0.9,
    text: original,
    before,
    after,
  }
  const rewritten = '作者把这里改成了一句完全不同的话。'
  const edited = before + rewritten + after
  const spans = relocateSegments([record], edited)
  assert.equal(spans.length, 1)
  assert.equal(spans[0].revised, true)
  assert.equal(edited.slice(spans[0].start, spans[0].end), rewritten)
})

test('a segment whose neighbours are gone is dropped, not guessed', () => {
  const record = {
    start: 0,
    end: 5,
    label: 1,
    conf: 0.9,
    text: '旧的一句话',
    before: '完全不存在的上文',
    after: '完全不存在的下文',
  }
  assert.deepEqual(relocateSegments([record], '一份全新的正文'), [])
})

test('an ambiguous segment (same text twice) is dropped rather than picked', () => {
  const text = '他拒绝继续背锅。'
  const record = segmentRecord({ text, label: 1, conf: 0.9, position: [0, text.length] }, 0, text + '中间。' + text)
  const twice = text + '中间。' + text
  assert.deepEqual(relocateSegments([record], twice), [])
})

test('a runaway gap is not claimed as a highlight', () => {
  const record = { start: 0, end: 2, label: 1, conf: 0.9, text: '两字', before: '甲', after: '乙' }
  // 200 characters between the anchors: far past 3x the original length.
  assert.equal(relocatedSpan('甲' + 'x'.repeat(200) + '乙', record), null)
})

test('spans come back in body order', () => {
  const source = '甲甲。' + '乙乙。' + '丙丙。'
  const late = segmentRecord({ text: '丙丙。', label: 1, conf: 0.5, position: [6, 3] }, 0, source)
  const early = segmentRecord({ text: '甲甲。', label: 1, conf: 0.5, position: [0, 3] }, 0, source)
  const spans = relocateSegments([late, early], source)
  assert.deepEqual(spans.map((span) => span.start), [0, 6])
})

test('ratio passes the provider numbers through in panel order', () => {
  assert.deepEqual(ratioOf({ '0': 0.784, '1': 0.074, '2': 0.142 }), { human: 0.784, suspected: 0.142, ai: 0.074 })
  assert.deepEqual(ratioOf(undefined), { human: 0, suspected: 0, ai: 0 })
})
