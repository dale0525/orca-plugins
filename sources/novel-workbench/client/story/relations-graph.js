// Novel Workbench workbench — relation network graph model and view (frame 14).
//
// COMPATIBILITY NOTE (V3 vs Frame 14):
// V3 forbids drawing entity-to-entity edges in the canvas normal state.
// This relations graph is rendered inside the Focus Drawer as a separate,
// dedicated relations inspection page, NOT in the canvas normal state,
// and therefore does not violate.

const CLOSED_RELATION_TYPES = Object.keys(RELATION_TYPE_FAMILIES)

/**
 * The two relation families' Chinese names (frame 14).
 *
 * The split itself has one owner — `RELATION_TYPE_FAMILIES` in constants.js — so
 * only the words live here, and the legend cannot name a family the split does not
 * contain.
 */
const RELATION_FAMILY_LABELS = {
  social: '社交与结构',
  spatiotemporal: '时空与足迹',
}

// The order the legend lists them in, projected from the shared split so the group
// cannot outlive a family the edges can still be drawn in.
const RELATION_FAMILY_ORDER = Object.keys(RELATION_TYPE_FAMILIES)
  .map((type) => RELATION_TYPE_FAMILIES[type])
  .filter((family, index, all) => all.indexOf(family) === index)

/**
 * The dash every dashed edge is drawn with.
 *
 * The dash is the FAMILY channel: a spatiotemporal relation and a fixed entity tie
 * are both dashed, and a registered social one is solid. The colour on the same edge
 * carries the sentiment tone, and the width carries the strength — three channels,
 * three properties, none overwriting another. The legend draws its swatches from this
 * same string, so the key cannot show a pattern no edge uses.
 */
const GRAPH_DASH_PATTERN = '6 3'

/**
 * The magnification the zoom readout calls 100%.
 *
 * The layout is authored in graph units and drawn through the SVG viewBox, so a
 * percentage here is a choice of how much of the layout to show, not a property of
 * the drawing. The reader judged the old 200% as the right size for a 14px label, but
 * it cropped too much of the picture, so the base is 1.5: the default view shows two
 * thirds of the layout and the readout reports 100%. Everything the reader sees — names, marks, strokes,
 * arrowheads, spacing — scales together, because it is one viewBox.
 */
const GRAPH_BASE_SCALE = 1.5

/**
 * A faction box is the padding between the members it encloses and its own edge, plus
 * the strip above them that carries the faction name.
 */
const FACTION_BOX_PAD = 20
const FACTION_BOX_LABEL_HEIGHT = 18

/**
 * The zoom range shared by the graph's own controls and the Cmd/Ctrl wheel gesture,
 * expressed against the base scale: 50% pulls back to the whole layout, 400% is
 * enough to read one edge label without turning the strokes into slabs.
 */
const GRAPH_ZOOM_MIN = 0.5 * GRAPH_BASE_SCALE
const GRAPH_ZOOM_MAX = 4 * GRAPH_BASE_SCALE
const GRAPH_ZOOM_STEP = 1.25

/**
 * The shape frame 14 draws for each node kind.
 *
 * Three shapes, not three corner radii: a reader distinguishes a character from a
 * faction at a glance, and a rounded rect at 2px/8px/18px does not survive that
 * glance the way a circle, a hexagon and a square do.
 */
const NODE_SHAPES = {
  character: 'circle',
  faction: 'hexagon',
  location: 'square',
  item: 'diamond',
  technique: 'triangle',
}

// The kind glyph is a SQUARE slot at the left edge of the node row, and it is
// deliberately SMALLER than the row: the reader is looking for a name, and a 36px
// mark beside 12px text read as the mark being the content. Decoupled from
// `node.height` (the row height that drives vertical spacing) so the two can be
// tuned apart. Every drawn mark, the selection ring, the label offset and the
// layout's footprint measure from this one number.
const NODE_GLYPH = 24

// The five kinds' names, shared by the node modal so it cannot name a kind the
// shape map above does not draw. Keyed like NODE_SHAPES, one owner for both.
const NODE_KIND_LABELS = {
  character: '人物角色',
  faction: '势力组织',
  location: '地理空间',
  item: '宝物',
  technique: '功法',
}

/**
 * The colour each of the five closed `sentiment` values draws its edge in.
 *
 * This is the graph's COLOUR channel, so every tone needs a colour of its own:
 * five values, five visibly different host theme tones. The legend's 边颜色·情感
 * row draws its swatches from this same map, so the key cannot describe a palette
 * the edges no longer use.
 *
 * `unstable` is the violet node token rather than `--dn-accent`: that alias resolves
 * to the host's near-white brand colour, i.e. the same shade as body text, which is
 * already how `neutral` reads — two tones sharing one colour would collapse the
 * channel from five values to four.
 */
const SENTIMENT_COLORS = {
  positive: 'var(--dn-ok)',
  neutral: 'var(--dn-ink-2)',
  conflict: 'var(--dn-danger)',
  mixed: 'var(--dn-warn)',
  unstable: 'var(--dn-node-volume)',
}

/**
 * The SVG marker id every directed edge points at, one per sentiment colour.
 *
 * Projected from the colour map, so a tone can never gain a colour without gaining
 * the arrowhead that has to be painted in it.
 */
const SENTIMENT_ARROW_MARKER_ID = Object.fromEntries(
  Object.keys(SENTIMENT_COLORS).map((tone) => [tone, `dn-graph-arrowhead-${tone}`])
)

/**
 * The sentiment names frame 14 prints beside the colour swatches.
 *
 * The keys are the contract's five closed values (`sentiment`); the labels
 * are the Chinese words the mockup uses, so the legend is readable rather than
 * repeating the enum back at the author.
 */
// Projected from the shared map rather than re-typed. `RELATION_SENTIMENT_LABELS`
// (constants.js, fragment 2) already names these five words for the relation form,
// and a second literal here could name a tone the form is unable to record.
const SENTIMENT_LEGEND = Object.keys(RELATION_SENTIMENT_LABELS).map((value) => ({
  value,
  label: RELATION_SENTIMENT_LABELS[value],
}))

/**
 * The stroke width that encodes one strength tier.
 *
 * One function, two callers: the edges and the legend swatch. A legend drawn from
 * a second copy of this arithmetic would be a picture of a mapping that no longer
 * exists the moment either one changes.
 *
 * @param {number} strength - the relation's strength, 1..5.
 * @returns {number} the stroke width in user units (1.5 .. 6).
 */
function relationStrokeWidth(strength) {
  return 1.5 + (strength - 1) * 1.125
}


/**
 * Pure formatter for the 导出 control. States the values the reader cannot recover
 * from the picture — the endpoints, the relation word, the strength tier and the
 * sentiment tone — so the export is a faithful text view of the same relations the
 * graph draws, and not a second hand-written summary that can drift from it.
 *
 * @param {Array<object>} relations - relations from canon/relations.yaml.
 * @param {Array<object>} [entities] - catalogue entities, for display names.
 * @returns {string} one line per relation; empty string for an empty graph.
 */
function relationsGraphExportText(relations = [], entities = []) {
  const list = Array.isArray(relations) ? relations : []
  if (list.length === 0) return ''
  const nameMap = new Map()
  for (const ent of Array.isArray(entities) ? entities : []) {
    if (ent && typeof ent.id === 'string') nameMap.set(ent.id, ent.name || ent.title || ent.id)
  }
  const label = (id) => nameMap.get(id) || id
  return list.map((rel) => {
    const type = RELATION_TYPE_LABELS[rel.type] || rel.type
    const sentiment = RELATION_SENTIMENT_LABELS[rel.sentiment] || rel.sentiment || '中性'
    const strength = Number(rel.strength) || 3
    return `${rel.id || ''}\t${label(rel.from)} → ${label(rel.to)}\t${type}\t强度:${strength}\t情感:${sentiment}`
  }).join('\n') + '\n'
}

/**
 * Determine node kind by ID prefix (story-schema.mjs ID_PREFIXES).
 * @param {string} id
 * @returns {'character'|'faction'|'location'|'item'|'technique'|'other'}
 */
function getNodeKind(id) {
  if (typeof id !== 'string') return 'other'
  // Projected from the shared prefix table (constants.js) rather than re-listing the
  // prefixes here. The table's values ARE the five kind names, so anything it returns
  // is already a kind; an unlisted prefix is the only way to reach 'other'.
  return ENTITY_SPEC_BY_PREFIX[id.split('_')[0]] || 'other'
}


/**
 * Extract fixed relationships from entity records (two-account merging).
 * Inspects faction.leader_id, faction.headquarters_id, location.parent_location_id,
 * location.controlling_faction_id, item.initial_owner, item.faction_id, technique.practitioners.
 *
 * @param {Array<object>} entities - catalogue entities.
 * @returns {Array<object>} synthetic relation records with `isFixed: true`.
 */
function extractFixedRelations(entities = []) {
  const fixed = []
  for (const ent of entities) {
    if (!ent || typeof ent.id !== 'string') continue

    // 1. faction.leader_id & headquarters_id
    if (ent.leader_id && typeof ent.leader_id === 'string') {
      fixed.push({
        id: `fixed_${ent.id}_leader_${ent.leader_id}`,
        from: ent.leader_id,
        to: ent.id,
        type: FIXED_RELATION_TYPES.leader,
        direction: 'source_to_target',
        sentiment: 'positive',
        strength: 3,
        isFixed: true,
        label: FIXED_RELATION_LABELS.leader,
      })
    }
    if (ent.headquarters_id && typeof ent.headquarters_id === 'string') {
      fixed.push({
        id: `fixed_${ent.id}_hq_${ent.headquarters_id}`,
        from: ent.id,
        to: ent.headquarters_id,
        type: FIXED_RELATION_TYPES.headquarters,
        direction: 'source_to_target',
        sentiment: 'neutral',
        strength: 3,
        isFixed: true,
        label: FIXED_RELATION_LABELS.headquarters,
      })
    }

    // 2. location.parent_location_id & controlling_faction_id
    if (ent.parent_location_id && typeof ent.parent_location_id === 'string') {
      fixed.push({
        id: `fixed_${ent.id}_parent_${ent.parent_location_id}`,
        from: ent.id,
        to: ent.parent_location_id,
        type: FIXED_RELATION_TYPES.parent_location,
        direction: 'source_to_target',
        sentiment: 'neutral',
        strength: 3,
        isFixed: true,
        label: FIXED_RELATION_LABELS.parent_location,
      })
    }
    if (ent.controlling_faction_id && typeof ent.controlling_faction_id === 'string') {
      fixed.push({
        id: `fixed_${ent.id}_ctrl_${ent.controlling_faction_id}`,
        from: ent.controlling_faction_id,
        to: ent.id,
        type: FIXED_RELATION_TYPES.controller,
        direction: 'source_to_target',
        sentiment: 'neutral',
        strength: 3,
        isFixed: true,
        label: FIXED_RELATION_LABELS.controller,
      })
    }

    // 3. item.initial_owner & faction_id
    const owner = ent.initial_owner
    if (owner && typeof owner === 'string') {
      fixed.push({
        id: `fixed_${ent.id}_owner_${owner}`,
        from: owner,
        to: ent.id,
        type: FIXED_RELATION_TYPES.owner,
        direction: 'source_to_target',
        sentiment: 'positive',
        strength: 3,
        isFixed: true,
        label: FIXED_RELATION_LABELS.owner,
      })
    }
    if (ent.faction_id && typeof ent.faction_id === 'string') {
      fixed.push({
        id: `fixed_${ent.id}_faction_${ent.faction_id}`,
        from: ent.faction_id,
        to: ent.id,
        type: FIXED_RELATION_TYPES.faction,
        direction: 'source_to_target',
        sentiment: 'positive',
        strength: 3,
        isFixed: true,
        label: FIXED_RELATION_LABELS.faction,
      })
    }

    // 4. technique.practitioners
    const practitioners = Array.isArray(ent.practitioners) ? ent.practitioners : []
    for (const charId of practitioners) {
      if (typeof charId === 'string' && charId) {
        fixed.push({
          id: `fixed_${ent.id}_prac_${charId}`,
          from: charId,
          to: ent.id,
          type: FIXED_RELATION_TYPES.practitioner,
          direction: 'source_to_target',
          sentiment: 'positive',
          strength: 3,
          isFixed: true,
          label: FIXED_RELATION_LABELS.practitioner,
        })
      }
    }
  }
  return fixed
}


