/**
 * Pure contracts behind the web actions that need no browser: the `select` option decision (empty
 * value, index, label ambiguity), hotkey chord normalization, and the screenshot→viewport frame
 * that clip/full-page captures must not move.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ElementRef } from '../src/core/driver.ts'
import type { PwLocator, PwPage } from '../src/core/playwright-loader.ts'
import { decideSelect, normalizeHotkeyKeys, performAction, type SelectOption } from '../src/core/flow.ts'
import { isViewportCapture, mapShotPoint, nextShotFrame } from '../src/core/shots.ts'

const CHOICES: SelectOption[] = [
  { value: '', label: '-- 请选择 --' },
  { value: '7', label: '北京' },
  { value: '8', label: '上海' },
]

test('decideSelect picks the empty-value option by exact value', () => {
  assert.deepEqual(decideSelect(CHOICES, ''), { by: 'value' })
})

test('decideSelect falls back to an exact label when no value matches', () => {
  assert.deepEqual(decideSelect(CHOICES, '北京'), { by: 'label' })
})

test('decideSelect reports a label that repeats as ambiguous', () => {
  const options: SelectOption[] = [
    { value: 'a', label: 'Same' },
    { value: 'b', label: 'Same' },
  ]
  assert.deepEqual(decideSelect(options, 'Same'), { by: 'ambiguous-label', count: 2 })
})

test('decideSelect reports a total miss rather than silently succeeding', () => {
  assert.deepEqual(decideSelect(CHOICES, '不存在'), { by: 'none' })
})

const ELEMENTS: readonly ElementRef[] = [
  { index: 0, role: 'combobox', name: '地区', selector: 'select#region', ref: '#region', rect: { x: 0, y: 0, width: 10, height: 10 } },
]

/** A fake `<select>` locator: `evaluate` yields the option list, `selectOption` records its call. */
function fakeSelect(options: SelectOption[]): { locator: PwLocator; calls: unknown[] } {
  const calls: unknown[] = []
  const locator = {
    async count() {
      return 1
    },
    first() {
      return locator
    },
    async evaluate() {
      return { select: true, options }
    },
    async selectOption(values: unknown) {
      calls.push(values)
      return []
    },
  }
  return { locator: locator as unknown as PwLocator, calls }
}

function fakePage(locator: PwLocator): PwPage {
  return {
    async content() {
      return ''
    },
    locator() {
      return locator
    },
  } as unknown as PwPage
}

test('select with an empty value selects the empty/placeholder option', async () => {
  const { locator, calls } = fakeSelect(CHOICES)
  await performAction(fakePage(locator), 'select', 0, '', ELEMENTS)
  assert.deepEqual(calls, [{ value: '' }])
})

test('select with an optionIndex selects that position regardless of value', async () => {
  const { locator, calls } = fakeSelect(CHOICES)
  await performAction(fakePage(locator), 'select', 0, undefined, ELEMENTS, 2)
  assert.deepEqual(calls, [{ index: 2 }])
})

test('select rejects an out-of-range optionIndex with the available options', async () => {
  const { locator } = fakeSelect(CHOICES)
  await assert.rejects(
    performAction(fakePage(locator), 'select', 0, undefined, ELEMENTS, 9),
    /optionIndex 9 is out of range/u,
  )
})

test('select on a repeated label fails and points at optionIndex', async () => {
  const options: SelectOption[] = [
    { value: 'a', label: 'Same' },
    { value: 'b', label: 'Same' },
  ]
  const { locator, calls } = fakeSelect(options)
  await assert.rejects(
    performAction(fakePage(locator), 'select', 0, 'Same', ELEMENTS),
    /pass optionIndex to pick one/u,
  )
  assert.deepEqual(calls, [], 'nothing was selected')
})

test('select on a total miss names the available options', async () => {
  const { locator } = fakeSelect(CHOICES)
  await assert.rejects(
    performAction(fakePage(locator), 'select', 0, '不存在', ELEMENTS),
    /available: .*北京/u,
  )
})

test('hotkey normalizes modifiers and common keys, leaving single characters alone', () => {
  assert.deepEqual(normalizeHotkeyKeys(['shift', 'tab']), ['Shift', 'Tab'])
  assert.deepEqual(normalizeHotkeyKeys(['cmd', 'w']), ['Meta', 'w'])
  assert.deepEqual(normalizeHotkeyKeys(['Ctrl', 'Enter']), ['Control', 'Enter'])
  assert.deepEqual(normalizeHotkeyKeys(['control', 'a']), ['Control', 'a'])
  assert.deepEqual(normalizeHotkeyKeys(['alt', 'arrowdown']), ['Alt', 'ArrowDown'])
  assert.deepEqual(normalizeHotkeyKeys(['command', 'pagedown']), ['Meta', 'PageDown'])
  assert.deepEqual(normalizeHotkeyKeys(['option', 'Escape']), ['Alt', 'Escape'])
})

test('only a plain viewport capture may move the coordinate frame', () => {
  assert.equal(isViewportCapture({}), true)
  assert.equal(isViewportCapture({ fullPage: false }), true)
  assert.equal(isViewportCapture({ fullPage: true }), false)
  assert.equal(isViewportCapture({ clip: { x: 0, y: 0, width: 10, height: 10 } }), false)
})

test('a clip or full-page capture leaves the viewport frame untouched', () => {
  const viewportFrame = { width: 1280, height: 800 }
  const afterClip = nextShotFrame(viewportFrame, { viewportOnly: false, shot: { width: 400, height: 200 } })
  assert.deepEqual(afterClip, viewportFrame, 'a clip capture does not pollute the frame')
  const afterFull = nextShotFrame(viewportFrame, { viewportOnly: false, shot: { width: 1440, height: 5406 } })
  assert.deepEqual(afterFull, viewportFrame, 'a full-page capture does not pollute the frame')
})

test('a viewport capture adopts the encoded size, so a screenshot point maps by scale', () => {
  const frame = nextShotFrame({ width: 0, height: 0 }, { viewportOnly: true, shot: { width: 1280, height: 800 } })
  assert.deepEqual(frame, { width: 1280, height: 800 })
  const point = mapShotPoint(640, 400, frame, { width: 1440, height: 900 })
  assert.deepEqual(point, { x: 720, y: 450 })
})

test('after a clip capture the untouched frame still maps points correctly', () => {
  const viewportFrame = { width: 1280, height: 800 }
  const frame = nextShotFrame(viewportFrame, { viewportOnly: false, shot: { width: 400, height: 200 } })
  const point = mapShotPoint(640, 400, frame, { width: 1440, height: 900 })
  assert.deepEqual(point, { x: 720, y: 450 }, 'still uses the viewport frame, not the clip size')
})
