// Acceptance tests for Slice 1 — P13 · U5 foreshadowing radar chart.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createMiniReact, loadClientSource } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadRadarScope() {
  const code = await readFile(resolve(REPO_ROOT, 'client/story/radar.js'), 'utf8')
  return new Function(code + '\nreturn { buildForeshadowingRadar, RADAR_DEFAULT_DORMANT_THRESHOLD, computeRadarScore, selectRadarAxes }')()
}

const { computeRadarScore, selectRadarAxes, buildForeshadowingRadar } = await loadRadarScope()

// ── Pure function tests: computeRadarScore ──────────────────────────────────

test('P13 pure score: boundary case severity=high, codes.length=3, dormant=200 clamps to 100', () => {
  const score = computeRadarScore({
    severity: 'high',
    codes: ['dormant', 'overdue', 'never_advanced'],
    dormant_chapters: 200,
  })
  // base=60 + 10*(3-1)=20 + min(20, floor(200/10))=20 + overdue=10 = 110 -> clamp 100
  assert.equal(score, 100)
})

test('P13 pure score: boundary case severity=low, codes.length=1, dormant=0 yields 15', () => {
  const score = computeRadarScore({
    severity: 'low',
    codes: ['unregistered'],
    dormant_chapters: 0,
  })
  // base=15 + 10*(1-1)=0 + min(20, 0)=0 + overdue(0) = 15
  assert.equal(score, 15)
})

test('P13 pure score: intermediate values and dormant clamping at 20', () => {
  // severity medium (35) + codes.length 2 (10) + dormant 150 (min(20, 15) = 15) = 60
  const score1 = computeRadarScore({
    severity: 'medium',
    codes: ['dormant', 'never_advanced'],
    dormant_chapters: 150,
  })
  assert.equal(score1, 60)

  // overdue adds 10
  const score2 = computeRadarScore({
    severity: 'medium',
    codes: ['overdue'],
    dormant_chapters: 50,
  })
  // base=35 + 0 + floor(50/10)=5 + 10 = 50
  assert.equal(score2, 50)
})

// ── Pure function tests: selectRadarAxes ───────────────────────────────────

test('P13 axis selection: degenerate cases 0, 1, 2, 4 entries never pad with zeros', () => {
  assert.deepEqual(selectRadarAxes([]), [])

  const e1 = [{ threadId: 't1', title: '线索一', severity: 'high', codes: ['overdue'] }]
  const a1 = selectRadarAxes(e1)
  assert.equal(a1.length, 1)
  assert.equal(a1[0].threadId, 't1')

  const e2 = [
    { threadId: 't1', title: '线索一', severity: 'high', codes: ['overdue'] },
    { threadId: 't2', title: '线索二', severity: 'medium', codes: ['dormant'] },
  ]
  const a2 = selectRadarAxes(e2)
  assert.equal(a2.length, 2)
  assert.equal(a2[0].threadId, 't1')
  assert.equal(a2[1].threadId, 't2')

  const e4 = [
    { threadId: 't1', title: '线索一' },
    { threadId: 't2', title: '线索二' },
    { threadId: 't3', title: '线索三' },
    { threadId: 't4', title: '线索四' },
  ]
  const a4 = selectRadarAxes(e4)
  assert.equal(a4.length, 4)
  assert.equal(a4.length, 4, 'no zero-padding up to 5')
})

test('P13 axis selection: takes first 5 entries without re-sorting, preserving radar order', () => {
  const entries = [
    { threadId: 't_high_1', title: '高危线索一', severity: 'high', dormant_chapters: 50 },
    { threadId: 't_high_2', title: '高危线索二', severity: 'high', dormant_chapters: 30 },
    { threadId: 't_med_1', title: '中危线索一', severity: 'medium', dormant_chapters: 120 },
    { threadId: 't_med_2', title: '中危线索二', severity: 'medium', dormant_chapters: 100 },
    { threadId: 't_low_1', title: '低危线索一', severity: 'low', dormant_chapters: 10 },
    { threadId: 't_low_2', title: '低危线索二', severity: 'low', dormant_chapters: 5 },
    { threadId: 't_low_3', title: '低危线索三', severity: 'low', dormant_chapters: 1 },
  ]
  const axes = selectRadarAxes(entries)
  assert.equal(axes.length, 5)
  // Assert order is preserved exactly:
  for (let i = 0; i < 5; i++) {
    assert.equal(axes[i].threadId, entries[i].threadId, `axis ${i} matches entry ${i}`)
  }
  // Chart item #1 and list item #1 are the same thread
  assert.equal(axes[0].threadId, entries[0].threadId)
})

