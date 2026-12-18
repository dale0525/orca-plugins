/**
 * The Android driver's pure half, plus the two behaviours that need a stubbed `adb`.
 *
 * The dump is the expensive, flaky part of Android auditing (~2.7s, idle timeouts, contention), so
 * its failure classification, cache/refresh decision, name resolution and swipe fallback are pulled
 * out as pure functions and verified here without a device. `readElements`/`checkExpectation` are
 * then exercised through a stubbed `processes.run`, so a failed dump is proven to degrade to an
 * empty table + `treeError` rather than throwing (which would abort the whole run).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { UxAuditConfig } from '../src/core/config.ts'
import { processes } from '../src/core/process.ts'
import type { ElementRef } from '../src/core/driver.ts'
import {
  AndroidDriver,
  classifyDumpFailure,
  defaultSwipePoint,
  describeDumpFailure,
  elementName,
  parseUiXml,
  pickTextMatch,
  shouldReuseTree,
  touchTargetThresholdDp,
} from '../src/drivers/android.ts'

const CALL = { signal: new AbortController().signal }

function element(overrides: Partial<ElementRef> & { index: number; name: string }): ElementRef {
  return {
    role: 'button',
    selector: `#n${overrides.index}`,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    ...overrides,
  }
}

const DUMP_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" content-desc="搜索" resource-id="com.example.app:id/search" class="android.widget.ImageButton" clickable="true" enabled="true" focusable="true" focused="false" bounds="[0,0][100,100]" />
  <node index="1" text="确定" content-desc="" resource-id="com.example.app:id/ok" class="android.widget.Button" clickable="true" enabled="true" focusable="true" focused="false" bounds="[0,100][100,200]" />
</hierarchy>
UI hierchary dumped to: /dev/tty
`

/** A stub that answers `uiautomator dump` and counts how many times it was asked. */
function stubDump(stdout: string): { restore: () => void; calls: () => number } {
  const original = processes.run
  let calls = 0
  processes.run = async (_command, args) => {
    if (args.includes('uiautomator') && args.includes('dump')) {
      calls += 1
      return { stdout: Buffer.from(stdout), stderr: '' }
    }
    return { stdout: Buffer.from(''), stderr: '' }
  }
  return { restore: () => { processes.run = original }, calls: () => calls }
}

function makeDriver(): AndroidDriver {
  return new AndroidDriver({
    config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
    logger: { info() {}, warn() {} },
  })
}

test('parseUiXml reads content-desc, including a node clickable only via its description', () => {
  const nodes = parseUiXml(DUMP_XML)
  assert.equal(nodes.length, 2)
  const search = nodes[0]
  assert.ok(search !== undefined)
  assert.equal(search.text, '')
  assert.equal(search.contentDesc, '搜索')
  assert.equal(search.resourceId, 'com.example.app:id/search')
  assert.equal(search.clickable, true)
  // Trailing "UI hierchary dumped to:" line after </hierarchy> must not break parsing.
  const ok = nodes[1]
  assert.ok(ok !== undefined)
  assert.equal(ok.text, '确定')
  assert.equal(ok.contentDesc, '')
})

test('elementName prefers text, then content-desc, then resource-id', () => {
  assert.equal(elementName({ text: 'A', contentDesc: 'B', resourceId: 'r' }), 'A')
  assert.equal(elementName({ text: '', contentDesc: 'B', resourceId: 'r' }), 'B')
  assert.equal(elementName({ text: '', contentDesc: '', resourceId: 'r' }), 'r')
})

test('pickTextMatch prefers an exact interactive control over explanatory copy', () => {
  const elements = [
    element({ index: 0, name: '点击登录按钮继续', interactive: false }),
    element({ index: 1, name: '登录', interactive: true }),
  ]
  // Plain `includes` would return the caption at index 0; the priority must pick the button.
  assert.equal(pickTextMatch(elements, '登录')?.index, 1)
})

test('pickTextMatch: exact beats an interactive substring', () => {
  const elements = [
    element({ index: 0, name: '登录', interactive: false }),
    element({ index: 1, name: '去登录', interactive: true }),
  ]
  assert.equal(pickTextMatch(elements, '登录')?.index, 0)
})

test('pickTextMatch: interactive substring beats a plain contains', () => {
  const elements = [
    element({ index: 0, name: '订单详情', interactive: false }),
    element({ index: 1, name: '立即预订', interactive: true }),
  ]
  assert.equal(pickTextMatch(elements, '订')?.index, 1)
})

