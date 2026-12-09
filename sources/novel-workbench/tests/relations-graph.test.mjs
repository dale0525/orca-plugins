/**
 * Tests for character relation network graph (F3 / P3, Frame 14).
 * Exercises deterministic DOM-free layout, 14 closed relation types,
 * stroke width / sentiment mapping, neighbourhood highlighting, and drawer two-mode toggle.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')
const CLIENT_SHELL_ENTRY = resolve(REPO_ROOT, 'tests/support/client-shell-entry.js')

function loadGraphScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = [
    'constants.js',
    'runtime.js',
    'styles.js',
    'ui.js',
    // canvas/model.js is fragment 11, ahead of story/relations-graph.js (fragment 21)
    // in the real bundle, so the two fragments share one scope at runtime.
    'canvas/model.js',
    'story/relations-graph.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { computeRelationsGraphLayout, RelationsGraphView, relationsGraphExportText, extractFixedRelations, resolveEdgeLabelPositions, estimateNodeFootprint, computeFactionBoxes, CLOSED_RELATION_TYPES, RELATION_TYPE_FAMILIES, RELATION_TYPE_LABELS, RELATION_SENTIMENT_LABELS, FIXED_RELATION_TYPES, FIXED_RELATION_LABELS, GRAPH_DASH_PATTERN, SENTIMENT_COLORS, NODE_GLYPH, CanonEntityView }\n'
  )
  return { ...factory(React, h), mini }
}

const SAMPLE_ENTITIES = [
  { id: 'char_demo_lead', name: '沈砚', type: 'character' },
  { id: 'char_lin', name: '林小满', type: 'character' },
  { id: 'faction_tian', name: '天机阁', type: 'faction' },
  { id: 'loc_capital', name: '大周王都', type: 'location' },
]

const ALL_14_RELATIONS = [
  // Between two characters on purpose: a faction membership is drawn as a box around
  // the member now, so this fixture states the type where it still draws an edge.
  { id: 'rel_1', from: 'char_demo_lead', to: 'char_lin', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'rel_2', from: 'char_lin', to: 'char_demo_lead', type: 'alliance', strength: 4, sentiment: 'positive' },
  { id: 'rel_3', from: 'char_demo_lead', to: 'char_lin', type: 'rivalry', strength: 2, sentiment: 'conflict' },
  { id: 'rel_4', from: 'char_demo_lead', to: 'char_lin', type: 'leads', strength: 5, sentiment: 'positive' },
  { id: 'rel_5', from: 'faction_tian', to: 'loc_capital', type: 'controls', strength: 4, sentiment: 'neutral' },
  { id: 'rel_6', from: 'char_demo_lead', to: 'faction_tian', type: 'opposes', strength: 3, sentiment: 'conflict' },
  { id: 'rel_7', from: 'faction_tian', to: 'loc_capital', type: 'contests', strength: 2, sentiment: 'conflict' },
  { id: 'rel_8', from: 'char_demo_lead', to: 'char_lin', type: 'family', strength: 5, sentiment: 'positive' },
  { id: 'rel_9', from: 'char_demo_lead', to: 'char_lin', type: 'relationship', strength: 3, sentiment: 'mixed' },
  { id: 'rel_10', from: 'char_demo_lead', to: 'faction_tian', type: 'tension', strength: 3, sentiment: 'unstable' },
  { id: 'rel_11', from: 'faction_tian', to: 'loc_capital', type: 'secret_at', strength: 1, sentiment: 'neutral' },
  { id: 'rel_12', from: 'faction_tian', to: 'loc_capital', type: 'base_at', strength: 4, sentiment: 'positive' },
  { id: 'rel_13', from: 'char_demo_lead', to: 'loc_capital', type: 'event_at', strength: 2, sentiment: 'neutral' },
  { id: 'rel_14', from: 'char_demo_lead', to: 'loc_capital', type: 'active_at', strength: 3, sentiment: 'positive' },
]

test('① computeRelationsGraphLayout is a deterministic pure function of its input', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()

  const res1 = computeRelationsGraphLayout(ALL_14_RELATIONS, SAMPLE_ENTITIES)
  const res2 = computeRelationsGraphLayout(ALL_14_RELATIONS, SAMPLE_ENTITIES)

  assert.deepEqual(res1, res2, 'identical inputs must produce identical layout objects without randomness')
})

test('② nodes are grouped by ID prefix and sorted lexicographically', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()

  const entities = [
    { id: 'loc_z_temple', name: '古庙' },
    { id: 'loc_a_city', name: '古城' },
    { id: 'char_b_master', name: '二师兄' },
    { id: 'char_a_disciple', name: '小师妹' },
    { id: 'faction_b_clan', name: '玄剑门' },
    { id: 'faction_a_guild', name: '天宝商会' },
  ]
  const relations = [
    { id: 'rel_test', from: 'char_a_disciple', to: 'loc_a_city', type: 'active_at' },
  ]

  const layout = computeRelationsGraphLayout(relations, entities)
  assert.equal(layout.nodes.length, 6)

  const charNodes = layout.nodes.filter((n) => n.kind === 'character')
  assert.deepEqual(charNodes.map((n) => n.id), ['char_a_disciple', 'char_b_master'], 'characters must be sorted by id')

  const factionNodes = layout.nodes.filter((n) => n.kind === 'faction')
  assert.deepEqual(factionNodes.map((n) => n.id), ['faction_a_guild', 'faction_b_clan'], 'factions must be sorted by id')

  const locNodes = layout.nodes.filter((n) => n.kind === 'location')
  assert.deepEqual(locNodes.map((n) => n.id), ['loc_a_city', 'loc_z_temple'], 'locations must be sorted by id')
})

test('③ all 14 closed relation_type values are supported and out-of-set types are rejected', () => {
  const { computeRelationsGraphLayout, CLOSED_RELATION_TYPES } = loadGraphScope()

  assert.equal(CLOSED_RELATION_TYPES.length, 14, 'must declare exactly 14 closed relation types')

  const layoutAll = computeRelationsGraphLayout(ALL_14_RELATIONS, SAMPLE_ENTITIES)
  assert.equal(layoutAll.edges.length, 14, 'all 14 closed types must produce valid edges')

  // Out-of-set type rejection
  const invalidRelation = [
    { id: 'rel_bad', from: 'char_demo_lead', to: 'char_lin', type: 'invented_fake_type' },
  ]
  const layoutInvalid = computeRelationsGraphLayout(invalidRelation, SAMPLE_ENTITIES)
  assert.equal(layoutInvalid.edges.length, 0, 'out-of-set relation types must be rejected')
})

test('④ strength 1-5 maps to strictly distinguishable stroke widths', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()

  const strengthRelations = [1, 2, 3, 4, 5].map((s) => ({
    id: `rel_s_${s}`,
    from: 'char_demo_lead',
    to: 'char_lin',
    type: 'relationship',
    strength: s,
  }))

  const layout = computeRelationsGraphLayout(strengthRelations, SAMPLE_ENTITIES)
  const widths = layout.edges.map((e) => e.strokeWidth)
  assert.equal(widths.length, 5)

  for (let i = 0; i < widths.length - 1; i++) {
    assert.ok(widths[i] < widths[i + 1], `strokeWidth for strength ${i + 1} must be less than strength ${i + 2}`)
  }
  // Pinned to the tier ladder the source comment documents, so the comment and the
  // formula cannot drift apart again: this exact disagreement (`2.5, 3.5, 4.75` in
  // the comment vs `2.625, 3.75, 4.875` in the code) survived the original review.
  assert.deepEqual(widths, [1.5, 2.625, 3.75, 4.875, 6], 'one distinguishable width per strength tier')
})

test('⑤ sentiment maps to distinguishable host theme tones with zero literal hex', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()

  const sentimentRelations = ['positive', 'neutral', 'conflict', 'mixed', 'unstable'].map((sent, idx) => ({
    id: `rel_sent_${idx}`,
    from: 'char_demo_lead',
    to: 'char_lin',
    type: 'relationship',
    sentiment: sent,
  }))

  const layout = computeRelationsGraphLayout(sentimentRelations, SAMPLE_ENTITIES)
  // The edge's stroke IS its tone, so this reads the one colour property there is.
  const colors = layout.edges.map((e) => e.stroke)
  const uniqueColors = new Set(colors)
  assert.equal(uniqueColors.size, 5, 'each sentiment must have a distinct tone')

  for (const c of colors) {
    assert.ok(typeof c === 'string' && c.startsWith('var(--dn-'), 'colors must use host theme aliases, never literal hex')
    assert.ok(!c.includes('#'), 'no literal hex colours allowed')
  }
})

test('⑥ empty relations array renders empty state gracefully without throwing', async () => {
  const mini = createMiniReact()
  const { computeRelationsGraphLayout, RelationsGraphView } = loadGraphScope(mini)

  const emptyLayout = computeRelationsGraphLayout([], [])
  assert.deepEqual(emptyLayout.nodes, [])
  assert.deepEqual(emptyLayout.edges, [])

  const tree = await mini.render(
    mini.react.createElement(RelationsGraphView, {
      relations: [],
      allEntities: [],
    })
  )
  const text = JSON.stringify(tree)
  assert.ok(text.includes('暂无') || text.includes('关系'), 'must render empty state message')
})

test('⑦ selecting a node highlights its neighbourhood and dims non-neighbour elements', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const relations = [
    { id: 'r1', from: 'char_demo_lead', to: 'char_lin', type: 'alliance' },
    // faction_tian is two hops from char_demo_lead: reachable, but NOT a direct
    // neighbour. It has to be reachable at all, because the radial layout drops
    // entities the focus cannot reach instead of parking them on an outer ring.
    { id: 'r2', from: 'char_lin', to: 'faction_tian', type: 'opposes' },
  ]
  const entities = [
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    { id: 'char_lin', name: '林小满', type: 'character' },
    { id: 'faction_tian', name: '天机阁', type: 'faction' },
  ]

  const element = mini.react.createElement(RelationsGraphView, {
    relations,
    allEntities: entities,
  })

  let tree = await mini.render(element)

  // Find node for char_demo_lead and click to select
  const nodes = mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'])
  const chenNode = nodes.find((n) => n.props['data-dn-graph-node'] === 'char_demo_lead')
  assert.ok(chenNode, 'must find node for char_demo_lead')

  chenNode.props.onClick({ preventDefault: () => {} })
  tree = await mini.render(element)

  // In the updated tree, char_demo_lead and char_lin are in neighbourhood (opacity: 1), faction_tian is dimmed
  const updatedNodes = mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'])
  const tianNode = updatedNodes.find((n) => n.props['data-dn-graph-node'] === 'faction_tian')
  assert.ok(tianNode, 'must find faction_tian node')
  // `opacity` is an SVG ATTRIBUTE on the node group, not an inline style, so the
  // old `props.style.opacity < 1` half was always undefined and the assertion really
  // rested on the class name alone. Assert the attribute that carries the value.
  assert.ok(tianNode.props.opacity < 1, 'non-neighbour node must be dimmed via its opacity attribute')
  assert.ok(String(tianNode.props.className).includes('is-dimmed'), 'and it is marked as dimmed')
})

test('⑧ CanonEntityView provides 图谱 / 列表 two-mode toggle for relations.yaml, defaulting to graph', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.relations.v2',
        relations: ALL_14_RELATIONS,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadGraphScope(mini)
    const element = mini.react.createElement(CanonEntityView, {
      project: {
        path: 'works/test',
        bible_summary: { entities: SAMPLE_ENTITIES },
      },
      filePath: 'canon/relations.yaml',
    })

    let tree = await mini.render(element)

    // Mode toggle buttons must exist
    const toggleButtons = mini.collect(tree, (n) => n.props && n.props['data-dn-view-toggle'])
    assert.ok(toggleButtons.length >= 2, 'must render 图谱 / 列表 mode toggle buttons')

    // Default mode is graph: SVG or graph element is present
    const svgs = mini.collect(tree, (n) => n.type === 'svg')
    assert.ok(svgs.length >= 1, 'default mode must render the relations SVG graph')

    // The record is named by its KIND, and that name lives in the drawer head —
    // so this view prints no file name of its own, with or without a host header
    // above it.
    const heading = mini.collect(tree, (n) => n.props && n.props.className === 'dn-editor-title')
    assert.equal(heading.length, 0, 'the editor must not title itself with the file name')

    // Click list toggle button
    const listButton = toggleButtons.find((n) => n.props['data-dn-view-toggle'] === 'form')
    assert.ok(listButton, 'must find list/form toggle button')

    listButton.props.onClick({ preventDefault: () => {} })
    tree = await mini.render(element)

    // Now in form mode: all 11 fields must be editable in the collection form
    const inputs = mini.collect(tree, (n) => n.type === 'input' || n.type === 'textarea' || n.type === 'select')
    assert.ok(inputs.length >= 11, 'form mode must preserve the 11 structured fields for editing')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑨ source files contain the V3 compatibility note comment', () => {
  const relGraphSrc = readFileSync(resolve(CLIENT_DIR, 'story/relations-graph.js'), 'utf8')
  assert.match(relGraphSrc, /\.2/, 'story/relations-graph.js must record V3 compatibility rationale')
})

// --- Frame 14 graph body -----------------------------------------------------

const FRAME14_RELATIONS = [
  // 天穹教 holds nobody here on purpose: frame 14 tests edge, glyph and label rendering,
  // and a faction that holds a member is a box rather than a node. Containment has its
  // own fixtures below, so this one stays about the wires.
  { id: 'r1', from: 'char_su_mo', to: 'char_mo_yan', type: 'leads', direction: 'source_to_target', sentiment: 'positive', strength: 5 },
  { id: 'r6', from: 'faction_tianqiong', to: 'loc_wu_gang', type: 'controls', direction: 'source_to_target', sentiment: 'neutral', strength: 3 },
  { id: 'r2', from: 'char_lin_yue', to: 'char_su_mo', type: 'relationship', direction: 'source_to_target', sentiment: 'positive', strength: 4 },
  { id: 'r3', from: 'char_su_mo', to: 'char_lu_chen', type: 'rivalry', direction: 'mutual', sentiment: 'conflict', strength: 3 },
  { id: 'r4', from: 'char_su_mo', to: 'loc_kunlun', type: 'base_at', direction: 'source_to_target', sentiment: 'neutral', strength: 4 },
  { id: 'r5', from: 'char_lin_yue', to: 'loc_wu_gang', type: 'active_at', direction: 'source_to_target', sentiment: 'neutral', strength: 2 },
]

const FRAME14_ENTITIES = [
  { id: 'char_su_mo', name: '苏墨', type: 'character' },
  { id: 'char_lin_yue', name: '林月', type: 'character' },
  { id: 'char_lu_chen', name: '陆沉', type: 'character' },
  { id: 'char_mo_yan', name: '莫言', type: 'character' },
  { id: 'faction_tianqiong', name: '天穹教', type: 'faction' },
  { id: 'loc_kunlun', name: '昆仑山', type: 'location' },
  { id: 'loc_wu_gang', name: '雾港', type: 'location' },
]

test('⑩ frame 14 draws one distinct shape per node kind, not one rounded rect for all three', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)

  assert.equal(layout.nodes.length, 7)
  for (const node of layout.nodes) {
    assert.ok(['character', 'faction', 'location'].includes(node.kind), 'every node carries a kind: ' + node.id)
  }
  // The three kinds must be distinguishable by SHAPE, so each needs its own
  // geometry marker; a single `rect` with a different corner radius was the old
  // implementation and is exactly what frame 14 does not do.
  const shapes = new Set(layout.nodes.map((n) => n.shape))
  assert.deepEqual([...shapes].sort(), ['circle', 'hexagon', 'square'])
})

test('⑪ the node prints its Chinese name and no English id', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))

  // The node prints its Chinese name and nothing else. The English id was drawn
  // under it as muted monospace; the writer asked for it to be removed, so the
  // assertion is now its ABSENCE — a test that merely stopped checking would let a
  // regression reintroduce the id silently.
  const text = mini.text(tree)
  for (const name of ['苏墨', '林月', '陆沉', '天穹教', '昆仑山', '雾港']) {
    assert.ok(text.includes(name), 'the node shows its Chinese name: ' + name)
  }
  for (const id of ['char_su_mo', 'char_lin_yue', 'char_lu_chen', 'faction_tianqiong', 'loc_kunlun', 'loc_wu_gang']) {
    assert.ok(!text.includes(id), 'the node does not print its English id: ' + id)
  }
  const idNodes = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-node-id']))
  assert.equal(idNodes.length, 0, 'no node carries an id label element')
})

test('⑫ frame 14 draws directed edges with an arrowhead marker', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView, SENTIMENT_COLORS } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))

  // A marker definition must exist and the edges must reference it, otherwise the
  // arrowheads are declared but never painted.
  const markers = mini.collect(tree, (n) => n.type === 'marker')
  assert.ok(markers.length >= 1, 'the SVG declares at least one arrowhead marker')
  const markerIds = markers.map((m) => m.props.id).filter(Boolean)
  assert.ok(markerIds.length >= 1, 'each marker carries an id so edges can reference it')

  // A marker cannot inherit the referencing path's stroke, so an arrowhead can only
  // carry the edge's colour if one marker exists per colour. One shared marker would
  // paint every head the same shade and silently drop the tone the stroke carries.
  const fillByMarkerId = new Map(markers.map((m) => [m.props.id, m.children[0].props.fill]))
  assert.deepEqual(
    [...fillByMarkerId.values()].sort(),
    Object.values(SENTIMENT_COLORS).slice().sort(),
    'one arrowhead per sentiment tone, painted in that tone',
  )

  const edgePaths = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-edge-path']))
  assert.equal(edgePaths.length, FRAME14_RELATIONS.length, 'one path per relation')
  for (const path of edgePaths) {
    assert.ok(path.props.markerEnd, 'the edge points at an arrowhead marker')
    const referenced = String(path.props.markerEnd).replace('url(#', '').replace(')', '')
    assert.equal(fillByMarkerId.get(referenced), path.props.stroke,
      'edge ' + path.props['data-dn-edge-path'] + ' points at a head of its own colour')
  }
})

test('⑬ frame 14 prints a midpoint label of relation word plus two middle-dot qualifiers', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)

  for (const edge of layout.edges) {
    assert.ok(edge.midLabel, 'every edge carries a midpoint label')
    // Three real closed-set values joined by the middle dot: the relation word,
    // the sentiment word and the direction word. No invented prose.
    assert.equal(edge.midLabel.split('·').length, 3, 'label is word + two qualifiers: ' + edge.midLabel)
  }

  const r1 = layout.edges.find((e) => e.id === 'r1')
  assert.equal(r1.midLabel, '统领·正面·→')
  const r3 = layout.edges.find((e) => e.id === 'r3')
  assert.equal(r3.midLabel, '竞争·冲突·相互')
  // The label must be projected from the shared vocabulary, not a second copy of it.
  const { RELATION_TYPE_LABELS, RELATION_SENTIMENT_LABELS } = loadGraphScope()
  assert.equal(r1.midLabel.split('·')[0], RELATION_TYPE_LABELS.leads)
  assert.equal(r1.midLabel.split('·')[1], RELATION_SENTIMENT_LABELS.positive)

  // No fixture relation carries a `label`, so every edge exercises the fallback —
  // which is what the tooltip and the node modal print. Falling back to `type`
  // printed the raw enum key, i.e. English, in a Chinese surface.
  for (const edge of layout.edges) {
    assert.equal(edge.label, RELATION_TYPE_LABELS[edge.type],
      'edge ' + edge.id + ' falls back to the shared Chinese relation word, not the enum key')
  }
})

test('⑭ frame 14 colours edges by sentiment and dashes the spatiotemporal ones', () => {
  // The colour channel and the dash channel, kept apart: colour carries the
  // sentiment tone (so the 边颜色·情感 key opens its own lock) and the dash carries
  // the relation family. When the colour carried the family instead, all four edges
  // of the real work came out the same shade and the sentiment row keyed nothing.
  const { computeRelationsGraphLayout, SENTIMENT_COLORS } = loadGraphScope()
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)

  const social = layout.edges.filter((e) => e.family === 'social')
  const spatio = layout.edges.filter((e) => e.family === 'spatiotemporal')
  assert.equal(social.length, 4)
  assert.equal(spatio.length, 2)

  for (const edge of social) {
    assert.ok(!edge.dash, 'a registered social edge is solid')
  }
  for (const edge of spatio) {
    assert.ok(edge.dash, 'spatiotemporal edges are dashed')
  }

  // One colour per tone, and the edge's stroke IS that colour — not a second copy
  // of the palette kept beside it.
  for (const edge of layout.edges) {
    assert.equal(edge.stroke, SENTIMENT_COLORS[edge.sentiment],
      'edge ' + edge.id + ' draws the tone its sentiment names')
  }
  assert.notEqual(SENTIMENT_COLORS.positive, SENTIMENT_COLORS.conflict, 'opposite tones differ in colour')
  assert.notEqual(SENTIMENT_COLORS.positive, SENTIMENT_COLORS.neutral, 'a warm and a flat tone differ in colour')

  // Host theme aliases only — the same discipline test ⑤ enforces. A literal hex
  // would break the deployment's light/dark themes.
  for (const value of Object.values(SENTIMENT_COLORS)) {
    assert.ok(value.startsWith('var(--dn-'), 'sentiment colours use host theme aliases: ' + value)
    assert.ok(!value.includes('#'), 'no literal hex in sentiment colours')
  }

  // The two channels are drawn from two properties: two edges that share a family
  // but not a tone must differ in stroke, and two that share a tone but not a
  // family must differ in dash. Either one collapsing would merge the channels.
  const socialConflict = layout.edges.find((e) => e.id === 'r3')
  const socialPositive = layout.edges.find((e) => e.id === 'r1')
  assert.equal(socialConflict.family, socialPositive.family)
  assert.notEqual(socialConflict.stroke, socialPositive.stroke,
    'same family, different tone: the colour must still tell them apart')
  const spatioNeutral = layout.edges.find((e) => e.id === 'r4')
  assert.equal(spatioNeutral.sentiment, 'neutral')
  assert.equal(spatioNeutral.stroke, SENTIMENT_COLORS.neutral,
    'the tone colour is the same whichever family draws it')
  assert.ok(spatioNeutral.dash, 'and the family is still readable off the dash')
})

test('⑮ frame 14 keys each family with a neutral-ink line in the family legend', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView, RELATION_TYPE_FAMILIES, SENTIMENT_COLORS } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))

  const group = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-family-legend-group']))
  assert.equal(group.length, 1, 'the legend has one 族系连线 group')
  const groupText = mini.text(group[0])
  assert.match(groupText, /族系连线/, 'the group is captioned')

  // One sample per family — and every family the edges can be drawn in must have one,
  // or a reader sees a line the key does not name.
  const families = [...new Set(Object.values(RELATION_TYPE_FAMILIES))]
  const swatches = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-family-swatch']))
  assert.deepEqual(
    swatches.map((n) => n.props['data-dn-family-swatch']).sort(),
    families.slice().sort(),
    'one swatch per family, and no family left unlisted',
  )

  // The 族系连线 key describes the DASH, so it must not claim a colour: its samples
  // are neutral ink, never one of the sentiment tones. A key painted in a tone would
  // send the reader looking for that colour in a picture that spends it elsewhere.
  const tones = new Set(Object.values(SENTIMENT_COLORS))
  for (const swatch of swatches) {
    assert.ok(!tones.has(swatch.props.stroke),
      'the family sample must not borrow a sentiment colour: ' + swatch.props.stroke)
  }
  const dashed = swatches.filter((n) => n.props.strokeDasharray)
  const solid = swatches.filter((n) => !n.props.strokeDasharray)
  assert.equal(dashed.length, 1, 'exactly one family is keyed dashed')
  assert.equal(solid.length, 1, 'exactly one family is keyed solid')
  assert.equal(dashed[0].props['data-dn-family-swatch'], 'spatiotemporal',
    'the dashed sample is the spatiotemporal family the edges dash')
  assert.equal(solid[0].props['data-dn-family-swatch'], 'social',
    'the solid sample is the social family the edges leave solid')

  // Each family must carry ITS OWN word. Asserting only that both words appear
  // somewhere in the group passed while the two labels were swapped — a reader would
  // have been told the solid line means 时空与足迹. The 14 relation types belong to
  // the mid-label and the node modal, not to a key that now describes a dash.
  // The words are pinned as literals rather than read back from the map under test:
  // comparing the render against the same constant moved both sides together, so a
  // swap of the two labels passed. What the reader actually sees is what is asserted.
  const labels = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-family-legend']))
  assert.equal(labels.length, families.length, 'every family is labelled')
  const wordByFamily = { social: '社交与结构', spatiotemporal: '时空与足迹' }
  for (const node of labels) {
    const family = node.props['data-dn-family-legend']
    assert.equal(mini.text(node).trim(), wordByFamily[family],
      family + ' must be named by its own word, not the other family\u2019s')
  }
})

test('⑯ frame 14 rings the selected node, dims the rest and floats its direct ties', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  })

  let tree = await mini.render(element)

  // Nothing is selected yet, so no context card and no dimming.
  assert.equal(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-node-context'])).length, 0,
    'no context card before a selection')

  const suMo = mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'char_su_mo')[0]
  assert.ok(suMo, 'the graph renders char_su_mo')
  suMo.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)

  // 1. The selected node carries a visible ring marker.
  const selectedRing = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-node-ring']))
  assert.equal(selectedRing.length, 1, 'exactly one node is ringed')
  assert.equal(selectedRing[0].props['data-dn-node-ring'], 'char_su_mo', 'the ring is on the selected node')

  // 2. Incident edges stay at full opacity; the rest drop to roughly 35%.
  const edgeGroups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  assert.equal(edgeGroups.length, FRAME14_RELATIONS.length)
  const incident = ['r1', 'r2', 'r3', 'r4']
  for (const group of edgeGroups) {
    const id = group.props['data-dn-graph-edge']
    const opacity = Number(group.props.opacity)
    if (incident.includes(id)) {
      assert.equal(opacity, 1, 'incident edge is full opacity: ' + id)
    } else {
      assert.ok(Math.abs(opacity - 0.1) < 0.02, 'non-incident edge recedes to ~10%: ' + id + ' was ' + opacity)
    }
  }

  // 3. Non-neighbour nodes dim too, neighbours stay lit.
  const nodeGroups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-node']))
  for (const group of nodeGroups) {
    const id = group.props['data-dn-graph-node']
    const opacity = Number(group.props.opacity)
    if (id === 'char_su_mo' || id === 'char_lin_yue' || id === 'char_lu_chen' || id === 'char_mo_yan' || id === 'loc_kunlun') {
      assert.equal(opacity, 1, 'neighbour node stays lit: ' + id)
    } else {
      assert.ok(Math.abs(opacity - 0.1) < 0.02, 'non-neighbour node recedes to ~10%: ' + id)
    }
  }

  // 4. The floating card names the node and counts its direct ties.
  const card = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-node-context']))[0]
  assert.ok(card, 'selecting a node floats its context card')
  const cardText = mini.text(card)
  assert.match(cardText, /苏墨/, 'the card names the selected node')
  assert.match(cardText, /4/, 'the card states the direct-tie count')

  const ties = mini.collect(card, (n) => Boolean(n.props && n.props['data-dn-context-tie']))
  assert.equal(ties.length, 4, 'one row per direct tie')

  // Each row names the other end and the relation, and points the right way.
  const tieText = ties.map((t) => mini.text(t)).join(' | ')
  assert.match(tieText, /莫言/, 'the card lists the leads tie')
  assert.match(tieText, /林月/, 'the card lists the incoming tie')
  assert.match(tieText, /陆沉/, 'the card lists the rival tie')
  assert.match(tieText, /昆仑山/, 'the card lists the location tie')
  assert.match(tieText, /统领/, 'the card names the relation word')

  // Direction is read off the closed `direction` field, relative to the selected
  // node: r1 goes out, r2 arrives, r3 is `mutual`, r4 goes out.
  const byTarget = {}
  for (const tie of ties) byTarget[tie.props['data-dn-context-target']] = tie.props['data-dn-context-tie']
  assert.deepEqual(byTarget, {
    char_mo_yan: 'out',
    char_lin_yue: 'in',
    char_lu_chen: 'mutual',
    loc_kunlun: 'out',
  }, 'each tie states its direction relative to the selected node')

  // The direction must also be visible as a glyph, not only as an attribute.
  assert.match(tieText, /→/, 'outgoing ties print a forward arrow')
  assert.match(tieText, /←/, 'incoming ties print a backward arrow')
})

// --- Frame 14 panel header, controls and lens row -----------------------------

test('⑰ frame 14 heads the graph with 人物关系网络', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))

  const head = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-head']))[0]
  assert.ok(head, 'the graph renders its own frame-14 header')
  assert.match(mini.text(head), /人物关系网络/, 'the header carries the frame title')
})

test('⑱ frame 14 offers 适应全图 / 导出 and each one acts', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  })
  let tree = await mini.render(element)

  const controls = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control']))
  assert.deepEqual(
    controls.map((c) => c.props['data-dn-graph-control']).sort(),
    ['export', 'fit', 'zoom-in', 'zoom-out'],
    'every frame-14 control exists',
  )
  const labelOf = (id) => mini.text(controls.find((c) => c.props['data-dn-graph-control'] === id)).trim()
  assert.equal(labelOf('fit'), '适应全图')
  assert.equal(labelOf('export'), '导出')

  // The edge tooltip is a Chinese surface, so neither qualifier may print its raw
  // enum key. `sentiment` used to be interpolated directly, printing `positive`.
  const tooltips = mini.collect(tree, (n) => n.type === 'title')
  assert.ok(tooltips.length > 0, 'the graph draws edge tooltips')
  for (const tip of tooltips) {
    const text = mini.text(tip)
    assert.doesNotMatch(text, /positive|negative|neutral|conflict|mixed|unstable/,
      'no edge tooltip prints a raw sentiment enum key: ' + text)
  }

  // 适应全图 changes the viewBox from the full layout bounds to the drawn extent.
  // The controls carry their own icon <svg viewBox="0 0 16 16">, so the graph canvas
  // is selected by its width:"100%" style rather than by "the first svg".
  const canvasViewBox = (t) => {
    const svg = mini.collect(t, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]
    return svg.props.viewBox
  }
  const beforeFit = canvasViewBox(tree)
  const fit = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control'] === 'fit'))[0]
  fit.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)
  assert.notEqual(canvasViewBox(tree), beforeFit, '适应全图 changes what the viewport shows')
})

test('⑱b 适应全图 keeps every node inside the visible canvas and the canvas fills the pane', async () => {
  // The graph used to give the SVG `minHeight: bounds.height`. In a 600x900 pane
  // that made the element 1700px tall; preserveAspectRatio centred the fitted
  // drawing inside it, so the nodes landed below the visible bottom edge and the
  // reader saw an empty box. The SVG must be the viewport (a flex child that fills
  // the remaining pane), not the world.
  const mini = createMiniReact()
  const { RelationsGraphView, computeRelationsGraphLayout } = loadGraphScope(mini)
  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialFitToBounds: true,
  })
  const tree = await mini.render(element)
  const svg = mini.collect(tree, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]

  assert.equal(svg.props.style.flex, '1 1 auto', 'the canvas takes the pane height instead of the world height')
  assert.equal(svg.props.style.minHeight, 0, 'it can shrink to the visible pane rather than forcing a scroll height')
  assert.equal(
    Object.prototype.hasOwnProperty.call(svg.props.style, 'height'),
    false,
    'no fixed height re-introduces the oversized letterbox',
  )

  const [x, y, width, height] = svg.props.viewBox.split(' ').map(Number)
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)
  for (const node of layout.nodes) {
    assert.ok(node.x >= x && node.x + node.width <= x + width,
      'the fitted view contains ' + node.id + ' horizontally')
    assert.ok(node.y >= y && node.y + node.height <= y + height,
      'the fitted view contains ' + node.id + ' vertically')
  }
  const zoom = mini.text(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-zoom']))[0])
  assert.equal(zoom, '50%', 'the standalone stage opens on the fitted scale')
})

test('⑱c 适应全图 is an idempotent action, never a toggle back to the crop', async () => {
  // The standalone stage opens fitted, so a toggle made the button's own label a
  // lie: pressing 适应全图 switched to the 150% crop. It must always land on the
  // same fitted view, including after a zoom/pan or a second press.
  const mini = createMiniReact()
  const { RelationsGraphView, computeRelationsGraphLayout } = loadGraphScope(mini)
  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialFitToBounds: true,
  })
  let tree = await mini.render(element)
  const svgOf = (t) => mini.collect(t, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]
  const viewBoxOf = (t) => svgOf(t).props.viewBox
  const fitted = viewBoxOf(tree)
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)
  const assertFitted = (t, label) => {
    assert.equal(viewBoxOf(t), fitted, label + ' keeps the fitted viewBox')
    const [x, y, width, height] = fitted.split(' ').map(Number)
    for (const node of layout.nodes) {
      assert.ok(node.x >= x && node.x + node.width <= x + width, label + ' contains ' + node.id + ' horizontally')
      assert.ok(node.y >= y && node.y + node.height <= y + height, label + ' contains ' + node.id + ' vertically')
    }
    const zoom = mini.text(mini.collect(t, (n) => Boolean(n.props && n.props['data-dn-graph-zoom']))[0])
    assert.equal(zoom, '50%', label + ' stays on the fitted scale')
  }

  const clickFit = async () => {
    const fit = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control'] === 'fit'))[0]
    fit.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    tree = await mini.render(element)
  }

  await clickFit()
  assertFitted(tree, 'the first press')
  const zoomIn = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control'] === 'zoom-in'))[0]
  zoomIn.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)
  assert.notEqual(viewBoxOf(tree), fitted, 'zooming in changes the viewport')
  await clickFit()
  assertFitted(tree, 'a press after zooming')
  await clickFit()
  assertFitted(tree, 'a second press')
})

test('㉗ 缩小 / 放大 step the scale and actually redraw the viewport', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView, computeRelationsGraphLayout } = loadGraphScope(mini)

  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  })
  let tree = await mini.render(element)

  const percent = (t) => mini.text(mini.collect(t, (n) => Boolean(n.props && n.props['data-dn-graph-zoom']))[0])
  const canvasViewBox = (t) => {
    const svg = mini.collect(t, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]
    return svg.props.viewBox
  }
  assert.equal(percent(tree), '100%', 'the graph opens at its natural scale')

  // 100% has to mean the standard reading scale, which is a crop of the layout: the
  // drawing is authored in graph units and the viewBox is what zoom changes, so a base
  // scale of 1 also reads 100% while opening at the whole layout — the readout alone
  // cannot tell the two apart.
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)
  const [, , viewWidth, viewHeight] = canvasViewBox(tree).split(' ').map(Number)
  assert.ok(viewWidth < layout.bounds.width, 'the default view is a crop, not the whole layout')
  assert.equal(viewWidth, layout.bounds.width / 1.5, 'the default view shows two thirds of the layout width')
  assert.equal(viewHeight, layout.bounds.height / 1.5, 'the default view shows two thirds of the layout height')

  const before = canvasViewBox(tree)
  const zoomIn = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control'] === 'zoom-in'))[0]
  zoomIn.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)
  assert.equal(percent(tree), '125%', '放大 steps the scale up')
  assert.notEqual(canvasViewBox(tree), before, '放大 redraws the viewport, it is not a decorative button')

  const zoomOut = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control'] === 'zoom-out'))[0]
  zoomOut.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)
  assert.equal(percent(tree), '100%', '缩小 steps the scale back down')
})

test('⑲ relations graph view has four lens row removed per D3', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    filePath: 'canon/relations.yaml',
  })
  const tree = await mini.render(element)

  const toggles = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-lens']))
  assert.equal(toggles.length, 0, 'four lens buttons are removed per D3')

  // The lens predicate went with the row: nothing else called it, so keeping it
  // would have left a second owner of the emphasis rule with no reader.
  assert.equal(typeof edgeMatchesLens, 'undefined', 'the dead lens predicate is gone with its row')
})

test('㉑ frame 14 导出 writes the visible relations through a pure formatter', () => {
  const { relationsGraphExportText } = loadGraphScope()
  const text = relationsGraphExportText(FRAME14_RELATIONS, FRAME14_ENTITIES)

  const lines = text.trim().split('\n')
  assert.equal(lines.length, FRAME14_RELATIONS.length, 'one line per relation')
  assert.match(lines[0], /苏墨/, 'the first line names the real endpoints')
  assert.match(lines[0], /统领/, 'and the relation word, from the closed vocabulary')
  // The export must carry the values the reader cannot recover from the picture.
  assert.match(lines[0], /强度/, 'strength survives the export')
  assert.ok(text.includes('r1') && text.includes('r5'), 'every relation id is exported')
  assert.equal(relationsGraphExportText([]), '', 'an empty graph exports nothing rather than a stray header')
})


test('the relation type split has exactly one source', async () => {
  // Root self-review caught this: the 14 closed relation types had been written out
  // three times — the graph's family map (14), the drawer's spatial set (4) and the
  // canvas ego set (10). Three copies of one closed set drift the moment the contract
  // gains a type, and the failure is silent: a relation would simply lose its colour.
  // `constants.js` is fragment 2 and precedes all three consumers (11, 22, 108), so
  // it is the only place the split can live and still be readable by all of them.
  const { RELATION_TYPE_FAMILIES, CLOSED_RELATION_TYPES } = loadGraphScope()

  assert.equal(CLOSED_RELATION_TYPES.length, 14, 'the contract still closes 14 relation types')
  const spatiotemporal = Object.keys(RELATION_TYPE_FAMILIES)
    .filter((type) => RELATION_TYPE_FAMILIES[type] === 'spatiotemporal')
  const social = Object.keys(RELATION_TYPE_FAMILIES)
    .filter((type) => RELATION_TYPE_FAMILIES[type] === 'social')
  assert.deepEqual(
    spatiotemporal.sort(),
    ['active_at', 'base_at', 'event_at', 'secret_at'],
    'the spatial half is the four *_at types',
  )
  assert.equal(social.length, 10, 'ten of them are social')
  assert.deepEqual(
    [...social, ...spatiotemporal].sort(),
    [...CLOSED_RELATION_TYPES].sort(),
    'the two halves must exactly reconstruct the closed set',
  )

  // No consumer may re-type the set: only constants.js may name a relation literal.
  // Both spellings count — a copy may use quoted values ('leads') or bare object keys
  // (leads: 'social'), and an earlier version of this check only caught the first, so
  // re-adding a local family map passed. Comments are stripped so a doc reference is
  // not a failure.
  const consumers = [
    'canvas/model.js',
    'story/relations-graph.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  for (const file of consumers) {
    const raw = readFileSync(resolve(CLIENT_DIR, file), 'utf8')
    const code = raw.split('\n').filter((line) => {
      const t = line.trim()
      return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
    }).join('\n')
    assert.ok(
      !/'leads'|"leads"/.test(code),
      file + ' must not re-type the relation vocabulary; it belongs to constants.js alone',
    )
    assert.ok(
      !/(^|[\s{,])leads\s*:/.test(code),
      file + ' must not re-declare the relation family map; it belongs to constants.js alone',
    )
  }
})

test('⑩b the kind glyph never overlaps the name it labels', async () => {
  // ⑩ asserted the layout's `shape` STRING and therefore passed while every circle
  // and hexagon was drawn centred on the whole 140px row — i.e. directly on top of
  // the node's own name. Only the rendered geometry shows that, so this test reads
  // the shapes' coordinates out of the tree and compares them with the label's.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))

  const groups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-node']))
  assert.equal(groups.length, 7, 'every node renders one group')

  // The label now sits on whichever side faces away from the canvas centre, so the
  // assertion has to hold for both sides: a right-hand label must start at or after
  // the glyph's right edge, a left-hand label must end at or before its left edge.
  const GAP = 8
  for (const group of groups) {
    const shapes = mini.collect(group, (n) => ['circle', 'polygon', 'rect'].includes(n.type))
    assert.equal(shapes.length, 1, 'exactly one kind glyph per node: ' + group.props['data-dn-graph-node'])
    const shape = shapes[0]

    const xs = []
    if (shape.type === 'circle') xs.push(shape.props.cx - shape.props.r, shape.props.cx + shape.props.r)
    else if (shape.type === 'rect') xs.push(shape.props.x, shape.props.x + shape.props.width)
    else {
      for (const pt of String(shape.props.points).split(' ')) xs.push(Number(pt.split(',')[0]))
    }
    const glyphLeft = Math.min(...xs)
    const glyphRight = Math.max(...xs)

    const nameText = mini.collect(group, (n) => n.type === 'text')[0]
    const nodeId = group.props['data-dn-graph-node']
    if (nameText.props.textAnchor === 'end') {
      assert.ok(nameText.props.x <= glyphLeft - GAP,
        `the left-hand name of ${nodeId} ends at x=${nameText.props.x}, `
        + `past the glyph's left edge at ${glyphLeft} — the glyph would sit on the name`)
    } else {
      assert.equal(nameText.props.textAnchor, 'start', 'a label is either start- or end-anchored')
      assert.ok(nameText.props.x >= glyphRight + GAP,
        `the right-hand name of ${nodeId} starts at x=${nameText.props.x}, `
        + `before the glyph's right edge at ${glyphRight} — the glyph would sit on the name`)
    }
  }

  // Both sides must actually occur, or the side rule silently collapsed to one case
  // and this test would pass while every label sat on the same side again.
  const anchors = new Set(groups.map((g) => mini.collect(g, (n) => n.type === 'text')[0].props.textAnchor))
  assert.deepEqual([...anchors].sort(), ['end', 'start'], 'the fixture spans both halves of the canvas')
})

test('㉒ a same-column edge label sits on its curve, not inside the node box', async () => {
  // Reviewer finding: the midpoint label used the straight chord between node
  // centres. For a cross-column edge that coincides with the curve; for a
  // same-column edge — which leaves from the RIGHT of both boxes and bulges
  // outwards — the chord midpoint lands inside the 140px node box, so the label
  // printed over the node's own name. The label must use the bezier's t=0.5 point.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  // A label is printed only while its edge is being read, so the picture under test is
  // the focused one — that is where a same-column label can land on a node's name.
  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialSelectedNodeId: 'char_su_mo',
  }))

  const edgeGroups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  assert.ok(edgeGroups.length > 0, 'the fixture draws edges')
  const drawn = edgeGroups.filter((g) => mini.collect(g, (n) => n.type === 'text' && n.props.textAnchor === 'middle').length)
  assert.ok(drawn.length > 0, 'the focused neighbourhood names its ties')

  // The real node boxes, read from the rendered groups, so the check is genuinely
  // two-dimensional: a label may share a column's x-range with no node near it.
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(FRAME14_RELATIONS, FRAME14_ENTITIES)

  for (const group of drawn) {
    const label = mini.collect(group, (n) => n.type === 'text' && n.props.textAnchor === 'middle')[0]
    const lx = label.props.x
    const ly = label.props.y

    for (const node of layout.nodes) {
      const inside = lx > node.x && lx < node.x + node.width
        && ly > node.y - 8 && ly < node.y + node.height + 8
      assert.ok(!inside,
        `edge ${group.props['data-dn-graph-edge']} label (${Math.round(lx)}, ${Math.round(ly)}) `
        + `lands on node ${node.id} at (${node.x}, ${node.y})`)
    }
  }
})

test('㉓ a target_to_source arrow points at its source, matching its own label', async () => {
  // Reviewer finding: every curve was drawn from `from` to `to` with the arrowhead on
  // `markerEnd`, so a `target_to_source` relation — whose label reads `←` — still drew
  // its head at `to`. The picture contradicted the word beside it.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const rels = [
    { id: 'rev', from: 'char_su_mo', to: 'char_lin_yue', type: 'relationship', direction: 'target_to_source', sentiment: 'positive', strength: 3 },
  ]
  const tree = await mini.render(mini.react.createElement(RelationsGraphView, { relations: rels, allEntities: FRAME14_ENTITIES }))
  const group = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge'] === 'rev'))[0]
  assert.ok(group, 'the relation renders')
  const path = mini.collect(group, (n) => n.props && n.props['data-dn-edge-path'])[0].props.d

  // The marker sits on the END point of `d`, so the last coordinate pair is where the
  // arrowhead lands. Both nodes are characters and therefore share a column, so the
  // two ports differ only in y — compare the whole point, not just x.
  const endOf = (d) => {
    const n = d.match(/-?\d+(\.\d+)?/g).map(Number)
    return [n[n.length - 2], n[n.length - 1]]
  }
  const revEnd = endOf(path)

  const fwd = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: [{ ...rels[0], direction: 'source_to_target' }],
    allEntities: FRAME14_ENTITIES,
  }))
  const fwdGroup = mini.collect(fwd, (n) => Boolean(n.props && n.props['data-dn-graph-edge'] === 'rev'))[0]
  const fwdEnd = endOf(mini.collect(fwdGroup, (n) => n.props && n.props['data-dn-edge-path'])[0].props.d)

  assert.notDeepEqual(revEnd, fwdEnd,
    'reversing the direction must move where the arrowhead lands, or the label is decoration')
  // Both nodes are characters, so they share column x=80 and sort by id: 林月 lands
  // at y=60 and 苏墨 at y=120. `from` is 苏墨, so the reversed head must land at the
  // LOWER port (y=138) rather than the higher one (y=78).
  assert.ok(revEnd[1] > fwdEnd[1],
    'target_to_source must put the head at the from node (the lower one in this fixture)')
})

test('㉔ five entity kinds and two-account merging (S2 / D1 / D9)', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()

  const entities = [
    { id: 'char_demo_lead', name: '沈砚', type: 'character' },
    { id: 'faction_tian', name: '天机阁', type: 'faction', headquarters_id: 'loc_capital' },
    { id: 'loc_capital', name: '大周王都', type: 'location' },
    { id: 'item_black_notebook', name: '黑皮笔记本', type: 'item', initial_owner: 'char_demo_lead' },
    { id: 'art_sword_technique', name: '青云剑诀', type: 'technique', practitioners: ['char_demo_lead'] },
  ]
  const relations = []

  const layout = computeRelationsGraphLayout(relations, entities)
  assert.equal(layout.nodes.length, 5, 'must include all five entity kinds as nodes')

  const itemNode = layout.nodes.find((n) => n.id === 'item_black_notebook')
  assert.ok(itemNode, 'item node must be in graph')
  assert.equal(itemNode.kind, 'item')

  const techNode = layout.nodes.find((n) => n.id === 'art_sword_technique')
  assert.ok(techNode, 'technique node must be in graph')
  assert.equal(techNode.kind, 'technique')

  // Verify fixed edges. A leader_id would state a membership, which the graph draws as a
  // box around the leader rather than a wire, so the fixed-tie channel is exercised
  // through the faction's headquarters instead.
  const hqEdge = layout.edges.find((e) => e.from === 'faction_tian' && e.to === 'loc_capital')
  assert.ok(hqEdge, 'faction headquarters edge must be extracted')
  assert.equal(hqEdge.isFixed, true)
  assert.equal(hqEdge.dash, true)

  const itemEdge = layout.edges.find((e) => (e.from === 'char_demo_lead' && e.to === 'item_black_notebook') || (e.from === 'item_black_notebook' && e.to === 'char_demo_lead'))
  assert.ok(itemEdge, 'item owner edge must be extracted')
  assert.equal(itemEdge.isFixed, true)
  assert.equal(itemEdge.dash, true, 'fixed edge must be dashed')

  const techEdge = layout.edges.find((e) => (e.from === 'char_demo_lead' && e.to === 'art_sword_technique') || (e.from === 'art_sword_technique' && e.to === 'char_demo_lead'))
  assert.ok(techEdge, 'technique practitioner edge must be extracted')
  assert.equal(techEdge.isFixed, true)
  assert.equal(techEdge.dash, true)
})

test('㉕ the seven fixed entity ties draw their words from the shared vocabulary', () => {
  // Root self-review caught this: `extractFixedRelations` printed 统领/据点所在/上级空间/
  // 控制/初始归属/归属势力/修习者 as literals inside the graph, while constants.js owns
  // every other relation word. Three of the seven collapse onto one relation type
  // (`controls`), so the type label alone cannot say which tie a dashed edge is —
  // the graph had become a second owner of the vocabulary it is forbidden to own.
  const { extractFixedRelations, FIXED_RELATION_TYPES, FIXED_RELATION_LABELS } = loadGraphScope()

  assert.deepEqual(
    Object.keys(FIXED_RELATION_LABELS).sort(),
    Object.keys(FIXED_RELATION_TYPES).sort(),
    'every fixed tie has both a type and a word',
  )

  const entities = [{
    id: 'faction_tian',
    name: '天机阁',
    leader_id: 'char_demo_lead',
    headquarters_id: 'loc_capital',
  }]
  const fixed = extractFixedRelations(entities)
  for (const rel of fixed) {
    assert.ok(
      Object.values(FIXED_RELATION_LABELS).includes(rel.label),
      'a fixed tie prints a shared word, not a literal: ' + rel.label,
    )
  }
  // The graph may not spell the words itself.
  const raw = readFileSync(resolve(CLIENT_DIR, 'story/relations-graph.js'), 'utf8')
  const code = raw.split('\n').filter((line) => {
    const t = line.trim()
    return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
  }).join('\n')
  for (const word of ['统领', '据点所在', '上级空间', '初始归属', '归属势力', '修习者']) {
    assert.ok(!code.includes("'" + word + "'"), 'the graph must not hardcode ' + word)
  }
})

test('㉖ the legend keys the dashed fixed ties, and one dash pattern is shared', async () => {
  // A dashed edge is not always spatiotemporal: the seven fixed ties are dashed too.
  // Without a legend row the reader saw a dashed edge labelled 初始归属, a word no
  // group listed. The swatch and the edges must also use ONE pattern string — the
  // legend drew '5 3' while every edge drew '6 3', so the key described a dash no
  // edge used.
  const mini = createMiniReact()
  const { RelationsGraphView, FIXED_RELATION_LABELS, GRAPH_DASH_PATTERN } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))

  const group = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-fixed-legend']))
  assert.equal(group.length, 1, 'the legend has one 档案固有 group')
  const text = mini.text(group[0])
  for (const word of Object.values(FIXED_RELATION_LABELS)) {
    assert.ok(text.includes(word), 'the fixed legend lists ' + word)
  }

  const swatches = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-fixed-swatch']))
  assert.equal(swatches.length, Object.keys(FIXED_RELATION_LABELS).length, 'one swatch per fixed tie')
  for (const swatch of swatches) {
    assert.equal(swatch.props.strokeDasharray, GRAPH_DASH_PATTERN, 'the key shows the dash the edges draw')
  }

  // Every dashed swatch in the legend — family or fixed — shares the edge pattern.
  const familySwatches = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-family-swatch']))
  for (const swatch of familySwatches) {
    if (swatch.props.strokeDasharray) {
      assert.equal(swatch.props.strokeDasharray, GRAPH_DASH_PATTERN, 'one dash pattern, no second spelling')
    }
  }
})

test('㉘ a probed entity opens the graph already highlighted (关系探针 → 关系画布)', async () => {
  // 关系探针 used to open a local overlay on the canvas. It now hands the entity to
  // 关系画布, and the whole point of that hand-off is that the writer lands on the
  // answer: the graph must open with the probed node already selected and its
  // neighbourhood lit, not on an undifferentiated picture.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialSelectedNodeId: 'char_su_mo',
  }))

  const groups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-node']))
  const selected = groups.filter((n) => String(n.props.className).includes('is-selected'))
  assert.deepEqual(
    selected.map((n) => n.props['data-dn-graph-node']),
    ['char_su_mo'],
    'the entity handed in by 关系探针 is the selected node',
  )
  const dimmed = groups.filter((n) => String(n.props.className).includes('is-dimmed'))
  assert.ok(dimmed.length > 0, 'the rest of the graph dims around the probed node')

  // Without the hand-off nothing is selected: the new entry point must not have
  // made selection the default state of the graph. A second harness, because one
  // harness keys component instances by type and would hand this mount the state
  // the first render already settled.
  const mini2 = createMiniReact()
  const plainGraph = loadGraphScope(mini2)
  const plain = await mini2.render(mini2.react.createElement(plainGraph.RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))
  const plainSelected = mini2.collect(plain, (n) => Boolean(n.props && n.props['data-dn-graph-node']))
    .filter((n) => String(n.props.className).includes('is-selected'))
  assert.equal(plainSelected.length, 0, 'an unprobed graph opens with nothing selected')
})

test('㉙ 关系探针 routes into 关系画布 instead of drawing a canvas overlay', () => {
  // The hand-off crosses three files and the middle one has no DOM path: the probe
  // button lives inside the canon record's own view, which this harness does not
  // mount. So the assertion is on the wiring itself, one seam per assertion,
  // rather than on a rendered tree.
  const entitySource = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')
  assert.match(
    entitySource,
    /onSelectStage\('relations', \{ focusEntityId: entityId \}\)/,
    'the probe button asks for the relations stage AND carries the entity as its target',
  )

  const shellSource = readFileSync(CLIENT_SHELL_ENTRY, 'utf8')
  assert.match(shellSource, /options\.focusEntityId/, 'selectStage accepts the entity target')
  assert.match(
    shellSource,
    /initialEntityId: pendingRelationsFocus/,
    'the relations stage receives the pending entity',
  )
  assert.match(
    shellSource,
    /onSelectStage: selectStage/,
    'the canvas can reach the stage machine',
  )
})

// ---------------------------------------------------------------------------
// S1–S8 acceptance: the arrangements the writer asked for.
// ---------------------------------------------------------------------------

test('㉚ S1 one fact stored on both sides draws one edge, and 据点所在 is the one kept', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()

  // 人物 → 势力 → 据点: the faction names its headquarters AND the location names the
  // faction that controls it. Both fields describe one tie.
  const entities = [
    { id: 'char_a', name: '甲', type: 'character' },
    { id: 'faction_x', name: '玄门', type: 'faction', headquarters_id: 'loc_hall' },
    { id: 'loc_hall', name: '玄门大殿', type: 'location', controlling_faction_id: 'faction_x' },
  ]
  const layout = computeRelationsGraphLayout([], entities)

  const seen = new Set()
  for (const edge of layout.edges) {
    const key = [edge.from, edge.to].sort().join('|')
    assert.ok(!seen.has(key), 'the same unordered pair is drawn twice: ' + key)
    seen.add(key)
  }
  const tie = layout.edges.find((e) => [e.from, e.to].sort().join('|') === ['faction_x', 'loc_hall'].sort().join('|'))
  assert.ok(tie, 'the headquarters tie survives the dedupe')
  assert.equal(tie.type, 'base_at', 'the kept edge is 据点所在, which reads 势力 → 据点')
  assert.equal(layout.edges.filter((e) => e.type === 'controls').length, 0,
    'the mirrored 控制 edge is dropped, not drawn alongside')
})

test('㉛ S7 the arrangement puts close things close', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const entities = [
    { id: 'char_a', name: '甲', type: 'character' },
    { id: 'char_b', name: '乙', type: 'character' },
    { id: 'char_lonely', name: '丙', type: 'character' },
  ]
  const relations = [{ id: 'r1', from: 'char_a', to: 'char_b', type: 'alliance', strength: 3, sentiment: 'positive' }]

  const layout = computeRelationsGraphLayout(relations, entities)

  const centreOf = (id) => {
    const nd = layout.nodes.find((n) => n.id === id)
    return { x: nd.x + nd.width / 2, y: nd.y + nd.height / 2 }
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
  const tied = dist(centreOf('char_a'), centreOf('char_b'))
  const untied = dist(centreOf('char_a'), centreOf('char_lonely'))
  assert.ok(tied < untied, 'a tied pair sits closer than an untied pair: ' + tied + ' vs ' + untied)

  // Same input, same picture — the relaxation has no random seed.
  const again = computeRelationsGraphLayout(relations, entities)
  assert.deepEqual(again.nodes, layout.nodes, 'the layout is a pure function of its input')
})

test('㉜ S7 no two node boxes overlap, however the physics settles', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const entities = []
  const relations = []
  for (let i = 0; i < 24; i++) entities.push({ id: 'char_' + String(i).padStart(2, '0'), name: '角色' + i, type: 'character' })
  for (let i = 0; i < 8; i++) relations.push({ id: 'r' + i, from: 'char_00', to: 'char_0' + (i + 1), type: 'alliance', strength: 3, sentiment: 'positive' })

  const layout = computeRelationsGraphLayout(relations, entities)
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      const a = layout.nodes[i]
      const b = layout.nodes[j]
      const d = Math.hypot((a.x + a.width / 2) - (b.x + b.width / 2), (a.y + a.height / 2) - (b.y + b.height / 2))
      assert.ok(d >= a.width, 'nodes ' + a.id + ' and ' + b.id + ' overlap: centres ' + d.toFixed(1) + ' apart')
    }
  }
})

test('㉝ S8 selecting a node re-centres the graph on it, by hop distance', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const entities = [
    { id: 'char_hub', name: '中心', type: 'character' },
    { id: 'char_n1', name: '一', type: 'character' },
    { id: 'char_n2', name: '二', type: 'character' },
    { id: 'char_far', name: '远', type: 'character' },
    { id: 'char_none', name: '孤', type: 'character' },
  ]
  const relations = [
    { id: 'r1', from: 'char_hub', to: 'char_n1', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'r2', from: 'char_n1', to: 'char_n2', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'r3', from: 'char_n2', to: 'char_far', type: 'alliance', strength: 3, sentiment: 'positive' },
  ]

  const plain = computeRelationsGraphLayout(relations, entities)
  assert.ok(plain.hopByNodeId instanceof Map, 'the auto-chosen root yields a hop map')

  const radial = computeRelationsGraphLayout(relations, entities, { focusId: 'char_hub' })
  assert.equal(radial.hopByNodeId.get('char_hub'), 0)
  assert.equal(radial.hopByNodeId.get('char_n1'), 1)
  assert.equal(radial.hopByNodeId.get('char_n2'), 2)
  assert.equal(radial.hopByNodeId.get('char_far'), 3)
  // 孤 has no edge at all, so the focus never reaches it: it is hung off the disc as
  // its own wedge, one ring beyond everything the focus does reach, rather than dropped.
  assert.equal(radial.nodes.some((n) => n.id === 'char_none'), true, 'an unreachable node is still drawn')

  const centreOf = (l, id) => { const nd = l.nodes.find((n) => n.id === id); return { x: nd.x + nd.width / 2, y: nd.y + nd.height / 2 } }
  const origin = centreOf(radial, 'char_hub')
  const radius = (id) => Math.hypot(centreOf(radial, id).x - origin.x, centreOf(radial, id).y - origin.y)
  assert.ok(radius('char_n1') < radius('char_n2'), 'ring 1 sits inside ring 2')
  assert.ok(radius('char_n2') < radius('char_far'), 'ring 2 sits inside ring 3')
  assert.ok(radius('char_far') < radius('char_none'), 'an unreachable node sits outside the reached rings')

  const again = computeRelationsGraphLayout(relations, entities, { focusId: 'char_hub' })
  assert.deepEqual(again.nodes, radial.nodes, 'the radial layout is a pure function of its input')
})

test('㉝b a tie pulls its two ends together', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const entities = []
  for (let i = 0; i < 12; i++) entities.push({ id: 'char_' + String(i).padStart(2, '0'), name: '角色' + i, type: 'character' })
  // Four branches, three rings deep. Ring placement alone hands each branch its own
  // sector, so 02 and 06 — the deepest node of branch one and of branch three — land on
  // opposite sides of the disc. The tie between them is what has to bring them back.
  const branch = [
    { id: 'e1', from: 'char_00', to: 'char_01', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e2', from: 'char_01', to: 'char_02', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e3', from: 'char_00', to: 'char_03', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e4', from: 'char_03', to: 'char_04', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e5', from: 'char_00', to: 'char_05', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e6', from: 'char_05', to: 'char_06', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e7', from: 'char_00', to: 'char_07', type: 'alliance', strength: 3, sentiment: 'positive' },
    { id: 'e8', from: 'char_07', to: 'char_08', type: 'alliance', strength: 3, sentiment: 'positive' },
  ]
  const tie = { id: 'e9', from: 'char_02', to: 'char_06', type: 'alliance', strength: 3, sentiment: 'positive' }
  const centreOf = (l, id) => { const nd = l.nodes.find((n) => n.id === id); return { x: nd.x + nd.width / 2, y: nd.y + nd.height / 2 } }
  const spanOf = (l) => { const a = centreOf(l, 'char_02'); const b = centreOf(l, 'char_06'); return Math.hypot(a.x - b.x, a.y - b.y) }
  const withoutTie = spanOf(computeRelationsGraphLayout(branch, entities))
  const withTie = spanOf(computeRelationsGraphLayout(branch.concat([tie]), entities))
  assert.ok(withTie < withoutTie,
    'the tie brings its ends closer: ' + withTie.toFixed(1) + ' vs ' + withoutTie.toFixed(1) + ' untied')
})

test('㉟ S3 + S5 the derived skeleton stays quiet until a node is focused', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const entities = [
    { id: 'char_a', name: '甲', type: 'character' },
    { id: 'faction_x', name: '玄门', type: 'faction', headquarters_id: 'loc_hall' },
    { id: 'loc_hall', name: '玄门大殿', type: 'location', controlling_faction_id: 'faction_x' },
  ]
  const relations = [{ id: 'r_authored', from: 'char_a', to: 'faction_x', type: 'tension', strength: 3, sentiment: 'neutral' }]

  const element = mini.react.createElement(RelationsGraphView, { relations, allEntities: entities })
  let tree = await mini.render(element)

  const edgeGroups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  const authored = edgeGroups.find((g) => g.props['data-dn-graph-edge'] === 'r_authored')
  const derived = edgeGroups.find((g) => g.props['data-dn-graph-edge'] !== 'r_authored')
  assert.ok(authored && derived, 'both ledgers are drawn')
  assert.equal(Number(authored.props.opacity), 1, "the writer's own relation draws at full weight")
  assert.ok(Math.abs(Number(derived.props.opacity) - 0.35) < 0.02, 'the derived tie recedes at rest')

  // Only the authored relation is named while nothing is focused.
  const labelled = (t) => mini.collect(t, (n) => n.type === 'text')
    .filter((n) => /·/.test(mini.text(n)))
    .map((n) => mini.text(n))
  assert.equal(labelled(tree).length, 0, 'nothing is named while no edge is being read')

  // Focusing the derived tie's endpoint brings both its weight and its name back.
  // Selected through the prop rather than a click: the hand-off from 关系探针 sets the
  // same state, and it does not depend on which element the harness calls back.
  const focusedTree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations,
    allEntities: entities,
    initialSelectedNodeId: 'loc_hall',
  }))
  const focusedEdges = mini.collect(focusedTree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  assert.equal(focusedEdges.length, 2, 'both ledgers are still drawn while focused')
  const inFocus = (g) => g.props['data-dn-graph-edge'].includes('loc_hall')
  for (const g of focusedEdges) {
    const expected = inFocus(g) ? 1 : 0.1
    assert.equal(Number(g.props.opacity), expected,
      (inFocus(g) ? 'the focused tie' : 'the tie outside the neighbourhood') + ' draws at ' + expected)
  }
  assert.ok(focusedEdges.some(inFocus), 'the derived tie really is the focused one')
  // The tie in focus is named, and the one outside it is not: naming is what reading an
  // edge does, so an edge the reader has moved away from goes quiet.
  const named = focusedEdges
    .filter((g) => mini.collect(g, (n) => n.type === 'text' && n.props.textAnchor === 'middle').length)
    .map((g) => g.props['data-dn-graph-edge'])
  assert.deepEqual(named, focusedEdges.filter(inFocus).map((g) => g.props['data-dn-graph-edge']),
    'exactly the ties in focus are named')
})

test('㊲ S8 the radial rings leave room for the labels, not just the glyph boxes', () => {
  const { computeRelationsGraphLayout, NODE_GLYPH } = loadGraphScope()
  // A long NAME is the collision driver now that the English id is no longer drawn:
  // the label hangs off the right of the glyph and a 13-character CJK name reaches
  // roughly 200px past it, well beyond the 140px box the layout used to reserve.
  const hub = { id: 'char_hub', name: '中心', type: 'character' }
  // Eight long-named ties in the first ring is the density that broke: at the old
  // fixed radius of 150 the ring's circumference gives each node 118px of arc while
  // its name alone wants 160px, so neighbours ran into each other.
  const ring1Names = ['黑色硬壳本', '示例科技科技', '韩越', '陈氏宗祠', '林小满', '珩石资本', '天机阁', '大周王都']
  const ring1 = ring1Names.map((name, i) => ({ id: 'char_long_identifier_' + i, name, type: 'character' }))
  const ring2Names = ['示例科技科技的分支', '黑色硬壳本之二', '珩石资本的暗桩', '陈氏宗祠的偏院']
  const ring2 = ring2Names.map((name, i) => ({ id: 'item_long_identifier_' + i, name, type: 'item' }))
  const entities = [hub, ...ring1, ...ring2]
  const relations = [
    ...ring1.map((e, i) => ({ id: 'r1_' + i, from: 'char_hub', to: e.id, type: 'alliance', strength: 3, sentiment: 'positive' })),
    ...ring2.map((e, i) => ({ id: 'r2_' + i, from: 'char_long_identifier_4', to: e.id, type: 'alliance', strength: 3, sentiment: 'positive' })),
  ]

  const layout = computeRelationsGraphLayout(relations, entities, { focusId: 'char_hub' })
  assert.equal(layout.nodes.length, entities.length, 'every entity is reachable and drawn')

  // The drawn footprint, measured from the glyph centre: a NODE_GLYPH-sized mark with
  // the one remaining label hanging off it. Recomputed here so the assertion does not
  // lean on the layout's own helper — only the glyph size is shared, because it is the
  // one fact both sides must agree on. The advances come from getComputedTextLength()
  // against this stylesheet's own font stack at the 14px the label is set in: CJK is
  // exactly 1em (14.0px), the Latin/digit face 0.643em (9.0px). Measured, not scaled.
  const textWidth = (text) => {
    let width = 0
    for (const ch of String(text)) width += ch.codePointAt(0) > 0x2e80 ? 14.0 : 9.0
    return width
  }
  const box = (nd) => {
    const cx = nd.x + NODE_GLYPH / 2
    const cy = nd.y + NODE_GLYPH / 2
    const right = cx + NODE_GLYPH / 2 + 8 + textWidth(nd.name)
    return { left: cx - NODE_GLYPH / 2, right, top: cy - NODE_GLYPH / 2, bottom: cy + NODE_GLYPH / 2 }
  }
  const collisions = []
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      const a = box(layout.nodes[i])
      const b = box(layout.nodes[j])
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (overlapX > 0 && overlapY > 0) {
        collisions.push(layout.nodes[i].id + ' / ' + layout.nodes[j].id + ' overlap ' + Math.round(overlapX) + 'x' + Math.round(overlapY))
      }
    }
  }
  assert.deepEqual(collisions, [], 'no two drawn node footprints may overlap')

  const again = computeRelationsGraphLayout(relations, entities, { focusId: 'char_hub' })
  assert.deepEqual(again.nodes, layout.nodes, 'the radial layout stays a pure function of its input')
})

test('㊳ focusing a node puts it in the middle of the viewport', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  })
  let tree = await mini.render(element)

  const svgOf = (t) => mini.collect(t, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]
  const centreOfView = (t) => {
    const [x, y, w, h] = svgOf(t).props.viewBox.split(' ').map(Number)
    return { x: x + w / 2, y: y + h / 2 }
  }
  // A node's own centre is its glyph, which occupies a square slot at the left of the
  // row — centring the whole box would put the mark off-centre by half the label.
  const glyphCentre = (group) => {
    const m = /translate\(([-0-9.]+), ([-0-9.]+)\)/.exec(group.props.transform)
    const shape = mini.collect(group, (n) => n.type === 'circle' || n.type === 'rect')[0]
    const half = shape.type === 'circle' ? Number(shape.props.r) : Number(shape.props.width) / 2
    return { x: Number(m[1]) + half, y: Number(m[2]) + half }
  }

  mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'char_su_mo')[0]
    .props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)

  const focused = mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'char_su_mo')[0]
  const view = centreOfView(tree)
  const glyph = glyphCentre(focused)
  assert.ok(Math.abs(view.x - glyph.x) < 0.001, 'the focused node sits on the viewport centre in x: view ' + view.x + ' vs node ' + glyph.x)
  assert.ok(Math.abs(view.y - glyph.y) < 0.001, 'the focused node sits on the viewport centre in y: view ' + view.y + ' vs node ' + glyph.y)
})

test('㊴ a pan that ends over the background does not drop the focus', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  })
  let tree = await mini.render(element)

  const svgOf = (t) => mini.collect(t, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]
  const selectedIds = (t) => mini.collect(t, (n) => Boolean(n.props && n.props['data-dn-graph-node']))
    .filter((n) => String(n.props.className).includes('is-selected'))
    .map((n) => n.props['data-dn-graph-node'])
  const rect = { width: 1000, height: 800 }
  const target = { getBoundingClientRect: () => rect }

  mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'char_su_mo')[0]
    .props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  tree = await mini.render(element)
  assert.deepEqual(selectedIds(tree), ['char_su_mo'], 'the click focuses the node')

  // The browser fires `click` on the background after a drag ends there, so the gesture
  // has to be told apart from a click or every pan would clear the selection.
  svgOf(tree).props.onPointerDown({ button: 0, clientX: 100, clientY: 100, currentTarget: target })
  tree = await mini.render(element)
  svgOf(tree).props.onPointerMove({ clientX: 260, clientY: 190, currentTarget: target })
  tree = await mini.render(element)
  svgOf(tree).props.onPointerUp()
  tree = await mini.render(element)
  svgOf(tree).props.onClick()
  tree = await mini.render(element)
  assert.deepEqual(selectedIds(tree), ['char_su_mo'], 'the pan that just ended must not drop the focus')

  svgOf(tree).props.onPointerDown({ button: 0, clientX: 100, clientY: 100, currentTarget: target })
  tree = await mini.render(element)
  svgOf(tree).props.onPointerUp()
  tree = await mini.render(element)
  svgOf(tree).props.onClick()
  tree = await mini.render(element)
  assert.deepEqual(selectedIds(tree), [], 'a plain click on the background clears the focus')
})

test('㊵ the relation labels on the wires are drawn at the larger size', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialSelectedNodeId: 'char_su_mo',
  }))

  const edgeGroups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  const sizes = edgeGroups
    .map((g) => mini.collect(g, (n) => n.type === 'text')[0])
    .filter(Boolean)
    .map((t) => t.props.fontSize)
  assert.ok(sizes.length > 0, 'at least one relation label is drawn at rest')
  assert.deepEqual([...new Set(sizes)], ['13px'], 'every relation label uses the larger size')
})



test('㊶ the context card offers a jump to the node\'s detail page', async () => {
  // The author asked to reach an entity's detail page straight from its node in the
  // relations canvas, instead of hunting for it in the canon directory.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const opened = []
  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialSelectedNodeId: 'char_su_mo',
    onOpenNodeDetail: (id) => opened.push(id),
  }))

  const buttons = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-context-open-detail']))
  assert.equal(buttons.length, 1, 'exactly one detail control, on the selected node')
  assert.equal(buttons[0].props['data-dn-context-open-detail'], 'char_su_mo',
    'the control carries the id it opens')
  buttons[0].props.onClick()
  assert.deepEqual(opened, ['char_su_mo'], 'clicking hands the entity id to the caller')
})

test('㊷ the detail control is absent without a callback or without a record', async () => {
  // The graph also draws endpoints that live only inside relations.yaml. A button on
  // one of those would lead nowhere, so the control is gated on a real record — and
  // on a caller that can actually open one.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const noCallback = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
    initialSelectedNodeId: 'char_su_mo',
  }))
  assert.equal(
    mini.collect(noCallback, (n) => Boolean(n.props && n.props['data-dn-context-open-detail'])).length,
    0,
    'no callback means no control',
  )

  // A tie to an id with no entity record: the node is drawn, but it opens nothing.
  const ghostRelations = [
    ...FRAME14_RELATIONS,
    { id: 'ghost1', from: 'char_su_mo', to: 'char_nobody', type: 'relationship', direction: 'mutual', sentiment: 'neutral', strength: 1 },
  ]
  const withGhost = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: ghostRelations,
    allEntities: FRAME14_ENTITIES,
    initialSelectedNodeId: 'char_nobody',
    onOpenNodeDetail: () => {},
  }))
  const card = mini.collect(withGhost, (n) => Boolean(n.props && n.props['data-dn-node-context']))
  assert.equal(card.length, 1, 'the recordless node still gets its card')
  assert.equal(
    mini.collect(withGhost, (n) => Boolean(n.props && n.props['data-dn-context-open-detail'])).length,
    0,
    'but it offers no jump, because there is no page to jump to',
  )
})

test('㊸ the resolver separates every label from every other label and from every node', () => {
  // The defect this closes: at the default force layout the fixed t=0.5 midpoint put
  // 24 label pairs on top of each other in the real 示例作品 graph. The resolver slides
  // each label along its own curve until nothing collides, and it never drops one.
  const mini = createMiniReact()
  const { computeRelationsGraphLayout, resolveEdgeLabelPositions, estimateNodeFootprint, NODE_GLYPH } = loadGraphScope(mini)

  const entities = [
    { id: 'char_a', name: '甲', type: 'character' },
    { id: 'char_b', name: '乙', type: 'character' },
    { id: 'char_c', name: '丙', type: 'character' },
    { id: 'char_d', name: '丁', type: 'character' },
    { id: 'faction_e', name: '势力戊', type: 'faction' },
    { id: 'loc_f', name: '地点己', type: 'location' },
  ]
  const types = ['leads', 'alliance', 'rivalry', 'family', 'opposes', 'member_of', 'controls', 'base_at']
  const sentiments = ['positive', 'conflict', 'neutral', 'mixed', 'unstable']
  const relations = []
  let n = 0
  for (let i = 0; i < entities.length; i += 1) {
    for (let j = i + 1; j < entities.length; j += 1) {
      relations.push({
        id: 'r' + n, from: entities[i].id, to: entities[j].id, type: types[n % types.length],
        direction: 'source_to_target', sentiment: sentiments[n % sentiments.length], strength: (n % 5) + 1,
      })
      n += 1
    }
  }

  const layout = computeRelationsGraphLayout(relations, entities, {})
  assert.equal(layout.edges.length, 15, 'precondition: every relation is drawn')

  // Ink width of a label at the drawn 13px size, in the graph's own units. The box is
  // 16px tall, not 13: the text sits ON its anchor line, so glyphs run from 13px above
  // it to 3px below (measured in the browser). The shorter box let labels that merely
  // touch pass as separate, which the eye reads as an overlap.
  const textWidth = (text) => {
    let width = 0
    for (const ch of text) width += ch.codePointAt(0) > 0x2e80 ? 13.0 : 8.359
    return width
  }
  const inkBox = (x, y, text) => ({ x1: x - textWidth(text) / 2, x2: x + textWidth(text) / 2, y1: y - 13, y2: y + 3 })
  const overlaps = (a, b) => Math.min(a.x2, b.x2) > Math.max(a.x1, b.x1)
    && Math.min(a.y2, b.y2) > Math.max(a.y1, b.y1)

  const nodeBoxes = layout.nodes.map((node) => {
    const footprint = estimateNodeFootprint(node)
    return {
      x1: node.x + NODE_GLYPH / 2 - footprint.left,
      x2: node.x + NODE_GLYPH / 2 + footprint.right,
      y1: node.y - 4,
      y2: node.y + NODE_GLYPH + 4,
    }
  })

  // Baseline: the fixed midpoint the resolver replaced.
  const midpoints = layout.edges.map((edge) => {
    const p = edge.pathPoints
    const x = (p.p1.x + 3 * p.cp1.x + 3 * p.cp2.x + p.p2.x) / 8
    const y = (p.p1.y + 3 * p.cp1.y + 3 * p.cp2.y + p.p2.y) / 8 - 4
    return inkBox(x, y, edge.midLabel)
  })
  let baselinePairs = 0
  for (let i = 0; i < midpoints.length; i += 1) {
    for (let j = i + 1; j < midpoints.length; j += 1) if (overlaps(midpoints[i], midpoints[j])) baselinePairs += 1
  }
  let baselineNodes = 0
  for (const label of midpoints) for (const box of nodeBoxes) if (overlaps(label, box)) baselineNodes += 1
  assert.ok(baselinePairs > 0, 'precondition: the fixed midpoint really does collide on this graph')

  const positions = resolveEdgeLabelPositions(layout.edges, layout.nodes)
  assert.equal(positions.size, layout.edges.length, 'every edge gets a position — no label is dropped')
  for (const edge of layout.edges) {
    const point = positions.get(edge.id)
    assert.ok(point && Number.isFinite(point.x) && Number.isFinite(point.y),
      edge.id + ' must resolve to a finite point')
  }

  const resolved = layout.edges.map((edge) => {
    const point = positions.get(edge.id)
    return inkBox(point.x, point.y, edge.midLabel)
  })
  const collisions = []
  for (let i = 0; i < resolved.length; i += 1) {
    for (let j = i + 1; j < resolved.length; j += 1) {
      if (overlaps(resolved[i], resolved[j])) collisions.push(layout.edges[i].id + '×' + layout.edges[j].id)
    }
  }
  assert.deepEqual(collisions, [], 'no two labels may overlap')
  for (const box of nodeBoxes) {
    for (let i = 0; i < resolved.length; i += 1) {
      assert.equal(overlaps(resolved[i], box), false, layout.edges[i].id + ' must not sit on a node')
    }
  }

  // Determinism: the same input must not shuffle on a re-render, or labels would
  // jump every time the author selects something.
  const again = resolveEdgeLabelPositions(layout.edges, layout.nodes)
  for (const edge of layout.edges) {
    assert.deepEqual(again.get(edge.id), positions.get(edge.id), edge.id + ' must resolve to the same point twice')
  }
})

test('㊹ a label is never placed on a node the resolver does not know about', () => {
  // The resolver only knows the layout it is handed. This guards the contract that it
  // is a pure function of (edges, nodes) — the caller cannot ask it to avoid a box it
  // never passed, and the drawn label must come from the returned map, not a recompute.
  const source = readFileSync(resolve(CLIENT_DIR, 'story/relations-graph.js'), 'utf8')
  assert.match(source, /const labelPositions = React\.useMemo\(\(\) => resolveEdgeLabelPositions\(edges, nodes\), \[edges, nodes\]\)/)
  assert.match(source, /const labelPoint = labelPositions\.get\(edge\.id\)/,
    'the render must read the resolved point rather than recompute a midpoint')
})

test('㊺ the relations stage hands the detail request up instead of opening its own page', () => {
  // The canvas stage already owns the single detail route. Teaching the relations
  // stage a second one would fork the entity page.
  const stage = readFileSync(resolve(CLIENT_DIR, 'views/relations-canvas.js'), 'utf8')
  assert.match(stage, /onOpenEntityDetail/)
  assert.match(stage, /onOpenNodeDetail: onOpenEntityDetail/)

  const shell = readFileSync(CLIENT_SHELL_ENTRY, 'utf8')
  assert.match(shell, /onOpenEntityDetail: \(entityId\) => selectStage\('canon', \{/)
  assert.match(shell, /canonPath: 'canon\/entities\/' \+ entityId \+ '\.yaml'/)
})

test('㊼ the context card is pinned to the pane, not to the scrolling content', () => {
  // Selecting a node scrolls the graph pane to centre it. An absolutely positioned
  // child of that scroller travelled with the content: the card — and the 打开详情页
  // control in its header — ended up above the visible pane, out of reach. The card
  // therefore hangs off a non-scrolling shell that wraps the scroller.
  const source = readFileSync(resolve(CLIENT_DIR, 'story/relations-graph.js'), 'utf8')
  const shell = source.slice(source.indexOf("className: 'dn-relations-graph-shell'"))
  assert.ok(shell.length > 0, 'the shell must exist')
  const shellBlock = shell.slice(0, shell.indexOf('},'))
  assert.match(shellBlock, /position: 'relative'/, 'the shell is the card\'s containing block')

  const container = source.slice(source.indexOf("className: 'dn-relations-graph-container'"))
  const containerBlock = container.slice(0, container.indexOf('},'))
  assert.match(containerBlock, /overflow: 'auto'/, 'the container is still the scroller')
  assert.ok(!/position: 'relative'/.test(containerBlock),
    'the scroller must not also be a containing block, or the card scrolls away again')

  const stylesheet = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  const rule = /\.dn-relations-graph-shell \{([^}]*)\}/.exec(stylesheet)
  assert.ok(rule, 'the shell needs its own rule')
  assert.match(rule[1], /position: relative/)
})



test('㊽ S11 a derived tie that restates a registered relation is not drawn twice', () => {
  // 《示例作品》 states 周明远→示例势力资本 as the registered 掌舵领航 while the faction's own
  // leader_id derives the generic 统领 for the same pair; 示例势力资本→示例势力大厦 is stated as
  // 总部驻地 and derived as 据点所在. The same fact was drawn as two wires.
  const scope = loadGraphScope()
  const entities = [
    { id: 'faction_dongan', name: '示例势力资本', type: 'faction', leader_id: 'char_zhou_mingyuan', headquarters_id: 'loc_dongan_tower' },
    { id: 'char_zhou_mingyuan', name: '周明远', type: 'character' },
    { id: 'loc_dongan_tower', name: '示例势力大厦', type: 'location' },
  ]
  const relations = [
    { id: 'rel_leader', from: 'char_zhou_mingyuan', to: 'faction_dongan', type: 'leads', strength: 5, sentiment: 'positive', label: '掌舵领航' },
    { id: 'rel_hq', from: 'faction_dongan', to: 'loc_dongan_tower', type: 'base_at', strength: 4, sentiment: 'neutral', label: '总部驻地' },
  ]
  const layout = scope.computeRelationsGraphLayout(relations, entities)
  const pairKey = (e) => [e.from, e.to].sort().join('|')
  const seen = new Map()
  for (const e of layout.edges) seen.set(pairKey(e), (seen.get(pairKey(e)) || 0) + 1)
  const doubled = [...seen.entries()].filter(([, n]) => n > 1)
  assert.deepEqual(doubled, [], 'no unordered pair may be drawn twice')

  // 周明远 leads 示例势力资本, which is a membership: the faction is drawn as a box around
  // him, so neither the registered 掌舵领航 nor the derived 统领 becomes a wire. The
  // box is the single statement, which is the same rule this test exists to enforce.
  const leader = layout.edges.filter((e) => pairKey(e) === ['char_zhou_mingyuan', 'faction_dongan'].sort().join('|'))
  assert.equal(leader.length, 0, 'a membership is stated by the box, not by a wire')

  const hq = layout.edges.filter((e) => pairKey(e) === ['faction_dongan', 'loc_dongan_tower'].sort().join('|'))
  assert.equal(hq.length, 1)
  assert.equal(hq[0].isFixed, false)
  assert.equal(hq[0].id, 'rel_hq')
})

test('㊾ S11 two registered relations on one pair are two statements, not a duplicate', () => {
  // 《示例作品》 registers both 双生并辔 and 知行呼应 between 陆知行 and 夏知序. Collapsing
  // those would delete something the writer wrote; S11 only drops derived ties.
  const scope = loadGraphScope()
  const entities = [
    { id: 'char_lu_zhixing', name: '陆知行', type: 'character' },
    { id: 'char_xia_zhixu', name: '夏知序', type: 'character' },
  ]
  const relations = [
    { id: 'rel_a', from: 'char_lu_zhixing', to: 'char_xia_zhixu', type: 'relationship', strength: 4, sentiment: 'mixed', label: '双生并辔' },
    { id: 'rel_b', from: 'char_xia_zhixu', to: 'char_lu_zhixing', type: 'alliance', strength: 3, sentiment: 'positive', label: '知行呼应' },
  ]
  const layout = scope.computeRelationsGraphLayout(relations, entities)
  const pair = layout.edges.filter((e) => [e.from, e.to].sort().join('|') === ['char_lu_zhixing', 'char_xia_zhixu'].sort().join('|'))
  assert.equal(pair.length, 2, 'both registered statements survive')
  assert.deepEqual(pair.map((e) => e.id).sort(), ['rel_a', 'rel_b'])
})


// A faction is drawn as a box around the members it holds, so these fixtures state the
// three shapes the resolution has to survive: nesting (inner inside outer), a claim that
// nesting already satisfies, and a claim it does not.
const BOX_ENTITIES = [
  { id: 'char_jia', name: '甲', type: 'character' },
  { id: 'char_yi', name: '乙', type: 'character' },
  { id: 'char_bing', name: '丙', type: 'character' },
  { id: 'char_ding', name: '丁', type: 'character' },
  { id: 'faction_inner', name: '内门', type: 'faction' },
  { id: 'faction_outer', name: '外门', type: 'faction' },
  { id: 'faction_empty', name: '空门', type: 'faction' },
  { id: 'loc_hall', name: '前殿', type: 'location' },
]

const BOX_RELATIONS = [
  { id: 'b1', from: 'char_jia', to: 'faction_inner', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'b2', from: 'char_yi', to: 'faction_inner', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'b3', from: 'char_ding', to: 'faction_inner', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'b4', from: 'char_bing', to: 'faction_outer', type: 'member_of', strength: 3, sentiment: 'positive' },
  // 内门 sits inside 外门, so 甲's outer claim is already stated by that nesting.
  { id: 'b5', from: 'faction_inner', to: 'faction_outer', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'b6', from: 'char_jia', to: 'faction_outer', type: 'member_of', strength: 3, sentiment: 'positive' },
  // 空门 claims 乙 but is not 乙's home and not an ancestor of it, so this one must
  // survive as an ordinary edge.
  { id: 'b7', from: 'char_yi', to: 'faction_empty', type: 'member_of', strength: 2, sentiment: 'mixed' },
  { id: 'b8', from: 'faction_outer', to: 'loc_hall', type: 'base_at', strength: 4, sentiment: 'positive' },
  { id: 'b9', from: 'char_bing', to: 'loc_hall', type: 'tension', strength: 3, sentiment: 'conflict' },
]

test('㊿c a nested faction becomes one box inside another, not two nodes', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  // 4 characters + 1 location + the one faction that holds nobody: the two that hold
  // members are boxes now, not nodes.
  assert.deepEqual(layout.nodes.map((n) => n.kind).sort(), ['character', 'character', 'character', 'character', 'faction', 'location'])
  assert.deepEqual(layout.nodes.filter((n) => n.kind === 'faction').map((n) => n.id), ['faction_empty'])
  const byId = new Map(layout.boxes.map((b) => [b.id, b]))
  assert.deepEqual([...byId.keys()].sort(), ['faction_inner', 'faction_outer'])
  assert.deepEqual(byId.get('faction_inner').memberIds, ['char_ding', 'char_jia', 'char_yi'])
  assert.deepEqual(byId.get('faction_outer').memberIds, ['char_bing'])
  assert.deepEqual(byId.get('faction_outer').childIds, ['faction_inner'])
  assert.equal(byId.get('faction_inner').depth, 1)
  assert.equal(byId.get('faction_outer').depth, 0)
})

test('㊿d a membership the box already states is not drawn as a wire as well', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  // Six membership ties are absorbed; the outer→location, the character→location and
  // the unsatisfied 空门 claim survive.
  assert.deepEqual(layout.edges.map((e) => e.id).sort(), ['b7', 'b8', 'b9'])
})

test('㊿e a claim nesting does not satisfy keeps its edge', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  const stray = layout.edges.find((e) => e.id === 'b7')
  assert.ok(stray, 'the 空门 claim is still drawn')
  assert.equal(stray.from, 'char_yi')
  assert.equal(stray.to, 'faction_empty')
})

test('㊿f the layout puts every box around exactly its members', () => {
  const { computeRelationsGraphLayout, estimateNodeFootprint, NODE_GLYPH } = loadGraphScope()
  const layout = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  const held = (box) => {
    const out = new Set(box.memberIds)
    for (const childId of box.childIds) {
      const child = layout.boxes.find((b) => b.id === childId)
      if (!child) continue
      out.add(childId)
      for (const id of held(child)) out.add(id)
    }
    return out
  }
  const inside = (nd, b) => {
    const fp = estimateNodeFootprint(nd)
    return nd.x + NODE_GLYPH / 2 + fp.right > b.x
      && nd.x + NODE_GLYPH / 2 - fp.left < b.x + b.width
      && nd.y + NODE_GLYPH > b.y && nd.y < b.y + b.height
  }
  for (const box of layout.boxes) {
    const members = held(box)
    for (const id of members) {
      const nd = layout.nodes.find((n) => n.id === id)
      if (!nd) continue
      assert.ok(inside(nd, box),  + id + ' is inside ' + box.id)
    }
    // A bystander inside a box reads as a member, which would be a false statement.
    for (const nd of layout.nodes) {
      if (members.has(nd.id)) continue
      assert.ok(!inside(nd, box),  + nd.id + ' must not sit inside ' + box.id)
    }
  }
  // The nested box stays wholly inside its parent.
  const inner = layout.boxes.find((b) => b.id === 'faction_inner')
  const outer = layout.boxes.find((b) => b.id === 'faction_outer')
  assert.ok(inner.x >= outer.x && inner.y >= outer.y, 'inner starts inside outer')
  assert.ok(inner.x + inner.width <= outer.x + outer.width, 'inner ends inside outer')
  assert.ok(inner.y + inner.height <= outer.y + outer.height, 'inner ends inside outer')
})

test('㊿g a faction that holds nobody stays a node rather than an empty box', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  assert.ok(!layout.boxes.some((b) => b.id === 'faction_empty'))
  assert.ok(layout.nodes.some((n) => n.id === 'faction_empty'))
})

test('㊿h the boxes reach inside the canvas bounds', () => {
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  for (const box of layout.boxes) {
    assert.ok(box.x >= 0,  + box.id + ' starts at or after the left edge')
    assert.ok(box.y >= 0,  + box.id + ' starts at or after the top edge')
    assert.ok(box.x + box.width <= layout.bounds.width,  + box.id + ' ends inside the width')
    assert.ok(box.y + box.height <= layout.bounds.height,  + box.id + ' ends inside the height')
  }
})

test('㊿k an edge names itself only while it is being read', async () => {
  // Reviewer finding: naming every registered relation put 29 words into 示例作品's 884x760
  // box, and the solver found no collision-free slot for 9 of them — the fallback drew
  // those on top of a node's name. A word now appears when its tie is in the focused
  // neighbourhood or when the pointer is on the edge, and the tooltip carries the rest.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)

  const element = mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  })
  const tree = await mini.render(element)
  const named = (t) => mini.collect(t, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
    .filter((g) => mini.collect(g, (n) => n.type === 'text' && n.props.textAnchor === 'middle').length)
  assert.deepEqual(named(tree), [], 'nothing is named at rest')

  // Pointing at one edge names that edge, and only that edge.
  const groups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  const target = groups[0]
  target.props.onMouseEnter()
  const hovered = await mini.render(element)
  const hoveredGroups = mini.collect(hovered, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  const hoveredNamed = hoveredGroups.filter((g) => mini.collect(g, (n) => n.type === 'text' && n.props.textAnchor === 'middle').length)
  assert.deepEqual(hoveredNamed.map((g) => g.props['data-dn-graph-edge']), [target.props['data-dn-graph-edge']],
    'the pointer names exactly the edge it is on')

  // Leaving puts it back: a word that stayed would rebuild the pile-up.
  hoveredGroups[0].props.onMouseLeave()
  const left = await mini.render(element)
  assert.deepEqual(named(left), [], 'leaving the edge takes its word away')
})

test('㊿l the tooltip still carries the statement when no word is drawn', async () => {
  // The resting label was the only place the relation word was printed, so removing it
  // must not remove the statement: every edge keeps its tooltip, which is what makes the
  // quiet default readable rather than merely silent.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: FRAME14_RELATIONS,
    allEntities: FRAME14_ENTITIES,
  }))
  const groups = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-edge']))
  assert.ok(groups.length > 0, 'the fixture draws edges')
  for (const group of groups) {
    const title = mini.collect(group, (n) => n.type === 'title')[0]
    assert.ok(title, group.props['data-dn-graph-edge'] + ' keeps its tooltip')
    assert.ok(mini.text(title).includes('→'), 'the tooltip states the relation')
  }
})

test('㊿p a membership cycle cannot make the box walk run away', async () => {
  // Reviewer finding: a canon that writes A member_of B member_of A — two lines the
  // writer can type — made the bystander walk descend forever, so the whole relations
  // view died with a stack overflow. The depth walk above already guarded against this;
  // the box walk that decides which nodes are bystanders did not.
  const mini = createMiniReact()
  const { computeRelationsGraphLayout } = loadGraphScope(mini)
  const entities = [
    { id: 'char_a', name: '甲', type: 'character' },
    { id: 'char_b', name: '乙', type: 'character' },
    { id: 'faction_x', name: '玄门', type: 'faction' },
    { id: 'faction_y', name: '魔宗', type: 'faction' },
  ]
  const relations = [
    { id: 'r1', from: 'faction_x', to: 'faction_y', type: 'member_of' },
    { id: 'r2', from: 'faction_y', to: 'faction_x', type: 'member_of' },
    { id: 'r3', from: 'faction_x', to: 'char_a', type: 'leads' },
    { id: 'r4', from: 'faction_y', to: 'char_b', type: 'leads' },
  ]
  const layout = computeRelationsGraphLayout(relations, entities)
  assert.ok(layout.nodes.length > 0, 'the cyclic canon still lays out')
  for (const node of layout.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y),
       + node.id + ' gets a finite position')
  }
})

test('㊿q a controlled location sits with its own faction box, not another', async () => {
  // Reviewer finding: 金融监管办公楼 was drawn far from the 监管与合规体系 box that
  // controls it and near 陈家 instead, so its wire cut across everything between. A
  // location's only tie is the faction that controls it, and a boxed faction is not a
  // node — the location was anchored to a point the box is not at.
  const mini = createMiniReact()
  const { computeRelationsGraphLayout, NODE_GLYPH } = loadGraphScope(mini)
  const entities = [
    { id: 'char_a', name: '甲', type: 'character' },
    { id: 'char_a2', name: '甲二', type: 'character' },
    { id: 'char_b', name: '乙', type: 'character' },
    { id: 'char_b2', name: '乙二', type: 'character' },
    { id: 'faction_x', name: '玄门', type: 'faction', leader_id: 'char_a' },
    { id: 'faction_y', name: '魔宗', type: 'faction', leader_id: 'char_b' },
    { id: 'loc_x', name: '玄门山门', type: 'location', controlling_faction_id: 'faction_x' },
    { id: 'loc_y', name: '魔宗血池', type: 'location', controlling_faction_id: 'faction_y' },
  ]
  const relations = [
    { id: 'r1', from: 'char_a', to: 'char_b', type: 'opposes' },
    { id: 'r2', from: 'char_a2', to: 'faction_x', type: 'member_of' },
    { id: 'r3', from: 'char_b2', to: 'faction_y', type: 'member_of' },
  ]
  const gapToBox = (nd, box) => {
    const cx = nd.x + NODE_GLYPH / 2
    const cy = nd.y + NODE_GLYPH / 2
    const dx = Math.max(box.x - cx, 0, cx - (box.x + box.width))
    const dy = Math.max(box.y - cy, 0, cy - (box.y + box.height))
    return Math.sqrt(dx * dx + dy * dy)
  }
  // Force only: in columns a location is a row in a kind column, and its row is already
  // decided by the barycentre over the same ties, so there is nothing extra to pin here.
  const layout = computeRelationsGraphLayout(relations, entities)
  for (const [locId, ownId] of [['loc_x', 'faction_x'], ['loc_y', 'faction_y']]) {
    const nd = layout.nodes.find((n) => n.id === locId)
    assert.ok(nd, locId + ' is drawn')
    const mine = gapToBox(nd, layout.boxes.find((b) => b.id === ownId))
    const other = layout.boxes.find((b) => b.id !== ownId)
    const theirs = gapToBox(nd, other)
    assert.ok(mine < theirs,
      locId + ' sits ' + Math.round(mine) + 'px from ' + ownId
      + ' but ' + Math.round(theirs) + 'px from ' + other.id)
  }
})


// The one place a faction holds. The fixture is the smallest shape the rule has to tell
// apart: 玄门 sits in 前殿 (its headquarters) and 前殿 is controlled by 玄门 — the two fields
// name ONE place, so that name is a word on the box.
const PLACE_ENTITIES = [
  { id: 'char_a', name: '甲', type: 'character' },
  { id: 'char_b', name: '乙', type: 'character' },
  { id: 'faction_x', name: '玄门', type: 'faction', headquarters_id: 'loc_hall' },
  { id: 'loc_hall', name: '前殿', type: 'location', controlling_faction_id: 'faction_x' },
]

const PLACE_RELATIONS = [
  { id: 'p1', from: 'char_a', to: 'faction_x', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'p2', from: 'char_a', to: 'char_b', type: 'opposes', strength: 4, sentiment: 'conflict' },
]

// 玄门 holds two places, so neither name fits on the one line the box has.
const TWO_PLACE_ENTITIES = [
  { id: 'char_c', name: '丙', type: 'character' },
  { id: 'faction_y', name: '魔宗', type: 'faction' },
  { id: 'loc_hall', name: '前殿', type: 'location', controlling_faction_id: 'faction_y' },
  { id: 'loc_gate', name: '山门', type: 'location', controlling_faction_id: 'faction_y' },
]

const TWO_PLACE_RELATIONS = [
  { id: 'q1', from: 'char_c', to: 'faction_y', type: 'member_of', strength: 3, sentiment: 'positive' },
]

// 内门 sits inside 外门. A parent box is painted after its children so it can union their
// rects, so the parent's rect lies over the child's name line — the shape that made a
// nested faction's name unclickable.
const NESTED_ENTITIES = [
  { id: 'char_a', name: '甲', type: 'character' },
  { id: 'char_b', name: '乙', type: 'character' },
  { id: 'faction_inner', name: '内门', type: 'faction' },
  { id: 'faction_outer', name: '外门', type: 'faction' },
]

const NESTED_RELATIONS = [
  { id: 'n1', from: 'char_a', to: 'faction_inner', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'n2', from: 'char_b', to: 'faction_outer', type: 'member_of', strength: 3, sentiment: 'positive' },
  { id: 'n3', from: 'faction_inner', to: 'faction_outer', type: 'member_of', strength: 3, sentiment: 'positive' },
]

test('㊿r the one place a faction holds becomes a word on the box, not a node', async () => {
  // 前殿 is the only place 玄门 holds, which the box already says. Drawn as a node it was
  // one more mark to read for nothing; the reader asked for it on the box's name line.
  const mini = createMiniReact()
  const { computeRelationsGraphLayout, RelationsGraphView } = loadGraphScope(mini)

  const layout = computeRelationsGraphLayout(PLACE_RELATIONS, PLACE_ENTITIES)
  const box = layout.boxes.find((b) => b.id === 'faction_x')
  assert.deepEqual(box.places, [{ id: 'loc_hall', name: '前殿' }],
    'the box carries the one place it holds')
  // The location stays in the layout so focusing it is still possible; only its drawing
  // is withheld.
  const place = layout.nodes.find((n) => n.id === 'loc_hall')
  assert.ok(place, 'the folded location keeps its place in the layout')
  assert.equal(place.isBoxPlace, true, 'and is marked as drawn by the box')

  const element = mini.react.createElement(RelationsGraphView, {
    relations: PLACE_RELATIONS,
    allEntities: PLACE_ENTITIES,
  })
  let tree = await mini.render(element)

  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'loc_hall').length,
    0,
    'the folded location draws no glyph of its own',
  )
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-edge']).length,
    1,
    'only the 甲乙 tie is drawn: the folded location\'s own tie is stated by the box',
  )

  const name = mini.collect(tree, (n) => n.props && n.props['data-dn-box-name'])
  assert.equal(name.length, 1, 'the faction name is one addressable run')
  assert.equal(name[0].props['data-dn-box-name'], 'faction_x')
  const places = mini.collect(tree, (n) => n.props && n.props['data-dn-box-place'])
  assert.equal(places.length, 1, 'one word per folded location')
  assert.equal(places[0].props['data-dn-box-place'], 'loc_hall')
  assert.equal(places[0].props.dx, 8, 'the word is set 8px past the name')
  assert.equal(places[0].props.fontSize, 11, 'and smaller than the faction name')

  // The word reads like the faction's own name: it opens the card and leaves the picture
  // alone. The location has no glyph to light up, so focusing it would move every node
  // under the cursor to answer a question the card already answers.
  const positions = (t) => mini.collect(t, (n) => n.props && n.props['data-dn-graph-node'])
    .map((n) => [n.props['data-dn-graph-node'], n.props.transform])
  const before = positions(tree)
  places[0].props.onClick({ stopPropagation: () => {} })
  tree = await mini.render(element)

  assert.deepEqual(positions(tree), before, 'every node is exactly where it was: the word click is not a focus change')
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'loc_hall').length,
    0,
    'the folded location still draws no glyph',
  )
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-edge']).length,
    1,
    'and its own tie still is not drawn',
  )
  const placeCard = mini.collect(tree, (n) => n.props && n.props['data-dn-node-context'])[0]
  assert.ok(placeCard, 'the word floats the location\'s card')
  assert.equal(placeCard.props['data-dn-node-context'], 'loc_hall', 'the card describes the folded location')
  assert.deepEqual(
    mini.collect(placeCard, (n) => n.props && n.props['data-dn-context-target']).map((n) => n.props['data-dn-context-target']),
    ['faction_x'],
    'and lists the tie the box was standing in for',
  )
})

test('㊿v a nested faction\'s name is clickable where its parent\'s rect lies over it', async () => {
  // A parent box is painted after its children so it can union their rects, so its rect
  // lies on top of the child's name line. A filled rect takes pointer events, which made
  // a nested faction's name unclickable in the real book — 示例作品 sits inside 示例集团.
  const mini = createMiniReact()
  const { computeRelationsGraphLayout, RelationsGraphView } = loadGraphScope(mini)

  // The fixture has to reproduce the geometry, or this test would pass on a picture where
  // the two names never overlap.
  const layout = computeRelationsGraphLayout(NESTED_RELATIONS, NESTED_ENTITIES)
  const inner = layout.boxes.find((b) => b.id === 'faction_inner')
  const outer = layout.boxes.find((b) => b.id === 'faction_outer')
  const nameX = inner.x + 14
  const nameY = inner.y + 14
  assert.ok(
    outer.x <= nameX && nameX <= outer.x + outer.width && outer.y <= nameY && nameY <= outer.y + outer.height,
    'the parent box covers the child\'s name line',
  )

  const element = mini.react.createElement(RelationsGraphView, {
    relations: NESTED_RELATIONS,
    allEntities: NESTED_ENTITIES,
  })
  const positions = (t) => mini.collect(t, (n) => n.props && n.props['data-dn-graph-node'])
    .map((n) => [n.props['data-dn-graph-node'], n.props.transform])

  let tree = await mini.render(element)
  const before = positions(tree)
  const groups = mini.collect(tree, (n) => n.props && n.props['data-dn-faction-box'])
  assert.deepEqual(groups.map((g) => g.props['data-dn-faction-box']), ['faction_inner', 'faction_outer'],
    'the child is painted first, so the parent\'s rect is the one on top')
  for (const group of groups) {
    const rect = mini.collect(group, (n) => n.props && n.props.rx !== undefined)[0]
    assert.equal(rect.props.pointerEvents, 'none',
      group.props['data-dn-faction-box'] + '\'s rect draws a region and must not take the click')
    assert.ok(!group.props.style || !group.props.style.cursor,
      group.props['data-dn-faction-box'] + '\'s group is not a control, so it does not show a hand cursor')
  }

  const innerName = mini.collect(tree, (n) => n.props && n.props['data-dn-box-name'] === 'faction_inner')[0]
  innerName.props.onClick({ stopPropagation: () => {} })
  tree = await mini.render(element)

  assert.deepEqual(positions(tree), before, 'every node is exactly where it was: the name click is not a focus change')
  const card = mini.collect(tree, (n) => n.props && n.props['data-dn-node-context'])[0]
  assert.ok(card, 'the nested faction\'s name floats its card')
  assert.equal(card.props['data-dn-node-context'], 'faction_inner', 'the card describes the nested faction')
  assert.deepEqual(
    mini.collect(card, (n) => n.props && n.props['data-dn-context-member']).map((n) => n.props['data-dn-context-member']),
    ['char_a'],
    'and names the member the box holds',
  )
})

test('㊿s a place the faction holds is folded even when the story uses it elsewhere', async () => {
  // The test is the FACTION's, not the location's: 前殿 is where 甲 and 乙 have it out, but it
  // is still the only place 玄门 holds, so 玄门's line names it and 前殿 draws no glyph of its
  // own. Counting the location's own ties instead would leave one node per place in the
  // picture for every faction that holds exactly one — the case this rule exists to fold.
  const mini = createMiniReact()
  const { computeRelationsGraphLayout, RelationsGraphView } = loadGraphScope(mini)
  const relations = [
    ...PLACE_RELATIONS,
    { id: 'p3', from: 'char_b', to: 'loc_hall', type: 'tension', strength: 2, sentiment: 'conflict' },
  ]

  const layout = computeRelationsGraphLayout(relations, PLACE_ENTITIES)
  const box = layout.boxes.find((b) => b.id === 'faction_x')
  assert.deepEqual(box.places, [{ id: 'loc_hall', name: '前殿' }],
    'the faction holds exactly one place, so its name goes on the line')
  const place = layout.nodes.find((n) => n.id === 'loc_hall')
  assert.ok(place, 'the folded place keeps its place in the layout')
  assert.equal(place.isBoxPlace, true, 'and is marked as drawn by the box')

  const element = mini.react.createElement(RelationsGraphView, {
    relations,
    allEntities: PLACE_ENTITIES,
  })
  let tree = await mini.render(element)

  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'loc_hall').length,
    0,
    'no glyph is drawn for the folded place',
  )
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-edge']).length,
    1,
    'the place\'s own tie is not drawn either: the box states it',
  )

  // The word opens the card and nothing else: the picture keeps the shape it had, which is
  // the point of folding the place in the first place.
  const positions = (t) => mini.collect(t, (n) => n.props && n.props['data-dn-graph-node'])
    .map((n) => [n.props['data-dn-graph-node'], n.props.transform])
  const before = positions(tree)
  const word = mini.collect(tree, (n) => n.props && n.props['data-dn-box-place'])[0]
  assert.equal(word.props['data-dn-box-place'], 'loc_hall')
  word.props.onClick({ stopPropagation: () => {} })
  tree = await mini.render(element)
  assert.deepEqual(positions(tree), before, 'the picture is unchanged by reading the place')
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] === 'loc_hall').length,
    0,
    'the folded place still draws no glyph',
  )
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-edge']).length,
    1,
    'and neither of its ties is drawn',
  )
  const placeCard = mini.collect(tree, (n) => n.props && n.props['data-dn-node-context'])[0]
  assert.equal(placeCard.props['data-dn-node-context'], 'loc_hall', 'the card describes the folded place')
  assert.deepEqual(
    mini.collect(placeCard, (n) => n.props && n.props['data-dn-context-target']).map((n) => n.props['data-dn-context-target']).sort(),
    ['char_b', 'faction_x'],
    'and lists every tie of it, which the box no longer draws',
  )
})

test('㊿u a faction holding two places names neither', () => {
  // One line has room for one name. Two words would be a list, which is what the nodes are
  // for — so a faction with two places keeps both as nodes and the box carries no word.
  const { computeRelationsGraphLayout } = loadGraphScope()
  const layout = computeRelationsGraphLayout(TWO_PLACE_RELATIONS, TWO_PLACE_ENTITIES)
  const box = layout.boxes.find((b) => b.id === 'faction_y')
  assert.deepEqual(box.places, [], 'a faction holding two places names neither')
  for (const id of ['loc_hall', 'loc_gate']) {
    const place = layout.nodes.find((n) => n.id === id)
    assert.ok(place, id + ' is drawn')
    assert.ok(!place.isBoxPlace, id + ' is an ordinary node')
  }

  // The field is on every box, never absent: the name line reads it on every render, and a
  // box that happens to hold no place must still say so rather than be undefined.
  const nested = computeRelationsGraphLayout(BOX_RELATIONS, BOX_ENTITIES)
  assert.deepEqual(nested.boxes.map((b) => [b.id, b.places]), [
    ['faction_inner', []],
    ['faction_outer', []],
  ], 'every box carries the field, empty when it holds no single place')
})

test('㊿t clicking a faction name reads its ties without moving the graph', async () => {
  // A boxed faction has no node to click, so its ties were unreadable. Reading them must
  // not become a focus change: the box is already the shape the writer is looking at, and
  // re-solving the layout to answer "who is 玄门's leader" would move every node under the
  // cursor. The card therefore carries its own target.
  const mini = createMiniReact()
  const { RelationsGraphView } = loadGraphScope(mini)
  const element = mini.react.createElement(RelationsGraphView, {
    relations: PLACE_RELATIONS,
    allEntities: PLACE_ENTITIES,
  })
  const positions = (tree) => mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'])
    .map((n) => [n.props['data-dn-graph-node'], n.props.transform])

  let tree = await mini.render(element)
  const before = positions(tree)
  assert.ok(before.length > 0, 'the graph draws nodes')
  assert.equal(mini.collect(tree, (n) => n.props && n.props['data-dn-node-context']).length, 0,
    'no card before anything is clicked')

  const name = mini.collect(tree, (n) => n.props && n.props['data-dn-box-name'])[0]
  name.props.onClick({ stopPropagation: () => {} })
  tree = await mini.render(element)

  assert.deepEqual(positions(tree), before, 'every node is exactly where it was: the name click is not a focus change')
  assert.equal(
    mini.collect(tree, (n) => n.props && n.props['data-dn-graph-node'] && String(n.props.className).includes('is-selected')).length,
    0,
    'no node is selected by a faction-name click',
  )

  const card = mini.collect(tree, (n) => n.props && n.props['data-dn-node-context'])[0]
  assert.ok(card, 'the faction name floats its card')
  assert.equal(card.props['data-dn-node-context'], 'faction_x', 'the card describes the faction')
  assert.deepEqual(
    mini.collect(card, (n) => Boolean(n.props && n.props['data-dn-context-focus'])).map((n) => n.props['data-dn-context-focus']),
    ['faction_x'],
    'and says so on its focus chip',
  )
  assert.match(mini.text(card), /玄门/, 'the card names the faction')
  const ties = mini.collect(card, (n) => n.props && n.props['data-dn-context-tie'])
  assert.deepEqual(ties.map((t) => t.props['data-dn-context-target']), ['loc_hall'],
    'the card lists the faction\'s own ties')

  // A card that is the graph's focus display must close the way every other focus does.
  const svg = mini.collect(tree, (n) => n.type === 'svg' && n.props && n.props.style && n.props.style.width === '100%')[0]
  svg.props.onClick()
  tree = await mini.render(element)
  assert.equal(mini.collect(tree, (n) => n.props && n.props['data-dn-node-context']).length, 0,
    'clicking the background closes the card, as it clears the focus')
})