/**
 * Deterministic pure layout for relations graph.
 * Nodes are grouped by kind and sorted lexicographically, then positioned by the radial
 * layout around one centre. Computes cubic bezier curves.
 * Merges registered relations (relations.yaml) with fixed entity relations.
 *
 * @param {Array<object>} relations - relation definitions from relations.yaml.
 * @param {Array<object>} [entities] - optional catalogue entities for display names.
 * @param {object} [options]
 * @returns {{nodes: Array<object>, edges: Array<object>, bounds: {width: number, height: number}, neighboursByNodeId: Map<string, Set<string>>}}
 */
/**
 * One fact, two fields: a faction stores \`headquarters_id\` and the location stores the
 * mirror \`controlling_faction_id\`, so the merged graph drew the same tie twice. Dedupe by
 * unordered node pair and keep the \`headquarters\` side (据点所在) — it reads in the
 * direction the writer thinks in: 人物 → 势力 → 据点.
 *
 * @param {Array<object>} fixed - synthetic relations from extractFixedRelations.
 * @returns {Array<object>} one relation per unordered node pair.
 */
function dedupeFixedRelations(fixed) {
  const kept = new Map()
  const out = []
  for (const rel of fixed) {
    const key = rel.from < rel.to ? rel.from + '\u0000' + rel.to : rel.to + '\u0000' + rel.from
    const existing = kept.get(key)
    if (!existing) {
      kept.set(key, rel)
      out.push(rel)
      continue
    }
    if (existing.type === FIXED_RELATION_TYPES.controller && rel.type === FIXED_RELATION_TYPES.headquarters) {
      out[out.indexOf(existing)] = rel
      kept.set(key, rel)
    }
  }
  return out
}

/**
 * A node's drawn footprint is wider than its box. The glyph is a 36px square at the
 * LEFT edge of the group and the name hangs off one side, so a 13-character CJK name
 * reaches roughly 200px past the glyph. Spacing that reserved only the 140px box let
 * labels collide. Widths are estimated arithmetically, from advances measured in a
 * real browser, because the layout is a pure function and must never measure text
 * through a DOM.
 *
 * The extent is SYMMETRIC because the label side follows the node's half of the
 * canvas: a node left of the midline prints its name to its left, a node right of it
 * to its right. The layout cannot know the midline before it has placed anything, and
 * a one-sided footprint would leave the left-hand labels unreserved — which is exactly
 * how `loc_weian_yard / loc_xuyuan_hq` came to overlap in the radial view.
 *
 * @param {{name: string, id: string, height: number}} node
 * @returns {{left: number, right: number, height: number}} extent from the glyph centre
 */
function estimateNodeFootprint(node) {
  // Per-character advances measured with getComputedTextLength() in a real browser
  // against this stylesheet's own font stack, at the 14px the label is set in: a CJK
  // glyph is exactly 1em (14.0px) and the Latin/digit face is 0.643em (9.0px). Measure
  // them again if the label size changes — a stale pair silently mis-sizes every box.
  const textWidth = (text, cjk, ascii) => {
    let width = 0
    for (const ch of String(text)) width += ch.codePointAt(0) > 0x2e80 ? cjk : ascii
    return width
  }
  const label = textWidth(node.name, 14.0, 9.0)
  // PAD absorbs the face's per-glyph variance: measured advances ran from 6.9 to 9.0,
  // so an estimate fitted to the mean still let the widest labels graze a neighbour.
  // The relaxation below then has something to work with.
  const PAD = 18
  const reach = NODE_GLYPH / 2 + 8 + label + PAD
  return { left: reach, right: reach, height: NODE_GLYPH }
}

/**
 * Where each edge's label can sit without covering another label or a node's own ink.
 *
 * The label used to be pinned to the curve's t=0.5 point. On the real 示例作品 graph that
 * point is frequently inside a node's name or another edge's label: the default view
 * drew 35 labels carrying 24 overlapping pairs — 10 label-on-label and 14 label-on-node.
 * That is what "太乱" means here, and it is not a spacing problem: the same labels at
 * the same size overlap wherever they are pinned to one fixed point per edge.
 *
 * Moving a label along its OWN curve, then nudging it perpendicular, keeps it attached
 * to the edge it names while giving the solver room to separate the labels from each
 * other. A label is never dropped: if no candidate fits, it stays at the midpoint, since
 * a nameless edge is worse than a crowded one.
 *
 * The solve covers ALL of the layout's edges, independent of the current selection.
 * Two reasons: a label must not jump when the writer selects a node, and a subset of a
 * collision-free set is itself collision-free — so the view's own gating (derived ties
 * are unnamed until they are in focus) cannot reintroduce an overlap.
 *
 * Deterministic by construction: the candidate order and the placement order are both
 * fixed, so the same graph always yields the same positions.
 *
 * @param {Array<object>} edges - laid-out edges carrying `pathPoints` and `midLabel`.
 * @param {Array<object>} nodes - laid-out nodes carrying `x`, `y` and `name`.
 * @returns {Map<string, {x: number, y: number}>} edge id to label centre.
 */
function resolveEdgeLabelPositions(edges, nodes) {
  // The label's own ink box at the 13px it is set in, measured in the browser rather
  // than assumed: the text sits ON its anchor line, so its glyphs run from 13px above
  // the anchor to 3px below it — 16px tall, not the 13px a line-height guess gives.
  // Modelling the shorter box left labels that merely touched, which the eye reads as
  // overlapping. Advances are the same measured pair estimateNodeFootprint uses,
  // rescaled from the 14px name: CJK 1em, Latin/digit 0.643em. Both overestimate the
  // real advance, so the solver errs toward more spacing, never less.
  const LABEL_ASCENT = 13
  const LABEL_DESCENT = 3
  const textWidth = (text) => {
    let width = 0
    for (const ch of String(text)) width += ch.codePointAt(0) > 0x2e80 ? 13.0 : 8.359
    return width
  }
  // The drawn footprint, not the 140x36 layout row: a node's ink is its glyph plus its
  // name, and in the free layouts the row is a positioning artefact with nothing drawn
  // in most of it.
  const nodeBoxes = nodes.map((nd) => {
    const fp = estimateNodeFootprint(nd)
    return {
      x1: nd.x + NODE_GLYPH / 2 - fp.left,
      x2: nd.x + NODE_GLYPH / 2 + fp.right,
      y1: nd.y - 4,
      y2: nd.y + NODE_GLYPH + 4,
    }
  })
  const overlaps = (a, b) => Math.min(a.x2, b.x2) > Math.max(a.x1, b.x1)
    && Math.min(a.y2, b.y2) > Math.max(a.y1, b.y1)

  // Candidates: nearest to the true midpoint first, then alternating outwards along the
  // curve; for each point, no nudge first, then a perpendicular offset. 0.44 keeps the
  // label on the edge's own middle rather than sliding it onto an endpoint.
  const T_STEPS = [0.5]
  for (let i = 1; i <= 22; i += 1) {
    T_STEPS.push(0.5 + 0.02 * i)
    T_STEPS.push(0.5 - 0.02 * i)
  }
  const OFFSETS = [0, -16, 16, -33, 33]

  // The writer's own relations outrank derived ties, a stronger tie outranks a weaker
  // one, and the id breaks the rest — a total, stable order.
  const order = [...edges].sort((a, b) => (a.isFixed ? 1 : 0) - (b.isFixed ? 1 : 0)
    || (b.strength || 0) - (a.strength || 0)
    || String(a.id).localeCompare(String(b.id)))

  const placed = []
  const positions = new Map()
  for (const edge of order) {
    const { p1, cp1, cp2, p2 } = edge.pathPoints
    const width = textWidth(edge.midLabel)
    let chosen = null
    for (const offset of OFFSETS) {
      for (const t of T_STEPS) {
        const u = 1 - t
        const x = u * u * u * p1.x + 3 * u * u * t * cp1.x + 3 * u * t * t * cp2.x + t * t * t * p2.x
        const y = u * u * u * p1.y + 3 * u * u * t * cp1.y + 3 * u * t * t * cp2.y + t * t * t * p2.y
        const centreY = y - 4 + offset
        const box = {
          x1: x - width / 2,
          x2: x + width / 2,
          y1: centreY - LABEL_ASCENT,
          y2: centreY + LABEL_DESCENT,
        }
        if (nodeBoxes.some((nb) => overlaps(box, nb))) continue
        if (placed.some((pb) => overlaps(box, pb))) continue
        chosen = { x, y: centreY }
        break
      }
      if (chosen) break
    }
    // Nothing fit: keep the label on its edge at the midpoint rather than dropping it.
    if (!chosen) {
      chosen = {
        x: (p1.x + 3 * cp1.x + 3 * cp2.x + p2.x) / 8,
        y: (p1.y + 3 * cp1.y + 3 * cp2.y + p2.y) / 8 - 4,
      }
    }
    positions.set(edge.id, chosen)
    placed.push({
      x1: chosen.x - width / 2,
      x2: chosen.x + width / 2,
      y1: chosen.y - LABEL_ASCENT,
      y2: chosen.y + LABEL_DESCENT,
    })
  }
  return positions
}

/**
 * BFS rings around the focused node: the selection becomes the centre, its direct
 * ties ring 1, two-hop ties ring 2, and so on. Objects the focus cannot reach at all
 * are left out entirely — an outer ring of unrelated entities both reads as if it
 * were reachable and squeezes the real rings toward the middle, and the whole point
 * of the view is to show what the focus actually reaches. Angular order follows the
 * mean angle of already-placed neighbours, with the id as a stable tie-break.
 *
 * @param {Array<object>} nodes
 * @param {Array<Array<string>>} linkPairs
 * @param {string} focusId
 * @returns {{positions: Map<string, {x: number, y: number}>, hop: Map<string, number>}}
 */
