// Novel Workbench workbench — Relations Canvas Stage (S3, S6).
//
// Dual-mode canvas for character / faction / location / item / technique relations:
// 1. Full topology network graph (RelationsGraphView)
// 2. Chronological relationship evolution by chapter (D4, D8, S6)

/**
 * Pure function to flatten the projected relationship history into one list.
 *
 * Reads `index.relation_states`, not `index.chapters`. The chapter list only carries
 * prose that was cut into chapters, so a work that writes its prose per event (every
 * new work, and every migrated one) had its whole relationship history read as empty
 * here while the ledger had it all along. The projection is the join, and it already
 * knows each row's seat — a chapter number when there is one, and the unit plus event
 * when there is not.
 *
 * @param {object} relationStates - `index.relation_states`, keyed by pair.
 * @returns {Array<object>} list of normalized relationship change entries.
 */
function collectRelationChanges(relationStates = {}) {
  const changes = []
  const states = relationStates && typeof relationStates === 'object' ? relationStates : {}
  for (const state of Object.values(states)) {
    if (!state || !Array.isArray(state.changes)) continue
    for (const rc of state.changes) {
      if (!rc || !rc.from || !rc.to) continue
      changes.push({
        // Kept for the chip that opens a chapter; null for an event-written row,
        // which has no chapter to open and says where it is instead.
        chapterOrdinal: Number.isInteger(rc.chapter_ordinal) ? rc.chapter_ordinal : null,
        chapterTitle: rc.kind === 'chapter' ? '' : String(rc.unit_id || ''),
        where: String(rc.where || ''),
        path: String(rc.path || ''),
        from: rc.from,
        to: rc.to,
        change: rc.text || '',
        type: rc.type || null,
        sentiment: rc.sentiment || null,
        strength: rc.strength || null,
      })
    }
  }
  // The projection is ordered per pair; the list is read as one timeline, so it is
  // re-sorted by seat across pairs. A chapter sorts after the events of its position.
  changes.sort((a, b) => {
    const left = a.chapterOrdinal ?? 0
    const right = b.chapterOrdinal ?? 0
    if (left !== right) return left - right
    return a.where.localeCompare(b.where)
  })
  return changes
}

/**
 * RelationsCanvasView — Dedicated stage view for relation network and chapter evolution.
 *
 * @param {{sessionId: string, project: object, onOpenChapter?: Function,
 *   initialEntityId?: string|null, onInitialEntityIdConsumed?: Function,
 *   onOpenEntityDetail?: Function}} props
 * @returns {object} React element.
 */
