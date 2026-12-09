// Scale tier contract.
//
// The tiers used to be display strings, so "200 万+ 字" could not be checked
// against anything and the volume recommendation silently disagreed with the
// declared range. These assertions hold the purely numeric form in place.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadInceptionCatalogue } from './inception-harness.mjs'

const { SCALE_SUGGESTIONS, SCALES_BY_ID, scaleById, scaleNoteFor, volumesRangeFor } = loadInceptionCatalogue()

test('there are exactly five tiers, in ascending order, uniquely keyed', () => {
  assert.deepEqual(SCALE_SUGGESTIONS.map((scale) => scale.id), ['short', 'medium', 'standard', 'epic', 'saga'])
  assert.equal(Object.keys(SCALES_BY_ID).length, 5)
  for (const scale of SCALE_SUGGESTIONS) {
    assert.equal(SCALES_BY_ID[scale.id], scale)
    assert.equal(scaleById(scale.id).id, scale.id)
  }
  assert.equal(scaleById('nope'), undefined)
})

test('minWords and maxWords are finite numbers with min < max', () => {
  for (const scale of SCALE_SUGGESTIONS) {
    assert.equal(Number.isFinite(scale.minWords), true, `${scale.id}.minWords must be a finite number`)
    assert.equal(Number.isFinite(scale.maxWords), true, `${scale.id}.maxWords must be a finite number`)
    assert.ok(scale.minWords < scale.maxWords, `${scale.id}: ${scale.minWords} < ${scale.maxWords}`)
    // No display string may stand in for a number (preamble).
    assert.equal(typeof scale.minWords, 'number')
    assert.equal(typeof scale.maxWords, 'number')
  }
})

test('volumesRange is ordered and the recommendation sits inside it', () => {
  for (const scale of SCALE_SUGGESTIONS) {
    const [min, max] = scale.volumesRange
    assert.equal(min <= max, true, `${scale.id}.volumesRange must be ordered`)
    assert.equal(Number.isInteger(scale.volumes), true, `${scale.id}.volumes must be an integer`)
    assert.ok(
      scale.volumes >= min && scale.volumes <= max,
      `${scale.id}: recommended ${scale.volumes} must lie within ${min}-${max}`,
    )
  }
})

test('perVolumeWords is a pair, except for short', () => {
  for (const scale of SCALE_SUGGESTIONS) {
    if (scale.id === 'short') {
      assert.equal(scale.perVolumeWords, null)
      assert.equal(scale.productCheckExempt, true)
      continue
    }
    assert.ok(Array.isArray(scale.perVolumeWords), `${scale.id}.perVolumeWords must be a pair`)
    assert.equal(scale.perVolumeWords.length, 2)
    assert.equal(scale.perVolumeWords[0] <= scale.perVolumeWords[1], true)
    assert.equal(scale.productCheckExempt, false)
  }
})

test('coverageNote explains the arithmetic of its own tier', () => {
  for (const scale of SCALE_SUGGESTIONS) {
    assert.equal(typeof scale.coverageNote, 'string', `${scale.id}.coverageNote must be present`)
    assert.ok(scale.coverageNote.trim().length > 0, `${scale.id}.coverageNote must be non-empty`)
  }
})

test('only saga is open ended', () => {
  for (const scale of SCALE_SUGGESTIONS) {
    assert.equal(scale.openEnded, scale.id === 'saga', `${scale.id}.openEnded`)
  }
})

test('the numeric values are the ones the plan froze', () => {
  assert.deepEqual(
    SCALE_SUGGESTIONS.map((scale) => [scale.id, scale.minWords, scale.maxWords, scale.volumesRange, scale.volumes, scale.perVolumeWords, scale.volumeMode]),
    [
      ['short', 0, 10, [1, 1], 1, null, 'flat'],
      ['medium', 30, 50, [2, 3], 3, [15, 17], 'custom'],
      ['standard', 80, 120, [4, 5], 4, [20, 25], 'custom'],
      ['epic', 200, 300, [8, 8], 8, [25, 38], 'custom'],
      ['saga', 300, 500, [10, 12], 10, [30, 42], 'custom'],
    ],
  )
})

test('every tier except short can cover its own declared range', () => {
  // The plan treats this as a human review item rather than a machine gate,
  // because "the recommendation must contain the range" would reject a legal
  // 4 × 22 万 standard plan. It is still worth asserting that the frozen values
  // actually cover, or the table in would be fiction.
  for (const scale of SCALE_SUGGESTIONS) {
    if (scale.productCheckExempt) continue
    const [minVolumes, maxVolumes] = scale.volumesRange
    const [minPer, maxPer] = scale.perVolumeWords
    assert.ok(minVolumes * minPer <= scale.minWords, `${scale.id}: floor ${minVolumes * minPer} <= ${scale.minWords}`)
    assert.ok(maxVolumes * maxPer >= scale.maxWords, `${scale.id}: ceiling ${maxVolumes * maxPer} >= ${scale.maxWords}`)
  }
})

test('saga carries an explicit mid-run failure warning', () => {
  const saga = scaleById('saga')
  assert.equal(typeof saga.note, 'string')
  // The note must warn, not merely describe length: R7 is that the tier invites
  // padding, so the copy has to name the failure mode.
  assert.match(saga.note, /力量膨胀|地图空转|天花板/, 'saga must warn about its real failure mode')
  // No other tier may borrow the risk language: R7 is specifically that a longer
  // tier must not read as "longer is better".
  for (const scale of SCALE_SUGGESTIONS) {
    if (scale.id === 'saga') continue
    assert.equal(/力量膨胀|地图空转/.test(scale.note || ''), false, `${scale.id} must not carry the saga risk note`)
  }
})

test('helpers expose the tier in one place', () => {
  assert.equal(scaleNoteFor('standard'), '标准长篇 · 80–120 万字')
  assert.equal(scaleNoteFor('missing'), '')
  assert.deepEqual(volumesRangeFor('saga'), [10, 12])
  assert.equal(volumesRangeFor('missing'), null)
  // The helper must hand back a copy: a caller mutating it must not rewrite the
  // catalogue for every later reader.
  const range = volumesRangeFor('epic')
  range[0] = 99
  assert.deepEqual(scaleById('epic').volumesRange, [8, 8])
})