function computeRadialPositions(nodes, linkPairs, focusId) {
  const adj = new Map()
  for (const nd of nodes) adj.set(nd.id, new Set())
  for (const [a, b] of linkPairs) {
    if (adj.has(a)) adj.get(a).add(b)
    if (adj.has(b)) adj.get(b).add(a)
  }
  const hop = new Map([[focusId, 0]])
  // The neighbour that discovered each node: the parent it hangs off in the drawn tree.
  const parentOf = new Map()
  let frontier = [focusId]
  while (frontier.length) {
    const next = []
    for (const id of frontier) {
      for (const nb of adj.get(id) || []) {
        if (!hop.has(nb)) { hop.set(nb, hop.get(id) + 1); parentOf.set(nb, id); next.push(nb) }
      }
    }
    frontier = next
  }
  // Whatever the focus cannot reach still belongs on the picture. A canon can hold two
  // unrelated islands — 示例作品 has 沈砚's line and five factions tied to nothing he
  // touches, so half its 22 nodes are unreachable from him — and silently dropping
  // them loses cast the writer never deleted. Each island hangs off the focus as its
  // own angular wedge, one ring beyond everything the focus actually reaches, so
  // "what it reaches" stays legible as the inside of the disc.
  const reachedHop = Math.max(0, ...hop.values())
  let stranded = nodes.filter((nd) => !hop.has(nd.id)).map((nd) => nd.id)
  while (stranded.length) {
    const strandedSet = new Set(stranded)
    const hub = stranded.slice().sort((a, b) => {
      const da = (adj.get(a) || new Set()).size
      const db = (adj.get(b) || new Set()).size
      return (db - da) || a.localeCompare(b)
    })[0]
    const local = new Map([[hub, reachedHop + 1]])
    parentOf.set(hub, focusId)
    const queue = [hub]
    while (queue.length) {
      const id = queue.shift()
      for (const nb of adj.get(id) || []) {
        if (strandedSet.has(nb) && !local.has(nb)) {
          local.set(nb, local.get(id) + 1)
          parentOf.set(nb, id)
          queue.push(nb)
        }
      }
    }
    for (const [id, h] of local) hop.set(id, h)
    stranded = stranded.filter((id) => !local.has(id))
  }
  const childrenOf = new Map()
  for (const [id, parent] of parentOf) {
    if (!childrenOf.has(parent)) childrenOf.set(parent, [])
    childrenOf.get(parent).push(id)
  }
  const rings = new Map()
  for (const nd of nodes) {
    if (!hop.has(nd.id)) continue
    const h = hop.get(nd.id)
    if (!rings.has(h)) rings.set(h, [])
    rings.get(h).push(nd.id)
  }
  const angle = new Map([[focusId, 0]])
  const positions = new Map([[focusId, { x: 0, y: 0 }]])
  const radiusOf = new Map([[focusId, 0]])
  const footprint = new Map(nodes.map((nd) => [nd.id, estimateNodeFootprint(nd)]))
  const R0 = 150
  const STEP = 130
  const GAP = 40
  const hops = [...rings.keys()].sort((a, b) => a - b)
  // The radius answers to whichever constraint binds: one full step clear of the ring
  // inside it (so glyphs never land on glyphs), or wide enough that this ring's own arc
  // demand — every node's footprint plus a gap — fits around the circumference.
  const radiusOfHop = new Map([[0, 0]])
  let prevRadius = 0
  for (const h of hops) {
    if (h === 0) continue
    const demand = rings.get(h).reduce((sum, id) => {
      const fp = footprint.get(id)
      return sum + fp.right + fp.height / 2 + GAP
    }, 0)
    const radius = Math.max(R0 + (h - 1) * STEP, prevRadius + STEP, demand / (2 * Math.PI))
    radiusOfHop.set(h, radius)
    prevRadius = radius
  }
  // Angular sectors, handed down the tree: the focus owns the whole circle, and each
  // node splits its own sector among its children in proportion to the subtree each
  // child carries. A node sits at the centre of its own sector, so a chain of ties
  // points outward and a child stays beside the parent it hangs off. Dealing every ring
  // out uniformly around the circle instead left a node's angle answering to how many
  // siblings it happened to have: 示例科技总部 (two hops from 示例科技技术委员会) and 示例科技科技
  // (three) landed on opposite sides of the ring, 1382px apart, with the tie between
  // them crossing the whole picture.
  const subtreeArc = new Map()
  const arcOf = (id) => {
    if (subtreeArc.has(id)) return subtreeArc.get(id)
    const fp = footprint.get(id)
    let own = (fp.right + fp.height / 2 + GAP) / (radiusOfHop.get(hop.get(id)) || R0)
    for (const child of childrenOf.get(id) || []) own += arcOf(child)
    subtreeArc.set(id, own)
    return own
  }
  const sectorOf = new Map([[focusId, { start: 0, end: 2 * Math.PI }]])
  const seatSectors = (id) => {
    const kids = childrenOf.get(id) || []
    if (!kids.length) return
    const p = sectorOf.get(id)
    const total = kids.reduce((sum, c) => sum + arcOf(c), 0)
    let cursor = p.start
    for (const c of kids) {
      const share = total > 0 ? (arcOf(c) / total) * (p.end - p.start) : 0
      sectorOf.set(c, { start: cursor, end: cursor + share })
      cursor += share
    }
    for (const c of kids) seatSectors(c)
  }
  seatSectors(focusId)
  for (const h of hops) {
    if (h === 0) continue
    for (const id of rings.get(h)) {
      const p = sectorOf.get(id)
      angle.set(id, (p.start + p.end) / 2)
      radiusOf.set(id, radiusOfHop.get(h))
    }
  }

  // Seed: every node on its own ring, at the centre of its own sector.
  const ids = [...radiusOf.keys()]
  const index = new Map(ids.map((id, i) => [id, i]))
  const px = ids.map((id) => radiusOf.get(id) * Math.cos(angle.get(id)))
  const py = ids.map((id) => radiusOf.get(id) * Math.sin(angle.get(id)))
  // Then relax it. The rings answer only to hop count and sibling count: 示例科技总部 and
  // 示例科技科技 are tied to each other directly, yet ring placement put them 1382px apart
  // with that tie crossing the whole picture. A spring on every tie pulls related nodes
  // back together, repulsion keeps them from collapsing, and the radial term holds each
  // node on its own ring. The springs win locally, so related things stay adjacent,
  // while the rings still decide the overall shape.
  const links = []
  for (const [a, b] of linkPairs) {
    const i = index.get(a)
    const j = index.get(b)
    if (i !== undefined && j !== undefined && i !== j) links.push([i, j])
  }
  const k = STEP
  const cutoff = k * 3
  const target = ids.map((id) => radiusOf.get(id) || 0)
  const hub = index.get(focusId)
  const dx = new Array(ids.length)
  const dy = new Array(ids.length)
  let temp = k * 0.9
  for (let step = 0; step < 400; step += 1) {
    dx.fill(0)
    dy.fill(0)
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const vx = px[i] - px[j]
        const vy = py[i] - py[j]
        const d = Math.sqrt(vx * vx + vy * vy) || 0.01
        if (d > cutoff) continue
        const f = (k * k) / d
        dx[i] += (vx / d) * f
        dy[i] += (vy / d) * f
        dx[j] -= (vx / d) * f
        dy[j] -= (vy / d) * f
      }
    }
    for (const [i, j] of links) {
      const vx = px[i] - px[j]
      const vy = py[i] - py[j]
      const d = Math.sqrt(vx * vx + vy * vy) || 0.01
      const f = (d * d) / k
      dx[i] -= (vx / d) * f
      dy[i] -= (vy / d) * f
      dx[j] += (vx / d) * f
      dy[j] += (vy / d) * f
    }
    for (let i = 0; i < ids.length; i += 1) {
      if (i === hub) continue
      const rx = px[i] - px[hub]
      const ry = py[i] - py[hub]
      const r = Math.sqrt(rx * rx + ry * ry) || 0.01
      const f = (r - target[i]) * 1.1
      dx[i] -= (rx / r) * f
      dy[i] -= (ry / r) * f
    }
    for (let i = 0; i < ids.length; i += 1) {
      if (i === hub) { px[i] = 0; py[i] = 0; continue }
      const d = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 0.01
      const lim = Math.min(d, temp)
      px[i] += (dx[i] / d) * lim
      py[i] += (dy[i] / d) * lim
    }
    temp *= 0.99
  }
  // Clearance: the relaxation leaves one node's label free to reach into its neighbour.
  // A fixed number of deterministic pushes ends with every pair of drawn labels clear.
  const reach = ids.map((id) => Math.max(footprint.get(id).right, NODE_GLYPH / 2) + 10)
  for (let pass = 0; pass < 60; pass += 1) {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const minGap = reach[i] + reach[j]
        const vx = px[i] - px[j]
        const vy = py[i] - py[j]
        const d = Math.sqrt(vx * vx + vy * vy)
        if (d >= minGap) continue
        const safe = d || 0.01
        const push = (minGap - d) / 2
        const ux = vx / safe
        const uy = vy / safe
        px[i] += ux * push
        py[i] += uy * push
        px[j] -= ux * push
        py[j] -= uy * push
      }
    }
  }
  for (const id of ids) positions.set(id, { x: px[index.get(id)], y: py[index.get(id)] })
  return { positions, hop }
}

/**
 * One relation identity for containment bookkeeping. Registered relations may carry
 * no id, and two of them can share a from/to pair, so the triple is the key.
 *
 * @param {object} rel - a relation record.
 * @returns {string} stable key.
 */
function relKey(rel) {
  return rel.from + '\\u0000' + rel.to + '\\u0000' + rel.type
}

/**
 * Faction containment: which characters each faction encloses, and which factions
 * nest inside which others.
 *
 * A faction stops being a node and becomes a box drawn around the characters it
 * holds. That needs a partition — one character lives in exactly one box — while
 * the data is a DAG: 示例主角 is written as both leads 示例作品 and member_of 示例势力,
 * and 示例作品 is itself member_of 示例势力. Nesting resolves it: the character goes in
 * the innermost faction that claims her, and every other claim is satisfied by
 * that box lying inside the claimant's box. A claim nesting does NOT satisfy —
 * two disjoint factions naming the same character — stays an ordinary edge rather
 * than being silently dropped.
 *
 * @param {Array<object>} relations - merged registered + fixed relations.
 * @param {Array<object>} entities - catalogue entities.
 * @param {Map<string, object>} nodeMap - id to node, for the kind of each endpoint.
 * @returns {{boxes: Array<object>, homeOf: Map<string, string>, absorbedKeys: Set<string>}}
 */
function computeFactionBoxes(relations, entities, nodeMap) {
  const factionIds = new Set()
  for (const ent of entities) {
    if (ent && ent.type === 'faction' && typeof ent.id === 'string' && nodeMap.has(ent.id)) {
      factionIds.add(ent.id)
    }
  }
  if (!factionIds.size) return { boxes: [], homeOf: new Map(), absorbedKeys: new Set() }

  // Only leads and member_of state membership, and only when a faction is one end:
  // parent_location_id also derives member_of, but between two locations.
  const claims = []
  const parentOf = new Map()
  const nestedPairs = []
  for (const rel of relations) {
    if (!rel || !MEMBERSHIP_RELATION_TYPES.has(rel.type)) continue
    const fromFaction = factionIds.has(rel.from)
    const toFaction = factionIds.has(rel.to)
    if (!fromFaction && !toFaction) continue
    if (fromFaction && toFaction) {
      // The from faction sits inside the to faction.
      parentOf.set(rel.from, rel.to)
      nestedPairs.push(rel)
      continue
    }
    claims.push({
      member: fromFaction ? rel.to : rel.from,
      faction: fromFaction ? rel.from : rel.to,
      rel,
    })
  }

  // Depth with a cycle guard: a malformed file could write A member_of B member_of A,
  // and an unguarded walk would not return.
  const depthOf = new Map()
  const walk = (id, seen) => {
    if (depthOf.has(id)) return depthOf.get(id)
    if (seen.has(id)) return 0
    seen.add(id)
    const parent = parentOf.get(id)
    const d = parent ? walk(parent, seen) + 1 : 0
    depthOf.set(id, d)
    return d
  }
  for (const id of factionIds) walk(id, new Set())

  const ancestorsOf = (id) => {
    const out = new Set()
    let cur = parentOf.get(id)
    while (cur && !out.has(cur)) { out.add(cur); cur = parentOf.get(cur) }
    return out
  }

  // Innermost claim wins; the id breaks ties so two runs agree exactly.
  const homeOf = new Map()
  for (const { member, faction } of claims) {
    const prev = homeOf.get(member)
    if (prev === undefined) { homeOf.set(member, faction); continue }
    const prevDepth = depthOf.get(prev) || 0
    const nextDepth = depthOf.get(faction) || 0
    if (nextDepth > prevDepth || (nextDepth === prevDepth && faction < prev)) {
      homeOf.set(member, faction)
    }
  }
  // A claim is absorbed when nesting already says it — the box replaces its edge, so
  // drawing the wire too would state the same fact twice. A claim nesting does NOT say
  // (two disjoint factions naming one character) is left out, so it keeps being drawn
  // as an ordinary edge rather than disappearing.
  const absorbedKeys = new Set()
  for (const { member, faction, rel } of claims) {
    const home = homeOf.get(member)
    if (faction === home || ancestorsOf(home).has(faction)) absorbedKeys.add(relKey(rel))
  }
  for (const rel of nestedPairs) absorbedKeys.add(relKey(rel))

  const membersByFaction = new Map()
  for (const [member, faction] of homeOf) {
    if (!membersByFaction.has(faction)) membersByFaction.set(faction, [])
    membersByFaction.get(faction).push(member)
  }
  const childrenByFaction = new Map()
  for (const [child, parent] of parentOf) {
    if (!childrenByFaction.has(parent)) childrenByFaction.set(parent, [])
    childrenByFaction.get(parent).push(child)
  }

  // Innermost first, so a parent box can union the rects its children already occupy.
  const ordered = [...factionIds].sort((a, b) => {
    const d = (depthOf.get(b) || 0) - (depthOf.get(a) || 0)
    return d || a.localeCompare(b)
  })
  const boxes = ordered.map((id) => ({
    id,
    name: (nodeMap.get(id) || {}).name || id,
    memberIds: (membersByFaction.get(id) || []).slice().sort((a, b) => a.localeCompare(b)),
    childIds: (childrenByFaction.get(id) || []).slice().sort((a, b) => a.localeCompare(b)),
    depth: depthOf.get(id) || 0,
  }))
  return { boxes, homeOf, absorbedKeys }
}