function RelationsCanvasView({ sessionId, project, onOpenChapter, initialEntityId = null, onInitialEntityIdConsumed, onOpenEntityDetail }) {
  const projectPath = project ? project.path : null
  const [viewMode, setViewMode] = React.useState('graph') // 'graph' | 'changes'
  const [relations, setRelations] = React.useState([])
  // D4 asks the writer to pick something before the history unfolds. The pick is
  // either one object or one relation — "how did 沈砚 and 林小满 move" is a
  // different question from "what did 沈砚 do", and only the pair answers it.
  const [selectedEntityId, setSelectedEntityId] = React.useState(null)
  const [selectedPair, setSelectedPair] = React.useState(null)
  const [loading, setLoading] = React.useState(false)
  // The 关系探针 hand-off is latched here as well as consumed upward. Reading
  // `canon/relations.yaml` swaps the whole body for the loading branch, which unmounts
  // 全景图谱 and throws away the seed it was given; clearing the caller's focus on the
  // same commit left the remounted graph with `null`, so the probe switched the stage
  // but landed on no node. The latch lives with this instance, which the stage unmounts
  // when the writer leaves, so a later visit still re-selects nothing.
  const [probeSeed, setProbeSeed] = React.useState(initialEntityId)

  // One spelling of the file both the fetch and the graph's open-form route use.
  const relationsFilePath = (projectPath ? projectPath + '/' : '') + 'canon/relations.yaml'
  const summary = (project && project.bible_summary) || {}
  const allEntities = summary.entities || []
  // The work list's chapters carry no `story_events` — only the story index does.
  // Reading the list here would leave 关系演变 permanently empty, so the index is
  // fetched and its `relation_states` is what the change list is built from. It is
  // the ledger's own join, so it covers prose written per event as well as per
  // chapter; reading `index.chapters` only ever saw the latter.
  const [indexRelationStates, setIndexRelationStates] = React.useState(null)
  // Kept apart from the states: an index that failed to load and an index with no
  // changes both leave the list empty, and only the error tells them apart.
  const [indexError, setIndexError] = React.useState('')

  const entityNameMap = React.useMemo(() => {
    const map = new Map()
    for (const ent of allEntities) {
      if (ent && typeof ent.id === 'string') {
        map.set(ent.id, ent.name || ent.title || ent.id)
      }
    }
    return map
  }, [allEntities])

  const nameOf = React.useCallback((id) => entityNameMap.get(id) || id, [entityNameMap])

  // The 关系探针 button in the Canon drawer sends the writer here with one entity
  // already chosen. It arrives as an initial value rather than as state the caller
  // owns, so it is consumed once and cleared upward — otherwise a later visit would
  // silently re-select an entity nobody asked about. The pick is an object id, which
  // is what 关系演变 filters on; 全景图谱 receives the same id as its highlighted node.
  React.useEffect(() => {
    if (!initialEntityId) return
    setProbeSeed(initialEntityId)
    setSelectedEntityId(initialEntityId)
    setSelectedPair(null)
    if (typeof onInitialEntityIdConsumed === 'function') onInitialEntityIdConsumed()
  }, [initialEntityId, onInitialEntityIdConsumed])

  React.useEffect(() => {
    if (!projectPath) return undefined
    let cancelled = false
    // The registered relations come from the file the writer edits; the change
    // history comes from the index's `relation_states`, which is the ledger's join
    // of every prose unit — chapters and events alike.
    setIndexError('')
    fetchStoryIndex(sessionId, projectPath)
      .then((value) => {
        if (cancelled) return
        const states = value && value.relation_states && typeof value.relation_states === 'object'
          ? value.relation_states
          : {}
        setIndexRelationStates(states)
      })
      .catch((error) => {
        if (cancelled) return
        setIndexRelationStates({})
        setIndexError(String((error && error.message) || error))
      })
    return () => { cancelled = true }
  }, [sessionId, projectPath])

  React.useEffect(() => {
    if (!projectPath) return undefined
    let cancelled = false
    setLoading(true)
    requestJson(sessionId, fileUrl(relationsFilePath), { headers: { accept: 'application/json' } })
      .then(({ value }) => {
        if (!cancelled) {
          if (value && value.data && Array.isArray(value.data.relations)) {
            setRelations(value.data.relations)
          }
          setLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [sessionId, projectPath])

  const allChanges = React.useMemo(
    () => collectRelationChanges(indexRelationStates || {}),
    [indexRelationStates],
  )

  // Filtered changes by the current pick (D4: do not expand all by default).
  // A relation pick is unordered — the same pair reads the same way whichever side
  // the chapter wrote first — so the test accepts either direction.
  const activeChanges = React.useMemo(() => {
    if (selectedPair) {
      return allChanges.filter((c) => (c.from === selectedPair[0] && c.to === selectedPair[1])
        || (c.from === selectedPair[1] && c.to === selectedPair[0]))
    }
    if (!selectedEntityId) return []
    return allChanges.filter((c) => c.from === selectedEntityId || c.to === selectedEntityId)
  }, [allChanges, selectedEntityId, selectedPair])

  // Objects that have changes recorded.
  const entitiesWithChanges = React.useMemo(() => {
    const ids = new Set()
    for (const c of allChanges) {
      if (c.from) ids.add(c.from)
      if (c.to) ids.add(c.to)
    }
    return [...ids].sort()
  }, [allChanges])

  // The pairs that actually moved, so "which relation changed" is answerable
  // without expanding a single object first. Keyed on the sorted pair so one
  // relation is listed once, and labelled with the registered relation's own
  // words when relations.yaml describes that pair.
  const pairsWithChanges = React.useMemo(() => {
    const byPair = new Map()
    for (const c of allChanges) {
      if (!c.from || !c.to) continue
      const key = [c.from, c.to].sort().join('|')
      if (!byPair.has(key)) byPair.set(key, { key, from: c.from, to: c.to, count: 0, label: '' })
      const entry = byPair.get(key)
      entry.count += 1
      if (!entry.label && c.change) entry.label = c.change
    }
    return [...byPair.values()].sort((a, b) => a.key.localeCompare(b.key))
  }, [allChanges])

  // The heading names whichever pick is active; the pair's two ends are both worth
  // naming, because the answer to "how did these two move" is about both of them.
  const selectionTitle = selectedPair
    ? nameOf(selectedPair[0]) + ' ↔ ' + nameOf(selectedPair[1])
    : nameOf(selectedEntityId)



  if (loading) {
    return h('div', { className: 'dn-relations-canvas-stage', 'data-dn-relations-canvas': 'true' },
      h(Empty, { icon: 'info', title: '正在读取关系数据…' }),
    )
  }

  return h('div', {
    className: 'dn-relations-canvas-stage',
    'data-dn-relations-canvas': 'true',
    style: { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', overflow: 'hidden' },
  },
    // Top Bar
    h('div', {
      className: 'dn-relations-canvas-head',
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 16px',
        borderBottom: '1px solid var(--dn-line)',
        background: 'var(--dn-surface)',
        gap: '12px',
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        h(Icon, { name: 'relations', size: 16 }),
        h('span', { style: { fontWeight: 600, fontSize: '14px', color: 'var(--dn-ink)' } }, '关系画布'),
        h('span', { className: 'dn-meta', style: { fontSize: '12px' } },
          `共 ${allEntities.length} 个对象 · 登记 ${relations.length} 条关系`,
        ),
      ),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        h('button', {
          type: 'button',
          className: 'dn-btn is-small' + (viewMode === 'graph' ? ' dn-btn-primary' : ''),
          'data-dn-relations-mode': 'graph',
          onClick: () => setViewMode('graph'),
          style: { fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px' },
        }, h(Icon, { name: 'layout', size: 12 }), '全景图谱'),
        h('button', {
          type: 'button',
          className: 'dn-btn is-small' + (viewMode === 'changes' ? ' dn-btn-primary' : ''),
          'data-dn-relations-mode': 'changes',
          onClick: () => setViewMode('changes'),
          style: { fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px' },
        }, h(Icon, { name: 'novel', size: 12 }), '关系演变'),
      ),
    ),
    // Main Body
    h('div', { style: { flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' } },
      viewMode === 'graph'
        ? h(RelationsGraphView, {
          relations,
          allEntities,
          onOpenForm: null,
          // This stage draws all five kinds, not only people, so it must not carry
          // the character-only drawer title inside its own five-kind header.
          title: '关系网络',
          // The probed entity arrives highlighted, so 关系探针 lands on the answer
          // rather than on an undifferentiated graph. Read from the latch, not from the
          // prop: the prop is cleared once the hand-off is consumed, and the graph mounts
          // after that.
          initialSelectedNodeId: probeSeed,
          // The standalone stage has no pane above it to spare, so it opens on the
          // fitted view. The default 150% crop belongs to the drawer, where the
          // writer arrives to inspect one neighbourhood rather than the whole book.
          initialFitToBounds: true,
          // The card's 打开详情页 hands the entity up to the shell, which opens the
          // canvas stage's Focus Drawer on that record.
          onOpenNodeDetail: onOpenEntityDetail,
        })
        : h('div', {
          'data-dn-relations-evolution': 'true',
          style: { display: 'flex', height: '100%', overflow: 'hidden' },
        },
          // Left: Entity selection picker (D4: default state asks user to pick an entity/relation)
          h('div', {
            style: {
              width: '240px',
              borderRight: '1px solid var(--dn-line)',
              background: 'var(--dn-surface-1)',
              overflowY: 'auto',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            },
          },
            h('div', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dn-ink-2)', marginBottom: '4px' } },
              '选择一条关系 (' + pairsWithChanges.length + ')',
            ),
            pairsWithChanges.length === 0
              ? h('div', { className: 'dn-meta', style: { fontSize: '11px', padding: '8px 0' } }, indexError ? '关系数据读取失败' : '章节中尚未记录关系变动')
              : pairsWithChanges.map((pair) => {
                const isSelected = Boolean(selectedPair) && selectedPair.join('|') === pair.key
                return h('button', {
                  key: pair.key,
                  type: 'button',
                  className: 'dn-btn is-small' + (isSelected ? ' dn-btn-primary' : ''),
                  'data-dn-evolution-pair': pair.key,
                  style: {
                    justifyContent: 'flex-start',
                    textAlign: 'left',
                    fontSize: '12px',
                    padding: '6px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: '2px',
                  },
                  onClick: () => {
                    // Store the SORTED key, the same value the button compares against:
                    // keeping the written order here made `isSelected` false forever,
                    // so the button could neither light up nor be switched off.
                    setSelectedPair(isSelected ? null : pair.key.split('|'))
                    setSelectedEntityId(null)
                  },
                },
                  h('span', { style: { fontWeight: 500 } }, nameOf(pair.from) + ' ↔ ' + nameOf(pair.to)),
                  h('span', { className: 'dn-meta', style: { fontSize: '10px' } },
                    pair.label ? pair.label + ' · 变动 ' + pair.count + ' 次' : '变动 ' + pair.count + ' 次'),
                )
              }),
            h('div', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dn-ink-2)', margin: '10px 0 4px' } },
              '或按对象查看 (' + entitiesWithChanges.length + ')',
            ),
            entitiesWithChanges.map((entId) => {
              const isSelected = selectedEntityId === entId
              return h('button', {
                key: entId,
                type: 'button',
                className: 'dn-btn is-small' + (isSelected ? ' dn-btn-primary' : ''),
                'data-dn-evolution-entity': entId,
                style: {
                  justifyContent: 'flex-start',
                  textAlign: 'left',
                  fontSize: '12px',
                  padding: '6px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                },
                onClick: () => {
                  setSelectedEntityId(isSelected ? null : entId)
                  setSelectedPair(null)
                },
              },
                h('span', { style: { fontWeight: 500 } }, nameOf(entId)),
                h('span', { className: 'dn-mono dn-meta', style: { fontSize: '10px', marginLeft: 'auto' } }, entId),
              )
            }),
          ),
          // Right: Evolution Timeline
          h('div', {
            style: { flex: 1, overflowY: 'auto', padding: '20px 24px' },
          },
            indexError
              ? h(Empty, { icon: 'alert', title: '故事索引不可用', hint: indexError })
              : !selectedEntityId && !selectedPair
                ? h(Empty, {
                  icon: 'info',
                  title: '请选择一条关系或一个对象查看演变',
                  hint: '在左侧列表里点一条关系，看它在哪几章被动过；或点一个对象，看它牵涉的全部变动。',
                })
              : activeChanges.length === 0
                ? h(Empty, {
                  icon: 'reference',
                  title: selectionTitle + ' 暂无变动记录',
                  hint: '章节尚未写入这条关系的变化。',
                })
                : h('div', { style: { maxWidth: '720px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--dn-line)', paddingBottom: '10px' } },
                    h('div', { style: { fontSize: '16px', fontWeight: 600, color: 'var(--dn-ink)' } },
                      selectionTitle + ' 关系演变历史',
                    ),
                    h('span', { className: 'dn-meta', style: { fontSize: '12px' } }, `共 ${activeChanges.length} 次变动`),
                  ),
                  activeChanges.map((change, idx) => {
                    // The arrow states the direction the chapter recorded. For a pair
                    // pick both ends are the subject, so the written order is the only
                    // honest reading; for an object pick the arrow points away from it.
                    const dirArrow = selectedPair ? '→' : (change.from === selectedEntityId ? '→' : '←')
                    // Same two label maps the graph uses, read directly: constants.js
                    // is the first fragment in the shared scope, so the guards a
                    // concatenation-order worry would justify do not exist here.
                    const typeLabel = (change.type && (RELATION_TYPE_LABELS[change.type] || change.type)) || null
                    const sentLabel = (change.sentiment && (RELATION_SENTIMENT_LABELS[change.sentiment] || change.sentiment)) || null
                    return h('div', {
                      key: idx,
                      'data-dn-evolution-card': `${change.chapterOrdinal || 0}-${idx}`,
                      style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        padding: '12px 16px',
                        background: 'var(--dn-surface-1)',
                        border: '1px solid var(--dn-line-soft)',
                        borderRadius: 'var(--dn-radius-md)',
                      },
                    },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                          // The chapter is the destination a reader wants next, so the
                          // chip opens it — the stage already injects the opener.
                          change.chapterOrdinal != null && onOpenChapter
                            ? h('button', {
                              type: 'button',
                              className: 'dn-chip',
                              style: { fontWeight: 600, fontSize: '11px', background: 'var(--dn-accent-subtle)', color: 'var(--dn-accent)', cursor: 'pointer' },
                              onClick: () => onOpenChapter(change.chapterOrdinal),
                            }, `第 ${change.chapterOrdinal} 章`)
                            // A row written per event has no chapter to open, so it
                            // shows the seat it does have rather than a fake chapter
                            // number — and it is not a button, because there is
                            // nowhere to go.
                            : h('span', {
                              className: 'dn-chip',
                              style: { fontWeight: 600, fontSize: '11px', background: 'var(--dn-accent-subtle)', color: 'var(--dn-accent)' },
                            }, change.chapterOrdinal != null ? `第 ${change.chapterOrdinal} 章` : (change.where || '正文')),
                          h('span', { style: { fontWeight: 500, fontSize: '13px', color: 'var(--dn-ink)' } }, change.chapterTitle),
                        ),
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                          typeLabel ? h('span', { className: 'dn-chip', style: { fontSize: '10px' } }, typeLabel) : null,
                          sentLabel ? h('span', { className: 'dn-chip', style: { fontSize: '10px' } }, sentLabel) : null,
                          change.strength ? h('span', { className: 'dn-chip', style: { fontSize: '10px' } }, `强度:${change.strength}`) : null,
                        ),
                      ),
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--dn-ink)' } },
                        h('span', { style: { fontWeight: 600 } }, nameOf(change.from)),
                        h('span', { className: 'dn-meta' }, dirArrow),
                        h('span', { style: { fontWeight: 600 } }, nameOf(change.to)),
                        h('span', { style: { marginLeft: '8px', color: 'var(--dn-ink-2)' } }, change.change),
                      ),
                    )
                  }),
                ),
          ),
        ),
    ),
  )
}