// ── Component tests: StoryRadarChart and StoryRadarPanel integration ────────

async function loadClientEnvironment() {
  // The client source obtains React itself via `require('react')` (build.mjs
  // enforces that), so React must NOT also arrive as a parameter — doing both
  // throws `Identifier 'React' has already been declared` and every component
  // test in this file failed to even parse. Evaluated the same way the shared
  // harness does it, then the two components are handed back by name.
  const source = await loadClientSource()
  const mini = createMiniReact()
  const factory = new Function(
    'require',
    'module',
    'exports',
    source + '\nreturn { StoryRadarChart, StoryRadarPanel }\n',
  )
  const module = { exports: {} }
  const loaded = factory((id) => (id === 'react' ? mini.react : {}), module, module.exports)
  // `createMiniReact()` nests the element factory under `react`; this file builds
  // its trees directly, so expose the same function at the top level.
  mini.createElement = mini.react.createElement
  return { mini, scope: { window: {}, ...loaded } }
}

test('P13 radar component: svg exists, vertex count == axis count, vertices carry Chinese thread name labels', async () => {
  const { mini, scope } = await loadClientEnvironment()
  const StoryRadarChart = scope.window.StoryRadarChart || scope.StoryRadarChart
  assert.ok(typeof StoryRadarChart === 'function', 'StoryRadarChart must be exported/available in client scope')

  const entries = [
    { threadId: 't1', title: '青云剑出处', severity: 'high', codes: ['overdue'], dormant_chapters: 40 },
    { threadId: 't2', title: '黑煞门秘使', severity: 'high', codes: ['dormant'], dormant_chapters: 25 },
    { threadId: 't3', title: '禁地封印异动', severity: 'medium', codes: ['dormant'], dormant_chapters: 15 },
  ]

  const tree = mini.createElement(StoryRadarChart, { entries })
  const rendered = await mini.render(tree)

  // 1. Assert svg exists
  const svgs = mini.collect(rendered, (n) => n.type === 'svg' || (n.props && n.props['data-dn-radar-svg'] === 'true'))
  assert.ok(svgs.length >= 1, 'svg element must exist')

  // 2. Assert vertex count == axis count (3)
  const vertices = mini.collect(rendered, (n) => n.props && n.props['data-dn-radar-vertex'] != null)
  assert.equal(vertices.length, 3, 'vertex count must equal axis count')

  // 3. Vertex labels carry thread NAME not stage name
  const textContent = mini.text(rendered)
  assert.ok(textContent.includes('青云剑出处'), 'chart must show thread name')
  assert.ok(textContent.includes('黑煞门秘使'), 'chart must show thread name')
  assert.ok(textContent.includes('禁地封印异动'), 'chart must show thread name')
  // Must NOT be lifecycle stage names (plant, advance, escalate, trigger, resolve)
  assert.ok(!textContent.includes('plant') && !textContent.includes('escalate'), 'axes are threads not stages')

  // 4. Legend lists threads by name
  const legend = mini.collect(rendered, (n) => n.props && n.props['data-dn-radar-legend'] === 'true')
  assert.ok(legend.length >= 1, 'legend must exist')
  const legendText = mini.text(legend[0])
  assert.ok(legendText.includes('青云剑出处'))
  assert.ok(legendText.includes('黑煞门秘使'))
  assert.ok(legendText.includes('禁地封印异动'))
})

