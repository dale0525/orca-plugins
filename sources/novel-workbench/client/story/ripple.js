// Novel Workbench workbench — Setting Impact Ripple client fragment.
//
// Pure adjacency and reverse index expansion: maps an entity's 1- or 2-degree
// graph neighbors, affected chapters (active, snapshot, foreshadowing event),
// and related foreshadowing threads.

/**
 * Build setting ripple inspection for an entity.
 *
 * @param {object} index - StoryIndex object.
 * @param {string} entityId - target entity identifier.
 * @param {object} [options] - query options.
 * @param {number} [options.depth=1] - neighbor depth (1 or 2, clamped).
 * @returns {{
 *   entity: object|null,
 *   depth: number,
 *   neighbors: Array<{
 *     id: string,
 *     name: string,
 *     type: string,
 *     degree: number,
 *     via: { edgeId: string, type: string, label: string },
 *   }>,
 *   chapters: Array<{ ordinal: number, path: string, reason: 'active'|'snapshot'|'foreshadowing_event' }>,
 *   threads: Array<{ threadId: string, text: string, status: string, priority: string }>,
 *   affectedNodeIds: string[],
 *   summary: { neighborCount: number, chapterCount: number, threadCount: number },
 * }}
 */
function buildRipple(index, entityId, options) {
  const depth = (options && (options.depth === 2 || options.depth === '2')) ? 2 : 1

  const emptyResult = {
    entity: null,
    depth,
    neighbors: [],
    chapters: [],
    threads: [],
    affectedNodeIds: [],
    summary: { neighborCount: 0, chapterCount: 0, threadCount: 0 },
  }

  if (!index || !entityId) {
    return emptyResult
  }

  const strEntityId = String(entityId)
  const entitiesObj = index.entities || {}
  const targetEntity = entitiesObj[strEntityId] || null

  if (!targetEntity) {
    return emptyResult
  }

  const targetName = String(targetEntity.name || targetEntity.id || '')

  // 1. Neighbors expansion from relations / setting_graph edges
  const edges = Array.isArray(index.relations)
    ? index.relations
    : (Array.isArray(index.setting_graph && index.setting_graph.edges)
      ? index.setting_graph.edges
      : (Array.isArray(index.bible && index.bible.graph && index.bible.graph.edges)
        ? index.bible.graph.edges
        : []))

  const neighborMap = new Map()

  // 1-degree neighbors
  for (const edge of edges) {
    if (!edge) continue
    const src = String(edge.from || edge.source || '')
    const tgt = String(edge.to || edge.target || '')
    let neighborId = null
    if (src === strEntityId && tgt !== strEntityId) {
      neighborId = tgt
    } else if (tgt === strEntityId && src !== strEntityId) {
      neighborId = src
    }
    if (neighborId && !neighborMap.has(neighborId)) {
      neighborMap.set(neighborId, {
        id: neighborId,
        degree: 1,
        via: {
          edgeId: String(edge.id || ''),
          type: String(edge.type || ''),
          label: String(edge.label || edge.summary || ''),
        },
      })
    }
  }

  // 2-degree neighbors if requested
  if (depth === 2) {
    const deg1Ids = Array.from(neighborMap.keys())
    for (const deg1Id of deg1Ids) {
      for (const edge of edges) {
        if (!edge) continue
        const src = String(edge.from || edge.source || '')
        const tgt = String(edge.to || edge.target || '')
        let neighborId = null
        if (src === deg1Id && tgt !== deg1Id && tgt !== strEntityId) {
          neighborId = tgt
        } else if (tgt === deg1Id && src !== deg1Id && src !== strEntityId) {
          neighborId = src
        }
        if (neighborId && !neighborMap.has(neighborId)) {
          neighborMap.set(neighborId, {
            id: neighborId,
            degree: 2,
            via: {
              edgeId: String(edge.id || ''),
              type: String(edge.type || ''),
              label: String(edge.label || edge.summary || ''),
            },
          })
        }
      }
    }
  }

  // Format neighbors with entity metadata
  const neighbors = []
  for (const item of neighborMap.values()) {
    const ent = entitiesObj[item.id] || {}
    neighbors.push({
      id: item.id,
      name: String(ent.name || item.id),
      type: String(ent.type || 'character'),
      degree: item.degree,
      via: item.via,
    })
  }
  neighbors.sort((a, b) => {
    if (a.degree !== b.degree) return a.degree - b.degree
    return a.id.localeCompare(b.id)
  })

  // 2. Chapters affected: check active, snapshot, foreshadowing_event
  const chaptersList = Array.isArray(index.chapters) ? index.chapters : []
  const chapters = []

  for (const chapter of chaptersList) {
    if (!chapter) continue
    const ordinal = Number(chapter.ordinal)
    const path = String(chapter.path || '')
    const events = chapter.story_events || chapter.storyEvents || chapter.stateDelta || {}
    const proj = (index.chapter_projection && (index.chapter_projection[chapter.id] || index.chapter_projection[chapter.ordinal])) || {}

    // Check active: chapter lists entity in entities_active / locations_active / characters_active
    const activeNames = [
      ...(Array.isArray(events.entities_active) ? events.entities_active : []),
      ...(Array.isArray(events.entitiesActive) ? events.entitiesActive : []),
      ...(Array.isArray(events.locations_active) ? events.locations_active : []),
      ...(Array.isArray(events.locationsActive) ? events.locationsActive : []),
      ...(Array.isArray(events.characters_active) ? events.characters_active : []),
      ...(Array.isArray(events.charactersActive) ? events.charactersActive : []),
      ...(Array.isArray(events.factions_active) ? events.factions_active : []),
      ...(Array.isArray(events.factionsActive) ? events.factionsActive : []),
      ...(Array.isArray(proj.entities_active) ? proj.entities_active : []),
      ...(Array.isArray(proj.locations_active) ? proj.locations_active : []),
      ...(Array.isArray(chapter.entities) ? chapter.entities : []),
    ]
    const isActive = activeNames.includes(targetName) || (targetName && activeNames.includes(strEntityId))

    // Check snapshot / character_state_changes
    const charChanges = events.character_state_changes || events.entitySnapshots || proj.character_state_changes || {}
    const isSnapshot = Boolean(
      charChanges[strEntityId] !== undefined ||
      (targetName && charChanges[targetName] !== undefined)
    )

    // Check foreshadowing_event: a foreshadowing event names the entity id
    const fsEvents = [
      ...(Array.isArray(events.foreshadowing) ? events.foreshadowing : []),
      ...(Array.isArray(events.foreshadowingEvents) ? events.foreshadowingEvents : []),
      ...(Array.isArray(events.foreshadowing_updates) ? events.foreshadowing_updates : []),
      ...(Array.isArray(chapter.foreshadowingEvents) ? chapter.foreshadowingEvents : []),
    ]
    const isFsEvent = fsEvents.some((ev) => {
      if (!ev) return false
      const related = Array.isArray(ev.related_entity_ids)
        ? ev.related_entity_ids
        : (Array.isArray(ev.relatedEntityIds) ? ev.relatedEntityIds : [])
      return related.includes(strEntityId)
    })

    const appearsIn = Array.isArray(targetEntity.appears_in)
      ? targetEntity.appears_in
      : (Array.isArray(targetEntity.appearsIn) ? targetEntity.appearsIn : [])

    let reason = null
    if (isActive) {
      reason = 'active'
    } else if (isSnapshot) {
      reason = 'snapshot'
    } else if (isFsEvent) {
      reason = 'foreshadowing_event'
    } else if (appearsIn.includes(ordinal)) {
      reason = 'active'
    }

    if (reason) {
      chapters.push({ ordinal, path, reason })
    }
  }
  chapters.sort((a, b) => a.ordinal - b.ordinal)

  // 3. Threads from entity.relatedForeshadowing
  const threadMap = new Map()
  const allThreads = Array.isArray(index.threads) ? index.threads : []
  for (const t of allThreads) {
    if (t && t.id) threadMap.set(String(t.id), t)
  }
  const bibleFs = Array.isArray(index.bible && index.bible.foreshadowing) ? index.bible.foreshadowing : []
  for (const t of bibleFs) {
    if (t && t.id && !threadMap.has(String(t.id))) threadMap.set(String(t.id), t)
  }

  const relatedFsIds = Array.isArray(targetEntity.relatedForeshadowing)
    ? targetEntity.relatedForeshadowing
    : []

  const threads = []
  const seenThreadIds = new Set()

  for (const fid of relatedFsIds) {
    const sFid = String(fid)
    if (seenThreadIds.has(sFid)) continue
    seenThreadIds.add(sFid)
    const t = threadMap.get(sFid)
    threads.push({
      threadId: sFid,
      text: String((t && t.text) || ''),
      status: String((t && t.status) || 'open'),
      priority: String((t && t.priority) || 'medium'),
    })
  }

  // Also include any thread explicitly referencing entityId if not already in list
  for (const t of allThreads) {
    if (!t || !t.id || seenThreadIds.has(String(t.id))) continue
    const related = Array.isArray(t.related_entity_ids)
      ? t.related_entity_ids
      : (Array.isArray(t.relatedEntityIds) ? t.relatedEntityIds : [])
    if (related.includes(strEntityId)) {
      seenThreadIds.add(String(t.id))
      threads.push({
        threadId: String(t.id),
        text: String(t.text || ''),
        status: String(t.status || 'open'),
        priority: String(t.priority || 'medium'),
      })
    }
  }
  threads.sort((a, b) => a.threadId.localeCompare(b.threadId))

  // 4. Affected node IDs for canvas Solo/highlight
  const affectedNodeIds = Array.from(
    new Set(chapters.map((c) => (c.path ? 'chapter:' + c.path : '')).filter(Boolean)),
  )

  return {
    entity: targetEntity,
    depth,
    neighbors,
    chapters,
    threads,
    affectedNodeIds,
    summary: {
      neighborCount: neighbors.length,
      chapterCount: chapters.length,
      threadCount: threads.length,
    },
  }
}

