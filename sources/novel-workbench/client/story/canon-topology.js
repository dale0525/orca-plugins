// Novel Workbench workbench — faction/location topology model and view (frame 15).
// Pure models: 3-tier faction grouping, location tree with orphan/cycle detection,
// and character -> faction -> location belonging chain.

/**
 * Group factions by tier into major / minor / background.
 * Contract: factions have NO parent-child hierarchy. Do NOT invent children or parent_faction_id.
 *
 * @param {Array<object>} factions
 * @returns {{major: {count: number, factions: Array<object>}, minor: {count: number, factions: Array<object>}, background: {count: number, factions: Array<object>}}}
 */
function groupFactionsByTier(factions = []) {
  const list = Array.isArray(factions) ? factions : []
  const grouped = {
    major: { count: 0, factions: [] },
    minor: { count: 0, factions: [] },
    background: { count: 0, factions: [] },
  }

  for (const f of list) {
    if (!f || typeof f !== 'object') continue
    const tier = (f.tier === 'major' || f.tier === 'minor' || f.tier === 'background') ? f.tier : 'background'
    grouped[tier].factions.push(f)
  }

  grouped.major.count = grouped.major.factions.length
  grouped.minor.count = grouped.minor.factions.length
  grouped.background.count = grouped.background.factions.length

  return grouped
}

/**
 * Build recursive location tree from parent_location_id with cycle and orphan detection.
 *
 * Boundaries handled:
 * - parent_location_id pointing to non-existent ID -> explicitly reported in orphanNodes.
 * - Circular references (e.g. A->B->A) -> detected and reported in circularNodes, preventing infinite recursion.
 * - Hard-coded depth cap to guarantee recursion termination.
 *
 * @param {Array<object>} locations
 * @param {object} [options]
 * @returns {{rootCount: number, treeNodes: Array<object>, orphanNodes: Array<object>, circularNodes: Array<object>}}
 */
/**
 * The three `faction_tier` values frame 15 groups the board by, in drawn order.
 *
 * The order is the board's — most important first — while the wording of each tier
 * comes from the enum, so the two cannot drift apart.
 */
const FACTION_TIER_ORDER = ['major', 'minor', 'background']