test('P13 radar component: 1-entry and 2-entry have exact vertex count (no zero-padded vertices)', async () => {
  const { mini, scope } = await loadClientEnvironment()
  const StoryRadarChart = scope.window.StoryRadarChart || scope.StoryRadarChart

  const entries1 = [
    { threadId: 't1', title: '孤立线索', severity: 'high', codes: ['overdue'], dormant_chapters: 40 },
  ]
  const rendered1 = await mini.render(mini.createElement(StoryRadarChart, { entries: entries1 }))
  const vertices1 = mini.collect(rendered1, (n) => n.props && n.props['data-dn-radar-vertex'] != null)
  assert.equal(vertices1.length, 1, '1 entry yields exactly 1 vertex')

  const entries2 = [
    { threadId: 't1', title: '线索一', severity: 'high', codes: ['overdue'], dormant_chapters: 40 },
    { threadId: 't2', title: '线索二', severity: 'medium', codes: ['dormant'], dormant_chapters: 20 },
  ]
  const rendered2 = await mini.render(mini.createElement(StoryRadarChart, { entries: entries2 }))
  const vertices2 = mini.collect(rendered2, (n) => n.props && n.props['data-dn-radar-vertex'] != null)
  assert.equal(vertices2.length, 2, '2 entries yield exactly 2 vertices')
})

test('P13 radar component: >5 entries displays note 「另有 N 条见列表」', async () => {
  const { mini, scope } = await loadClientEnvironment()
  const StoryRadarChart = scope.window.StoryRadarChart || scope.StoryRadarChart

  const entries = [
    { threadId: 't1', title: '线索一', severity: 'high', codes: ['overdue'] },
    { threadId: 't2', title: '线索二', severity: 'high', codes: ['dormant'] },
    { threadId: 't3', title: '线索三', severity: 'medium', codes: ['dormant'] },
    { threadId: 't4', title: '线索四', severity: 'medium', codes: ['never_advanced'] },
    { threadId: 't5', title: '线索五', severity: 'low', codes: ['unregistered'] },
    { threadId: 't6', title: '线索六', severity: 'low', codes: ['dormant'] },
    { threadId: 't7', title: '线索七', severity: 'low', codes: ['dormant'] },
    { threadId: 't8', title: '线索八', severity: 'low', codes: ['dormant'] },
  ]

  const rendered = await mini.render(mini.createElement(StoryRadarChart, { entries }))
  const vertices = mini.collect(rendered, (n) => n.props && n.props['data-dn-radar-vertex'] != null)
  assert.equal(vertices.length, 5, 'only first 5 vertices drawn')

  const textContent = mini.text(rendered)
  assert.match(textContent, /另有\s*3\s*条/)
})

test('P13 radar panel: 0 entries draws no chart and keeps existing Note', async () => {
  const { mini, scope } = await loadClientEnvironment()
  const StoryRadarPanel = scope.window.StoryRadarPanel || scope.StoryRadarPanel
  assert.ok(typeof StoryRadarPanel === 'function')

  const radar = {
    total: 10,
    resolvedCount: 10,
    openCount: 0,
    dormantThreshold: 100,
    unavailable: null,
    entries: [],
    unregistered: [],
    byCode: { overdue: 0, dormant: 0, unregistered: 0, never_advanced: 0, resolve_without_add: 0 },
  }

  const rendered = await mini.render(mini.createElement(StoryRadarPanel, {
    radar,
    index: { bible: { present: false } },
    threshold: 100,
    onThresholdChange() {},
    onSelectThread() {},
    onOpenChapter() {},
  }))

  const svgs = mini.collect(rendered, (n) => n.type === 'svg' && n.props && n.props['data-dn-radar-svg'] === 'true')
  assert.equal(svgs.length, 0, 'no radar chart svg when entries is empty')

  const textContent = mini.text(rendered)
  assert.ok(textContent.includes('没有需要预警的伏笔'), 'keeps Note when entries is empty')
})

test('P13 no literal hex colours used in radar chart implementation', async () => {
  const radarCode = await readFile(resolve(REPO_ROOT, 'client/story/radar.js'), 'utf8')
  const panelCode = await readFile(resolve(REPO_ROOT, 'client/story/panel.js'), 'utf8')

  const hexPattern = /#[0-9a-fA-F]{3,8}\b/g
  const radarHex = radarCode.match(hexPattern) || []
  assert.deepEqual(radarHex, [], 'radar.js must not contain hex colors')

  // The panel hosts the radar chart, so it is part of the same colour contract. An
  // earlier revision read `panelCode` and never asserted on it, which let the panel
  // escape the rule entirely while the test still looked like it covered it.
  assert.deepEqual(panelCode.match(hexPattern) || [], [], 'panel.js must not contain hex colors')
})