/**
 * Score importance value for ranking.
 *
 * @param {unknown} importance - importance value.
 * @returns {number} numerical score.
 */
function entityImportanceScore(importance) {
  if (typeof importance === 'number') return importance
  const s = String(importance || '').toLowerCase()
  if (s === 'core' || s === 'primary' || s === 'protagonist' || s === 'high') return 100
  if (s === 'supporting' || s === 'major' || s === 'secondary' || s === 'medium') return 50
  if (s === 'background' || s === 'minor' || s === 'tertiary' || s === 'low') return 10
  return 0
}

/**
 * Search entities by query substring or return highest-importance entities.
 *
 * @param {object} index - StoryIndex object.
 * @param {string} [query] - search term.
 * @param {object} [options] - search options.
 * @param {number} [options.limit=40] - maximum number of results.
 * @returns {Array<{
 *   id: string,
 *   name: string,
 *   type: string,
 *   importance: string|number,
 *   appearsInCount: number,
 *   threadCount: number,
 * }>}
 */
function searchEntities(index, query, options) {
  const limit = (options && typeof options.limit === 'number' && options.limit > 0)
    ? options.limit
    : 40

  if (!index) return []

  const entityList = []
  if (index.entities && typeof index.entities === 'object') {
    for (const ent of Object.values(index.entities)) {
      if (ent && ent.id) entityList.push(ent)
    }
  } else if (Array.isArray(index.bible && index.bible.graph && index.bible.graph.nodes)) {
    for (const node of index.bible.graph.nodes) {
      if (node && node.id) entityList.push(node)
    }
  }

  const q = String(query || '').trim().toLowerCase()

  const filtered = q
    ? entityList.filter((ent) => {
      const name = String(ent.name || '').toLowerCase()
      const id = String(ent.id || '').toLowerCase()
      return name.includes(q) || id.includes(q)
    })
    : entityList.slice()

  filtered.sort((a, b) => {
    const scoreA = entityImportanceScore(a.importance)
    const scoreB = entityImportanceScore(b.importance)
    if (scoreB !== scoreA) return scoreB - scoreA

    const appA = Array.isArray(a.appearsIn) ? a.appearsIn.length : 0
    const appB = Array.isArray(b.appearsIn) ? b.appearsIn.length : 0
    if (appB !== appA) return appB - appA

    const thA = Array.isArray(a.relatedForeshadowing) ? a.relatedForeshadowing.length : 0
    const thB = Array.isArray(b.relatedForeshadowing) ? b.relatedForeshadowing.length : 0
    if (thB !== thA) return thB - thA

    return String(a.id).localeCompare(String(b.id))
  })

  return filtered.slice(0, limit).map((ent) => ({
    id: String(ent.id),
    name: String(ent.name || ent.id),
    type: String(ent.type || 'character'),
    importance: ent.importance || 'medium',
    appearsInCount: Array.isArray(ent.appearsIn) ? ent.appearsIn.length : 0,
    threadCount: Array.isArray(ent.relatedForeshadowing) ? ent.relatedForeshadowing.length : 0,
  }))
}

