/**
 * Prose-rhythm probe contract (novel-event-dispatch §11).
 *
 * The probe exists because a revision seat flattened chapter 1's rhythm while
 * making three authorised fact fixes, and nothing in the suite noticed: facts,
 * schema and every test stayed green. Two defects found while building it are
 * frozen here as assertions, because both would silently misreport the very
 * distribution the probe is meant to reveal:
 *
 *   1. Splitting after terminal punctuation stranded the closing quote of
 *      dialogue, inventing 24 one-character "sentences" and dragging the mean
 *      down. A measurement bug that flatters the thing being measured is the
 *      worst kind here — it would have understated the flattening.
 *   2. The probe must never encode a threshold. It reports distributions and the
 *      gap against published prose; a "p90 must exceed N" assertion would repeat
 *      the exact error it exists to catch.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'

import {
  BANDS,
  bodyOf,
  excerptsOf,
  measure,
  paragraphsOf,
  sentencesOf,
  statsOf,
  weigh,
} from '../../../plugins/novel-workbench/runtime/cli/lib/prose-rhythm.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')

test('rhythm: punctuation and whitespace carry no weight', () => {
  assert.equal(weigh('我是牛马'), 4)
  assert.equal(weigh('，。！？…“”'), 0)
  assert.equal(weigh('他说：“好。”'), 3, 'quotes and the colon are not prose weight')
})

test('rhythm: a closing quote never becomes its own sentence', () => {
  const paragraph = '他问：“签不签？”她没有回答。'
  const sentences = sentencesOf(paragraph)
  assert.equal(sentences.length, 2, 'two sentences, not three with a stray quote')
  assert.ok(sentences.every((s) => weigh(s) >= 2), 'no fragment may survive as a sentence')
  assert.ok(sentences[0].endsWith('”'), 'the quote stays with the line it closes')
})

test('rhythm: a dialogue-only line is one sentence, not a pile of fragments', () => {
  const sentences = sentencesOf('“示例主角，你随便打一个电话就行。”')
  assert.equal(sentences.length, 1)
})

test('rhythm: paragraphs exclude headings and block quotes', () => {
  const content = ['---', 'title: x', '---', '', '# 标题', '> 引用', '正文一句。'].join('\n')
  const paragraphs = paragraphsOf(content)
  assert.deepEqual(paragraphs, ['正文一句。'])
  assert.ok(!bodyOf(content).startsWith('---'), 'frontmatter is not part of the body')
})

test('rhythm: stats describe a distribution instead of judging it', () => {
  const stats = statsOf([5, 10, 15, 20])
  assert.equal(stats.n, 4)
  // Upper median by design: the probe reports the observed sample, and for an
  // even count the higher of the two middle values keeps a long sentence visible
  // rather than rounding it away.
  assert.equal(stats.median, 15)
  assert.equal(stats.max, 20)
  assert.equal(stats.bands.length, BANDS.length)
  const total = stats.bands.reduce((sum, band) => sum + band.share, 0)
  assert.ok(Math.abs(total - 1) < 1e-9, 'every length lands in exactly one band')
  assert.ok(!('pass' in stats) && !('ok' in stats), 'no verdict may be part of the result')
})

test('rhythm: sample excerpts come from quoted lines only', () => {
  const content = ['# 样本', '> 这是引用的一行正文，够长。', '普通说明行，不该被当成正文摘录。'].join('\n')
  const excerpts = excerptsOf(content)
  assert.deepEqual(excerpts, ['这是引用的一行正文，够长。'])
})

test('rhythm: the flattened chapter shows the fingerprint it was built to find', () => {
  const chapter = readFileSync(
    resolve(REPO_ROOT, 'tests/fixtures/flattened-chapter-sample.md'),
    'utf8',
  )
  const measured = measure(chapter)
  assert.ok(measured.sentenceStats.n > 100, 'the sample has a real count to measure')
  assert.ok(
    measured.sentenceStats.max < 100,
    'the flattened regression sample has its longest sentence far below the published baseline',
  )
  assert.ok(
    measured.sentenceStats.mean < 25,
    'and its mean sits under the published baseline — this is the regression to watch',
  )
})