test('pickTextMatch returns undefined when nothing matches', () => {
  assert.equal(pickTextMatch([element({ index: 0, name: '甲' })], '乙'), undefined)
})

test('classifyDumpFailure separates idle, contention, connection, empty and unknown', () => {
  assert.equal(classifyDumpFailure('ERROR: could not get idle state.'), 'idle')
  assert.equal(classifyDumpFailure('uiautomator: another instance is running'), 'contention')
  assert.equal(classifyDumpFailure('error: device offline'), 'connection')
  assert.equal(classifyDumpFailure('adb: no devices/emulators found'), 'connection')
  assert.equal(classifyDumpFailure(''), 'empty')
  assert.equal(classifyDumpFailure('   \n  '), 'empty')
  assert.equal(classifyDumpFailure('ERROR: something unexpected'), 'unknown')
})

test('describeDumpFailure never mistakes an empty hierarchy for a real empty page', () => {
  assert.ok(describeDumpFailure('idle').includes('could not get idle state'))
  assert.ok(describeDumpFailure('empty').includes('并非页面真实 0 元素'))
  assert.ok(describeDumpFailure('connection').length > 0)
  assert.ok(describeDumpFailure('contention').length > 0)
  assert.ok(describeDumpFailure('unknown').length > 0)
})

test('defaultSwipePoint is the screen centre', () => {
  assert.deepEqual(defaultSwipePoint({ effWidth: 1080, effHeight: 2340 }), { x: 540, y: 1170 })
  assert.deepEqual(defaultSwipePoint({ effWidth: 800, effHeight: 600 }), { x: 400, y: 300 })
})

test('touchTargetThresholdDp defaults to 48 and honours an override', () => {
  assert.equal(touchTargetThresholdDp(), 48)
  assert.equal(touchTargetThresholdDp({}), 48)
  assert.equal(touchTargetThresholdDp({ minTouchTargetDp: 44 }), 44)
})

test('shouldReuseTree: refresh always forces a re-dump', () => {
  assert.equal(shouldReuseTree(false, true, false), true)
  assert.equal(shouldReuseTree(false, true, true), false)
  assert.equal(shouldReuseTree(true, true, false), false)
  assert.equal(shouldReuseTree(false, false, false), false)
})

test('readElements caches the dump unless refresh is requested', async () => {
  const stub = stubDump(DUMP_XML)
  try {
    const driver = makeDriver()
    const first = await driver.readElements(CALL)
    assert.equal(first.elements.length, 2)
    assert.equal(first.elements[0]?.name, '搜索', 'content-desc is used when text is empty')

    await driver.readElements(CALL)
    assert.equal(stub.calls(), 1, 'a second read reuses the cache')

    await driver.readElements(CALL, { refresh: true })
    assert.equal(stub.calls(), 2, 'refresh forces a fresh dump')
  } finally {
    stub.restore()
  }
})

test('a failed dump degrades to an empty table + treeError instead of throwing', async () => {
  const stub = stubDump('ERROR: could not get idle state.')
  try {
    const driver = makeDriver()
    const snapshot = await driver.readElements(CALL)
    assert.equal(snapshot.elements.length, 0)
    assert.ok(snapshot.treeError !== undefined && snapshot.treeError.includes('could not get idle state'))
    assert.equal(snapshot.treeSparse, undefined, 'a failed dump is not a sparse tree')
  } finally {
    stub.restore()
  }
})

test('checkExpectation fails loudly on a missing tree, naming the foreground-window limit', async () => {
  const stub = stubDump('')
  try {
    const driver = makeDriver()
    const reason = await driver.checkExpectation({ visible: '任意文案' }, CALL)
    assert.ok(reason !== undefined)
    assert.ok(reason.includes('元素树读取失败'), 'the treeError surfaces, not a silent pass')
    assert.ok(reason.includes('当前仅能读取前台活跃窗口'))
  } finally {
    stub.restore()
  }
})

test('a failing refresh after a good dump keeps the stale tree and does not throw', async () => {
  const good = stubDump(DUMP_XML)
  const driver = makeDriver()
  try {
    const first = await driver.readElements(CALL)
    assert.equal(first.elements.length, 2)
  } finally {
    good.restore()
  }
  const bad = stubDump('ERROR: could not get idle state.')
  try {
    const degraded = await driver.readElements(CALL, { refresh: true })
    assert.equal(degraded.stale, true)
    assert.equal(degraded.elements.length, 2, 'the previous tree is reused')
    assert.ok(degraded.treeError !== undefined)
  } finally {
    bad.restore()
  }
})