// ── Setting-influence matrix (P14 / U5) ──────────────────────────────
//
// Everything below is a pure consumer of the story index: it calls the existing
// `buildRipple` once per row and never adds a Host route or a data request
// No d3, no hex — cells are `h()`-built SVG using the semantic aliases.

/** The default column count of the matrix. */
const MATRIX_DEFAULT_WINDOW = 8

/**
 * The four influence tiers, strongest last.
 *
 * `cell` names the stylesheet modifier; the colours are teal / amber / red mapped
 * onto the existing semantic aliases, and tier 0 is a hollow outline as drawn.
 */
const MATRIX_TIERS = [
  { tier: 0, id: 'none', label: '0 级 · 无', cell: 'is-none' },
  { tier: 1, id: 'present', label: '1 级 · 在场', cell: 'is-present' },
  { tier: 2, id: 'state', label: '2 级 · 状态变更', cell: 'is-state' },
  { tier: 3, id: 'relation', label: '3 级 · 关系变动', cell: 'is-relation' },
]

/**
 * Pick the densest consecutive run of `size` chapters for the column window.
 *
 * Ties resolve to the smallest starting ordinal so the window is deterministic.
 * A work shorter than `size` uses every chapter it has rather than padding out to
 * a full window, because padded columns would be chapters that do not exist.
 *
 * @param {Array<{ordinal: number, weight: number}>} chapters - chapters with their activity weight.
 * @param {number} [size] - window width in chapters.
 * @returns {{ordinals: number[], from: number|null, to: number|null, size: number}} the window.
 */
