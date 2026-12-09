/**
 * Tests for faction hierarchy and location topology (F4 / P4, Frame 15).
 * Exercises pure models in story/canon-topology.js:
 * - groupFactionsByTier: 3-tier grouping without parent-child hierarchy
 * - buildLocationTree: recursive tree, orphan detection, cycle detection
 * - buildBelongingChain: 3-column table
 * - CanonTopologyView component rendering Tree, Table, and boundary alerts
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

function loadTopologyScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = [
    'constants.js',
    'runtime.js',
    'styles.js',
    'ui.js',
    'story/canon-topology.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { groupFactionsByTier, buildLocationTree, buildBelongingChain, CanonTopologyView, CanonDirectoryView, CanonEntityView }\n'
  )
  return { ...factory(React, h), mini }
}

const SAMPLE_FACTIONS = [
  { id: 'faction_core_1', name: '天机阁', tier: 'major', leader_id: 'char_demo_lead', headquarters_id: 'loc_capital', goals: ['一统江湖', '追寻长生'] },
  { id: 'faction_core_2', name: '大周皇室', tier: 'major', leader_id: 'char_emperor', headquarters_id: 'loc_palace', goals: ['巩固皇权'] },
  { id: 'faction_minor_1', name: '玄剑门', tier: 'minor', leader_id: 'char_sword_master', headquarters_id: 'loc_mountain', goals: ['传续剑道'] },
  { id: 'faction_bg_1', name: '黑风寨', tier: 'background', leader_id: null, headquarters_id: 'loc_fortress', goals: ['劫掠'] },
]

const SAMPLE_LOCATIONS = [
  { id: 'loc_world', name: '中州大陆', parent_location_id: null, world_scope: 'ancient', controlling_faction_id: null },
  { id: 'loc_country', name: '大周王朝', parent_location_id: 'loc_world', world_scope: 'ancient', controlling_faction_id: 'faction_core_2' },
  { id: 'loc_capital', name: '王都', parent_location_id: 'loc_country', world_scope: 'ancient', controlling_faction_id: 'faction_core_2' },
  { id: 'loc_palace', name: '紫禁皇宫', parent_location_id: 'loc_capital', world_scope: 'ancient', controlling_faction_id: 'faction_core_2' },
  { id: 'loc_orphan', name: '漂流浮岛', parent_location_id: 'loc_nonexistent_sea', world_scope: 'special', controlling_faction_id: null },
]

test('① groupFactionsByTier groups factions into major / minor / background with NO parent-child hierarchy', () => {
  const { groupFactionsByTier } = loadTopologyScope()

  const grouped = groupFactionsByTier(SAMPLE_FACTIONS)

  assert.equal(grouped.major.count, 2, 'major tier must have 2 factions')
  assert.equal(grouped.minor.count, 1, 'minor tier must have 1 faction')
  assert.equal(grouped.background.count, 1, 'background tier must have 1 faction')

  assert.deepEqual(grouped.major.factions.map((f) => f.id), ['faction_core_1', 'faction_core_2'])
  assert.equal(grouped.major.factions[0].goals.length, 2)

  // Contract verification: factions must have NO children/parent property invented
  for (const f of grouped.major.factions) {
    assert.equal(f.children, undefined, 'factions must not have children property')
    assert.equal(f.parent_faction_id, undefined, 'factions must not have parent_faction_id property')
  }
})

test('② buildLocationTree builds recursive tree from parent_location_id with correct depth', () => {
  const { buildLocationTree } = loadTopologyScope()

  const result = buildLocationTree(SAMPLE_LOCATIONS)

  assert.equal(result.rootCount, 1, 'there is 1 root location without parent')
  assert.equal(result.treeNodes.length, 1)

  const root = result.treeNodes[0]
  assert.equal(root.id, 'loc_world')
  assert.equal(root.children.length, 1)

  const country = root.children[0]
  assert.equal(country.id, 'loc_country')
  assert.equal(country.children.length, 1)

  const capital = country.children[0]
  assert.equal(capital.id, 'loc_capital')
  assert.equal(capital.children.length, 1)

  const palace = capital.children[0]
  assert.equal(palace.id, 'loc_palace')
  assert.equal(palace.children.length, 0)
})

test('③ buildLocationTree explicitly reports orphan nodes and does not silently drop them', () => {
  const { buildLocationTree } = loadTopologyScope()

  const result = buildLocationTree(SAMPLE_LOCATIONS)

  assert.equal(result.orphanNodes.length, 1, 'orphan location must be caught')
  const orphan = result.orphanNodes[0]
  assert.equal(orphan.id, 'loc_orphan')
  assert.equal(orphan.parent_location_id, 'loc_nonexistent_sea')
})

test('④ buildLocationTree detects circular references and prevents infinite recursion', () => {
  const { buildLocationTree } = loadTopologyScope()

  const cyclicLocations = [
    { id: 'loc_a', name: '空间 A', parent_location_id: 'loc_b' },
    { id: 'loc_b', name: '空间 B', parent_location_id: 'loc_a' },
    { id: 'loc_c', name: '空间 C', parent_location_id: null },
  ]

  const result = buildLocationTree(cyclicLocations)

  assert.ok(result.circularNodes.length >= 1, 'circular reference must be detected and reported')
  const cycleIds = result.circularNodes.map((n) => n.id)
  assert.ok(cycleIds.includes('loc_a') || cycleIds.includes('loc_b'), 'cycle node must be identified')

  // Verify tree did not blow the call stack and still returned root loc_c
  assert.equal(result.treeNodes.length, 1)
  assert.equal(result.treeNodes[0].id, 'loc_c')
})

test('⑤ buildBelongingChain builds 3-column rows for character -> faction -> location', () => {
  const { buildBelongingChain } = loadTopologyScope()

  const entities = [
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    { id: 'faction_core_1', name: '天机阁', type: 'faction', leader_id: 'char_demo_lead', headquarters_id: 'loc_capital' },
    { id: 'loc_capital', name: '大周王都', type: 'location' },
  ]

  const rows = buildBelongingChain(entities)
  assert.equal(rows.length, 1)

  const row = rows[0]
  assert.equal(row.character.id, 'char_demo_lead')
  assert.equal(row.faction.id, 'faction_core_1')
  assert.equal(row.location.id, 'loc_capital')
})

test('⑥ CanonTopologyView component renders Tree, Table, tier board, and boundary warnings', async () => {
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)

  const allEntities = [
    ...SAMPLE_FACTIONS,
    ...SAMPLE_LOCATIONS,
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    { id: 'char_emperor', name: '大周皇帝', type: 'character' },
  ]

  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, {
      project: { path: 'works/test' },
      allEntities,
    })
  )

  const treeJson = JSON.stringify(tree)

  // 1. Faction board with the three tier headings frame 15 names exactly. Assert the
  // rendered text of each heading rather than a substring of the whole tree: the frame
  // says the headers are "exactly 主要势力, 次要势力, 背景势力", so an appended English
  // gloss must fail here — a `treeJson.includes` would stay green through one.
  const tierHeadings = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-tier-head']))
    .map((node) => mini.text(node).trim())
  assert.deepEqual(tierHeadings, ['主要势力', '次要势力', '背景势力'], 'the three tier headers are exactly the drawn words')

  // 1b. Frame 15 closes each panel with a dashed action row, and titles the bottom
  // band 从属关系一览. Both are literal strings in the mockup, so pin them.
  assert.ok(treeJson.includes('+ 核心势力'), 'faction panel closes with + 核心势力')
  assert.ok(treeJson.includes('+ 起始地点'), 'location panel closes with + 起始地点')
  assert.ok(treeJson.includes('从属关系一览'), 'bottom band is titled 从属关系一览')

  // 2. Tree primitive rendered
  const treeRoots = mini.collect(tree, (n) => n.props && n.props.role === 'tree')
  assert.ok(treeRoots.length >= 1, 'must render Tree primitive with role="tree"')

  // 3. Table primitive rendered
  const tableRoots = mini.collect(tree, (n) => n.props && n.props.role === 'table')
  assert.ok(tableRoots.length >= 1, 'must render Table primitive with role="table"')

  // 4. Boundary warnings visible: orphan node loc_orphan
  assert.ok(treeJson.includes('loc_orphan') || treeJson.includes('漂流浮岛'), 'orphan node must be rendered in warning or report')
  assert.ok(treeJson.includes('孤儿节点') || treeJson.includes('未找到父级') || treeJson.includes('异常'), 'orphan warning must be displayed')
})

test('⑦ CanonDirectoryView integrates CanonTopologyView when viewing factions_locations', async () => {
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadTopologyScope(mini)

  const allEntities = [
    ...SAMPLE_FACTIONS,
    ...SAMPLE_LOCATIONS,
  ]

  const tree = await mini.render(
    mini.react.createElement(CanonDirectoryView, {
      project: {
        path: 'works/test',
        bible_summary: {
          counts: { factions: 4, locations: 5 },
          entities: allEntities,
        },
      },
      category: 'factions_locations',
    })
  )

  const text = JSON.stringify(tree)
  // Must render topology components (Tree or Table or Tier headings)
  assert.ok(text.includes('核心势力') || text.includes('地点拓扑') || text.includes('从属链'), 'must integrate topology view in factions_locations')
})

test('⑧ orphan descendants are reported too, never silently dropped', () => {
  const { buildLocationTree } = loadTopologyScope()

  // A is a direct orphan; B sits under A and C under B. Both of B and C have a
  // parent that exists, so the direct-orphan scan missed them — and because their
  // ancestor chain can never reach a root, the tree walk could not reach them
  // either. They used to appear in NONE of the three lists.
  const locations = [
    { id: 'loc_a', name: 'A', parent_location_id: 'loc_missing' },
    { id: 'loc_b', name: 'B', parent_location_id: 'loc_a' },
    { id: 'loc_c', name: 'C', parent_location_id: 'loc_b' },
    { id: 'loc_root', name: 'Root', parent_location_id: null },
  ]
  const result = buildLocationTree(locations)

  const reached = []
  const walk = (nodes) => { for (const node of nodes || []) { reached.push(node.id); walk(node.children) } }
  walk(result.treeNodes)

  const accounted = new Set([
    ...reached,
    ...result.orphanNodes.map((node) => node.id),
    ...result.circularNodes.map((node) => node.id),
  ])
  assert.deepEqual(
    locations.map((l) => l.id).filter((id) => !accounted.has(id)),
    [],
    'every location must be accounted for by one of the three lists',
  )

  const detached = result.orphanNodes.filter((node) => node.orphan_reason === 'ancestor_orphan')
  assert.deepEqual(detached.map((node) => node.id).sort(), ['loc_b', 'loc_c'],
    'descendants of an orphan are reported as detached')
  assert.equal(detached.find((node) => node.id === 'loc_c').orphan_ancestor_id, 'loc_a',
    'the report names the broken ancestor, not the node\'s own existing parent')

  // The direct orphan keeps its original shape, so the existing report is unchanged.
  const direct = result.orphanNodes.filter((node) => !node.orphan_reason)
  assert.deepEqual(direct.map((node) => node.id), ['loc_a'])
})

test('⑨ the belonging chain keeps partial rows and every controlled location', () => {
  const { buildBelongingChain } = loadTopologyScope()

  // The table renders `—` for an empty cell, so a row without a character is a
  // supported shape. The old `if (char && faction && loc)` guard made that fallback
  // unreachable and dropped real canon data instead of showing it.
  const leaderless = buildBelongingChain([
    { id: 'faction_bg_1', name: '黑风寨', type: 'faction', leader_id: null, headquarters_id: 'loc_fortress' },
    { id: 'loc_fortress', name: '黑风寨', type: 'location' },
  ])
  assert.equal(leaderless.length, 1, 'a faction with a place but no leader still belongs somewhere')
  assert.equal(leaderless[0].character, null, 'the empty character cell is what the `—` fallback renders')
  assert.equal(leaderless[0].location.id, 'loc_fortress')

  // A leader id pointing at an entity that is not in the list is a dangling
  // reference, not a reason to hide the faction's location.
  const dangling = buildBelongingChain([
    { id: 'faction_core_1', type: 'faction', leader_id: 'char_ghost', headquarters_id: 'loc_capital' },
    { id: 'loc_capital', type: 'location' },
  ])
  assert.equal(dangling.length, 1, 'a dangling leader id must not drop the row')
  assert.equal(dangling[0].character, null)

  // `locations.find` used to keep only the first controlled place.
  const twoPlaces = buildBelongingChain([
    { id: 'char_a', type: 'character' },
    { id: 'faction_f', type: 'faction', leader_id: 'char_a' },
    { id: 'loc_1', type: 'location', controlling_faction_id: 'faction_f' },
    { id: 'loc_2', type: 'location', controlling_faction_id: 'faction_f' },
  ])
  assert.deepEqual(twoPlaces.map((row) => row.location.id), ['loc_1', 'loc_2'],
    'every controlled location gets its own row')

  // A faction with no place at all still has no belonging row — the location is the
  // row's backbone, so this is not a dropped row.
  assert.deepEqual(buildBelongingChain([{ id: 'faction_f', type: 'faction', leader_id: 'char_a' }]), [],
    'a faction with no location produces no row')

  // The fully populated case is unchanged.
  const full = buildBelongingChain([
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    { id: 'faction_core_1', name: '天机阁', type: 'faction', leader_id: 'char_demo_lead', headquarters_id: 'loc_capital' },
    { id: 'loc_capital', name: '大周王都', type: 'location' },
  ])
  assert.equal(full.length, 1)
  assert.equal(full[0].character.id, 'char_demo_lead')
})

test('⑩ frame 15 location rows carry a Chinese scope chip and a named control chip', async () => {
  // Frame 15 draws two chips on each location row: a scope chip reading 现代/古代/特殊
  // and a control chip naming the controlling faction. Both must be the same words the
  // entity form uses — a row showing the raw enum (`范畴: ancient`) or the raw id
  // (`所属: faction_tian`) is the gap this pins.
  //
  // The chips are drawn by the tree's `renderMeta`, so the assertion runs the component
  // rather than reading a pre-joined string: a node that carried both a `meta` string
  // and a `renderMeta` would print the scope twice, which is exactly the duplication
  // this contract now forbids.
  const mini = createMiniReact()
  const { buildLocationTree, CanonTopologyView } = loadTopologyScope(mini)
  const result = buildLocationTree(
    [
      { id: 'loc_capital', name: '王都', world_scope: 'ancient', controlling_faction_id: 'faction_tian' },
      { id: 'loc_harbor', name: '旧港', world_scope: 'modern', controlling_faction_id: null },
    ],
    { nameById: new Map([['faction_tian', '天机阁']]) },
  )
  const byId = new Map(result.treeNodes.map((node) => [node.id, node]))
  // The node carries the raw values; wording belongs to the renderer.
  assert.equal(byId.get('loc_capital').world_scope, 'ancient', 'the node keeps the raw scope')
  assert.equal(byId.get('loc_capital').controlling_faction_id, 'faction_tian', 'the node keeps the raw controller id')
  assert.equal(byId.get('loc_capital').meta, undefined, 'the node carries no pre-joined meta string; the chips are the only scope surface')

  const tree = await mini.render(mini.react.createElement(CanonTopologyView, {
    project: { path: 'works/test' },
    allEntities: [
      { id: 'loc_capital', name: '王都', type: 'location', world_scope: 'ancient', controlling_faction_id: 'faction_tian' },
      { id: 'loc_harbor', name: '旧港', type: 'location', world_scope: 'modern', controlling_faction_id: null },
      { id: 'faction_tian', name: '天机阁', type: 'faction', tier: 'major' },
    ],
  }))
  const scopeTexts = mini.collect(tree, (node) => node.props && node.props['data-dn-scope-chip'] !== undefined).map((node) => mini.text(node))
  assert.ok(scopeTexts.includes('古代'), 'the ancient scope reads 古代')
  assert.ok(scopeTexts.includes('现代'), 'the modern scope reads 现代')
  assert.equal(scopeTexts.some((value) => /ancient|modern/.test(value)), false, 'no raw enum reaches a chip')
  // The chip renders a glyph before the name, so its text carries that glyph's
  // whitespace; compare the trimmed value.
  const controlTexts = mini.collect(tree, (node) => node.props && node.props['data-dn-control-chip'])
    .map((node) => mini.text(node).trim())
  assert.ok(controlTexts.includes('天机阁'), `the controlling faction is named, not shown as an id, got ${JSON.stringify(controlTexts)}`)
  // A row whose controller is unknown must still show something rather than blanking.
  const ghost = await mini.render(mini.react.createElement(CanonTopologyView, {
    project: { path: 'works/test' },
    allEntities: [{ id: 'loc_x', name: '浮岛', type: 'location', world_scope: 'special', controlling_faction_id: 'faction_ghost' }],
  }))
  assert.match(mini.text(ghost), /faction_ghost/, 'an unknown controller id is shown as-is')
})

test('⑪ frame 15 scope chips fall back to the raw value for an unknown enum', async () => {
  // The label table only covers values the schema defines. A file hand-edited to an
  // unknown scope must still render something rather than an empty chip.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const tree = await mini.render(mini.react.createElement(CanonTopologyView, {
    project: { path: 'works/test' },
    allEntities: [{ id: 'loc_z', name: '异域', type: 'location', world_scope: 'future_scope' }],
  }))
  const chips = mini.collect(tree, (node) => node.props && node.props['data-dn-scope-chip'] !== undefined).map((node) => mini.text(node))
  assert.ok(chips.includes('future_scope'), 'an unknown scope is shown verbatim')
})

test('⑫ frame 15 faction cards carry the 统领 / 总部 / 目标 detail stack', async () => {
  // Frame 15: "a three-line structured detail stack whose row labels are exactly 统领
  // pointing to a Chinese person name with a small indigo circle glyph, 总部 pointing
  // to a Chinese place name with a small emerald square glyph, and 目标 listing two
  // short Chinese goal phrases as small pills". The file stores ids, but the mockup
  // prints names — a bare `char_demo_lead` is what the writer cannot read.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const allEntities = [
    ...SAMPLE_FACTIONS,
    ...SAMPLE_LOCATIONS,
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    { id: 'char_emperor', name: '大周皇帝', type: 'character' },
  ]
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, { project: { path: 'works/test' }, allEntities })
  )

  const rows = mini.collect(tree, (node) => node.props && node.props['data-dn-faction-row'] !== undefined)
  assert.ok(rows.length >= 3, 'the three detail rows render')

  const labels = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-faction-label']))
    .map((node) => mini.text(node))
  assert.deepEqual([...new Set(labels)].sort(), ['总部', '目标', '统领'], 'the row labels are exactly 统领 / 总部 / 目标')

  const card = mini.collect(tree, (node) => node.props && node.props['data-dn-faction-row'] === 'leader')[0]
  // The reference resolves to the Chinese name, not the stored id.
  assert.match(mini.text(card), /沈砚|大周皇帝/, '统领 shows a resolved Chinese person name')
  assert.equal(/char_demo_lead|char_emperor/.test(mini.text(card)), false, '统领 does not print a raw id')

  const hq = mini.collect(tree, (node) => node.props && node.props['data-dn-faction-row'] === 'headquarters')[0]
  assert.match(mini.text(hq), /王都|紫禁皇宫|中州大陆/, '总部 shows a resolved Chinese place name')

  const goals = mini.collect(tree, (node) => node.props && node.props['data-dn-faction-row'] === 'goals')[0]
  const pills = mini.collect(goals, (node) => Boolean((node.props || {})['data-dn-faction-goal']))
  assert.ok(pills.length >= 1, '目标 renders its phrases as pills')

  // The two glyphs are distinguished by kind, so a place cannot borrow the person glyph.
  const characterGlyph = mini.collect(tree, (node) => (node.props || {})['data-dn-faction-glyph-kind'] === 'character')
  const locationGlyph = mini.collect(tree, (node) => (node.props || {})['data-dn-faction-glyph-kind'] === 'location')
  assert.ok(characterGlyph.length >= 1, '统领 carries a person glyph')
  assert.ok(locationGlyph.length >= 1, '总部 carries a place glyph')
})

test('⑬ frame 15 location rows carry separate scope and control chips', async () => {
  // Frame 15 gives each row "two small right-aligned chips: a scope chip reading one
  // of 现代, 古代, 特殊, and a control chip reading a Chinese faction name with a tiny
  // violet hexagon glyph, and one row's control chip is a dashed empty placeholder
  // rather than a name". The two chips must be separate elements — folding them into
  // the row's meta line would lose the right-alignment the mockup draws.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const allEntities = [
    ...SAMPLE_FACTIONS,
    ...SAMPLE_LOCATIONS,
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
  ]
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, { project: { path: 'works/test' }, allEntities })
  )

  const scopeChips = mini.collect(tree, (node) => node.props && node.props['data-dn-scope-chip'] !== undefined)
  assert.ok(scopeChips.length >= 1, 'rows carry a scope chip')
  const scopeTexts = scopeChips.map((node) => mini.text(node))
  assert.ok(
    scopeTexts.every((value) => ['现代', '古代', '特殊'].includes(value)),
    `the scope chip reads the Chinese word, got ${JSON.stringify(scopeTexts)}`,
  )
  assert.equal(scopeTexts.some((value) => /modern|ancient|special/.test(value)), false, 'no raw enum leaks into a chip')

  const controlChips = mini.collect(tree, (node) => node.props && node.props['data-dn-control-chip'] !== undefined)
  assert.ok(controlChips.length >= 1, 'rows carry a control chip')
  // A controlled row names its faction in Chinese; an uncontrolled row shows the
  // dashed placeholder instead of disappearing.
  const controlled = controlChips.filter((node) => node.props['data-dn-control-chip'])
  assert.ok(controlled.some((node) => /大周皇室|天机阁/.test(mini.text(node))), 'a controlled row names its faction')
  const empty = controlChips.filter((node) => node.props['data-dn-control-chip'] === '')
  assert.ok(empty.length >= 1, 'an uncontrolled row keeps a placeholder chip')
  assert.equal(
    empty.every((node) => String(node.props.className).includes('border-dashed')),
    true,
    'the placeholder carries the frame\'s dashed border',
  )
})

test('⑭ the 从属关系一览 table uses frame 15\'s exact headers', async () => {
  // Frame 15: "a compact three-column table whose headers are exactly 人物, 势力, 地点".
  // The English glosses the table used to print are not drawn in the mockup, and the
  // cells show names rather than `name (id)` pairs.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const allEntities = [
    ...SAMPLE_FACTIONS,
    ...SAMPLE_LOCATIONS,
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
  ]
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, { project: { path: 'works/test' }, allEntities })
  )
  // `Table` draws its header cells as divs carrying `role="columnheader"` rather than
  // as `<th>` elements, so the role is what identifies a header here.
  const headers = mini.collect(tree, (node) => (node.props || {}).role === 'columnheader').map((node) => mini.text(node))
  for (const expected of ['人物', '势力', '地点']) {
    assert.ok(headers.includes(expected), `the table is headed ${expected}`)
  }
  // The headers are collected by role and are Chinese, so asserting "no English gloss"
  // against them can never fail. What the mockup actually requires is that each header
  // is the bare noun, so assert the exact set instead — a gloss appended to any header
  // changes the set and fails here.
  assert.deepEqual(headers, ['人物', '势力', '地点'], 'each header is exactly the drawn noun')
  // The 势力 column names the faction rather than repeating its id beside it.
  const bodyText = mini.text(tree)
  assert.match(bodyText, /天机阁|大周皇室/, 'a faction name appears in the chain')
  assert.equal(/天机阁 \(faction_core_1\)/.test(bodyText), false, 'the name is not paired with its id')
})

test('⑮ the two topology panels are titled exactly 势力层级 and 空间拓扑', async () => {
  // Frame 15 titles the left panel 势力层级 and the right panel 空间拓扑. The English
  // glosses the headings used to carry are not drawn in the mockup.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, {
      project: { path: 'works/test' },
      allEntities: [...SAMPLE_FACTIONS, ...SAMPLE_LOCATIONS],
    })
  )
  const headings = mini.collect(tree, (node) => node.type === 'h3').map((node) => mini.text(node))
  assert.ok(headings.includes('势力层级'), 'the faction panel is titled 势力层级')
  assert.ok(headings.includes('空间拓扑'), 'the location panel is titled 空间拓扑')
  // Same reasoning: assert the exact set rather than a regex that a Chinese string can
  // never match. The band title is an h3 of its own, so scope the set to the two panels.
  const panelHeadings = mini.collect(tree, (node) => node.type === 'h3')
    .filter((node) => !String(mini.text(node)).includes('从属关系一览'))
    .map((node) => mini.text(node))
  assert.deepEqual(panelHeadings, ['势力层级', '空间拓扑'], 'each panel heading is exactly the drawn title')
})

test('⑯ frame 15 selects a card with a teal ring and brackets one containment', async () => {
  // Frame 15 draws two details the board otherwise omits: "One card is selected with a
  // teal ring", and "a thin teal bracket spans the grandchild and its parent with a
  // tiny caption making the containment relation explicit". Indentation alone implies
  // containment without stating it, so the bracket is a separate mark.
  const mini = createMiniReact()
  const { CanonTopologyView, buildLocationTree } = loadTopologyScope(mini)

  // The bracket is placed on the shallowest nested node, and only once.
  const tree = buildLocationTree([
    { id: 'loc_world', name: '中州大陆', parent_location_id: null, world_scope: 'ancient' },
    { id: 'loc_country', name: '大周王朝', parent_location_id: 'loc_world', world_scope: 'ancient' },
    { id: 'loc_capital', name: '王都', parent_location_id: 'loc_country', world_scope: 'ancient' },
  ])
  const findNode = (nodes, id) => {
    for (const node of nodes || []) {
      if (node.id === id) return node
      const hit = findNode(node.children, id)
      if (hit) return hit
    }
    return null
  }
  const bracketed = []
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (node.bracket) bracketed.push(node.id)
      walk(node.children)
    }
  }
  walk(tree.treeNodes)
  assert.deepEqual(bracketed, ['loc_country'], 'exactly one node carries the bracket, the shallowest nested one')
  assert.match(findNode(tree.treeNodes, 'loc_country').bracket, /大周王朝/, 'the caption names the relation')

  const rendered = await mini.render(mini.react.createElement(CanonTopologyView, {
    project: { path: 'works/test' },
    allEntities: [
      { id: 'loc_world', name: '中州大陆', type: 'location', parent_location_id: null, world_scope: 'ancient' },
      { id: 'loc_country', name: '大周王朝', type: 'location', parent_location_id: 'loc_world', world_scope: 'ancient' },
      { id: 'loc_capital', name: '王都', type: 'location', parent_location_id: 'loc_country', world_scope: 'ancient' },
      { id: 'faction_tian', name: '天机阁', type: 'faction', tier: 'major' },
    ],
  }))
  const brackets = mini.collect(rendered, (node) => node.props && node.props['data-dn-tree-bracket'] !== undefined)
  assert.equal(brackets.length, 1, 'one bracket element renders')
  assert.match(mini.text(brackets[0]), /从属/, 'the bracket carries its caption')

  // Selection: no card is ringed until one is clicked, and the clicked card keeps it.
  const cards = mini.collect(rendered, (node) => node.props && node.props['data-dn-faction-card'] !== undefined)
  assert.ok(cards.length >= 1, 'the faction cards render')
  assert.equal(
    cards.every((card) => String(card.props.className).includes('is-selected')),
    false,
    'no card is ringed before anything is clicked',
  )
  const element = mini.react.createElement(CanonTopologyView, {
    project: { path: 'works/test' },
    allEntities: [{ id: 'faction_tian', name: '天机阁', type: 'faction', tier: 'major' }],
  })
  const fresh = await mini.render(element)
  const target = mini.collect(fresh, (node) => node.props && node.props['data-dn-faction-card'] !== undefined)[0]
  target.props.onClick()
  const after = await mini.render(element)
  const ringed = mini.collect(after, (node) => Boolean((node.props || {})['data-dn-faction-card']))
    .filter((card) => card.props['aria-selected'] === true)
  assert.equal(ringed.length, 1, 'exactly the clicked card is ringed')
  assert.equal(ringed[0].props['data-dn-faction-card'], 'faction_tian', 'the ring is on the card that was clicked')
  assert.equal(ringed[0].props['aria-selected'], true, 'the ringed card reports itself selected')
})

test('⑰ frame 15 draws the panel counts, the card glyph and the chain chevrons', async () => {
  // Three elements frame 15 specifies, adapted to the no-raw-identifier rule:
  //  - each panel carries a count of what it groups;
  //  - each card has "a violet hexagon glyph" and a Chinese faction name, with no
  //    raw id beneath it;
  //  - the chain rows connect their cells with "small right-pointing chevrons".
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const tree = await mini.render(mini.react.createElement(CanonTopologyView, {
    project: { path: 'works/test' },
    allEntities: [
      { id: 'faction_tian', name: '天机阁', type: 'faction', tier: 'major', leader_id: 'char_demo_lead', headquarters_id: 'loc_capital', goals: ['一统江湖'] },
      { id: 'loc_capital', name: '王都', type: 'location', parent_location_id: null, world_scope: 'ancient', controlling_faction_id: 'faction_tian' },
      { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    ],
  }))

  // Neither panel names the source file it reads: the writer picks a faction or a
  // place by its Chinese name, and `canon/entities/*.yaml` is plumbing.
  const sources = mini.collect(tree, (node) => node.props && node.props['data-dn-topology-source'] !== undefined)
  assert.deepEqual(
    sources.map((node) => node.props['data-dn-topology-source']).sort(),
    ['faction', 'location'],
    'each panel is marked with its source',
  )
  assert.ok(!JSON.stringify(tree).includes('canon/'), 'no panel prints a source file path')

  // The card head carries a glyph and the Chinese name, never the raw id.
  const heads = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-faction-head']))
  assert.equal(heads.length, 1, 'the faction card head renders')
  const glyph = mini.collect(heads[0], (node) => node.props && node.props['data-dn-faction-glyph'] !== undefined)
  assert.equal(glyph.length, 1, 'the card carries a glyph')
  const headText = mini.text(heads[0])
  assert.ok(headText.includes('天机阁'), 'the head shows the Chinese name')
  assert.ok(!headText.includes('faction_tian'), 'the head never prints the raw id')

  // The chain connects its cells with chevrons.
  const seps = mini.collect(tree, (node) => String((node.props || {}).className || '').includes('dn-table-sep'))
  assert.ok(seps.length > 0, 'the chain rows carry separators')
  assert.ok(seps.every((node) => mini.text(node) === '›'), 'the separator is a right-pointing chevron')
  // A separator sits between cells, never after the last one: three columns give two.
  const rows = mini.collect(tree, (node) => (node.props || {}).role === 'row')
  const bodyRow = rows.find((row) => mini.collect(row, (node) => String((node.props || {}).className || '').includes('dn-table-sep')).length > 0)
  assert.equal(
    mini.collect(bodyRow, (node) => String((node.props || {}).className || '').includes('dn-table-sep')).length,
    2,
    'three columns are joined by two chevrons, with none trailing the row',
  )

  // Every count on the board reads Chinese: the panels count what they group, and the
  // tier markers are the drawn 主要/次要/背景 words rather than TIER_1..3 ordinals.
  const counts = mini.collect(tree, (node) => node.props && node.props['data-dn-topology-count'] !== undefined)
  assert.deepEqual(
    counts.map((node) => node.props['data-dn-topology-count']).sort(),
    ['faction', 'location'],
    'both panels carry their own count',
  )
  assert.ok(counts.every((node) => /^\d+ (位势力|个空间)$/.test(mini.text(node))), 'a count reads its Chinese noun, not ENTITIES/NODES')
  const boardText = mini.text(tree)
  for (const leak of ['ENTITIES', 'NODES', 'TREE VIEW', 'TIER_']) {
    assert.ok(!boardText.includes(leak), `the board never prints ${leak}`)
  }

  // The location tree labels a place by its name alone.
  const treeLabels = mini.collect(tree, (node) => String((node.props || {}).className || '').includes('dn-tree-label'))
  assert.ok(treeLabels.length > 0, 'the location tree draws its labels')
  assert.ok(
    treeLabels.every((node) => !/\(loc_[a-z_]+\)/.test(mini.text(node))),
    'a tree label is the Chinese name, never the raw id in parentheses',
  )
})

test('⑱ frame 15 stacks its three sections, each one full width', async () => {
  // The view used to draw 势力层级 and 空间拓扑 side by side in a `dn-topology-row`
  // wrapper, with 从属关系一览 below them. Every section is now its own full-width
  // row: the pair squeezed the tier board into a narrow column, leaving a faction
  // card roughly 230px to hold its name, its probe and a three-line detail stack.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, {
      project: { path: 'works/test' },
      allEntities: [...SAMPLE_FACTIONS, ...SAMPLE_LOCATIONS],
    })
  )

  const view = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-topology-view']))
  assert.equal(view.length, 1, 'the topology view renders one container')
  const children = (view[0].props && view[0].props.children) || []
  const list = (Array.isArray(children) ? children : [children]).filter(Boolean)
  const kinds = list.map((node) => (node.props || {})['data-dn-topology-section'])

  assert.equal(list.length, 3, 'the view holds exactly its three sections')
  assert.deepEqual(kinds, ['faction-tiers', 'location-tree', 'belonging-chain'], 'the three sections stack in frame 05 order')
})

test('⑱c the tier board stacks its tiers one per row', async () => {
  // The tiers sat in a `repeat(auto-fit, minmax(260px, 1fr))` grid, so a wide pane
  // packed all three across and each faction card got a fraction of the row. One tier
  // per row is what makes every card inside it full width.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, {
      project: { path: 'works/test' },
      allEntities: [...SAMPLE_FACTIONS, ...SAMPLE_LOCATIONS],
    })
  )
  const board = mini.collect(tree, (node) => (node.props || {})['data-dn-topology-section'] === 'faction-tiers')[0]
  assert.ok(board, 'the tier board renders')
  const boardChildren = (board.props.children || []).filter(Boolean)
  const wrappers = boardChildren.filter((node) => {
    const s = (node.props && node.props.style) || {}
    return s.display === 'flex' && s.flexDirection === 'column'
  })
  // The wrapper is now a Tailwind class rather than an inline style, so it is found by
  // the column class the frame draws the tiers in.
  const column = wrappers.length === 1
    ? wrappers
    : boardChildren.filter((node) => String((node.props || {}).className || '').includes('flex flex-col'))
  assert.equal(column.length, 1, 'the tiers sit in one flex column')

  // Nothing in the board may pack cards into an auto-fit grid: that is the mechanism
  // that split the row between several tiers in the first place.
  const packed = mini.collect(tree, (node) => {
    const s = (node.props && node.props.style) || {}
    return typeof s.gridTemplateColumns === 'string' && s.gridTemplateColumns.includes('auto-fit')
  })
  assert.equal(packed.length, 0, 'no panel packs its cards into auto-fit columns')
})

test('⑱b the stacked sections are divided by a horizontal rule, with no dead query left', () => {
  // The view is already a flex column, so each section stretches to the pane width on
  // its own. Each section is now a self-contained frame-05 card that draws its own
  // border and radius, so the stylesheet owes the layout nothing — the old divider rule
  // and the container query that switched the pair to a column are both gone with the
  // side-by-side pair they served.
  const styles = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  assert.equal(styles.includes('dn-topology-row'), false, 'the side-by-side row is gone')
  assert.equal(styles.includes('@container dn-topology'), false, 'its narrow-width fallback went with it')
  assert.equal(
    styles.includes('.dn-canon-topology-view {'),
    false,
    'the view no longer declares a query container of its own',
  )
  assert.equal(
    styles.includes('.dn-canon-topology-view'),
    false,
    'the migrated view draws its frame with Tailwind utilities, so its legacy rules are gone',
  )
})

test('⑲ buildBelongingChain attaches all membership characters to every row of a faction while keeping leader as character', () => {
  const { buildBelongingChain } = loadTopologyScope()
  const entities = [
    { id: 'char_leader', name: '掌门', type: 'character' },
    { id: 'char_mem_1', name: '弟子甲', type: 'character' },
    { id: 'char_mem_2', name: '弟子乙', type: 'character' },
    { id: 'faction_1', name: '青云门', type: 'faction', leader_id: 'char_leader', headquarters_id: 'loc_hq' },
    { id: 'loc_hq', name: '总舵', type: 'location' },
    { id: 'loc_branch', name: '分舵', type: 'location', controlling_faction_id: 'faction_1' },
  ]
  const memberships = [
    { from: 'char_mem_1', to: 'faction_1', type: 'member_of' },
    { from: 'char_mem_2', to: 'faction_1', type: 'member_of' },
  ]
  const rows = buildBelongingChain(entities, memberships)
  assert.equal(rows.length, 2, '存在总部和受控地点时生成两行')
  for (const row of rows) {
    assert.equal(row.character.id, 'char_leader', 'character 字段保持为 leader')
    const memberIds = row.members.map((m) => m.id)
    assert.ok(memberIds.includes('char_mem_1'), 'members 包含成员1')
    assert.ok(memberIds.includes('char_mem_2'), 'members 包含成员2')
  }
})

test('⑳ buildBelongingChain preserves leader in members without duplicates when leader is not in memberships edges', () => {
  const { buildBelongingChain } = loadTopologyScope()
  const entities = [
    { id: 'char_leader', name: '宗主', type: 'character' },
    { id: 'char_other', name: '护法', type: 'character' },
    { id: 'faction_1', name: '天机阁', type: 'faction', leader_id: 'char_leader', headquarters_id: 'loc_hq' },
    { id: 'loc_hq', name: '总舵', type: 'location' },
  ]
  // leader is NOT in memberships
  const membershipsWithoutLeader = [
    { from: 'char_other', to: 'faction_1', type: 'member_of' },
  ]
  const rows = buildBelongingChain(entities, membershipsWithoutLeader)
  assert.equal(rows.length, 1)
  const leaderOccurrences = rows[0].members.filter((m) => m.id === 'char_leader')
  assert.equal(leaderOccurrences.length, 1, 'leader 未出现在 memberships 时仍包含且仅出现一次')

  // leader IS in memberships as well
  const membershipsWithLeader = [
    { from: 'char_leader', to: 'faction_1', type: 'member_of' },
    { from: 'char_other', to: 'faction_1', type: 'member_of' },
  ]
  const rows2 = buildBelongingChain(entities, membershipsWithLeader)
  const leaderOccurrences2 = rows2[0].members.filter((m) => m.id === 'char_leader')
  assert.equal(leaderOccurrences2.length, 1, 'leader 也在 memberships 时去重仅保留一次')
})

test('㉑ buildBelongingChain drops dangling from references in memberships without producing undefined items', () => {
  const { buildBelongingChain } = loadTopologyScope()
  const entities = [
    { id: 'char_real', name: '实存弟子', type: 'character' },
    { id: 'faction_1', name: '玄剑门', type: 'faction', headquarters_id: 'loc_hq' },
    { id: 'loc_hq', name: '剑堂', type: 'location' },
  ]
  const memberships = [
    { from: 'char_ghost_1', to: 'faction_1', type: 'member_of' },
    { from: 'char_real', to: 'faction_1', type: 'member_of' },
    { from: 'char_ghost_2', to: 'faction_1', type: 'member_of' },
  ]
  const rows = buildBelongingChain(entities, memberships)
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.members.length, 1, '悬空成员被丢弃，仅保留真实成员')
  assert.equal(row.members[0].id, 'char_real')
  for (const member of row.members) {
    assert.ok(member !== undefined, 'members 数组中不得包含 undefined 条目')
    assert.equal(typeof member.id, 'string', 'members 每一项都必须具备有效 id')
  }
})

test('㉒ buildBelongingChain keeps the location as the row backbone even for a faction that only has members', () => {
  const { buildBelongingChain } = loadTopologyScope()
  // The ⑨ contract above: a faction with no place produces no row, because the
  // location is the row's backbone. Membership does not lift that — a faction that
  // exists only as a membership edge still has nowhere to be listed, so it is not a
  // dropped member, it is a faction with no row to appear on.
  const entities = [
    { id: 'char_nomad', name: '流浪刀客', type: 'character' },
    { id: 'faction_nomad', name: '无根游民', type: 'faction' },
  ]
  const memberships = [{ from: 'char_nomad', to: 'faction_nomad' }]
  assert.deepEqual(buildBelongingChain(entities, memberships), [],
    '无地点的势力即使有成员也不产出从属行')

  // Give it a place and the very same membership now has a row to appear on.
  const placed = buildBelongingChain([
    ...entities,
    { id: 'loc_camp', name: '营地', type: 'location', controlling_faction_id: 'faction_nomad' },
  ], memberships)
  assert.equal(placed.length, 1)
  assert.equal(placed[0].location.id, 'loc_camp')
  assert.deepEqual(placed[0].members.map((m) => m.id), ['char_nomad'])
})

test('㉓ CanonTopologyView renders members joined with Chinese comma from bible_summary and falls back to dash when missing', async () => {
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)

  // 1. With memberships: names joined by '、'
  const projectWithMembers = {
    path: 'works/test',
    bible_summary: {
      entities: [
        { id: 'char_a', name: '张小凡', type: 'character' },
        { id: 'char_b', name: '陆雪琪', type: 'character' },
        { id: 'faction_1', name: '青云门', type: 'faction', headquarters_id: 'loc_1' },
        { id: 'loc_1', name: '青云山', type: 'location' },
      ],
      memberships: [
        { from: 'char_a', to: 'faction_1' },
        { from: 'char_b', to: 'faction_1' },
      ],
    },
  }

  const treeWithMembers = await mini.render(
    mini.react.createElement(CanonTopologyView, { project: projectWithMembers })
  )
  const textWithMembers = mini.text(treeWithMembers)
  assert.ok(textWithMembers.includes('张小凡、陆雪琪'), 'bible_summary 带 memberships 时表格文本中两成员名以顿号连接')

  // 2. Without memberships: faction without leader/members falls back to '—' without throwing
  const projectWithoutMembers = {
    path: 'works/test',
    bible_summary: {
      entities: [
        { id: 'faction_no_mem', name: '无主荒帮', type: 'faction', headquarters_id: 'loc_2' },
        { id: 'loc_2', name: '荒原', type: 'location' },
      ],
    },
  }

  const treeWithoutMembers = await mini.render(
    mini.react.createElement(CanonTopologyView, { project: projectWithoutMembers })
  )
  const textWithoutMembers = mini.text(treeWithoutMembers)
  assert.ok(textWithoutMembers.includes('—'), '缺失 memberships 且无 leader 时人物列仍显示破折号且不报错')
  assert.ok(textWithoutMembers.includes('无主荒帮'), '势力名称正常呈现')
})

test('㉔ the faction cards and location rows hand an entity to 关系探针', async () => {
  // 势力与空间 draws the same 关系探针 the 条目列表 rows already carry: the board is
  // where a writer reads a faction, so it is where they ask to see that faction's
  // relations. The probe hands the raw id up; routing is the caller's job, and the
  // topology view owns no stage of its own.
  const mini = createMiniReact()
  const { CanonTopologyView } = loadTopologyScope(mini)
  const probed = []
  const tree = await mini.render(
    mini.react.createElement(CanonTopologyView, {
      project: { path: 'works/test' },
      allEntities: [...SAMPLE_FACTIONS, ...SAMPLE_LOCATIONS],
      onActivateProbe: (id) => probed.push(id),
    })
  )

  // One probe per faction card.
  const cardProbes = mini.collect(tree, (node) => node.props && node.props['data-dn-probe'] === 'faction_core_1')
  assert.equal(cardProbes.length, 1, 'each faction card carries one 关系探针')
  assert.equal(mini.text(cardProbes[0]), '关系探针', 'the card probe is the drawn action')
  // The probe is not the card's own click target: probing must not also select the
  // card and open its record, so it stops the event it was clicked with.
  let stopped = 0
  cardProbes[0].props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.equal(stopped, 1, 'the probe swallows the click so the card does not also open')

  // One probe per location row, carrying that row's own id.
  const rowProbes = mini.collect(tree, (node) => node.props && node.props['data-dn-probe'] === 'loc_capital')
  assert.equal(rowProbes.length, 1, 'each location row carries one 关系探针')
  rowProbes[0].props.onClick({ stopPropagation: () => { stopped += 1 } })

  assert.deepEqual(probed, ['faction_core_1', 'loc_capital'], 'the probe hands up the raw entity id')

  // A board with no handler draws no probe, so a read-only host is unchanged.
  const bare = await mini.render(
    mini.react.createElement(CanonTopologyView, {
      project: { path: 'works/test' },
      allEntities: [...SAMPLE_FACTIONS, ...SAMPLE_LOCATIONS],
    })
  )
  assert.equal(
    mini.collect(bare, (node) => node.props && node.props['data-dn-probe'] !== undefined).length,
    0,
    'no handler means no probe affordance',
  )
})

test('㉕ 势力与空间 hands the probe up through the directory layer', async () => {
  // The wiring, not the button: the board renders a probe only when its host passes
  // a handler, so a directory layer that forgot to thread one would draw a card with
  // no probe at all and every unit test above would stay green.
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadTopologyScope(mini)
  const probed = []
  const tree = await mini.render(
    mini.react.createElement(CanonDirectoryView, {
      project: {
        path: 'works/test',
        bible_summary: {
          counts: { factions: 4, locations: 5 },
          entities: [...SAMPLE_FACTIONS, ...SAMPLE_LOCATIONS],
        },
      },
      category: 'factions_locations',
      onActivateProbe: (id) => probed.push(id),
    })
  )

  const probe = mini.collect(tree, (node) => node.props && node.props['data-dn-probe'] === 'faction_core_1')[0]
  assert.ok(probe, 'the directory layer threads 关系探针 into the board')
  probe.props.onClick({ stopPropagation: () => {} })
  assert.deepEqual(probed, ['faction_core_1'], 'the board probe reaches the directory layer')
})

test('㉖ the 设定 stage threads 关系探针 into the board', () => {
  // 势力与空间 opens the topology board from the 设定 stage's directory layer. The
  // board is mounted in `views/canon-entity.js`, which must pass the handler or the
  // board draws a card with no probe.
  const source = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')
  const at = source.indexOf('h(CanonTopologyView, {')
  assert.ok(at >= 0, 'views/canon-entity.js mounts the topology board')
  // Asserted by position rather than by a regex over the call body: the body holds
  // nested `})` pairs, and a non-greedy match stops at the first of them. Nothing
  // after the board's own call passes a probe, so the first occurrence after it is
  // the board's.
  assert.ok(
    source.indexOf('onActivateProbe', at) > at,
    'views/canon-entity.js threads 关系探针 into the board',
  )
  // The stage owns no detail surface of its own, so it is the one host that turns a
  // probed id into a relations-stage request. The drawer reaches the same stage
  // through the canvas's own handleActivateProbe (see the relations-graph suite).
  const stage = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')
  assert.match(
    stage,
    /onSelectStage\('relations', \{ focusEntityId: entityId \}\)/,
    'the stage names the relations stage and carries the target',
  )
})

test('㉗ the character rows name a role in Chinese, never the raw enum', async () => {
  // The row subtitle read the stored role value straight through, so a supporting
  // character printed the bare word. The enum table owns the wording and the form's own
  // dropdown reads the same entry, so the row reads it too. The stance beside it is not
  // stored at all — it is derived from the register, so this test hands the view the
  // relations and proves the label tracks the edges rather than a field.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: {
          schema: 'novel.relations.v2',
          relations: [
            { id: 'rel_1', from: 'char_a', to: 'char_c', type: 'opposes', sentiment: 'conflict' },
          ],
        },
      }),
    })
    const { CanonDirectoryView } = loadTopologyScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonDirectoryView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entities: [
              { id: 'char_a', name: '沈砚', type: 'character', role: 'protagonist', aliases: [] },
              { id: 'char_b', name: '示例父亲', type: 'character', role: 'minor', aliases: [] },
              { id: 'char_c', name: '邵振邦', type: 'character', role: 'supporting', aliases: ['邵哥'] },
            ],
          },
        },
        category: 'characters',
      })
    )

    const rows = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-row-id']))
    const subtitleOf = (name) => {
      const row = rows.find((node) => mini.text(node).includes(name))
      return row ? mini.text(row) : ''
    }
    assert.match(subtitleOf('沈砚'), /主角/, 'a protagonist row reads 主角')
    assert.match(subtitleOf('示例父亲'), /次要角色/, 'a minor row reads its Chinese role')
    // 邵振邦's 对立 comes from the relation above, not from his own file: he carries no
    // stance field, and the label still reads it.
    assert.match(subtitleOf('邵振邦'), /重要配角 · 对立\/反派/, 'a row reads both axes in Chinese')
    assert.ok(!/\bminor\b/.test(subtitleOf('示例父亲')), 'the raw role enum never reaches the row')
    assert.ok(!/\bsupporting\b|\bopponent\b/.test(subtitleOf('邵振邦')), 'no raw enum reaches any row')
    // The protagonist's own stance is measured against themselves, so the row omits it
    // rather than printing a 中立 that would read as a judgement.
    assert.ok(!/主角 · 中立/.test(subtitleOf('沈砚')), 'the protagonist row carries no derived stance')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('㉘ the listing-row probe tooltip names no kind it cannot know', async () => {
  // The 条目列表 probe is drawn on every entity category — 角色谱系, 势力与空间 and
  // 宝物与功法 — but its hover text said 该角色 on all of them, so hovering a faction
  // row claimed the button would open a CHARACTER's relations. The button routes to
  // the graph for whatever id it was handed, so its tooltip must not name a kind.
  //
  // Only the LISTING row's probe is in scope: the topology board's two probes are
  // bound to one panel each (a faction card, a location row), so naming their kind is
  // accurate there and they are asserted elsewhere.
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadTopologyScope(mini)
  const KIND_WORDS = ['角色', '势力', '空间', '道具', '功法']
  const PROJECT = {
    path: 'works/test',
    bible_summary: {
      counts: { characters: 1, factions: 1, locations: 1, items: 1 },
      entities: [
        { id: 'char_a', name: '沈砚', type: 'character', role: 'protagonist', aliases: [] },
        { id: 'faction_a', name: '天机阁', type: 'faction', tier: 'major', aliases: [] },
        { id: 'loc_a', name: '王都', type: 'location', world_scope: 'ancient', aliases: [] },
        { id: 'item_a', name: '黑本子', type: 'item', tier: 'mortal', aliases: [] },
      ],
    },
  }
  // The listing row's probe carries no `data-dn-probe`; the board's two do. That
  // attribute is what separates them, so it is the selector.
  const rowProbeTitles = (tree) => mini
    .collect(tree, (node) => node.type === 'button'
      && node.props['data-dn-probe'] === undefined
      && mini.text(node).includes('关系探针'))
    .map((node) => String(node.props.title || ''))

  for (const category of ['characters', 'items_arts']) {
    const tree = await mini.render(
      mini.react.createElement(CanonDirectoryView, { project: PROJECT, category, onActivateProbe: () => {} })
    )
    const titles = rowProbeTitles(tree)
    assert.ok(titles.length > 0, `${category} draws a listing-row probe`)
    for (const title of titles) {
      assert.ok(title.includes('关系画布'), `${category} probe says where it goes`)
      for (const word of KIND_WORDS) {
        assert.ok(!title.includes(word), `${category} probe must not claim 该${word} (title: ${title})`)
      }
    }
  }

  // 势力与空间 opens on 拓扑视界, so its listing has to be selected first. This is
  // the category the defect was reported on: the same row probe serves factions and
  // places, and it claimed 角色.
  const topology = await mini.render(
    mini.react.createElement(CanonDirectoryView, { project: PROJECT, category: 'factions_locations', onActivateProbe: () => {} })
  )
  const toList = mini.collect(topology, (node) => node.type === 'button' && mini.text(node) === '条目列表')[0]
  assert.ok(toList, '势力与空间 offers the 条目列表 view')
  toList.props.onClick()
  const listed = await mini.render(
    mini.react.createElement(CanonDirectoryView, { project: PROJECT, category: 'factions_locations', onActivateProbe: () => {} })
  )
  const factionTitles = rowProbeTitles(listed)
  assert.ok(factionTitles.length > 0, '势力与空间 lists rows carrying a probe')
  for (const title of factionTitles) {
    for (const word of KIND_WORDS) {
      assert.ok(!title.includes(word), `the 势力与空间 row probe must not claim 该${word} (title: ${title})`)
    }
  }
})

test('㉙ the entity form probe tooltip names no kind it cannot know', async () => {
  // The same defect one layer in: the entity form draws ONE probe button for all five
  // entity specs, and its tooltip also said 该角色 — so opening a 功法秘籍 record and
  // hovering its probe claimed the button would show a character's relations.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const { CanonEntityView } = loadTopologyScope(mini)
    const cases = [
      ['canon/entities/faction_x.yaml', { schema: 'novel.entity.faction.v2', id: 'faction_x', type: 'faction', name: '天机阁' }],
      ['canon/entities/art_x.yaml', { schema: 'novel.entity.technique.v2', id: 'art_x', type: 'technique', name: '落星剑诀' }],
    ]
    for (const [filePath, data] of cases) {
      const payload = { version: '1', data }
      globalThis.fetch = async () => ({
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      })
      const tree = await mini.render(
        mini.react.createElement(CanonEntityView, {
          project: { path: 'works/test' },
          filePath,
          onActivateProbe: () => {},
        })
      )
      const probe = mini.collect(tree, (node) => node.type === 'button' && mini.text(node).includes('关系探针'))[0]
      assert.ok(probe, `${filePath} draws its probe`)
      const title = String(probe.props.title || '')
      assert.ok(title.includes('关系画布'), `${filePath} probe says where it goes`)
      for (const word of ['角色', '势力', '空间', '道具', '功法']) {
        assert.ok(!title.includes(word), `${filePath} probe must not claim 该${word} (title: ${title})`)
      }
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})
