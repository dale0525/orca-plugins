/**
 * Function-word density probe.
 *
 * The probe exists because a diagnosis was once run against four hand-picked
 * samples, all of which happened to sit high in their distributions, and
 * produced the opposite of the truth. The regression that matters most here is
 * therefore the baseline itself: it must span the whole corpus, and the
 * percentile must be computed over all of it.
 */

import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'

import {
  DIMENSIONS,
  FLOORS,
  corpusPassRate,
  corpusRates,
  floorsOf,
  hanCount,
  percentile,
  ratesOf,
} from '../../../plugins/novel-workbench/runtime/cli/lib/prose-function-words.mjs'

// The dev suite measures an original synthetic corpus checked into the test
// fixtures. The plugin keeps its own `DEFAULT_SAMPLE_ROOT` inside its tree;
// this test passes the corpus explicitly so no private sample library is needed.
const SAMPLE_ROOT = resolve(import.meta.dirname, 'fixtures/synthetic-samples')

test('function-words: only Han characters count as the denominator', () => {
  assert.equal(hanCount('我是牛马'), 4)
  assert.equal(hanCount('，。！？…“”abc123'), 0)
  assert.equal(hanCount('他说：好。'), 3, 'the colon and full stop are not Han characters')
})

test('function-words: each dimension is measured per 1000 Han characters', () => {
  // 他的盒子里装了东西 -> 9 Han characters, one hit each for 他的 / 子 / 了
  const r = ratesOf('他的盒子里装了东西')
  assert.equal(Math.round(r.possessive), 111, 'one 他的 in nine Han characters')
  assert.equal(Math.round(r.suffix), 111, 'one 子 in nine Han characters')
  assert.equal(Math.round(r.aspect), 111, 'one 了 in nine Han characters')
})

test('function-words: a compressed passage scores below a spoken one', () => {
  const compressed = ratesOf('房本上只有她一人的名字。定金悄然进了私人腰包。带走的是个人债权。我不会签。')
  const spoken = ratesOf('房本上只写了她一个人的名字。定金悄悄进了他自己的腰包。钱我带走，算我个人借给他的。我不会签的。')
  // The corpus-level claim is that all four rise. In this short pair the
  // suffix and particle counts happen to be zero on both sides, so assert the
  // two that the passage actually exercises, plus the direction on all four.
  assert.ok(spoken.aspect > compressed.aspect, 'aspect density rises')
  assert.ok(spoken.possessive > compressed.possessive, 'possessive density rises')
  assert.ok(spoken.suffix >= compressed.suffix, 'suffix density does not fall')
  assert.ok(spoken.particle >= compressed.particle, 'particle density does not fall')
})

test('function-words: percentile interpolates rather than picking a neighbour', () => {
  const v = [0, 1, 2, 3, 4]
  assert.equal(percentile(v, 0.5), 2)
  assert.equal(percentile(v, 0.25), 1)
  assert.equal(percentile(v, 0.1), 0.4)
  assert.equal(percentile([], 0.5), 0)
})

test('function-words: the baseline spans the whole corpus, not a hand-picked few', () => {
  const corpus = corpusRates(SAMPLE_ROOT)
  assert.ok(corpus.length >= 50, 'baseline must cover the full sample library, got ' + corpus.length)
  for (const c of corpus) {
    for (const d of DIMENSIONS) {
      assert.ok(Number.isFinite(c[d.key]) && c[d.key] >= 0, d.key + ' must be a non-negative finite density')
    }
  }
})

test('function-words: the p10 floor is a corpus floor, not an invented cap', () => {
  const corpus = corpusRates(SAMPLE_ROOT)
  const floors = floorsOf(corpus, 0.1)
  const pass = corpusPassRate(corpus, floors)
  assert.equal(pass.total, corpus.length)
  assert.ok(pass.ok / pass.total > 0.6, 'most corpus samples must clear the floor, got ' + pass.ok + '/' + pass.total)
  assert.ok(pass.ok / pass.total < 1, 'the floor must still exclude some corpus samples')
})

test('function-words: a joint p25 floor is too strict to be a gate', () => {
  // Frozen here because it was the first design and the data rejected it:
  // the four dimensions trade off, so demanding all four at p25 fails most
  // corpus prose. If this assertion ever flips, the corpus changed and
  // the p10 choice needs re-deriving.
  const corpus = corpusRates(SAMPLE_ROOT)
  const pass = corpusPassRate(corpus, floorsOf(corpus, 0.25))
  assert.ok(pass.ok / pass.total < 0.5, 'joint p25 must still fail most corpus samples, got ' + pass.ok + '/' + pass.total)
})

test('function-words: floors rise with the percentile', () => {
  const corpus = corpusRates(SAMPLE_ROOT)
  const p10 = floorsOf(corpus, 0.1)
  const p50 = floorsOf(corpus, 0.5)
  for (const d of DIMENSIONS) {
    assert.ok(p10[d.key] < p50[d.key], d.key + ' floor must rise from p10 to p50')
  }
})

test('function-words: named floors stay in step with the exported table', () => {
  assert.deepEqual(Object.keys(FLOORS).sort(), ['p10', 'p25', 'p50'])
  assert.equal(FLOORS.p25, 0.25)
})