function selectMatrixWindow(chapters, size = MATRIX_DEFAULT_WINDOW) {
  const width = Number.isFinite(size) && size > 0 ? Math.floor(size) : MATRIX_DEFAULT_WINDOW
  const rows = (Array.isArray(chapters) ? chapters : [])
    .filter((entry) => entry && Number.isFinite(Number(entry.ordinal)))
    .map((entry) => ({ ordinal: Number(entry.ordinal), weight: Number(entry.weight) || 0 }))
    .sort((a, b) => a.ordinal - b.ordinal)
  if (rows.length === 0) return { ordinals: [], from: null, to: null, size: width }
  if (rows.length <= width) {
    return {
      ordinals: rows.map((row) => row.ordinal),
      from: rows[0].ordinal,
      to: rows[rows.length - 1].ordinal,
      size: width,
    }
  }
  let bestStart = 0
  let bestWeight = -1
  for (let start = 0; start + width <= rows.length; start += 1) {
    let total = 0
    for (let offset = 0; offset < width; offset += 1) total += rows[start + offset].weight
    // Strict `>` keeps the earliest window on a tie, since `start` ascends.
    if (total > bestWeight) {
      bestWeight = total
      bestStart = start
    }
  }
  const slice = rows.slice(bestStart, bestStart + width)
  return {
    ordinals: slice.map((row) => row.ordinal),
    from: slice[0].ordinal,
    to: slice[slice.length - 1].ordinal,
    size: width,
  }
}

/**
 * The rows of the matrix: the selected entity, then its 1-degree neighbours.
 *
 * The selected entity is always row 1 — it is the thing being compared against,
 * and the id ordering that picks the neighbours must not be able to evict it
 * `buildRipple` already returns neighbours sorted by degree then id.
 *
 * @param {object} index - the story index.
 * @param {string|null} selectedEntityId - the entity under inspection.
 * @param {number} [max] - maximum row count including the selected entity.
 * @returns {Array<{id: string, name: string, degree: number, isSelected: boolean}>} rows.
 */
