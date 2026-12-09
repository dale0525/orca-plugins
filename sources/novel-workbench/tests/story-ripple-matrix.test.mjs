// Acceptance tests for Slice 2 — P14 · U5 setting-influence matrix.
//
// is the frozen derivation: rows are the selected entity plus its 1-degree
// neighbours (selected always first), columns are the densest consecutive window
// of 8 chapters, and each cell takes the HIGHEST matching tier rather than a sum,
// so the matrix and `buildRipple`'s existing single-valued `reason` cannot
// disagree. `relations.yaml`'s static `strength` is deliberately excluded: it has
// no chapter dimension.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact, loadClientSource } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const RIPPLE_PATH = resolve(REPO_ROOT, 'client/story/ripple.js')

async function loadMatrixScope() {
  const code = await readFile(RIPPLE_PATH, 'utf8')
  return new Function(code + '\nreturn { buildRipple, buildInfluenceMatrix, selectMatrixWindow,'
    + ' selectMatrixEntities, computeMatrixCell, MATRIX_DEFAULT_WINDOW, MATRIX_TIERS }')()
}

const scope = await loadMatrixScope()

/** A 12-chapter cast with a 5-entity graph, shaped like the story index. */
function fixture() {
  const entities = {
    e_a: { id: 'e_a', name: '甲', type: 'character' },
    e_b: { id: 'e_b', name: '乙', type: 'character' },
    e_c: { id: 'e_c', name: '丙', type: 'character' },
    e_d: { id: 'e_d', name: '丁', type: 'location' },
    e_e: { id: 'e_e', name: '戊', type: 'location' },
  }
  const relations = [
    { id: 'r1', from: 'e_a', to: 'e_b', type: 'ally_of', strength: 5 },
    { id: 'r2', from: 'e_a', to: 'e_c', type: 'ally_of', strength: 1 },
    { id: 'r3', from: 'e_a', to: 'e_d', type: 'located_in', strength: 5 },
    { id: 'r4', from: 'e_a', to: 'e_e', type: 'located_in', strength: 3 },
  ]
  const chapter = (ordinal, story_events) => ({
    id: 'chapter_' + String(ordinal).padStart(3, '0'),
    ordinal,
    path: 'chapters/chapter_' + String(ordinal).padStart(3, '0') + '.md',
    story_events: story_events || {},
  })
  const chapters = [
    // 1: 甲 merely present -> tier 1
    chapter(1, { entities_active: ['e_a'] }),
    // 2: 甲 has a state change -> tier 2
    chapter(2, { character_state_changes: { e_a: { mood: '愤怒' } } }),
    // 3: 甲–乙 relationship change -> tier 3 for BOTH ends
    chapter(3, { relationship_changes: [{ from: 'e_a', to: 'e_b', type: 'betrayal' }] }),
    // 4: present AND relationship change -> tier 3 (highest, never 4)
    chapter(4, { entities_active: ['e_a'], relationship_changes: [{ from: 'e_a', to: 'e_c', type: 'break' }] }),
    // 5..12: quiet chapters, so the window is forced to the head of the work
    chapter(5, {}), chapter(6, {}), chapter(7, {}), chapter(8, {}),
    chapter(9, {}), chapter(10, {}), chapter(11, {}), chapter(12, {}),
  ]
  return { index: { entities, relations, chapters, threads: [], bible: { foreshadowing: [] } }, entities, chapters }
}

// ── computeMatrixCell ───────────────────────────────────────────────────────

test('P14 cell tiers: 0 none, 1 active, 2 state change, 3 relationship change', () => {
  const { index } = fixture()
  assert.equal(scope.computeMatrixCell(index, 1, 'e_a'), 1, 'mere presence is tier 1')
  assert.equal(scope.computeMatrixCell(index, 2, 'e_a'), 2, 'a state change is tier 2')
  assert.equal(scope.computeMatrixCell(index, 3, 'e_a'), 3, 'a relationship change is tier 3')
  assert.equal(scope.computeMatrixCell(index, 6, 'e_a'), 0, 'a quiet chapter is tier 0')
})

