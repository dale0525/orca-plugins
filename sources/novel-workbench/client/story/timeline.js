// Novel Workbench workbench — Chapter Timeline data projection fragment.
//
// Pure functional projection of StoryIndex into chapter timeline axis,
// relationship changes, and foreshadowing progression markers. No React, no side effects.

/**
 * Project chapter timeline data (axis, relationship changes, and foreshadowing markers).
 *
 * @param {object} index - StoryIndex object.
 * @returns {{
 *   unavailable: { reason: string, howToComplete: string }|null,
 *   chapters: Array<{ ordinal: number, title: string, path: string|null }>,
 *   relations: Array<{
 *     ordinal: number,
 *     from: string,
 *     to: string,
 *     fromLabel: string,
 *     toLabel: string,
 *     label: string,
 *     change: string,
 *     type: string|null,
 *     sentiment: string|null,
 *     strength: number|null,
 *   }>,
 *   threads: Array<{
 *     threadId: string,
 *     label: string,
 *     priority: string|null,
 *     state: string|null,
 *     markers: Array<{ ordinal: number, action: string, description: string }>,
 *   }>,
 * }}
 */
function buildChapterTimeline(index) {
  // Missing index or non-array chapters means the workspace data is completely unloaded
  if (!index || !Array.isArray(index.chapters)) {
    return {
      unavailable: {
        reason: '作品数据未加载，章节时间线暂不可用。',
        howToComplete: '请确保作品数据索引已成功构建。',
      },
      chapters: [],
      relations: [],
      threads: [],
    }
  }

  // Check completeness gating: report why timeline is blocked if explicitly flagged,
  // but still compute and return partial projections so views can show existing context
  let unavailable = null
  const completenessItems = Array.isArray(index.completeness && index.completeness.items)
    ? index.completeness.items
    : null

  if (completenessItems) {
    const blockedItem = completenessItems.find(
      (item) => item && item.present === false && Array.isArray(item.blocks) && item.blocks.includes('timeline'),
    )
    if (blockedItem) {
      unavailable = {
        reason: blockedItem.reason || '作品缺少必要数据，章节时间线暂不可用。',
        howToComplete: blockedItem.howToComplete || '请先补齐相关数据。',
      }
    }
  }

  // Retain only chapters with valid positive integer ordinals to ensure a monotonic timeline axis
  const validChapters = index.chapters
    .filter((ch) => ch && Number.isInteger(ch.ordinal) && ch.ordinal > 0)
    .sort((a, b) => a.ordinal - b.ordinal)

  const chapters = validChapters.map((ch) => ({
    ordinal: ch.ordinal,
    title: String(ch.title || ''),
    path: (typeof ch.path === 'string' && ch.path.length > 0) ? ch.path : null,
  }))

  const entities = (index.entities && typeof index.entities === 'object') ? index.entities : {}

  const relations = []
  for (const ch of validChapters) {
    const events = ch.story_events || ch.storyEvents || {}
    const relChanges = Array.isArray(events.relationship_changes)
      ? events.relationship_changes
      : (Array.isArray(events.relationshipChanges) ? events.relationshipChanges : [])

    for (const rel of relChanges) {
      if (!rel) continue
      const from = String(rel.from || '')
      const to = String(rel.to || '')
      const entFrom = entities[from]
      const entTo = entities[to]
      const fromLabel = (entFrom && entFrom.name) ? String(entFrom.name) : from
      const toLabel = (entTo && entTo.name) ? String(entTo.name) : to
      const label = fromLabel + ' · ' + toLabel
      const change = rel.change != null ? String(rel.change) : ''
      const type = rel.type != null ? String(rel.type) : null
      const sentiment = rel.sentiment != null ? String(rel.sentiment) : null
      const strength = (typeof rel.strength === 'number' && Number.isFinite(rel.strength)) ? rel.strength : null

      relations.push({
        ordinal: ch.ordinal,
        from,
        to,
        fromLabel,
        toLabel,
        label,
        change,
        type,
        sentiment,
        strength,
      })
    }
  }

  const threadRegistry = new Map()
  if (Array.isArray(index.threads)) {
    for (const t of index.threads) {
      if (t && t.id) {
        threadRegistry.set(String(t.id), t)
      }
    }
  }

  // Track thread discovery order and per-chapter markers
  const threadMap = new Map()

  for (const ch of validChapters) {
    const events = ch.story_events || ch.storyEvents || {}
    const fsEvents = Array.isArray(events.foreshadowing)
      ? events.foreshadowing
      : (Array.isArray(events.foreshadowingEvents) ? events.foreshadowingEvents : [])

    for (const ev of fsEvents) {
      if (!ev) continue
      const rawThreadId = ev.thread_id || ev.threadId || ev.id
      if (!rawThreadId) continue
      const threadId = String(rawThreadId)

      let threadRecord = threadMap.get(threadId)
      if (!threadRecord) {
        threadRecord = {
          firstOrdinal: ch.ordinal,
          markersByOrdinal: new Map(),
        }
        threadMap.set(threadId, threadRecord)
      }

      // Overwrite existing marker in the same chapter to collapse duplicate actions onto one point
      threadRecord.markersByOrdinal.set(ch.ordinal, {
        ordinal: ch.ordinal,
        action: String(ev.action || ''),
        description: ev.description != null ? String(ev.description) : '',
      })
    }
  }

  const threads = Array.from(threadMap.entries()).map(([threadId, record]) => {
    const reg = threadRegistry.get(threadId)
    const label = (reg && reg.title) ? String(reg.title) : threadId
    const priority = (reg && reg.priority != null) ? String(reg.priority) : null
    const state = (reg && reg.state != null) ? String(reg.state) : null
    const markers = Array.from(record.markersByOrdinal.values()).sort((a, b) => a.ordinal - b.ordinal)

    return {
      threadId,
      label,
      priority,
      state,
      markers,
      firstOrdinal: record.firstOrdinal,
    }
  })

  // Order threads by earliest chapter appearance first, tie-breaking by threadId for reproducibility
  threads.sort((a, b) => {
    if (a.firstOrdinal !== b.firstOrdinal) {
      return a.firstOrdinal - b.firstOrdinal
    }
    return a.threadId.localeCompare(b.threadId)
  })

  // Strip internal firstOrdinal helper before returning
  const resultThreads = threads.map(({ firstOrdinal, ...thread }) => thread)

  return {
    unavailable,
    chapters,
    relations,
    threads: resultThreads,
  }
}

/**
 * Map a five-stage foreshadowing action to its display glyph.
 *
 * @param {string} action - action keyword.
 * @returns {string} display symbol.
 */
function timelineActionMark(action) {
  if (action === 'plant') return '○'
  if (action === 'advance') return '◇'
  if (action === 'escalate') return '◆'
  if (action === 'trigger') return '●'
  if (action === 'resolve') return '★'
  return '○'
}

/**
 * Map a five-stage foreshadowing action to its localized Chinese label.
 *
 * @param {string} action - action keyword.
 * @returns {string} Chinese label or original string fallback.
 */
function timelineActionLabel(action) {
  if (action === 'plant') return '埋设'
  if (action === 'advance') return '推进'
  if (action === 'escalate') return '升级'
  if (action === 'trigger') return '触发'
  if (action === 'resolve') return '回收'
  return action != null ? String(action) : ''
}