function selectMatrixEntities(index, selectedEntityId, max = 4) {
  if (!selectedEntityId) return []
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 4
  const ripple = buildRipple(index, selectedEntityId)
  if (!ripple.entity) return []
  const selected = {
    id: String(ripple.entity.id || selectedEntityId),
    name: String(ripple.entity.name || selectedEntityId),
    degree: 0,
    isSelected: true,
  }
  const neighbours = ripple.neighbors
    .map((neighbor) => ({
      id: String(neighbor.id),
      name: String(neighbor.name || neighbor.id),
      degree: Number(neighbor.degree) || 1,
      isSelected: false,
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit - 1))
  return [selected, ...neighbours]
}

/**
 * The influence tier of one (entity, chapter) cell.
 *
 * The strongest matching condition wins rather than the conditions summing: the
 * ripple list reports a single-valued `reason`, and a sum would let the matrix
 * claim a strength the tooltip cannot explain. `relations.yaml`'s static
 * `strength` is deliberately not consulted — it has no chapter dimension, so it
 * cannot distinguish one column from another.
 *
 * @param {object} index - the story index.
 * @param {number} ordinal - the chapter ordinal.
 * @param {string} entityId - the entity id.
 * @returns {number} 0 (none) … 3 (relationship change).
 */
function computeMatrixCell(index, ordinal, entityId) {
  if (!index || !entityId || !Number.isFinite(Number(ordinal))) return 0
  const wanted = Number(ordinal)
  const id = String(entityId)
  const chapter = (Array.isArray(index.chapters) ? index.chapters : [])
    .find((entry) => entry && Number(entry.ordinal) === wanted)
  if (!chapter) return 0

  // Tier 3 first: a relationship change in either direction.
  const events = chapter.story_events || chapter.storyEvents || chapter.stateDelta || {}
  const changes = Array.isArray(events.relationship_changes)
    ? events.relationship_changes
    : (Array.isArray(events.relationshipChanges) ? events.relationshipChanges : [])
  const inRelationship = changes.some((change) => change
    && (String(change.from || change.source || '') === id || String(change.to || change.target || '') === id))
  if (inRelationship) return 3

  // Tiers 1 and 2 come from the same derivation the ripple list uses, so the two
  // surfaces can never disagree about what happened in a chapter.
  const ripple = buildRipple(index, id)
  const hit = ripple.chapters.find((entry) => Number(entry.ordinal) === wanted)
  if (!hit) return 0
  if (hit.reason === 'snapshot' || hit.reason === 'foreshadowing_event') return 2
  return 1
}

/**
 * The whole matrix: rows, column window, tiers and the honest empty states.
 *
 * @param {object} index - the story index.
 * @param {string|null} selectedEntityId - the entity under inspection.
 * @param {{window?: number}} [options] - window width override.
 * @returns {{hasSelection: boolean, rows: object[], columns: number[], cells: object,
 *   window: object, allZero: boolean, note: string}} the matrix.
 */
function buildInfluenceMatrix(index, selectedEntityId, options = {}) {
  const rows = selectMatrixEntities(index, selectedEntityId)
  if (rows.length === 0) {
    return {
      hasSelection: false,
      rows: [],
      columns: [],
      cells: {},
      window: { from: null, to: null, size: MATRIX_DEFAULT_WINDOW },
      allZero: false,
      note: '',
    }
  }
  // Column weights are the number of row entities the chapter touches at all, so
  // the window follows where the selected entity and its neighbours actually act.
  const weights = (Array.isArray(index && index.chapters) ? index.chapters : [])
    .filter((chapter) => chapter && Number.isFinite(Number(chapter.ordinal)))
    .map((chapter) => {
      const ordinal = Number(chapter.ordinal)
      let weight = 0
      for (const row of rows) if (computeMatrixCell(index, ordinal, row.id) > 0) weight += 1
      return { ordinal, weight }
    })
  const window = selectMatrixWindow(weights, options.window)
  const cells = {}
  let allZero = true
  for (const row of rows) {
    cells[row.id] = {}
    for (const ordinal of window.ordinals) {
      const tier = computeMatrixCell(index, ordinal, row.id)
      cells[row.id][ordinal] = tier
      if (tier > 0) allZero = false
    }
  }
  return {
    hasSelection: true,
    rows,
    columns: window.ordinals,
    cells,
    window,
    allZero,
    note: allZero ? '所选实体及其邻居在这些章节没有事件记录。' : '',
  }
}

/**
 * The influence matrix as SVG.
 *
 * Built from `h()` directly, like `CanvasTrackLayer`: no charting library is
 * allowed. Each cell carries `data-dn-matrix-cell` for testing and a tier
 * modifier class for its colour; tier 0 is drawn as a hollow outline.
 *
 * @param {{matrix: object, onOpenChapter?: Function}} props
 * @returns {object|null} React element, or null when there is nothing to draw.
 */
function StoryRippleMatrix({ matrix, onOpenChapter }) {
  if (!matrix || !matrix.hasSelection || matrix.columns.length === 0) return null
  const cellSize = 26
  const gap = 4
  const labelWidth = 96
  const headerHeight = 22
  const width = labelWidth + matrix.columns.length * (cellSize + gap)
  const height = headerHeight + matrix.rows.length * (cellSize + gap)
  return h('div', { className: 'dn-matrix', 'data-dn-ripple-matrix': 'true' },
    h('div', { className: 'dn-matrix-head' },
      h('span', { className: 'dn-section-label' }, '影响矩阵（只读）'),
      h('div', { className: 'dn-spacer' }),
      // The frame shows a HEATMAP_4X8 corner badge
      // (docs/design/stitch/16-relational-lens-and-ripple.html:602-607).
      // Row and column counts are derived from the index, so the badge reports the
      // shape this work actually produced instead of a hardcoded 4×8.
      h('span', { className: 'dn-meta dn-mono', 'data-dn-matrix-shape': 'true' },
        'HEATMAP_' + matrix.rows.length + 'X' + matrix.columns.length),
      h('span', { className: 'dn-meta', 'data-dn-matrix-window': matrix.window.from + '-' + matrix.window.to },
        '第 ' + matrix.window.from + '–' + matrix.window.to + ' 章'),
    ),
    h('div', { className: 'dn-matrix-scroll' },
      h('svg', {
        className: 'dn-matrix-svg',
        'data-dn-matrix-svg': 'true',
        viewBox: '0 0 ' + width + ' ' + height,
        width: String(width),
        height: String(height),
        role: 'img',
        'aria-label': '设定影响矩阵：' + matrix.rows.length + ' 个实体 × ' + matrix.columns.length + ' 章',
      },
      // Column headers
      matrix.columns.map((ordinal, columnIndex) => h('text', {
        key: 'head:' + ordinal,
        className: 'dn-matrix-head-cell',
        x: String(labelWidth + columnIndex * (cellSize + gap) + cellSize / 2),
        y: '14',
        textAnchor: 'middle',
      }, String(ordinal))),
      // Row labels + cells
      matrix.rows.map((row, rowIndex) => {
        const y = headerHeight + rowIndex * (cellSize + gap)
        return h('g', { key: 'row:' + row.id },
          h('text', {
            className: 'dn-matrix-row-label' + (row.isSelected ? ' is-selected' : ''),
            x: '0',
            y: String(y + cellSize / 2 + 4),
          }, row.name),
          matrix.columns.map((ordinal, columnIndex) => {
            const tier = (matrix.cells[row.id] || {})[ordinal] || 0
            const x = labelWidth + columnIndex * (cellSize + gap)
            return h('rect', {
              key: 'cell:' + row.id + ':' + ordinal,
              className: 'dn-matrix-cell ' + MATRIX_TIERS[tier].cell,
              'data-dn-matrix-cell': row.id + ':' + ordinal,
              'data-dn-matrix-tier': String(tier),
              x: String(x),
              y: String(y),
              width: String(cellSize),
              height: String(cellSize),
              rx: '3',
              onClick: onOpenChapter ? () => onOpenChapter(ordinal) : undefined,
            },
              h('title', null, row.name + ' · 第 ' + ordinal + ' 章 · ' + MATRIX_TIERS[tier].label),
            )
          }),
        )
      }),
      ),
    ),
    h('div', { className: 'dn-matrix-legend' },
      MATRIX_TIERS.map((tier) => h('span', { key: tier.id, className: 'dn-matrix-legend-item' },
        h('span', { className: 'dn-matrix-swatch ' + tier.cell }),
        h('span', { className: 'dn-meta' }, tier.label),
      )),
    ),
    // The frame carries this explanation permanently, not only when the grid comes
    // back empty (docs/design/stitch/16-relational-lens-and-ripple.html:749-752).
    h('div', { className: 'dn-meta', 'data-dn-matrix-footnote': 'true' },
      '矩阵强度根据章节事件中的出场频次与关系变动深度实时推演；本面板全量数据为只读态。'),
    matrix.note ? h('div', { className: 'dn-meta', 'data-dn-matrix-note': 'true' }, matrix.note) : null,
  )
}

if (typeof window !== 'undefined') {
  window.StoryRippleMatrix = StoryRippleMatrix
  window.buildInfluenceMatrix = buildInfluenceMatrix
}