test('P14 a tier-3 cell reports 3 for BOTH ends of the relationship change', () => {
  const { index } = fixture()
  assert.equal(scope.computeMatrixCell(index, 3, 'e_a'), 3)
  assert.equal(scope.computeMatrixCell(index, 3, 'e_b'), 3, 'the `to` end is affected too')
})

test('P14 the highest tier wins rather than summing', () => {
  // Chapter 4 is both `active` (tier 1) and a relationship change (tier 3). A sum
  // would report 4 and a tooltip reading `reason=active` would contradict it.
  const { index } = fixture()
  assert.equal(scope.computeMatrixCell(index, 4, 'e_a'), 3, 'tier 3 must win, never 1+3')
  assert.equal(scope.computeMatrixCell(index, 4, 'e_c'), 3, 'the other end is tier 3 as well')
})

test('P14 relations.yaml strength never participates in the matrix', () => {
  // e_d/e_e are joined to 甲 by relations with strength 5 and 3, but no chapter
  // records an event for them: every cell must stay tier 0. If static strength
  // leaked in, this is the assertion that would catch it.
  const { index } = fixture()
  for (const ordinal of [1, 2, 3, 4, 5]) {
    assert.equal(scope.computeMatrixCell(index, ordinal, 'e_d'), 0, 'strength 5 must not colour a cell')
    assert.equal(scope.computeMatrixCell(index, ordinal, 'e_e'), 0, 'strength 3 must not colour a cell')
  }
})

test('P14 an unknown entity or chapter is tier 0, never a throw', () => {
  const { index } = fixture()
  assert.equal(scope.computeMatrixCell(index, 1, 'e_missing'), 0)
  assert.equal(scope.computeMatrixCell(index, 999, 'e_a'), 0)
  assert.equal(scope.computeMatrixCell(null, 1, 'e_a'), 0)
})

// ── selectMatrixEntities ────────────────────────────────────────────────────

test('P14 rows are the selected entity first, then up to 3 neighbours by id', () => {
  const { index } = fixture()
  const rows = scope.selectMatrixEntities(index, 'e_a')
  assert.equal(rows.length, 4, 'four rows at most')
  assert.equal(rows[0].id, 'e_a', 'the selected entity is always row 1')
  assert.deepEqual(rows.slice(1).map((row) => row.id), ['e_b', 'e_c', 'e_d'],
    'neighbours fill the rest in id order, never more than 3')
})

test('P14 the selected entity stays row 1 even when its id sorts last', () => {
  const entities = {
    e_a: { id: 'e_a', name: '甲', type: 'character' },
    e_z: { id: 'e_z', name: '癸', type: 'character' },
  }
  const index = {
    entities,
    relations: [{ id: 'r', from: 'e_a', to: 'e_z', type: 'ally_of' }],
    chapters: [{ id: 'c1', ordinal: 1, story_events: { entities_active: ['e_z'] } }],
  }
  const rows = scope.selectMatrixEntities(index, 'e_z')
  assert.equal(rows[0].id, 'e_z', 'the selected entity is not displaced by id ordering')
})

test('P14 no selection yields no rows', () => {
  const { index } = fixture()
  assert.deepEqual(scope.selectMatrixEntities(index, null), [])
  assert.deepEqual(scope.selectMatrixEntities(index, 'e_missing'), [])
})

// ── selectMatrixWindow ──────────────────────────────────────────────────────

test('P14 the window is the densest consecutive 8 chapters', () => {
  assert.equal(scope.MATRIX_DEFAULT_WINDOW, 8, 'the default window is 8 columns')
  const chapters = []
  for (let ordinal = 1; ordinal <= 20; ordinal += 1) {
    // Chapters 5..12 are the only busy run; 13 has one hit so the run 6..13 loses.
    const weight = (ordinal >= 5 && ordinal <= 12) ? 3 : (ordinal === 13 ? 1 : 0)
    chapters.push({ ordinal, weight })
  }
  const window = scope.selectMatrixWindow(chapters)
  assert.equal(window.from, 5)
  assert.equal(window.to, 12)
  assert.deepEqual(window.ordinals, [5, 6, 7, 8, 9, 10, 11, 12])
})