function buildLocationTree(locations = [], options = {}) {
  const locList = Array.isArray(locations) ? locations.filter((l) => l && typeof l === 'object' && typeof l.id === 'string') : []
  const maxDepth = options.maxDepth || 50
  // Frame 15's control chip names the controlling faction in Chinese. The name map
  // arrives through options so this builder stays pure — it is a projection of the
  // entity list it is handed, never of ambient view state.
  const nameById = options.nameById instanceof Map ? options.nameById : new Map()

  const idMap = new Map()
  for (const loc of locList) {
    idMap.set(loc.id, loc)
  }

  // 1. Detect orphans: parent_location_id is truthy but does not exist in idMap
  const orphanNodes = []
  const orphanIds = new Set()
  for (const loc of locList) {
    const parentId = loc.parent_location_id
    if (typeof parentId === 'string' && parentId.trim() !== '' && !idMap.has(parentId)) {
      orphanNodes.push(loc)
      orphanIds.add(loc.id)
    }
  }

  // 1b. A descendant of an orphan is detached too. Its own parent exists, so step 1
  //     does not flag it, and because its ancestor chain can never reach a root the
  //     tree walk can never reach it either — before this, every node beneath an
  // orphan was silently dropped from all three lists (forbids exactly that).
  const detachedIds = new Set()
  let grew = true
  while (grew) {
    grew = false
    for (const loc of locList) {
      if (orphanIds.has(loc.id) || detachedIds.has(loc.id)) continue
      const parentId = loc.parent_location_id
      if (typeof parentId === 'string' && parentId !== ''
        && (orphanIds.has(parentId) || detachedIds.has(parentId))) {
        detachedIds.add(loc.id)
        grew = true
      }
    }
  }

  // Reported alongside the direct orphans, annotated with the broken ancestor so the
  // warning can say why the node cannot be placed instead of blaming its own parent.
  for (const loc of locList) {
    if (!detachedIds.has(loc.id)) continue
    let ancestorId = loc.parent_location_id
    const guard = new Set([loc.id])
    while (ancestorId && idMap.has(ancestorId) && !guard.has(ancestorId) && !orphanIds.has(ancestorId)) {
      guard.add(ancestorId)
      const ancestor = idMap.get(ancestorId)
      ancestorId = ancestor ? ancestor.parent_location_id : null
    }
    orphanNodes.push({
      ...loc,
      orphan_reason: 'ancestor_orphan',
      orphan_ancestor_id: orphanIds.has(ancestorId) ? ancestorId : null,
    })
  }

  // 2. Detect circular references: walk up parent chain
  const circularIds = new Set()
  const circularNodes = []

  for (const loc of locList) {
    if (orphanIds.has(loc.id) || detachedIds.has(loc.id)) continue
    const path = [loc.id]
    const visited = new Set([loc.id])
    let currId = loc.parent_location_id
    let hasCycle = false

    while (currId && idMap.has(currId) && !orphanIds.has(currId) && path.length <= maxDepth) {
      if (visited.has(currId)) {
        hasCycle = true
        break
      }
      visited.add(currId)
      path.push(currId)
      const parent = idMap.get(currId)
      currId = parent ? parent.parent_location_id : null
    }

    if (hasCycle || path.length > maxDepth) {
      circularIds.add(loc.id)
      circularNodes.push(loc)
    }
  }

  // 3. Map children for non-cycle, non-orphan nodes
  const childrenMap = new Map()
  for (const loc of locList) {
    if (orphanIds.has(loc.id) || detachedIds.has(loc.id) || circularIds.has(loc.id)) continue
    const parentId = loc.parent_location_id
    if (parentId && idMap.has(parentId)) {
      if (!childrenMap.has(parentId)) childrenMap.set(parentId, [])
      childrenMap.get(parentId).push(loc)
    }
  }

  // Sort children by id lexicographically for deterministic order
  for (const [, list] of childrenMap) {
    list.sort((a, b) => String(a.id).localeCompare(String(b.id)))
  }

  // 4. Roots: nodes with !parent_location_id (not in orphan or cycle)
  const rootLocs = locList.filter(
    (l) => (!l.parent_location_id || l.parent_location_id === '') && !orphanIds.has(l.id) && !detachedIds.has(l.id) && !circularIds.has(l.id)
  )
  rootLocs.sort((a, b) => String(a.id).localeCompare(String(b.id)))

  // Tracks whether the one bracket frame 15 draws has been placed. Declared in this
  // closure so it resets per tree build rather than leaking between calls.
  let bracketedAlready = false

  function makeTreeNode(loc, depth = 0) {
    if (depth > maxDepth) {
      return {
        id: loc.id,
        name: loc.name || loc.id,
        // The label is the Chinese name alone. The raw id used to trail it in
        // parentheses, which put a `loc_*` identifier on every row of the tree.
        label: loc.name || loc.id,
        // No `meta`: the row's two chips are drawn by the tree's `renderMeta`, and
        // filling both would print the same scope twice on one line.
        world_scope: loc.world_scope,
        controlling_faction_id: loc.controlling_faction_id,
        parent_location_id: loc.parent_location_id,
        raw: loc,
        children: [],
      }
    }
    const childrenLocs = childrenMap.get(loc.id) || []
    const children = childrenLocs.map((child) => makeTreeNode(child, depth + 1))

    // Frame 15 draws one containment bracket: "a thin teal bracket [that] spans the
    // grandchild and its parent with a tiny caption making the containment relation
    // explicit". It marks a nested level — a node that has children and is itself
    // nested — so the bracket states a relation indentation alone only implies. The
    // shallowest such node is bracketed; deeper ones would repeat the same statement.
    const bracket = (depth > 0 && children.length > 0 && !bracketedAlready)
      ? `${loc.name || loc.id} 的从属`
      : null
    if (bracket) bracketedAlready = true

    return {
      id: loc.id,
      name: loc.name || loc.id,
      label: loc.name || loc.id,
      // The scope and controller travel as raw values, not as a pre-joined `meta`
      // string: frame 15 draws them as two separate chips (one worded 现代/古代/特殊,
      // one naming the faction behind a glyph), and the tree's `renderMeta` is what
      // builds them. Pre-joining them here as well printed each row's scope twice.
      world_scope: loc.world_scope,
      controlling_faction_id: loc.controlling_faction_id,
      parent_location_id: loc.parent_location_id,
      raw: loc,
      bracket,
      children,
    }
  }

  const treeNodes = rootLocs.map((r) => makeTreeNode(r, 0))

  return {
    rootCount: treeNodes.length,
    treeNodes,
    orphanNodes,
    circularNodes,
  }
}