function computeRelationsGraphLayout(relations = [], entities = [], options = {}) {
  const relList = Array.isArray(relations) ? relations : []
  const entList = Array.isArray(entities) ? entities : []
  const focusId = typeof options.focusId === 'string' && options.focusId ? options.focusId : null

  // 1. Filter relations to closed vocabulary
  const validRelations = relList.filter((r) => r && CLOSED_RELATION_TYPES.includes(r.type) && typeof r.from === 'string' && typeof r.to === 'string')

  // 2. Collect all node IDs from valid relations and catalogue entities
  const nameMap = new Map()
  for (const ent of entList) {
    if (ent && typeof ent.id === 'string') {
      nameMap.set(ent.id, ent.name || ent.title || ent.id)
    }
  }

  const allNodeIds = new Set()
  for (const ent of entList) {
    if (ent && typeof ent.id === 'string' && getNodeKind(ent.id) !== 'other') {
      allNodeIds.add(ent.id)
    }
  }
  for (const rel of validRelations) {
    allNodeIds.add(rel.from)
    allNodeIds.add(rel.to)
  }

  // 3. Node records, in kind order then by id: the box measurement and the radial
  // relaxation both read this array, so its order is part of the layout.
  const nodes = []
  const nodeMap = new Map()
  const nodeWidth = 140
  const nodeHeight = 36
  let totalWidth = 780
  let totalHeight = 400
  for (const kind of ['character', 'faction', 'location', 'item', 'technique']) {
    const ids = [...allNodeIds].filter((id) => getNodeKind(id) === kind).sort((a, b) => a.localeCompare(b))
    for (const id of ids) {
      const node = {
        id,
        name: nameMap.get(id) || id,
        kind,
        // Distinguish kinds by SHAPE.
        shape: NODE_SHAPES[kind] || 'square',
        x: 0,
        y: 0,
        width: nodeWidth,
        height: nodeHeight,
      }
      nodes.push(node)
      nodeMap.set(id, node)
    }
  }

  // 4. Two-account merging: registered relations plus the fixed entity-field ties.
  // The fixed ties are deduped first — a faction stores headquarters_id and the
  // location stores the mirror controlling_faction_id, so the same tie arrived twice.
  //
  // They are then deduped against the REGISTERED relations. A faction's own
  // `leader_id` derives a generic 统领 for the pair the writer already wrote as
  // 掌舵领航, and its `headquarters_id` derives 据点所在 for the pair written as
  // 总部驻地; the same fact was drawn as two wires. The registered tie is the one
  // kept, because it carries the writer's own word rather than a field's default
  // label. Only fixed ties are dropped: two registered relations on one pair are two
  // statements the writer made, and collapsing those is a data question, not a
  // rendering one.
  const registeredPairs = new Set(validRelations.map((r) => [r.from, r.to].sort().join('\u0000')))
  const fixedRelations = dedupeFixedRelations(extractFixedRelations(entList))
    .filter((r) => !registeredPairs.has([r.from, r.to].sort().join('\u0000')))
  const combinedRelations = [...validRelations, ...fixedRelations]

  // A faction is drawn as a box around the members it holds, not as a node. Its
  // membership ties stay in linkPairs: the spring is what pulls a faction members
  // together, and the box replaces the drawn edge, not the attraction.
  const { boxes, absorbedKeys } = computeFactionBoxes(combinedRelations, entList, nodeMap)

  // Every member a box wraps, its nested boxes included: a tie to a boxed faction is
  // rewritten as a tie to these members.
  const boxByIdForAnchor = new Map(boxes.map((b) => [b.id, b]))
  const boxAnchors = new Map()
  for (const box of boxes) {
    if (!box.memberIds.length && !box.childIds.length) continue
    const memberIds = new Set()
    const collect = (node, seen) => {
      if (seen.has(node.id)) return
      seen.add(node.id)
      for (const id of node.memberIds) memberIds.add(id)
      for (const childId of node.childIds) {
        const child = boxByIdForAnchor.get(childId)
        if (child) collect(child, seen)
      }
    }
    collect(box, new Set())
    boxAnchors.set(box.id, [...memberIds])
  }

  // A boxed faction is not drawn, so a tie to it is really a tie to the members it wraps.
  // Keeping the tie on the faction alone left a controlled location hanging off a point
  // the box is not at: 维安实业园区 sat 452px from its own faction's box, which is the long
  // diagonal that reads as a stray wire. A tie between the faction and one of its own
  // members is left alone — that spring is what gathers the members the box wraps.
  const linkPairs = []
  for (const rel of combinedRelations) {
    if (!nodeMap.has(rel.from) || !nodeMap.has(rel.to)) continue
    const fromMembers = boxAnchors.get(rel.from)
    const toMembers = boxAnchors.get(rel.to)
    if (fromMembers && !fromMembers.includes(rel.to)) {
      for (const memberId of fromMembers) if (nodeMap.has(memberId)) linkPairs.push([memberId, rel.to])
      continue
    }
    if (toMembers && !toMembers.includes(rel.from)) {
      for (const memberId of toMembers) if (nodeMap.has(memberId)) linkPairs.push([rel.from, memberId])
      continue
    }
    linkPairs.push([rel.from, rel.to])
  }

  // 5. Position the nodes. The disc always centres on one entity: the selected one, or
  // the best-connected one when nothing is selected, so the picture keeps the same
  // shape whether or not something is focused. Islands the centre cannot reach are hung
  // off it as their own wedges rather than dropped.
  const degreeOf = new Map()
  for (const [a, b] of linkPairs) {
    degreeOf.set(a, (degreeOf.get(a) || 0) + 1)
    degreeOf.set(b, (degreeOf.get(b) || 0) + 1)
  }
  let rootId = focusId && nodeMap.has(focusId) ? focusId : null
  if (!rootId) {
    for (const nd of nodes) {
      const d = degreeOf.get(nd.id) || 0
      if (!rootId || d > (degreeOf.get(rootId) || 0) || (d === (degreeOf.get(rootId) || 0) && nd.id < rootId)) rootId = nd.id
    }
  }
  let hopByNodeId = null
  if (rootId && nodeMap.has(rootId)) {
    const radial = computeRadialPositions(nodes, linkPairs, rootId)
    hopByNodeId = radial.hop
    // A node with no position would leave nodeMap with it: the edge loop resolves
    // endpoints through nodeMap, so a node still there without a position would draw
    // its ties to a stale coordinate.
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      if (!radial.positions.has(nodes[i].id)) {
        nodeMap.delete(nodes[i].id)
        nodes.splice(i, 1)
      }
    }
    // The ring point is the GLYPH centre, not the centre of the 140px box: the glyph
    // sits at the box's left edge and the labels run off to the right, so centring
    // the box pushed every drawn node 52px inward of its own ring.
    for (const nd of nodes) {
      const p = radial.positions.get(nd.id)
      nd.x = p.x - NODE_GLYPH / 2
      nd.y = p.y - NODE_GLYPH / 2
    }
  }

  // A faction that holds members or child factions is drawn as a box, so it stops being a
  // node. One that holds neither — a faction named only by a stray claim — has no box to
  // draw and would otherwise vanish from the picture, so it stays a node.
  const boxedIds = new Set(
    boxes.filter((b) => b.memberIds.length || b.childIds.length).map((b) => b.id),
  )
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    if (boxedIds.has(nodes[i].id)) nodes.splice(i, 1)
  }

  // A faction that controls exactly ONE place says that place's name and nothing else, so
  // the name rides the faction's own line instead of taking a node of its own. The test is
  // the faction's, not the location's: a place the story also uses elsewhere is still the
  // only place this faction holds, and a faction holding two places names neither — two
  // words on the line would be a list, which is what the nodes are for.
  const entityById = new Map()
  for (const ent of entList) {
    if (ent && typeof ent.id === 'string') entityById.set(ent.id, ent)
  }
  for (const box of boxes) {
    const candidates = []
    if (boxedIds.has(box.id)) {
      const faction = entityById.get(box.id)
      for (const ent of entList) {
        if (!ent || ent.type !== 'location' || typeof ent.id !== 'string') continue
        if (ent.controlling_faction_id !== box.id && faction.headquarters_id !== ent.id) continue
        candidates.push({ id: ent.id, name: ent.name || ent.id })
      }
      candidates.sort((a, b) => a.id.localeCompare(b.id))
    }
    box.places = candidates.length === 1 ? candidates : []
  }
  // The nodes stay in the layout and are hidden at render time instead. Marking them here
  // is what lets the view tell a folded location from an ordinary one.
  const foldedIds = new Set(boxes.flatMap((b) => b.places.map((p) => p.id)))
  for (const nd of nodes) {
    if (foldedIds.has(nd.id)) nd.isBoxPlace = true
  }

  // The layout lands wherever the relaxation puts it, so the box is measured from
  // the result and the whole picture is shifted to start at the padding edge.
  if (nodes.length) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const nd of nodes) {
      // Measured against the DRAWN footprint, not the box: a long id reaches past
      // `nd.width`, and bounding on the box alone clipped those labels off the edge.
      const fp = estimateNodeFootprint(nd)
      // Both sides: a node in the left half prints its name to its left, so the
      // extent that must stay inside the viewBox is not only the right one.
      minX = Math.min(minX, nd.x + NODE_GLYPH / 2 - fp.left)
      minY = Math.min(minY, nd.y)
      maxX = Math.max(maxX, nd.x + NODE_GLYPH / 2 + fp.right)
      maxY = Math.max(maxY, nd.y + NODE_GLYPH)
    }
    const shiftX = 60 - minX
    const shiftY = 50 - minY
    for (const nd of nodes) { nd.x += shiftX; nd.y += shiftY }
    totalWidth = Math.max(780, maxX - minX + 120)
    totalHeight = Math.max(400, maxY - minY + 100)
  }

  // The boxes are measured from where the layout actually put the members, innermost
  // first so a parent can union the rects its children already occupy. A faction's own
  // coordinate becomes its box centre, which is where an edge to that faction now lands.
  const boxRects = new Map()
  for (const box of boxes) {
    if (!boxedIds.has(box.id)) continue
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const memberId of box.memberIds) {
      const nd = nodeMap.get(memberId)
      if (!nd || typeof nd.x !== 'number') continue
      // Same footprint the free-layout bounds use: a long name reaches past `nd.width`.
      const fp = estimateNodeFootprint(nd)
      minX = Math.min(minX, nd.x + NODE_GLYPH / 2 - fp.left)
      minY = Math.min(minY, nd.y)
      maxX = Math.max(maxX, nd.x + NODE_GLYPH / 2 + fp.right)
      maxY = Math.max(maxY, nd.y + NODE_GLYPH)
    }
    for (const childId of box.childIds) {
      const cr = boxRects.get(childId)
      if (!cr) continue
      minX = Math.min(minX, cr.x)
      minY = Math.min(minY, cr.y)
      maxX = Math.max(maxX, cr.x + cr.width)
      maxY = Math.max(maxY, cr.y + cr.height)
    }
    if (!Number.isFinite(minX)) continue
    // The top strip carries the faction name.
    const topStrip = FACTION_BOX_PAD + FACTION_BOX_LABEL_HEIGHT
    const rect = {
      x: minX - FACTION_BOX_PAD,
      y: minY - topStrip,
      width: (maxX - minX) + FACTION_BOX_PAD * 2,
      height: (maxY - minY) + topStrip + FACTION_BOX_PAD,
    }
    boxRects.set(box.id, rect)
    totalWidth = Math.max(totalWidth, rect.x + rect.width + 60)
    totalHeight = Math.max(totalHeight, rect.y + rect.height + 60)
  }

  // A box reaches further left than the glyphs it holds, so the whole picture shifts
  // to keep every box inside the viewBox. Done before the edges are built, so the
  // wires follow.
  let boxShiftX = 0
  let boxShiftY = 0
  for (const rect of boxRects.values()) {
    boxShiftX = Math.max(boxShiftX, -rect.x)
    boxShiftY = Math.max(boxShiftY, -rect.y)
  }
  if (boxShiftX || boxShiftY) {
    for (const nd of nodes) { nd.x += boxShiftX; nd.y += boxShiftY }
    for (const rect of boxRects.values()) { rect.x += boxShiftX; rect.y += boxShiftY }
    totalWidth += boxShiftX
    totalHeight += boxShiftY
  }

  // A faction's own coordinate is its box centre, which is where an edge to that
  // faction now lands.
  const drawnBoxes = []
  for (const box of boxes) {
    const rect = boxRects.get(box.id)
    if (!rect) continue
    const boxNode = nodeMap.get(box.id)
    if (boxNode) {
      boxNode.x = rect.x + rect.width / 2
      boxNode.y = rect.y + rect.height / 2
    }
    drawnBoxes.push({ ...box, ...rect })
  }

  // A box is a rectangle around its members, and the layout can leave an unrelated node
  // sitting inside that rectangle — it can land in another entity's box although it only
  // relates to that entity's tower. A bystander inside a box reads as a member, which states something
  // false about the data, so each box pushes out whatever it does not hold.
  //
  // Two constraints make the move a search rather than a shove: the node has to leave
  // THIS box, and it has to stay inside every other box that does hold it — a member of
  // an outer faction who is a bystander of the inner one must step around the inner box,
  // not out of its own. Of the four ways out, the cheapest that satisfies both and does
  // not land on another node wins; if none does, the cheapest way out is still better
  // than leaving a false membership on screen.
  // Everything a box holds, its child boxes included: a nested box states membership
  // on its own, and the parent must not treat those members as bystanders.
  const boxById = new Map(drawnBoxes.map((b) => [b.id, b]))
  // The walk carries a cycle guard for the same reason the depth walk above does: a
  // malformed canon may write A member_of B member_of A, and an unguarded descent would
  // not return. A box already on the path contributes nothing further — its own members
  // were added by the frame that reached it.
  const holdsOf = (box, seen = new Set()) => {
    if (seen.has(box.id)) return new Set()
    seen.add(box.id)
    const held = new Set(box.memberIds)
    for (const childId of box.childIds) {
      const child = boxById.get(childId)
      if (!child) continue
      held.add(childId)
      for (const id of holdsOf(child, seen)) held.add(id)
    }
    return held
  }
  const heldSets = new Map(drawnBoxes.map((b) => [b.id, holdsOf(b)]))
  const insideBox = (nd, box) => {
    const fp = estimateNodeFootprint(nd)
    return nd.x + NODE_GLYPH / 2 + fp.right > box.x
      && nd.x + NODE_GLYPH / 2 - fp.left < box.x + box.width
      && nd.y + NODE_GLYPH > box.y
      && nd.y < box.y + box.height
  }
  for (const box of drawnBoxes) {
    const held = heldSets.get(box.id)
    for (const nd of nodes) {
      if (held.has(nd.id) || !insideBox(nd, box)) continue
      const fp = estimateNodeFootprint(nd)
      const left = nd.x + NODE_GLYPH / 2 - fp.left
      const right = nd.x + NODE_GLYPH / 2 + fp.right
      const top = nd.y
      const bottom = nd.y + NODE_GLYPH
      // Each distance clears the WHOLE footprint, not just the near edge: a node is glyph
      // plus label, and moving only the near edge out leaves the label reaching back in.
      const moves = [
        { dx: -(right - (box.x - FACTION_BOX_PAD)), dy: 0 },
        { dx: (box.x + box.width + FACTION_BOX_PAD) - left, dy: 0 },
        { dx: 0, dy: -(bottom - (box.y - FACTION_BOX_PAD)) },
        { dx: 0, dy: (box.y + box.height + FACTION_BOX_PAD) - top },
      ]
        .map((m) => ({ ...m, cost: Math.abs(m.dx) + Math.abs(m.dy) }))
        .sort((a, b) => a.cost - b.cost)
      const keepers = drawnBoxes.filter((b) => b.id !== box.id && heldSets.get(b.id).has(nd.id))
      const fits = (m) => {
        const probe = { ...nd, x: nd.x + m.dx, y: nd.y + m.dy }
        if (!keepers.every((k) => insideBox(probe, k))) return false
        return !nodes.some((other) => other !== nd
          && probe.x < other.x + other.width && other.x < probe.x + probe.width
          && probe.y < other.y + other.height && other.y < probe.y + probe.height)
      }
      const pick = moves.find(fits) || moves[0]
      nd.x += pick.dx
      nd.y += pick.dy
    }
  }
  // A pushed node can reach past the bounds measured before the push.
  for (const nd of nodes) {
    const fp = estimateNodeFootprint(nd)
    totalWidth = Math.max(totalWidth, nd.x + NODE_GLYPH / 2 + fp.right + 60)
    totalHeight = Math.max(totalHeight, nd.y + NODE_GLYPH + 60)
  }

  // 4. Edges with cubic bezier curves (registered relations + fixed entity relations)
  const edges = []
  const neighboursByNodeId = new Map()
  for (const n of nodes) neighboursByNodeId.set(n.id, new Set([n.id]))

  for (const rel of combinedRelations) {
    // A membership the box already states is not drawn as a wire as well.
    if (absorbedKeys.has(relKey(rel))) continue
    const src = nodeMap.get(rel.from)
    const tgt = nodeMap.get(rel.to)
    if (!src || !tgt) continue

    neighboursByNodeId.get(src.id)?.add(tgt.id)
    neighboursByNodeId.get(tgt.id)?.add(src.id)

    // Connection points. There is no fixed axis, so the anchor follows the vector
    // between the two node centres.
    // The anchor rides the GLYPH, not the node box. The box is glyph + label, and
    // its centre therefore sits inside the label text, so pushing out by half the
    // box width put both ends of a short tie past each other and drew a stub:
    // 韩越 → 沈砚 came out 48px long, which read as a broken arrow. The glyph is
    // a circle of radius NODE_GLYPH/2 centred at (x + NODE_GLYPH/2, y + NODE_GLYPH/2), and the
    // curve now spans the real glyph-to-glyph distance.
    const sr = NODE_GLYPH / 2
    const tr = NODE_GLYPH / 2
    const scx = src.x + sr
    const scy = src.y + sr
    const tcx = tgt.x + tr
    const tcy = tgt.y + tr
    const vx = tcx - scx
    const vy = tcy - scy
    const len = Math.sqrt(vx * vx + vy * vy) || 1
    const ux = vx / len
    const uy = vy / len
    const p1 = { x: scx + ux * sr, y: scy + uy * sr }
    const p2 = { x: tcx - ux * tr, y: tcy - uy * tr }

    // Resolved before the curve is built: the direction decides which end the
    // arrowhead points at, so the path itself depends on it.
    const direction = RELATION_DIRECTION_LABELS[rel.direction] ? rel.direction : 'source_to_target'

    let path = ''
    // Hoisted so the view can place the midpoint label on the curve itself.
    const cvx = p2.x - p1.x
    const cvy = p2.y - p1.y
    const clen = Math.sqrt(cvx * cvx + cvy * cvy) || 1
    // A perpendicular bow of the same sign for every tie, so a pair of ties does
    // not collapse onto one line.
    const bow = Math.min(70, clen * 0.22)
    const nx = -cvy / clen
    const ny = cvx / clen
    const cp1 = { x: p1.x + cvx * 0.3 + nx * bow, y: p1.y + cvy * 0.3 + ny * bow }
    const cp2 = { x: p1.x + cvx * 0.7 + nx * bow, y: p1.y + cvy * 0.7 + ny * bow }
    // The arrowhead rides `markerEnd`, so the path must END at the end the relation
    // actually points at. `target_to_source` points at `from`, so the curve is drawn
    // from `to` to `from`; drawing it from `from` to `to` and labelling it with a
    // `←` printed an arrowhead that contradicted its own label.
    const pointsAtTarget = direction === 'target_to_source'
    const [a1, a2] = pointsAtTarget ? [p2, p1] : [p1, p2]
    const [c1, c2] = pointsAtTarget ? [cp2, cp1] : [cp1, cp2]
    path = `M ${a1.x} ${a1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${a2.x} ${a2.y}`

    const rawStrength = Number(rel.strength) || 3
    const strength = Math.min(Math.max(Math.round(rawStrength), 1), 5)
    // Distinguishable stroke widths, one per strength tier: 1.5, 2.625, 3.75, 4.875, 6.
    const strokeWidth = relationStrokeWidth(strength)

    const sentiment = rel.sentiment && SENTIMENT_COLORS[rel.sentiment] ? rel.sentiment : 'neutral'
    // The edge's colour IS the sentiment tone: one property, read straight off the
    // map the legend and the arrowheads use, so no second copy can disagree with it.
    const color = SENTIMENT_COLORS[sentiment]
    const family = RELATION_TYPE_FAMILIES[rel.type] || 'social'
    const isFixed = Boolean(rel.isFixed)
    const dash = isFixed || family === 'spatiotemporal'

    // Midpoint label: relation word plus qualifiers.
    const midLabel = [
      rel.label || RELATION_TYPE_LABELS[rel.type] || rel.type,
      RELATION_SENTIMENT_LABELS[sentiment] || sentiment,
      RELATION_DIRECTION_LABELS[direction],
    ].join('·')

    edges.push({
      id: rel.id || `${rel.from}-${rel.to}-${rel.type}`,
      from: rel.from,
      to: rel.to,
      type: rel.type,
      family,
      strength,
      sentiment,
      direction,
      strokeWidth,
      stroke: color,
      dash,
      isFixed,
      path,
      midLabel,
      // The writer's own word when there is one; otherwise the shared Chinese label,
      // never the raw enum key — this value reaches the tooltip and the node modal,
      // and `rel.type` would print English in a Chinese surface.
      label: rel.label || RELATION_TYPE_LABELS[rel.type] || rel.type,
      rationale: rel.rationale || '',
      plot_function: rel.plot_function || '',
      sourceNode: src,
      targetNode: tgt,
      pathPoints: { p1, cp1, cp2, p2 },
    })
  }

  return {
    nodes,
    edges,
    // Drawn behind the wires: a box is a region of the picture, not an object in it.
    boxes: drawnBoxes,
    bounds: { width: totalWidth, height: totalHeight },
    neighboursByNodeId,
    // Null when no entity is reachable from the root. Only nodes the focus reaches
    // appear in it: the unreachable ones are dropped from `nodes` above, not merely faded.
    hopByNodeId,
  }
}