test('P14 a tie in window weight resolves to the smallest starting ordinal', () => {
  const chapters = []
  for (let ordinal = 1; ordinal <= 16; ordinal += 1) chapters.push({ ordinal, weight: 1 })
  const window = scope.selectMatrixWindow(chapters)
  assert.equal(window.from, 1, 'the earliest of the equally-dense windows wins')
  assert.equal(window.to, 8)
})

test('P14 a work shorter than the window uses every chapter it has', () => {
  const window = scope.selectMatrixWindow([{ ordinal: 1, weight: 0 }, { ordinal: 2, weight: 0 }])
  assert.deepEqual(window.ordinals, [1, 2], 'never pad a short work out to 8')
  assert.deepEqual(scope.selectMatrixWindow([]).ordinals, [])
})

// ── buildInfluenceMatrix ────────────────────────────────────────────────────

test('P14 buildInfluenceMatrix assembles rows, columns and tiers together', () => {
  const { index } = fixture()
  const matrix = scope.buildInfluenceMatrix(index, 'e_a')
  assert.equal(matrix.hasSelection, true)
  assert.deepEqual(matrix.rows.map((row) => row.id), ['e_a', 'e_b', 'e_c', 'e_d'])
  assert.deepEqual(matrix.columns, [1, 2, 3, 4, 5, 6, 7, 8], 'the window is the head of this quiet work')
  assert.equal(matrix.cells.e_a[1], 1)
  assert.equal(matrix.cells.e_a[2], 2)
  assert.equal(matrix.cells.e_a[3], 3)
  assert.equal(matrix.cells.e_b[3], 3)
  assert.equal(matrix.cells.e_d[1], 0)
  assert.equal(matrix.allZero, false)
  assert.deepEqual(matrix.window, { ordinals: [1, 2, 3, 4, 5, 6, 7, 8], from: 1, to: 8, size: 8 })
})

test('P14 an all-zero matrix says so instead of drawing an empty grid', () => {
  const entities = { e_a: { id: 'e_a', name: '甲' }, e_b: { id: 'e_b', name: '乙' } }
  const index = {
    entities,
    relations: [{ id: 'r', from: 'e_a', to: 'e_b', type: 'ally_of', strength: 5 }],
    chapters: [1, 2, 3].map((ordinal) => ({ id: 'c' + ordinal, ordinal, story_events: {} })),
  }
  const matrix = scope.buildInfluenceMatrix(index, 'e_a')
  assert.equal(matrix.allZero, true)
  assert.match(matrix.note, /没有事件记录/)
})

test('P14 buildInfluenceMatrix without a selection renders nothing at all', () => {
  const { index } = fixture()
  const matrix = scope.buildInfluenceMatrix(index, null)
  assert.equal(matrix.hasSelection, false)
  assert.deepEqual(matrix.rows, [])
  assert.deepEqual(matrix.columns, [])
})

test('P14 the matrix derives everything from the index and adds no host request', async () => {
  // 「两项均不得引入新 Host 路由或新数据请求」. The matrix must be a pure
  // consumer of the index, so the module may not fetch anything.
  const code = await readFile(RIPPLE_PATH, 'utf8')
  assert.doesNotMatch(code, /\bfetch\s*\(/, 'the matrix must not fetch')
  assert.doesNotMatch(code, /requestJson/, 'the matrix must not call the transport')
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b/, 'the matrix must use theme tokens, never hex')
})