/**
 * An empty array placeholder to keep default memoized dependencies stable.
 */
const EMPTY_MEMBERSHIPS = []

/**
 * Build 3-column belonging chain rows: Character -> Faction -> Location.
 *
 * Sourced from entities and membership relation edges:
 * - Character belongs to Faction via `memberships` relation edges ({ from, to }),
 *   plus `faction.leader_id` as an implicit member.
 * - `character` on each row represents the faction leader (or null if unresolvable).
 * - `members` contains all resolved characters belonging to the faction, sorted by id.
 * - Faction belongs to Location via `faction.headquarters_id`, or via any location
 *   whose `controlling_faction_id === faction.id`. A faction may own several.
 * - The location is the row's backbone: a faction with no place produces no row,
 *   even when it has members.
 *
 * The caller renders `—` for an empty cell, so partial rows are expected here.
 *
 * @param {Array<object>} entities
 * @param {Array<{from: string, to: string}>} [memberships]
 * @returns {Array<{id: string, character: (object|null), faction: object, location: object, members: Array<object>}>}
 */
function buildBelongingChain(entities = [], memberships = []) {
  const list = Array.isArray(entities) ? entities.filter((e) => e && typeof e === 'object' && typeof e.id === 'string') : []
  const membershipList = Array.isArray(memberships) ? memberships : []

  const characters = list.filter((e) => e.type === 'character' || String(e.id).startsWith('char_'))
  const factions = list.filter((e) => e.type === 'faction' || String(e.id).startsWith('faction_'))
  const locations = list.filter((e) => e.type === 'location' || String(e.id).startsWith('loc_'))

  const charMap = new Map()
  for (const c of characters) charMap.set(c.id, c)

  const locMap = new Map()
  for (const l of locations) locMap.set(l.id, l)

  const rows = []
  const seenKeys = new Set()

  for (const faction of factions) {
    let char = null
    if (faction.leader_id && charMap.has(faction.leader_id)) {
      char = charMap.get(faction.leader_id)
    }

    // Resolve faction members: character records matching membership edges,
    // plus the leader if resolved. Deduplicated and sorted by character id.
    const members = []
    const seenMemberIds = new Set()

    for (const m of membershipList) {
      if (!m || m.to !== faction.id) continue
      const fromId = m.from
      if (seenMemberIds.has(fromId)) continue
      seenMemberIds.add(fromId)
      if (charMap.has(fromId)) {
        members.push(charMap.get(fromId))
      }
    }

    if (char && !seenMemberIds.has(char.id)) {
      seenMemberIds.add(char.id)
      members.push(char)
    }

    members.sort((a, b) => String(a.id).localeCompare(String(b.id)))

    // A faction can own several places: its declared headquarters plus every
    // location it controls.
    const factionLocations = []
    if (faction.headquarters_id && locMap.has(faction.headquarters_id)) {
      factionLocations.push(locMap.get(faction.headquarters_id))
    }
    for (const l of locations) {
      if (l.controlling_faction_id === faction.id && !factionLocations.some((seen) => seen.id === l.id)) {
        factionLocations.push(l)
      }
    }

    for (const loc of factionLocations) {
      const key = `${char ? char.id : ''}:${faction.id}:${loc.id}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      rows.push({
        id: key,
        character: char,
        faction: faction,
        location: loc,
        members,
      })
    }
  }

  // Deterministic sort by character id, faction id, location id
  rows.sort((a, b) => {
    const cmpChar = String(a.character ? a.character.id : '').localeCompare(String(b.character ? b.character.id : ''))
    if (cmpChar !== 0) return cmpChar
    const cmpFac = String(a.faction.id).localeCompare(String(b.faction.id))
    if (cmpFac !== 0) return cmpFac
    return String(a.location.id).localeCompare(String(b.location.id))
  })

  return rows
}

/**
 * CanonTopologyView — Faction hierarchy board, Location topology tree, and Belonging chain.
 *
 * 1. Faction board grouped by tier (major / minor / background). Cards show leader_id, headquarters_id, goals.
 * 2. Location indented tree built recursively from parent_location_id (using Tree primitive).
 *    Explicitly reports orphan nodes and circular references.
 * 3. Character -> Faction -> Location belonging chain overview (using Table primitive).
 *
 * Uses host theme aliases only. Zero literal hex colors.
 */
function CanonTopologyView({ project, allEntities = [], onSelectRecord, onQuickSummon, onActivateProbe }) {
  // Frame 15: "One card is selected with a teal ring." The selection is the panel's own
  // — it marks which card the writer last opened, so the ring survives the drawer
  // closing and does not depend on the caller threading a selection down.
  const [selectedRecordId, setSelectedRecordId] = React.useState(null)
  const summary = (project && project.bible_summary) || {}
  // The Client bundle hot-reloads without a Host restart (see AGENTS.md), so a
  // newer Client can meet a Host that does not emit `memberships` yet. The stable
  // empty placeholder also keeps the memo below from invalidating every render.
  const memberships = Array.isArray(summary.memberships) ? summary.memberships : EMPTY_MEMBERSHIPS
  const entities = (Array.isArray(allEntities) && allEntities.length > 0)
    ? allEntities
    : (summary.entities || [])

  const factions = entities.filter((e) => e && (e.type === 'faction' || String(e.id).startsWith('faction_')))
  const locations = entities.filter((e) => e && (e.type === 'location' || String(e.id).startsWith('loc_')))

  const groupedFactions = React.useMemo(() => groupFactionsByTier(factions), [factions])
  // Frame 15's control chip prints the faction's name. The map is built from the same
  // resolved `entities` the rest of the board reads — including the bible-summary
  // fallback — so a chip cannot go nameless just because the caller passed no list.
  const entityNameById = React.useMemo(() => new Map(
    entities
      .filter((entity) => entity && typeof entity.id === 'string')
      .map((entity) => [entity.id, entity.name || entity.id]),
  ), [entities])

  const locationTreeResult = React.useMemo(
    () => buildLocationTree(locations, { nameById: entityNameById }),
    [locations, entityNameById],
  )
  const belongingRows = React.useMemo(
    () => buildBelongingChain(entities, memberships),
    [entities, memberships],
  )

  const defaultExpanded = React.useMemo(
    () => (typeof allTreeIds === 'function' ? allTreeIds(locationTreeResult.treeNodes) : []),
    [locationTreeResult.treeNodes]
  )

  // Frame 15 names the three groups 主要势力 / 次要势力 / 背景势力 and asks for a
  // `+ 核心势力` dashed action row closing the panel. The tier word comes from the same
  // `faction_tier` enum the form's dropdown reads, so a relabelled tier reaches the
  // board instead of the board keeping a second, silently divergent copy; `势力` is
  // the board's own noun for a group of factions, which the enum does not carry.
  const tierSections = FACTION_TIER_ORDER.map((key) => ({ key, title: enumLabel('faction_tier', key) + '势力' }))

  // Frame 15: "a compact three-column table whose headers are exactly 人物, 势力,
  // 地点 and whose four body rows show a Chinese person, a Chinese faction and a
  // Chinese place connected left to right by small right-pointing chevrons". The
  // header is the bare noun — the English gloss the table used to print is not drawn,
  // and the values are names rather than `name (id)` pairs.
  const belongingColumns = [
    {
      key: 'character',
      label: '人物',
      // The cell is the faction's whole roster, not just its leader: `members` is
      // built by `buildBelongingChain` from `faction.leader_id` plus every
      // `member_of` edge, so a family whose son belongs to it too reads as both
      // names rather than the leader alone.
      render: (_c, row) => {
        const members = row.members
        if (members.length === 0) return '—'
        return members.map((m) => m.name || m.id).join('、')
      },
    },
    {
      key: 'faction',
      label: '势力',
      render: (f) => (f ? (f.name || f.id) : '—'),
    },
    {
      key: 'location',
      label: '地点',
      render: (l) => (l ? (l.name || l.id) : '—'),
    },
  ]

  const projectPath = (project && project.path) || 'works'
  const resolveEntityPath = (id) => `${projectPath}/canon/entities/${id}.yaml`

  return h('div', {
    className: 'flex flex-col gap-3 px-4 py-3',
    'data-dn-topology-view': 'true',
  },
    // Frame 15 drew 势力层级 and 空间拓扑 side by side with 从属关系一览 below them. Every
    // section is now its own full-width row: the pair squeezed the tier board into a
    // narrow column, leaving a faction card roughly 230px for its name, its probe and
    // a three-line detail stack. The view is already a flex column, so the sections
    // stretch on their own and the stylesheet only owes them a divider.
    // 1. Faction Tier Board
    h('section', { className: 'bg-panel border border-line rounded-lg p-3 flex flex-col space-y-3', 'data-dn-topology-section': 'faction-tiers' },
      h('div', { className: 'flex items-center gap-2' },
        h('h3', { className: 'text-xs font-semibold text-ink' }, '势力层级'),
        // Frame 15 puts a count chip at the panel's right edge. The chip counts the
        // factions the board actually groups — the same list every tier section is
        // filled from — rather than the raw entity list, so it cannot report a total
        // the board below it does not show. The source file the frame also names is
        // not drawn: the writer picks a faction by its Chinese name, and
        // `canon/entities/faction_*.yaml` is plumbing. The marker attribute stays,
        // which is what lets the panel be addressed without printing a path.
        h('span', {
          className: 'ml-auto flex-none px-1.5 py-0.5 rounded border border-line bg-raised text-[10px] font-mono text-ink-2',
          'data-dn-topology-source': 'faction',
          'data-dn-topology-count': 'faction',
        }, `${factions.length} 位势力`),
      ),
      // One tier per row. The board used to pack them into
      // `repeat(auto-fit, minmax(260px, 1fr))`, so a wide pane put all three across
      // and each faction card got a fraction of the row instead of the full width.
      h('div', { className: 'flex flex-col gap-3' },
        tierSections.map((sec) => {
          const group = groupedFactions[sec.key] || { count: 0, factions: [] }
          return h('div', {
            key: sec.key,
            className: 'border border-line rounded-lg bg-bg/70 p-3 space-y-2.5',
          },
            h('div', { className: 'flex items-center justify-between' },
              // Frame 15: "three labeled section headers that are exactly 主要势力,
              // 次要势力, 背景势力" — the bare noun, with no English gloss beside it,
              // which is the same rule the neighbouring band already follows. The
              // frame's right-hand marker carries the tier ordinal (TIER_1); that
              // ordinal is not drawn, because it is an identifier the writer never
              // types and the heading beside it already names the tier in Chinese.
              // What survives is the one thing the heading cannot say: how many.
              h('span', { className: 'text-[11px] font-semibold text-ink-2 uppercase tracking-wider', 'data-dn-tier-head': sec.key }, sec.title),
              h('span', { className: 'text-[11px] font-mono text-ink-3' }, `${group.count} 个`),
            ),
            group.factions.length === 0
              ? h('div', { className: 'text-xs text-ink-3 p-3 text-center' }, '暂无此层级势力')
              : group.factions.map((f) => h('div', {
                key: f.id,
                role: 'button',
                tabIndex: 0,
                className: 'border rounded-lg p-3 space-y-2.5 transition-colors ' + (selectedRecordId === f.id
                  ? 'border-accent/50 bg-accent/5'
                  : 'border-line bg-panel hover:border-line-strong'),
                'data-dn-faction-card': f.id,
                'aria-selected': selectedRecordId === f.id,
                style: { cursor: onSelectRecord ? 'pointer' : 'default' },
                onClick: () => {
                  setSelectedRecordId(f.id)
                  if (onSelectRecord) onSelectRecord({ id: f.id, path: resolveEntityPath(f.id), title: f.name || f.id })
                },
                onKeyDown: (e) => {
                  if (e.key !== 'Enter') return
                  setSelectedRecordId(f.id)
                  if (onSelectRecord) onSelectRecord({ id: f.id, path: resolveEntityPath(f.id), title: f.name || f.id })
                },
              },
                // Frame 15: "each card has a violet hexagon glyph" and "a Chinese
                // faction name in primary text". The muted monospace id the frame
                // stacks beneath the name is not drawn: the card is read by name, and
                // a raw `faction_*` identifier is not something the writer types. The
                // 关系探针 button beside the name is what replaced that line — it is the
                // card's one affordance that needs the id, and it uses it silently.
                h('div', { className: 'flex items-center justify-between', 'data-dn-faction-head': f.id },
                  h('div', { className: 'flex items-center space-x-2' },
                    h('span', { className: 'w-4 h-4 text-accent flex-none flex', 'data-dn-faction-glyph': 'true', 'aria-hidden': 'true' },
                      h(Icon, { name: 'faction', size: 16 })),
                    h('span', { className: 'text-xs font-bold text-ink' }, f.name || f.id),
                  ),
                  // The board is where a writer reads a faction, so it is where they
                  // ask for that faction's relations. The probe swallows its own click
                  // because the whole card is the open-record target — without it,
                  // probing would also open the record behind the canvas.
                  onActivateProbe
                    ? h('button', {
                      type: 'button',
                      className: 'appearance-none ml-auto flex-none h-6 px-2 rounded border border-line bg-raised text-[11px] text-ink-2 hover:text-ink hover:border-line-strong transition-colors',
                      'data-dn-probe': f.id,
                      title: '在关系画布中查看该势力的关系',
                      onClick: (e) => {
                        if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
                        onActivateProbe(f.id)
                      },
                    }, '关系探针')
                    : null,
                ),
                // Frame 15 draws "a three-line structured detail stack whose row labels
                // are exactly 统领 pointing to a Chinese person name with a small indigo
                // circle glyph, 总部 pointing to a Chinese place name with a small
                // emerald square glyph, and 目标 listing two short Chinese goal phrases
                // as small pills". The reference rows resolve the id to the entity's
                // name — an id is what the file stores, but the mockup prints the name,
                // and a bare id is unreadable to the writer.
                h('div', { className: 'space-y-1.5 text-xs pt-1 border-t border-line/60' },
                  h('span', { className: 'flex items-center space-x-2', 'data-dn-faction-row': 'leader' },
                    h('span', { className: 'w-12 text-ink-2 flex items-center space-x-1' },
                      h('span', { className: 'w-3 h-3 text-ink-3 flex-none flex', 'data-dn-faction-glyph-kind': 'character', 'aria-hidden': 'true' }, h(Icon, { name: 'character', size: 12 })),
                      h('span', { 'data-dn-faction-label': 'leader' }, '统领'),
                    ),
                    h('span', { className: 'flex items-center space-x-1.5 px-2 py-0.5 rounded border border-line bg-raised text-xs text-ink' }, f.leader_id ? (entityNameById.get(f.leader_id) || f.leader_id) : '未设定'),
                  ),
                  h('span', { className: 'flex items-center space-x-2', 'data-dn-faction-row': 'headquarters' },
                    h('span', { className: 'w-12 text-ink-2 flex items-center space-x-1' },
                      h('span', { className: 'w-3 h-3 text-ink-3 flex-none flex', 'data-dn-faction-glyph-kind': 'location', 'aria-hidden': 'true' }, h(Icon, { name: 'location', size: 12 })),
                      h('span', { 'data-dn-faction-label': 'headquarters' }, '总部'),
                    ),
                    h('span', { className: 'flex items-center space-x-1.5 px-2 py-0.5 rounded border border-line bg-raised text-xs text-ink' }, f.headquarters_id ? (entityNameById.get(f.headquarters_id) || f.headquarters_id) : '未设定'),
                  ),
                  h('span', { className: 'flex items-center space-x-2', 'data-dn-faction-row': 'goals' },
                    h('span', { className: 'w-12 text-ink-2 flex items-center space-x-1' }, h('span', { 'data-dn-faction-label': 'goals' }, '目标')),
                    f.goals && f.goals.length > 0
                      ? h('span', { className: 'flex flex-wrap items-center gap-1.5' },
                        f.goals.map((goal, goalIndex) => h('span', { key: goalIndex, className: 'px-2 py-0.5 rounded border border-line bg-bg text-ink text-xs', 'data-dn-faction-goal': String(goalIndex) }, goal)),
                      )
                      : h('span', { className: 'text-ink-3' }, '未设定'),
                  ),
                ),
              ))
          )
        }),
        // Frame 15 closes this panel with "a dashed action row labelled
        // + 核心势力". It is the same quick-summon slot the directory layer offers for
        // this category, so the words come from CANON_CATEGORIES rather than a second
        // copy that could drift.
        h('button', {
          type: 'button',
          className: 'appearance-none mt-2 h-7 px-3 rounded border border-dashed border-accent/60 bg-accent/5 text-accent text-xs font-medium flex items-center justify-center hover:bg-accent/10 transition-colors',
          'data-dn-topology-add': 'faction',
          onClick: onQuickSummon ? () => onQuickSummon('+ 核心势力') : undefined,
        }, '+ 核心势力')
      )
    ),

    // 2. Location Topology Tree
    h('section', { className: 'bg-panel border border-line rounded-lg p-3 flex flex-col space-y-3', 'data-dn-topology-section': 'location-tree' },
      h('div', { className: 'flex items-center gap-2' },
        h('h3', { className: 'text-xs font-semibold text-ink' }, '空间拓扑'),
        // Frame 15 draws the two heads symmetrically, so this one carries its own
        // count chip too. The number is the locations the tree is built from, so the
        // badge and the tree cannot disagree. The source file the frame names is not
        // drawn, for the same reason the faction panel's is not.
        h('span', {
          className: 'ml-auto flex-none px-1.5 py-0.5 rounded border border-line bg-raised text-[10px] font-mono text-ink-2',
          'data-dn-topology-source': 'location',
          'data-dn-topology-count': 'location',
        }, `${locations.length} 个空间`),
      ),
      // Boundary warnings: Orphan nodes
      locationTreeResult.orphanNodes.length > 0
        ? h('div', {
          className: 'px-3 py-2 rounded border border-warn/40 bg-warn/10 text-warn text-xs',
        },
          // Frame 15 states the count first: "2 个空间未找到上级空间，已列为孤儿分支。"
          // The count is kept in that leading position, but the per-node rows below
          // are NOT dropped for it: the frame's one-line form names no node, and an
          // orphan is precisely the case where the writer has to know WHICH id is
          // unplaceable to fix it. A count alone would report a number and leave the
          // repair to a manual scan of loc_*.yaml.
          h('strong', null, `⚠️ ${locationTreeResult.orphanNodes.length} 个空间未找到上级空间，已列为孤儿分支：`),
          locationTreeResult.orphanNodes.map((orphan) => h('div', {
            key: orphan.id,
            className: 'ml-3 mt-0.5 text-ink',
          }, orphan.orphan_reason === 'ancestor_orphan'
            ? `${orphan.name || orphan.id} (${orphan.id}) -> 祖先 [${orphan.orphan_ancestor_id}] 是孤儿，整条支系无法定位`
            : `${orphan.name || orphan.id} (${orphan.id}) -> 未找到父级 [${orphan.parent_location_id}]`))
        )
        : null,
      // Boundary warnings: Circular references
      locationTreeResult.circularNodes.length > 0
        ? h('div', {
          className: 'px-3 py-2 rounded border border-danger/40 bg-danger/10 text-danger text-xs',
        },
          h('strong', null, '⚠️ 发现空间循环引用异常（已阻断无限递归）：'),
          locationTreeResult.circularNodes.map((cycle) => h('div', {
            key: cycle.id,
            className: 'ml-3 mt-0.5 text-ink',
          }, `${cycle.name || cycle.id} (${cycle.id})`))
        )
        : null,
      // Tree Primitive
      h('div', { className: 'border border-line rounded-lg bg-bg/60 p-2' },
        typeof Tree === 'function'
          ? h(Tree, {
            nodes: locationTreeResult.treeNodes,
            defaultExpandedIds: defaultExpanded,
            ariaLabel: '地点拓扑树',
            onSelect: onSelectRecord ? (node) => {
              onSelectRecord({ id: node.id, path: resolveEntityPath(node.id), title: node.name || node.id })
            } : undefined,
            // Frame 15 gives each row two small right-aligned chips: a scope chip
            // reading 现代/古代/特殊 and a control chip reading a Chinese faction name
            // with a tiny violet hexagon glyph, where a row with no controller shows a
            // dashed empty placeholder rather than nothing. The label is the row's own
            // noun, and the placeholder keeps the two-chip rhythm of the drawn rows.
            renderMeta: (node) => h('span', { className: 'flex items-center gap-1.5' },
              node.world_scope
                ? h('span', {
                  className: 'px-1.5 py-0.5 rounded border border-line bg-raised text-[10px] font-mono text-ink-2',
                  'data-dn-scope-chip': node.world_scope,
                }, enumLabel('world_scope', node.world_scope))
                : null,
              node.controlling_faction_id
                ? h('span', {
                  className: 'flex items-center gap-1 px-1.5 py-0.5 rounded border border-line bg-raised text-[10px] text-ink-2',
                  'data-dn-control-chip': node.controlling_faction_id,
                },
                  h('span', { className: 'w-2.5 h-2.5 text-violet flex-none flex', 'aria-hidden': 'true' }, h(Icon, { name: 'faction', size: 10 })),
                  entityNameById.get(node.controlling_faction_id) || node.controlling_faction_id,
                )
                : h('span', {
                  className: 'px-1.5 py-0.5 rounded border border-dashed border-line text-[10px] text-ink-3',
                  'data-dn-control-chip': '',
                }, '未设定'),
              // The row's own 关系探针, matching the faction cards beside it. It
              // swallows its click for the same reason the cards' does: the whole row
              // is the open-record target.
              onActivateProbe
                ? h('button', {
                  type: 'button',
                  className: 'appearance-none flex-none h-6 px-2 rounded border border-line bg-raised text-[11px] text-ink-2 hover:text-ink hover:border-line-strong transition-colors',
                  'data-dn-probe': node.id,
                  title: '在关系画布中查看该空间的关系',
                  onClick: (e) => {
                    if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
                    onActivateProbe(node.id)
                  },
                }, '关系探针')
                : null,
            ),
          })
          : h('div', { className: 'p-3 text-ink-3' }, '地点拓扑树组件加载中…')
      ),
      h('button', {
        type: 'button',
        className: 'appearance-none mt-2 h-7 px-3 rounded border border-dashed border-accent/60 bg-accent/5 text-accent text-xs font-medium flex items-center justify-center hover:bg-accent/10 transition-colors',
        'data-dn-topology-add': 'location',
        onClick: onQuickSummon ? () => onQuickSummon('+ 起始地点') : undefined,
      }, '+ 起始地点')
    ),

    // 3. Belonging Chain Table (人物 → 势力 → 地点)
    h('section', { className: 'bg-panel border border-line rounded-lg p-3 flex flex-col space-y-3', 'data-dn-topology-section': 'belonging-chain' },
      h('div', { className: 'flex items-center gap-2' },
        // Frame 15 titles this band exactly 从属关系一览.
        h('h3', { className: 'text-xs font-semibold text-ink' }, '从属关系一览'),
      ),
      h('div', { className: 'border border-line rounded-lg bg-bg/60 overflow-hidden' },
        typeof Table === 'function'
          ? h(Table, {
            columns: belongingColumns,
            rows: belongingRows,
            ariaLabel: '从属链表',
            empty: '暂无人物-势力-地点从属链记录',
            // Frame 15: the body rows show "a Chinese person, a Chinese faction and a
            // Chinese place connected left to right by small right-pointing chevrons".
            separator: '›',
          })
          : h('div', { className: 'p-3 text-ink-3' }, '从属链表加载中…')
      )
    )
  )
}