/**
 * RelationsGraphView — Interactive SVG graph for canon/relations.yaml.
 */
function RelationsGraphView({ relations = [], allEntities = [], onOpenForm, title = '人物关系网络', initialSelectedNodeId = null, onOpenNodeDetail, initialFitToBounds = false }) {
  const [selectedNodeId, setSelectedNodeId] = React.useState(initialSelectedNodeId)
  // What the context card describes, which is not always what the graph is focused on.
  // Clicking a faction's name reads that faction's ties without re-laying the graph out
  // around it — the box is already the shape the writer is looking at, and re-solving the
  // layout under the cursor to answer "who is 示例作品 的 leader" would move every node.
  const [cardNodeId, setCardNodeId] = React.useState(null)
  // The context card is dragged by its header. A fresh selection puts it back at the
  // top-right corner, so it never opens wherever the last card was left.
  const [contextDrag, setContextDrag] = React.useState({ x: 0, y: 0 })
  const [modalNode, setModalNode] = React.useState(null)
  const [fitToBounds, setFitToBounds] = React.useState(Boolean(initialFitToBounds))
  const [status, setStatus] = React.useState(null)
  // The graph is laid out in graph units and drawn through the SVG viewBox, so
  // zooming means shrinking that box; `pan` shifts it in the same units.
  const [zoom, setZoom] = React.useState(initialFitToBounds ? GRAPH_ZOOM_MIN : GRAPH_BASE_SCALE)
  const [pan, setPan] = React.useState({ x: 0, y: 0 })
  // Which edge the pointer is on. An edge is read by pointing at it, so this is what
  // decides whether its word is printed — see the label rule in the edges layer.
  const [hoveredEdgeId, setHoveredEdgeId] = React.useState(null)
  const [dragOrigin, setDragOrigin] = React.useState(null)
  // A drag ends with a `click` on whatever the pointer is over, so without this the pan
  // gesture reads as "clicked the background" and drops the focus. The press origin is
  // what separates the two; `dragOrigin` only anchors the incremental pan.
  const pressOriginRef = React.useRef(null)
  const dragMovedRef = React.useRef(false)
  const canvasRef = React.useRef(null)

  // Selecting a node re-lays the graph out around it, so the selection is an input to
  // the layout, not only a highlight applied afterwards.
  const layout = React.useMemo(() => {
    return computeRelationsGraphLayout(relations, allEntities, { focusId: selectedNodeId })
  }, [relations, allEntities, selectedNodeId])

  if ((!relations || relations.length === 0) && (!layout || !layout.edges || layout.edges.length === 0)) {
    return h('div', { style: { padding: '32px 16px', textAlign: 'center' } },
      h(Empty, {
        icon: 'info',
        title: '暂无关联关系 (canon/relations.yaml)',
        hint: '全书尚未登记实体间关系。可在下方切换到列表表单进行首次登记。',
        action: onOpenForm
          ? h('button', {
            type: 'button',
            className: 'dn-btn dn-btn-primary',
            style: { marginTop: '12px' },
            onClick: onOpenForm,
          }, '切换至列表表单')
          : null,
      })
    )
  }

  const { nodes, edges, boxes = [], bounds, neighboursByNodeId } = layout

  // A caller may hand the graph an entity to open on (the Canon drawer's 关系探针
  // sends one). It seeds the same local selection a click produces, so the node and
  // its neighbourhood light up identically; a later external change re-seeds it.
  React.useEffect(() => {
    if (initialSelectedNodeId) setSelectedNodeId(initialSelectedNodeId)
  }, [initialSelectedNodeId])

  const selectedNeighbours = selectedNodeId ? neighboursByNodeId.get(selectedNodeId) || new Set([selectedNodeId]) : null

  // Where every label goes, solved once per layout rather than per render: it is a pure
  // function of the geometry, and re-solving on a mere selection change would let the
  // labels move under the writer's cursor.
  const labelPositions = React.useMemo(() => resolveEdgeLabelPositions(edges, nodes), [edges, nodes])

  // Which node ids have a record behind them. The graph also draws endpoints that exist
  // only inside relations.yaml, and 打开详情页 on one of those would lead nowhere.
  const registeredIds = React.useMemo(
    () => new Set((allEntities || []).map((e) => e && e.id).filter(Boolean)),
    [allEntities]
  )

  // The un-zoomed viewport. 适应全图 tightens it onto the drawn nodes (plus a small
  // margin) so a sparse graph is not stranded in a mostly empty box; the default
  // keeps the full layout bounds.
  const baseView = () => {
    if (!fitToBounds || nodes.length === 0) return { x: 0, y: 0, width: bounds.width, height: bounds.height }
    const pad = 40
    const minX = Math.max(0, Math.min(...nodes.map((n) => n.x)) - pad)
    const minY = Math.max(0, Math.min(...nodes.map((n) => n.y)) - pad)
    const maxX = Math.max(...nodes.map((n) => n.x + n.width)) + pad
    const maxY = Math.max(...nodes.map((n) => n.y + n.height)) + pad
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }

  // Zoom is applied about the viewport centre and `pan` then shifts it, which keeps
  // the wheel and drag gestures below to plain arithmetic.
  const viewRect = () => {
    const base = baseView()
    const width = base.width / zoom
    const height = base.height / zoom
    return {
      x: base.x + pan.x + (base.width - width) / 2,
      y: base.y + pan.y + (base.height - height) / 2,
      width,
      height,
      base,
    }
  }

  // Focusing a node is a request to look at it, so the view moves to put that node at
  // the centre of the box. The zoom transform is applied about the viewport centre, so
  // centring does not depend on it — only `pan` moves, and this offset cancels the zoom
  // term exactly. Keyed on the selection alone: a later zoom or drag must not yank the
  // view back.
  React.useEffect(() => {
    if (!selectedNodeId) return
    const node = nodes.find((n) => n.id === selectedNodeId)
    if (!node) return
    const base = baseView()
    setPan({
      x: node.x + NODE_GLYPH / 2 - base.x - base.width / 2,
      y: node.y + NODE_GLYPH / 2 - base.y - base.height / 2,
    })
  }, [selectedNodeId])

  // `pan` centres the node inside the SVG, but the SVG is not what the reader sees: the
  // pane also holds the legend above the canvas and scrolls once the graph outgrows it,
  // so the node landed below the middle of the visible box. `pan` cannot fix that —
  // it moves the drawing inside the SVG, not the SVG inside the pane. This runs after
  // every render (no dependency list) so it measures the geometry the pan just
  // produced, and the ref makes it a one-shot per selection rather than a scroll that
  // fights the reader's own dragging.
  const centredForRef = React.useRef(null)
  React.useEffect(() => {
    if (!selectedNodeId) {
      centredForRef.current = null
      return
    }
    if (centredForRef.current === selectedNodeId) return
    const svg = canvasRef.current
    const pane = svg && svg.parentElement
    const marked = svg && svg.querySelector(`[data-dn-graph-node="${selectedNodeId}"]`)
    if (!pane || !marked) return
    centredForRef.current = selectedNodeId
    const nodeBox = marked.getBoundingClientRect()
    const paneBox = pane.getBoundingClientRect()
    const dy = nodeBox.y + nodeBox.height / 2 - (paneBox.y + paneBox.height / 2)
    if (Math.abs(dy) > 1) pane.scrollTop += dy
  })

  // React registers `onWheel` passively, so a preventDefault inside it is a no-op and
  // the browser answers Cmd/Ctrl+wheel by zooming the whole page instead of the graph.
  // Only a native non-passive listener can keep that gesture here. No dependency list:
  // the handler closes over the current zoom and pan, so it is rebuilt every render.
  React.useEffect(() => {
    const node = canvasRef.current
    if (!node) return undefined
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const next = e.deltaY < 0 ? zoom * GRAPH_ZOOM_STEP : zoom / GRAPH_ZOOM_STEP
      const clamped = Math.min(GRAPH_ZOOM_MAX, Math.max(GRAPH_ZOOM_MIN, next))
      if (clamped === zoom) return
      const rect = node.getBoundingClientRect()
      const view = viewRect()
      const fx = (e.clientX - rect.left) / rect.width
      const fy = (e.clientY - rect.top) / rect.height
      // The graph point under the cursor has to stay put across the zoom.
      const gx = view.x + fx * view.width
      const gy = view.y + fy * view.height
      const width = view.base.width / clamped
      const height = view.base.height / clamped
      setZoom(clamped)
      setPan({
        x: gx - fx * width - view.base.x - (view.base.width - width) / 2,
        y: gy - fy * height - view.base.y - (view.base.height - height) / 2,
      })
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  })

  // The shell, not the scroller, is the containing block for the floating context card
  // below. An absolutely positioned child of a scrolling box scrolls with the content:
  // selecting a node scrolls the pane to centre it, which carried the card off the top
  // of the pane and put its controls out of reach. Pinning it to the shell keeps the
  // card where the reader is looking.
  return h('div', {
    className: 'dn-relations-graph-shell',
    style: { position: 'relative', display: 'flex', flexDirection: 'column', width: '100%', height: '100%' },
  },
    h('div', {
      className: 'dn-relations-graph-container',
      style: { display: 'flex', flexDirection: 'column', width: '100%', flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '16px' },
    },
    // Frame 14's own header: the page title and the controls.
    h('div', {
      'data-dn-graph-head': 'true',
      style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' },
    },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
        // The drawer's own title, not a fixed one: this view also renders inside the
        // standalone 关系画布, which covers all five kinds rather than people only.
        h('div', { style: { fontSize: '15px', fontWeight: 600, color: 'var(--dn-ink)' } }, title),
      ),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' } },
        h('button', {
          type: 'button',
          className: 'dn-btn is-small',
          'data-dn-graph-control': 'zoom-out',
          disabled: zoom <= GRAPH_ZOOM_MIN,
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px' },
          onClick: (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
            setZoom((z) => Math.max(GRAPH_ZOOM_MIN, z / GRAPH_ZOOM_STEP))
          },
        }, '缩小'),
        h('span', {
          'data-dn-graph-zoom': 'true',
          className: 'dn-mono dn-meta',
          style: { fontSize: '11px', minWidth: '36px', textAlign: 'center' },
        }, `${Math.round((zoom / GRAPH_BASE_SCALE) * 100)}%`),
        h('button', {
          type: 'button',
          className: 'dn-btn is-small',
          'data-dn-graph-control': 'zoom-in',
          disabled: zoom >= GRAPH_ZOOM_MAX,
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px' },
          onClick: (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
            setZoom((z) => Math.min(GRAPH_ZOOM_MAX, z * GRAPH_ZOOM_STEP))
          },
        }, '放大'),
        h('button', {
          type: 'button',
          className: 'dn-btn is-small',
          'data-dn-graph-control': 'fit',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px' },
          onClick: (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
            // This is an action, not a toggle. The standalone canvas already opens
            // fitted, and clicking 适应全图 there must keep it fitted rather than
            // switch to the 150% crop the button's own words deny. Clicking it after
            // a zoom or pan also resets both, so every press lands on the same view.
            setFitToBounds(true)
            // Fitting means showing the whole picture. That is the scale at which the
            // layout bounds exactly fill the box — the zoom floor, half the standard
            // reading scale — so leaving the zoom at the base would crop the very graph
            // the button promises to fit.
            setZoom(GRAPH_ZOOM_MIN)
            setPan({ x: 0, y: 0 })
            setStatus({ label: '已适应全图', tone: 'ok' })
          },
        }, h(Icon, { name: 'fit', size: 12 }), '适应全图'),
        h('button', {
          type: 'button',
          className: 'dn-btn is-small',
          'data-dn-graph-control': 'export',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px' },
          onClick: (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
            // The picture draws both ledgers, so the export must too: exporting only
            // the registered half would omit exactly the dashed edges the reader sees.
            const text = relationsGraphExportText([...relations, ...extractFixedRelations(allEntities)], allEntities)
            // Same local Blob boundary the review export uses: the client never posts
            // the canon anywhere, it only hands the writer a file.
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = 'relations.txt'
            document.body.appendChild(anchor)
            anchor.click()
            document.body.removeChild(anchor)
            URL.revokeObjectURL(url)
            setStatus({ label: '已导出人物关系网络', tone: 'ok' })
          },
        }, h(Icon, { name: 'save', size: 12 }), '导出'),
      ),
    ),
    status ? h('div', { className: 'dn-meta', style: { fontSize: '11px', marginBottom: '8px' } }, status.label) : null,

    // Legend bar
    h('div', {
      style: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '12px',
        padding: '8px 12px',
        marginBottom: '12px',
        background: 'var(--dn-surface-1)',
        borderRadius: '6px',
        fontSize: '11px',
        color: 'var(--dn-ink-2)',
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' }, 'data-dn-shape-legend': 'true' },
        h('span', { style: { fontWeight: 600 } }, '节点形态：'),
        // The glyphs are drawn SOLID in the kind tokens, matching the node layer above:
        // a chip whose dot stays the neutral chip colour while the node is indigo is a
        // key that does not open its own lock. The words keep the shape in text so the
        // legend still reads where a colour does not.
        h('span', { className: 'dn-chip', style: { borderRadius: '12px', fontSize: '10px' } },
          h('span', { 'data-dn-shape-swatch': 'character', style: { color: 'var(--dn-kind-character)' } }, '●'), '角色'),
        h('span', { className: 'dn-chip', style: { fontSize: '10px' } },
          h('span', { 'data-dn-shape-swatch': 'faction', style: { color: 'var(--dn-node-volume)' } }, '⬢'), '势力'),
        h('span', { className: 'dn-chip', style: { borderRadius: '2px', fontSize: '10px' } },
          h('span', { 'data-dn-shape-swatch': 'location', style: { color: 'var(--dn-kind-location)' } }, '■'), '地点'),
        h('span', { className: 'dn-chip', style: { fontSize: '10px' } },
          h('span', { 'data-dn-shape-swatch': 'item', style: { color: 'var(--dn-node-shot)' } }, '◆'), '宝物'),
        h('span', { className: 'dn-chip', style: { fontSize: '10px' } },
          h('span', { 'data-dn-shape-swatch': 'technique', style: { color: 'var(--dn-node-canon)' } }, '▲'), '功法'),
      ),
      // Frame 14's 族系连线 group, now keying what it actually encodes: the dash
      // pattern. The two samples are drawn in neutral ink because no family owns a
      // colour any more — colour is the sentiment row below. One sample per family,
      // read from the shared split, so the group can neither invent a family nor
      // silently drop one the edges can be drawn in.
      h('div', {
        'data-dn-family-legend-group': 'true',
        style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
      },
        h('span', { style: { fontWeight: 600 } }, '族系连线：'),
        ...RELATION_FAMILY_ORDER.map((family) => h('span', {
          key: family,
          'data-dn-family-legend': family,
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
        },
          h('svg', {
            width: '18',
            height: '6',
            viewBox: '0 0 18 6',
            'aria-hidden': 'true',
            focusable: 'false',
          },
            h('line', {
              x1: '0',
              y1: '3',
              x2: '18',
              y2: '3',
              'data-dn-family-swatch': family,
              // Tertiary ink, the same neutral the 档案固有 samples use: this row
              // keys a dash, so its samples must not be mistakable for a tone swatch.
              stroke: 'var(--dn-ink-3)',
              strokeWidth: '2',
              strokeDasharray: family === 'spatiotemporal' ? GRAPH_DASH_PATTERN : undefined,
            })
          ),
          RELATION_FAMILY_LABELS[family] || family,
        )),
      ),
      // A dashed edge is not always a spatiotemporal relation: the seven fixed entity
      // ties are dashed too, and three of them share one relation type (controls),
      // so the family row above names neither them nor what they mean. Without this
      // row the reader sees a dashed edge whose mid-label is a word no key lists.
      // Drawn in neutral ink: the dash, not a colour, is what marks them as fixed.
      h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }, 'data-dn-fixed-legend': 'true' },
        h('span', { style: { fontWeight: 600 } }, '档案固有：'),
        Object.keys(FIXED_RELATION_LABELS).map((key) => h('span', {
          key: key,
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
        },
          h('svg', { width: '18', height: '6', viewBox: '0 0 18 6', 'aria-hidden': 'true', focusable: 'false' },
            h('line', {
              x1: '0', y1: '3', x2: '18', y2: '3',
              'data-dn-fixed-swatch': key,
              stroke: 'var(--dn-ink-3)',
              strokeWidth: '2',
              strokeDasharray: GRAPH_DASH_PATTERN,
            }),
          ),
          FIXED_RELATION_LABELS[key],
        )),
      ),
      // Frame 14 encodes three things on every edge, and a reader can only decode
      // the picture if all three are named: the colour is the sentiment tone (this
      // row), the dash is the relation family (the 族系连线 row above) and the width
      // is the strength (the row below). Every swatch is read from the same map the
      // edges read, so the legend cannot drift from what is drawn.
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' }, 'data-dn-sentiment-legend': 'true' },
        h('span', { style: { fontWeight: 600 } }, '边颜色 · 情感：'),
        SENTIMENT_LEGEND.map((entry) => h('span', {
          key: entry.value,
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
        },
          h('span', {
            'data-dn-sentiment-swatch': entry.value,
            style: { display: 'inline-block', width: '14px', height: '3px', background: SENTIMENT_COLORS[entry.value] },
          }),
          entry.label,
        )),
      ),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' }, 'data-dn-strength-legend': 'true' },
        h('span', { style: { fontWeight: 600 } }, '线宽 · 强度：'),
        [1, 3, 5].map((strength) => h('span', {
          key: strength,
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
        },
          h('span', {
            'data-dn-strength-swatch': String(strength),
            style: {
              display: 'inline-block',
              width: '16px',
              // The same mapping the edges use, so the swatch is a true sample.
              height: String(relationStrokeWidth(strength)) + 'px',
              background: 'var(--dn-ink-2)',
            },
          }),
          String(strength) + ' 级',
        )),
      ),
      selectedNodeId
        ? h('button', {
          type: 'button',
          className: 'dn-btn is-small',
          style: { marginLeft: 'auto', fontSize: '11px', padding: '1px 6px' },
          onClick: () => {
            setSelectedNodeId(null)
            setCardNodeId(null)
          },
        }, '清除选中高亮')
        : null
    ),

    // SVG canvas
    h('svg', {
      viewBox: (() => {
        const view = viewRect()
        return `${view.x} ${view.y} ${view.width} ${view.height}`
      })(),
      style: {
        width: '100%',
        // The SVG is the viewport, not the world: its viewBox already holds the
        // graph's full extent, and the container is what scrolls. Sizing the
        // element to `bounds.height` made the box 1700px tall inside a 730px
        // pane; preserveAspectRatio then letterboxed the fitted drawing into the
        // middle of that oversized box, below the visible bottom edge. A flex
        // child that fills the remaining pane keeps the drawing where the reader
        // is looking and removes the phantom scroll height.
        flex: '1 1 auto',
        minHeight: 0,
        background: 'var(--dn-surface)',
        borderRadius: '8px',
        border: '1px solid var(--dn-line-soft)',
        cursor: dragOrigin ? 'grabbing' : 'grab',
        // Dragging pans the view; without this the pointer drag also sweeps a
        // text selection across the node labels.
        userSelect: 'none',
      },
      ref: canvasRef,
      onClick: () => {
        // Consume the flag: the gesture is over, and a stale `true` would swallow the
        // next background click.
        const moved = dragMovedRef.current
        dragMovedRef.current = false
        if (moved) return
        setSelectedNodeId(null)
        // The card is the graph's focus display, so clearing the focus clears it too:
        // a card opened from a faction's name line would otherwise have no way to close.
        setCardNodeId(null)
      },
      onPointerDown: (e) => {
        if (e.button && e.button !== 0) return
        pressOriginRef.current = { x: e.clientX, y: e.clientY }
        dragMovedRef.current = false
        setDragOrigin({ x: e.clientX, y: e.clientY })
      },
      onPointerMove: (e) => {
        if (!dragOrigin) return
        const press = pressOriginRef.current
        if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) dragMovedRef.current = true
        const rect = e.currentTarget.getBoundingClientRect()
        const view = viewRect()
        setPan((p) => ({
          x: p.x - (e.clientX - dragOrigin.x) * (view.width / rect.width),
          y: p.y - (e.clientY - dragOrigin.y) * (view.height / rect.height),
        }))
        setDragOrigin({ x: e.clientX, y: e.clientY })
      },
      onPointerUp: () => setDragOrigin(null),
      onPointerLeave: () => setDragOrigin(null),
    },
      // Arrowhead definitions. One marker per sentiment tone, because an SVG marker
      // cannot inherit the referencing path's stroke colour: a single shared marker
      // would paint every arrowhead in one colour and silently drop the tone the
      // edge's own stroke carries.
      h('defs', null,
        Object.keys(SENTIMENT_COLORS).map((tone) => h('marker', {
          key: tone,
          id: SENTIMENT_ARROW_MARKER_ID[tone],
          viewBox: '0 0 10 10',
          refX: '9',
          refY: '5',
          markerWidth: '6',
          markerHeight: '6',
          orient: 'auto-start-reverse',
        },
          h('path', {
            d: 'M 0 0 L 10 5 L 0 10 z',
            fill: SENTIMENT_COLORS[tone],
          })
        ))
      ),

      // Faction boxes layer. A box is a region of the picture rather than an object in
      // it, so it is drawn under the wires and the nodes.
      boxes.length
        ? h('g', { className: 'dn-graph-boxes' },
          boxes.map((box) => {
            const holdsSelection = Boolean(selectedNodeId) && (
              box.id === selectedNodeId ||
              box.memberIds.includes(selectedNodeId) ||
              box.childIds.includes(selectedNodeId)
            )
            const isDimmed = Boolean(selectedNodeId) && !holdsSelection
            return h('g', {
              key: box.id,
              className: `dn-graph-box${isDimmed ? ' is-dimmed' : ''}`,
              'data-dn-faction-box': box.id,
            },
              // The rect states the region the box occupies, not a control. A parent is
              // painted after its children so it can union their rects, so a filled rect
              // would sit on top of a nested child's name and swallow the click meant for
              // it. Only the name line answers the pointer.
              h('rect', {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                rx: 16,
                ry: 16,
                pointerEvents: 'none',
                fill: 'var(--dn-node-volume)',
                fillOpacity: isDimmed ? 0.02 : 0.06,
                stroke: 'var(--dn-node-volume)',
                strokeOpacity: isDimmed ? 0.06 : 0.5,
                strokeWidth: 1.5,
              }),
              // One line, flowed by the browser: the faction's name, then the one place it
              // holds, 8px apart. They are tspans of the same text so the name's own advance
              // places them — measuring the name here would be a second copy of the font
              // metrics that the glyphs would then have to agree with.
              h('text', {
                x: box.x + 14,
                y: box.y + 14,
                fill: 'var(--dn-node-volume)',
                fillOpacity: isDimmed ? 0.12 : 0.9,
                fontSize: 12,
                fontWeight: 600,
              },
                h('tspan', {
                  'data-dn-box-name': box.id,
                  style: { cursor: 'pointer' },
                  onClick: (e) => {
                    e.stopPropagation()
                    setCardNodeId(box.id)
                  },
                }, box.name),
                box.places.map((place) => h('tspan', {
                  key: place.id,
                  dx: 8,
                  'data-dn-box-place': place.id,
                  fontSize: 11,
                  style: { cursor: 'pointer' },
                  onClick: (e) => {
                    e.stopPropagation()
                    setCardNodeId(place.id)
                  },
                }, place.name)),
              ),
            )
          })
        ) : null,

      // Edges layer
      h('g', { className: 'dn-graph-edges' },
        edges.map((edge) => {
          // A tie to a folded location is stated by the words on the faction's name line,
          // so it is not drawn as well: the wire would run to a point the picture no longer
          // marks. Selecting that location from outside — the Canon drawer's 关系探针 hands
          // one in — brings both the glyph and its tie back.
          const foldedEnd = (nd) => Boolean(nd && nd.isBoxPlace && nd.id !== selectedNodeId)
          if (foldedEnd(edge.sourceNode) || foldedEnd(edge.targetNode)) return null
          // "Nothing is selected" is not the same as "connected to the selection": with no
          // focus every edge is at rest, which is what let a derived tie keep its label.
          const isFocused = Boolean(selectedNodeId)
          const isConnected = isFocused && (edge.from === selectedNodeId || edge.to === selectedNodeId)
          // Derived entity-field ties are the background skeleton: 22 of the 25 edges are
          // generated, and drawn at the same weight as the three the writer registered
          // they buried them. Focused ties come back to full weight.
          const resting = edge.isFixed ? 0.35 : 1
          // Pointing at an edge is a request to read it, so it lights up exactly like a
          // tie of the current selection.
          const isHovered = hoveredEdgeId === edge.id
          const highlighted = isConnected || isHovered
          // At rest a derived tie sits in the background; focused, it is part of the
          // answer and comes back to full weight with the rest of the neighbourhood.
          const opacity = highlighted ? 1 : (isFocused ? 0.1 : resting)
          // No label is printed at rest any more. Naming every registered relation put
          // 29 words into 示例作品's 884x760 box, and the solver found no collision-free
          // slot for 9 of them, so a third of the words landed on a node's name or on
          // another word — that pile-up, not the curves, is what reads as a yarn ball.
          // A word now appears when its edge is read: its tie is selected, or the
          // pointer is on it. The hover tooltip below still carries the full statement.
          const showLabel = highlighted
          // The label sits ON its own curve, at the point resolveEdgeLabelPositions
          // found for it. That point is on the bezier by construction — the solver only
          // ever evaluates the curve — so the label still names the edge it belongs to
          // while no longer printing over a node's name or another edge's label.
          const labelPoint = labelPositions.get(edge.id)
          const mx = labelPoint ? labelPoint.x : (edge.pathPoints.p1.x + 3 * edge.pathPoints.cp1.x + 3 * edge.pathPoints.cp2.x + edge.pathPoints.p2.x) / 8
          const my = labelPoint ? labelPoint.y : (edge.pathPoints.p1.y + 3 * edge.pathPoints.cp1.y + 3 * edge.pathPoints.cp2.y + edge.pathPoints.p2.y) / 8 - 4

          return h('g', {
            key: edge.id,
            'data-dn-graph-edge': edge.id,
            opacity,
            style: { transition: 'opacity 0.2s' },
            // The word is printed on the pointer's edge, so entering and leaving are
            // what name it. The stroke is the hit area: an SVG path with no fill still
            // answers on its painted stroke.
            onMouseEnter: () => setHoveredEdgeId(edge.id),
            onMouseLeave: () => setHoveredEdgeId((current) => (current === edge.id ? null : current)),
          },
            h('path', {
              d: edge.path,
              'data-dn-edge-path': edge.id,
              fill: 'none',
              stroke: edge.stroke,
              strokeWidth: edge.strokeWidth,
              strokeDasharray: edge.dash ? GRAPH_DASH_PATTERN : undefined,
              markerEnd: `url(#${SENTIMENT_ARROW_MARKER_ID[edge.sentiment]})`,
            }),
            // The midpoint label: relation word · sentiment · direction. Printed only
            // while its edge is being read — see the label rule above.
            showLabel ? h('text', {
              x: mx,
              y: my,
              textAnchor: 'middle',
              fill: 'var(--dn-ink-2)',
              fontSize: '13px',
              stroke: 'var(--dn-surface)',
              strokeWidth: '4',
              paintOrder: 'stroke',
              style: { pointerEvents: 'none' },
            }, edge.midLabel) : null,
            // Both qualifiers read from the shared vocabulary: the raw `sentiment` key
            // is English and would print inside a Chinese tooltip.
            h('title', null, `${edge.sourceNode.name} → [${edge.label}] → ${edge.targetNode.name} (强度:${edge.strength}, 情感:${RELATION_SENTIMENT_LABELS[edge.sentiment] || edge.sentiment})`)
          )
        })
      ),

      // Nodes layer
      h('g', { className: 'dn-graph-nodes' },
        nodes.map((node) => {
          // A location folded into its faction's name line is not drawn as a node: the box
          // already stands for it. It keeps its layout position so a selection handed in
          // from outside still finds it.
          if (node.isBoxPlace && node.id !== selectedNodeId) return null
          const isSelected = selectedNodeId === node.id
          const isNeighbour = !selectedNodeId || selectedNeighbours?.has(node.id)
          const opacity = isNeighbour ? 1 : 0.1
          // The kind glyph owns a square slot at the LEFT edge of the row, the same
          // slot the label starts after. Centring on the whole box instead put every
          // circle and hexagon directly on top of the node's own name — invisible in
          // the DOM, obvious on screen.
          const cx = NODE_GLYPH / 2
          const cy = NODE_GLYPH / 2
          // Which half of the canvas the node sits in decides which side its label
          // goes. Layout coordinates start at 0, so the midline is half the layout
          // width — this follows the layout the writer is actually looking at.
          // (bounds carries width/height only; reading a bounds.x here silently made
          // every comparison NaN and put every label on the right.)
          const labelOnLeft = node.x + cx < bounds.width / 2

          // Frame 14's three shapes, each inscribed in that one slot so the name and
          // the id sit in the same place on every kind. The mockup fills every glyph
          // SOLID in its kind's colour (indigo circle, violet hexagon, emerald square)
          // and outlines none of them, so a surface fill with a line stroke drew the
          // one shape the frame does not: a hollow outlined box. The fills come from
          // the kind tokens styles.js already aliases for exactly this purpose, and
          // selection keeps its own ring below rather than being folded into the fill.
          let shapeElement
          if (node.shape === 'circle') {
            shapeElement = h('circle', {
              cx, cy, r: NODE_GLYPH / 2,
              fill: 'var(--dn-kind-character)',
              stroke: 'none',
            })
          } else if (node.shape === 'hexagon') {
            const r = NODE_GLYPH / 2
            const points = []
            for (let i = 0; i < 6; i += 1) {
              const angle = (Math.PI / 3) * i - Math.PI / 2
              points.push(`${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`)
            }
            shapeElement = h('polygon', {
              points: points.join(' '),
              fill: 'var(--dn-node-volume)',
              stroke: 'none',
            })
          } else if (node.shape === 'diamond') {
            const r = NODE_GLYPH / 2
            const points = [`${cx},${cy - r}`, `${cx + r},${cy}`, `${cx},${cy + r}`, `${cx - r},${cy}`]
            shapeElement = h('polygon', {
              points: points.join(' '),
              fill: 'var(--dn-node-shot)',
              stroke: 'none',
            })
          } else if (node.shape === 'triangle') {
            const r = NODE_GLYPH / 2
            const points = [`${cx},${cy - r}`, `${cx + r * 0.866},${cy + r * 0.5}`, `${cx - r * 0.866},${cy + r * 0.5}`]
            shapeElement = h('polygon', {
              points: points.join(' '),
              fill: 'var(--dn-node-canon)',
              stroke: 'none',
            })
          } else {
            shapeElement = h('rect', {
              x: 0, y: 0, width: NODE_GLYPH, height: NODE_GLYPH, rx: 2, ry: 2,
              fill: 'var(--dn-kind-location)',
              stroke: 'none',
            })
          }

          return h('g', {
            key: node.id,
            'data-dn-graph-node': node.id,
            className: `dn-graph-node ${isSelected ? 'is-selected' : ''} ${!isNeighbour ? 'is-dimmed' : ''}`,
            transform: `translate(${node.x}, ${node.y})`,
            opacity,
            style: { cursor: 'pointer', transition: 'opacity 0.2s' },
            onClick: (e) => {
              if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
              // A drag that happens to start on a node is a pan, not a focus request.
              const moved = dragMovedRef.current
              dragMovedRef.current = false
              if (moved) return
              setSelectedNodeId(isSelected ? null : node.id)
              // The card follows the node the writer just clicked; a card left pointing at
              // a faction would otherwise outlive the click that asked for it.
              setCardNodeId(null)
            },
            onDoubleClick: (e) => {
              if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
              setModalNode(node)
            },
          },
            shapeElement,
            // The selection ring. A separate element rather than a thicker stroke so
            // it reads as a ring at any node size, and so the check is a real
            // structural assertion rather than a stroke-width comparison.
            isSelected
              ? h('circle', {
                'data-dn-node-ring': node.id,
                cx, cy, r: NODE_GLYPH / 2 + 4,
                fill: 'none',
                stroke: 'var(--dn-accent)',
                strokeWidth: 2,
              })
              : null,
            // The label sits on the side of the glyph that faces AWAY from the
            // canvas centre: a node on the left half prints its name to its left
            // (text-anchor end), a node on the right half to its right. The label
            // therefore never grows into the middle of the graph, where the edges
            // are, and the two halves stay readable as two halves.
            h('text', {
              x: labelOnLeft ? -(NODE_GLYPH / 2 + 8) : NODE_GLYPH + 8,
              y: cy + 5,
              textAnchor: labelOnLeft ? 'end' : 'start',
              fill: isSelected ? 'var(--dn-accent)' : 'var(--dn-ink)',
              fontSize: '14px',
              fontWeight: isSelected ? 600 : 400,
            }, node.name)
          )
        })
      )
    ),
    ),

    // Frame 14's floating context card: the selected node's direct ties, as short
    // rows stating direction, the other end, the relation word and its strength.
    (cardNodeId || selectedNodeId)
      ? (() => {
        const cardId = cardNodeId || selectedNodeId
        // The card may describe something the picture does not draw as a mark: a boxed
        // faction is a region rather than a node, and a location folded onto a name line
        // keeps its layout node but is not drawn. Look the id up in the nodes first, then
        // in the boxes, then in the entity table.
        const node = nodes.find((n) => n.id === cardId)
        const box = node ? null : boxes.find((b) => b.id === cardId)
        const record = node || box || (allEntities || []).find((e) => e && e.id === cardId)
        if (!record) return null
        const ties = edges.filter((e) => e.from === cardId || e.to === cardId)
        // A boxed faction's own ties are the box; what is left to read is who it holds,
        // so the card names the members instead of opening as an empty frame.
        const members = box
          ? box.memberIds.map((id) => ({
            id,
            name: (nodes.find((n) => n.id === id) || (allEntities || []).find((e) => e && e.id === id) || {}).name || id,
          }))
          : []
        const rowCount = ties.length || members.length
        return h('div', {
          'data-dn-node-context': cardId,
          className: 'dn-node-context-card',
          style: {
            position: 'absolute',
            right: '16px',
            top: '64px',
            transform: 'translate(' + contextDrag.x + 'px, ' + contextDrag.y + 'px)',
            minWidth: '220px',
            padding: '10px 12px',
            border: '1px solid var(--dn-accent)',
            borderRadius: '8px',
            background: 'var(--dn-surface-1)',
            boxShadow: '0 6px 18px rgb(0 0 0 / 22%)',
            fontSize: '11px',
          },
        },
          // Frame 14 heads the card with a kind dot, the node and its tie count, and
          // an ACTIVE_FOCUS chip on the right that marks the card as the graph's
          // current focus rather than one more panel. The chip carries the state as
          // data so it is assertable, not only painted.
          h('div', {
            onMouseDown: (event) => {
              if (event.button !== 0) return
              const startX = event.clientX
              const startY = event.clientY
              const originX = contextDrag.x
              const originY = contextDrag.y
              const move = (ev) => setContextDrag({ x: originX + (ev.clientX - startX), y: originY + (ev.clientY - startY) })
              const up = () => {
                window.removeEventListener('mousemove', move)
                window.removeEventListener('mouseup', up)
              }
              window.addEventListener('mousemove', move)
              window.addEventListener('mouseup', up)
            },
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              paddingBottom: '6px',
              marginBottom: '6px',
              borderBottom: '1px solid var(--dn-line-soft)',
              cursor: 'move',
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
              h('span', {
                'aria-hidden': 'true',
                style: { flex: 'none', width: '8px', height: '8px', borderRadius: '50%', background: 'var(--dn-accent)' },
              }),
              h('span', { style: { fontWeight: 600 } }, `${record.name || record.title || cardId} 的关联 (${rowCount})`),
            ),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flex: 'none' } },
              // Only a node backed by a real record can be opened. The graph also
              // draws endpoints that exist only inside relations.yaml, and a button
              // that led nowhere would be worse than no button.
              onOpenNodeDetail && record.id && registeredIds.has(record.id)
                ? h('button', {
                  type: 'button',
                  className: 'dn-btn is-small',
                  'data-dn-context-open-detail': record.id,
                  onClick: () => onOpenNodeDetail(record.id),
                  title: '打开该对象的详情页',
                }, h(Icon, { name: 'novel', size: 12 }), '打开详情页')
                : null,
              h('span', {
                className: 'dn-chip dn-mono',
                'data-dn-context-focus': cardId,
                style: { flex: 'none', fontSize: '9px', padding: '1px 5px', color: 'var(--dn-node-canon)' },
              }, 'ACTIVE_FOCUS'),
            ),
          ),
          ties.length
            ? ties.map((edge) => {
              // The relation's OWN arrow direction decides which end it leaves, not the
              // stored from/to order: `target_to_source` means the arrow leaves `to`.
              // Reading `edge.from === cardId` alone printed an inbound
              // target_to_source tie as if it left the card's object.
              const leavesFrom = edge.direction !== 'target_to_source'
              const originId = leavesFrom ? edge.from : edge.to
              const other = edge.from === cardId ? edge.targetNode : edge.sourceNode
              const outgoing = edge.direction === 'mutual' ? true : originId === cardId
              // Direction is stated relative to the card's object, so `mutual` stays
              // mutual and an inbound relation does not print as if it left.
              const glyph = edge.direction === 'mutual' ? '↔' : outgoing ? '→' : '←'
              const token = edge.direction === 'mutual' ? 'mutual' : outgoing ? 'out' : 'in'
              return h('div', {
                key: edge.id,
                'data-dn-context-tie': token,
                'data-dn-context-target': other.id,
                style: { display: 'flex', gap: '6px', padding: '2px 0' },
              },
                h('span', { style: { color: 'var(--dn-accent)' } }, glyph),
                h('span', { style: { fontWeight: 600 } }, other.name),
                h('span', { className: 'dn-meta' }, `${RELATION_TYPE_LABELS[edge.type] || edge.type}·${RELATION_SENTIMENT_LABELS[edge.sentiment] || edge.sentiment}`),
                // Frame 14 prints the tie's strength at the row's right end. The frame
                // draws a 0..1 float, which the contract does not carry — `strength` is
                // an integer 1..5 (story-schema.mjs) — so the number shown is that
                // integer, worded with the 级 unit the strength legend already uses.
                // A normalised float here would be a number the data cannot produce.
                h('span', {
                  className: 'dn-meta dn-mono',
                  'data-dn-context-strength': String(edge.strength),
                  style: { marginLeft: 'auto', flex: 'none', color: 'var(--dn-ink-3)' },
                }, `${edge.strength} 级`)
              )
            })
            : members.map((member) => h('div', {
              key: member.id,
              'data-dn-context-member': member.id,
              style: { display: 'flex', gap: '6px', padding: '2px 0' },
            },
              h('span', { style: { color: 'var(--dn-accent)' } }, '·'),
              h('span', { style: { fontWeight: 600 } }, member.name),
            ))
        )
      })()
      : null,

    // Node Details Modal
    modalNode
      ? h(Modal, {
        title: `实体关系透视 · ${modalNode.name} (${modalNode.id})`,
        width: 480,
        onClose: () => setModalNode(null),
      },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '12px' } },
          // All five kinds, from the same shape map the legend and the nodes read,
          // so the modal cannot name a kind the picture does not draw.
          h('div', { className: 'dn-meta' }, '类别：' + (NODE_KIND_LABELS[modalNode.kind] || '未分类')),
          h('div', { style: { fontWeight: 600 } }, '相关连线列表：'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            edges.filter((e) => e.from === modalNode.id || e.to === modalNode.id).map((e) => h('div', {
              key: e.id,
              style: {
                padding: '8px',
                border: '1px solid var(--dn-line-soft)',
                borderRadius: '4px',
                background: 'var(--dn-surface-1)',
              },
            },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: '4px' } },
                h('span', { style: { fontWeight: 600 } }, `${e.sourceNode.name} → ${e.label} → ${e.targetNode.name}`),
                h('span', { className: 'dn-meta' }, `强度: ${e.strength} · 情感: ${RELATION_SENTIMENT_LABELS[e.sentiment] || e.sentiment}`)
              ),
              // The words match the relation form's own labels (`创作理由`,
              // `情节功能`), so the graph card and the card form name one field the
              // same way instead of offering two names for it.
              e.rationale ? h('div', { className: 'dn-meta' }, `创作理由：${e.rationale}`) : null,
              e.plot_function ? h('div', { className: 'dn-meta' }, `情节功能：${e.plot_function}`) : null
            ))
          )
        )
      )
      : null
  )
}