test('P14 the matrix surfaces relationship changes the ripple list omits entirely', () => {
  // `buildRipple`'s `reason` covers active / snapshot / foreshadowing_event only
  // (`ripple.js`'s chapter loop), so a chapter whose sole event is a
  // `relationship_changes` entry produces NO ripple entry at all. The matrix is
  // therefore not a re-rendering of the list: it is the only surface that shows
  // that chapter's influence, which is exactly why has to derive tier 3
  // from `story_events.relationship_changes` directly.
  const { index } = fixture()
  const direct = scope.buildRipple(index, 'e_a')
  const listed = direct.chapters.map((entry) => entry.ordinal)
  assert.deepEqual(listed, [1, 2, 4], 'the ripple list has no chapter 3: it is not a `reason` it tracks')
  assert.equal(scope.computeMatrixCell(index, 3, 'e_a'), 3, 'but the matrix reports the change, for both ends')
  assert.equal(scope.computeMatrixCell(index, 3, 'e_b'), 3)
})

// ── Component / panel rendering ─────────────────────────────────────────────

const STYLES_PATH = resolve(REPO_ROOT, 'client/styles.js')

async function loadPanelScope() {
  const source = await loadClientSource()
  const mini = createMiniReact()
  const factory = new Function(
    'require',
    'module',
    'exports',
    source + '\nreturn { StoryRippleMatrix, StoryRipplePanel }\n',
  )
  const module = { exports: {} }
  const loaded = factory((id) => (id === 'react' ? mini.react : {}), module, module.exports)
  mini.createElement = mini.react.createElement
  return { mini, loaded }
}

test('P14 the matrix renders one cell per (row, column) and labels its window', async () => {
  const { mini, loaded } = await loadPanelScope()
  const { index } = fixture()
  const matrix = scope.buildInfluenceMatrix(index, 'e_a')
  const rendered = await mini.render(mini.createElement(loaded.StoryRippleMatrix, { matrix }))

  assert.equal(mini.collect(rendered, (n) => n.props && n.props['data-dn-matrix-svg'] === 'true').length, 1,
    'the matrix draws exactly one svg')
  const cells = mini.collect(rendered, (n) => n.props && n.props['data-dn-matrix-cell'] != null)
  assert.equal(cells.length, matrix.rows.length * matrix.columns.length, 'every cell is rendered')

  // The tier travels as an attribute, so the colour is provable rather than eyeballed.
  const tierOf = (id) => cells.find((cell) => cell.props['data-dn-matrix-cell'] === id).props['data-dn-matrix-tier']
  assert.equal(tierOf('e_a:1'), '1')
  assert.equal(tierOf('e_a:2'), '2')
  assert.equal(tierOf('e_a:3'), '3')
  assert.equal(tierOf('e_d:1'), '0', 'a hollow cell keeps its tier 0 attribute')
  assert.equal(cells.find((cell) => cell.props['data-dn-matrix-cell'] === 'e_d:1').props.className.includes('is-none'), true,
    'tier 0 is the hollow modifier')

  const text = mini.text(rendered)
  assert.match(text, /第 1–8 章/, 'the window range is labelled next to the grid')
  assert.ok(text.includes('甲'), 'row labels are entity names')
})

test('P14 the matrix draws nothing without a selection, and the panel keeps its hint', async () => {
  const { mini, loaded } = await loadPanelScope()
  const { index } = fixture()

  const empty = scope.buildInfluenceMatrix(index, null)
  const nothing = await mini.render(mini.createElement(loaded.StoryRippleMatrix, { matrix: empty }))
  assert.equal(nothing, null, 'no selection means no chart element at all')

  const panel = await mini.render(mini.createElement(loaded.StoryRipplePanel, {
    index,
    selectedEntityId: null,
    ripple: null,
    query: '',
    onQuery() {},
    onSelectEntity() {},
    onOpenChapter() {},
    onSoloThread() {},
  }))
  assert.equal(mini.collect(panel, (n) => n.props && n.props['data-dn-matrix-svg'] === 'true').length, 0,
    'the panel must not draw a matrix without a selected entity')
  assert.ok(mini.text(panel).includes('选择一个实体'), 'the existing hint is preserved')
})

