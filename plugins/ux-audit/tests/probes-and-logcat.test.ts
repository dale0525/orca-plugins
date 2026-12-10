/**
 * The pure halves of the probe layer: geometry over a native control tree, the logcat filter, and
 * the two focus heuristics (keyboard trap and missing focus ring) that have no browser in them.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ControlNode } from '../src/core/probes/geometry.ts'
import {
  DEFAULT_OVERLAP_RATIO,
  DEFAULT_TOLERANCE,
  inconclusiveFor,
  probeOverflow,
  probeOverlap,
  rectFromFrame,
} from '../src/core/probes/geometry.ts'
import { logFindings, parseLogLine } from '../src/core/probes/logcat.ts'
import { compareFocusStyles, detectTrap } from '../src/core/probes.ts'

const POLICY = {
  menuRoles: ['AXMenuBar', 'AXMenuBarItem'],
  containerRoles: ['AXStaticText'],
  tolerance: DEFAULT_TOLERANCE,
  overlapRatio: DEFAULT_OVERLAP_RATIO,
}

function node(overrides: Partial<ControlNode> & { index: number }): ControlNode {
  return {
    role: 'AXButton',
    label: `node-${overrides.index}`,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    interactive: true,
    ...overrides,
  }
}

test('rectFromFrame subtracts the window origin before scaling', () => {
  const rect = rectFromFrame(
    { x: 285, y: 130, width: 100, height: 100 },
    { x: 85, y: 30, width: 1835, height: 1050 },
    1279,
    732,
  )
  // (285-85)*0.697 ≈ 139.4 ; (130-30)*0.697 ≈ 69.7
  assert.ok(Math.abs(rect.x - 139.4) < 1)
  assert.ok(Math.abs(rect.y - 69.7) < 1)
})

test('a control inside the window does not overflow once the origin is subtracted', () => {
  const window = { x: 515, y: 230, width: 975, height: 650 }
  const mapped = rectFromFrame({ x: 1000, y: 300, width: 300, height: 60 }, window, 1280, 853)
  const inside = node({ index: 0, rect: mapped })
  assert.equal(probeOverflow([inside], 1280, 853, POLICY).findings.length, 0)
  // Reverse check: the un-offset frame does overflow, so the subtraction is load-bearing.
  const naive = node({ index: 0, rect: { x: 1000, y: 300, width: 300, height: 60 } })
  assert.equal(probeOverflow([naive], 1280, 853, POLICY).findings.length, 1)
})

test('two interactive siblings overlapping more than 20% are a P0', () => {
  const nodes = [
    node({ index: 0, label: 'a', rect: { x: 20, y: 20, width: 200, height: 60 } }),
    node({ index: 1, label: 'b', rect: { x: 40, y: 40, width: 200, height: 60 } }),
  ]
  const report = probeOverlap(nodes, POLICY)
  assert.equal(report.findings.length, 1)
  assert.equal(report.findings[0]?.severity, 'P0')
})

test('a parent and its child are not reported as overlapping', () => {
  const nodes = [
    node({ index: 0, role: 'AXGroup', rect: { x: 0, y: 0, width: 300, height: 300 } }),
    node({ index: 1, rect: { x: 50, y: 50, width: 100, height: 40 }, parentIndex: 0 }),
  ]
  assert.equal(probeOverlap(nodes, POLICY).findings.length, 0)
})

test('a menu bar above the frame is excluded from overflow', () => {
  const nodes = [node({ index: 0, role: 'AXMenuBarItem', rect: { x: 10, y: -20, width: 40, height: 24 } })]
  assert.equal(probeOverflow(nodes, 1000, 700, POLICY).findings.length, 0)
})

test('a scrolled-out row inside a scroll container is excluded from overflow', () => {
  const nodes = [
    node({ index: 0, role: 'AXOutline', rect: { x: 0, y: 0, width: 200, height: 400 }, interactive: false, scrollContainer: true }),
    node({ index: 1, role: 'AXRow', rect: { x: 0, y: 600, width: 200, height: 30 }, interactive: false, parentIndex: 0 }),
  ]
  assert.equal(probeOverflow(nodes, 1000, 700, POLICY).findings.length, 0)
})

test('an interactive control out of frame is P0; static content is P1', () => {
  const nodes = [
    node({ index: 0, label: 'gone', rect: { x: 1200, y: 10, width: 100, height: 40 } }),
    node({ index: 1, role: 'AXStaticText', label: 'label', rect: { x: 1200, y: 80, width: 100, height: 20 }, interactive: false }),
  ]
  const findings = probeOverflow(nodes, 1000, 700, POLICY).findings
  assert.equal(findings.length, 2)
  assert.equal(findings.find((finding) => finding.selector === 'gone')?.severity, 'P0')
  assert.equal(findings.find((finding) => finding.selector === 'label')?.severity, 'P1')
})

test('a full-bleed container is excluded from overflow', () => {
  const nodes = [node({ index: 0, role: 'AXGroup', rect: { x: 0, y: 0, width: 1000, height: 700 }, interactive: false })]
  assert.equal(probeOverflow(nodes, 1000, 700, POLICY).findings.length, 0)
})

test('inconclusiveFor builds one structured item per probe', () => {
  const items = inconclusiveFor(['truncation', 'contrast'], '无法判定')
  assert.equal(items.length, 2)
  assert.deepEqual(items[0], { probe: 'truncation', reason: '无法判定', count: 1 })
})

test('a FATAL EXCEPTION on AndroidRuntime is a crash', () => {
  assert.equal(parseLogLine('E/AndroidRuntime( 1234): FATAL EXCEPTION: main', 'com.x')?.severity, 'crash')
})

test('an ANR is caught even though system_server prints it, not the app PID', () => {
  assert.equal(parseLogLine('E/ActivityManager(  789): ANR in com.x (com.x/.Main)', 'com.x')?.severity, 'anr')
})

test('an unrelated tag at error level is ignored', () => {
  assert.equal(parseLogLine('E/SomeOtherTag( 1): whatever', 'com.x'), undefined)
})

test('a chromium error only counts when it names the audited package', () => {
  assert.equal(parseLogLine('E/chromium( 1): error in com.x', 'com.x')?.severity, 'error')
  assert.equal(parseLogLine('E/chromium( 1): error elsewhere', 'com.x'), undefined)
})

test('logFindings groups signatures and labels an ANR', () => {
  const findings = logFindings([
    { severity: 'anr', tag: 'ActivityManager', message: 'ANR in com.x' },
    { severity: 'anr', tag: 'ActivityManager', message: 'ANR in com.x' },
    { severity: 'crash', tag: 'AndroidRuntime', message: 'FATAL EXCEPTION: main' },
  ])
  assert.equal(findings.length, 2)
  assert.ok(findings.every((finding) => finding.severity === 'P0'))
  assert.ok(findings.some((finding) => finding.title.includes('ANR')))
  assert.equal(findings.find((finding) => finding.title.includes('ANR'))?.detail.occurrences, 2)
})

test('a focus cycle over one element with other focusable controls is a trap', () => {
  assert.deepEqual(detectTrap(['a', 'a', 'a'], 3), { selector: 'a', cycle: 1, focusable: 3 })
})

test('a normal wrap-around Tab sequence is not a trap', () => {
  assert.equal(detectTrap(['a', 'b', 'c', 'BODY', 'a'], 3), undefined)
  assert.equal(detectTrap(['a', 'a', 'a'], 1), undefined, 'a single-control page has nowhere else to go')
  assert.equal(detectTrap(['a', 'b'], 2), undefined, 'too few samples to call it a cycle')
})

test('a focus style identical to the blurred baseline means no visible indicator', () => {
  const focused = new Map<string, string>([
    ['#ok', 'solid|2px|blue|none|red|1px|white'],
    ['#bad', 'none|0px|rgb(0,0,0)|none|rgb(0,0,0)|0px|white'],
    ['#unvisited', 'none|0px|rgb(0,0,0)|none|rgb(0,0,0)|0px|white'],
  ])
  const blurred = [
    { selector: '#ok', style: 'none|0px|rgb(0,0,0)|none|rgb(0,0,0)|0px|white', text: 'ok' },
    { selector: '#bad', style: 'none|0px|rgb(0,0,0)|none|rgb(0,0,0)|0px|white', text: 'bad' },
  ]
  const result = compareFocusStyles(focused, blurred)
  assert.deepEqual(result.items, [{ selector: '#bad', text: 'bad' }])
  assert.equal(result.skipped, 1, 'a control the walk never reached is not judged')
})