test('P14 the panel draws the matrix once an entity is selected', async () => {
  const { mini, loaded } = await loadPanelScope()
  const { index } = fixture()
  const ripple = scope.buildRipple(index, 'e_a')
  const panel = await mini.render(mini.createElement(loaded.StoryRipplePanel, {
    index,
    selectedEntityId: 'e_a',
    ripple,
    query: '',
    onQuery() {},
    onSelectEntity() {},
    onOpenChapter() {},
    onSoloThread() {},
  }))
  assert.equal(mini.collect(panel, (n) => n.props && n.props['data-dn-ripple-matrix'] === 'true').length, 1,
    'the ripple panel mounts the matrix')
  assert.ok(mini.collect(panel, (n) => n.props && n.props['data-dn-matrix-cell'] != null).length > 0,
    'and the matrix has cells')
})

test('P14 the tier colours are theme aliases, never literals', async () => {
  const css = await readFile(STYLES_PATH, 'utf8')
  for (const [modifier, token] of [['is-present', '--dn-accent'], ['is-state', '--dn-warn'], ['is-relation', '--dn-danger']]) {
    const rule = new RegExp('\\.dn-matrix-cell\\.' + modifier + '\\s*\\{[^}]*var\\(' + token + '\\)')
    assert.match(css, rule, `${modifier} must be painted with var(${token})`)
  }
  const block = css.slice(css.indexOf('.dn-matrix {'), css.indexOf('.dn-matrix-swatch.is-relation'))
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, 'the matrix stylesheet must contain no hex')
})

// ── 「两项共同」 ─────────────────────────────────────────────────────────

test('P14/U5 buildRipple is still the single-entity pure function relies on', () => {
  // 「断言 buildRipple 未被修改为多实体接口」. The matrix must stay a caller
  // of the existing per-entity function, not a reason to reshape it.
  assert.equal(typeof scope.buildRipple, 'function')
  assert.equal(scope.buildRipple.length, 3, 'buildRipple(index, entityId, options) keeps its shape')
  assert.equal(scope.buildRipple.length !== 1, true, 'it still addresses one entity at a time')
})

test('P14/U5 no charting dependency was added', async () => {
  // 「禁止引入 d3 等运行时依赖」.
  const pkg = JSON.parse(await readFile(resolve(REPO_ROOT, 'package.json'), 'utf8'))
  const names = [
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
    ...Object.keys(pkg.peerDependencies || {}),
  ]
  const charting = names.filter((name) => /^(d3|recharts|chart\.js|victory|plotly|echarts|apexcharts|nivo)/i.test(name))
  assert.deepEqual(charting, [], 'no charting library may be introduced')
})

test('P14/U5 the already-implemented track and lint panels are untouched', async () => {
  // last line: the foreshadowing track and the continuity lint panel were
  // already achieved, and U5 must not disturb them. Their tests stay registered
  // and the two components stay defined where they always were.
  const panel = await readFile(resolve(REPO_ROOT, 'client/story/panel.js'), 'utf8')
  assert.match(panel, /function CanvasTrackLayer\s*\(/, 'the foreshadowing track layer must still exist')
  assert.match(panel, /function StoryLintPanel\s*\(/, 'the continuity lint panel must still exist')

  const pkg = JSON.parse(await readFile(resolve(REPO_ROOT, 'package.json'), 'utf8'))
  const scripts = Object.values(pkg.scripts || {}).join(' ')
  assert.match(scripts, /--test\s+(\.\/)?tests\/?(\s|$)/,
    'the test script must run the whole tests directory so both guards keep running')
  for (const file of ['tests/story-tracks.test.mjs', 'tests/story-lint.test.mjs']) {
    assert.ok(existsSync(resolve(REPO_ROOT, file)), `${file} must stay present so its guard keeps running`)
  }
})
