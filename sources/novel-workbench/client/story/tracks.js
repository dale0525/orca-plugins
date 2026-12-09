// Novel Workbench workbench — Foreshadowing Subway Tracks client fragment.
//
// Pure geometry over StoryIndex and Canvas Layout: places foreshadowing
// tracks into a horizontal band below the chapter columns, aligning markers
// to chapter node centers and strictly avoiding cross-column lines.

const TRACK_BAND_GAP = 48

const TRACK_ROW_HEIGHT = 28


/**
 * Build track bands below chapter columns from StoryIndex and canvas layout.
 *
 * @param {object} index - StoryIndex object.
 * @param {object} layout - canvas layout object with nodes, groups, bounds.
 * @param {object} [options] - layout options.
 * @param {number} [options.dormantThreshold=100] - dormant threshold.
 * @returns {{
 *   unavailable: {reason: string, howToComplete: string}|null,
 *   bandTop: number,
 *   bandHeight: number,
 *   bands: Array<{
 *     threadId: string,
 *     label: string,
 *     priority: string,
 *     status: string,
 *     overdue: boolean,
 *     open: boolean,
 *     registered: boolean,
 *     markers: Array<{ ordinal: number, kind: 'add'|'advance'|'resolve', x: number, y: number, title: string }>,
 *     segments: Array<{ x1: number, y1: number, x2: number, y2: number }>,
 *   }>
 * }}
 */
function buildTrackBands(index, layout, options) {
  // Check completeness: if required items blocking tracks are missing
  const completenessItems = Array.isArray(index && index.completeness && index.completeness.items)
    ? index.completeness.items
    : null

  if (completenessItems) {
    const blockedItem = completenessItems.find(
      (item) => item && item.present === false && Array.isArray(item.blocks) && item.blocks.includes('tracks'),
    )
    if (blockedItem) {
      return {
        unavailable: {
          reason: blockedItem.reason || '作品缺少必要数据，伏笔轨道暂不可用。',
          howToComplete: blockedItem.howToComplete || '请先补齐相关数据。',
        },
        bandTop: 0,
        bandHeight: 0,
        bands: [],
      }
    }
  }

  if (!index) {
    return {
      unavailable: {
        reason: '作品数据未加载，伏笔轨道暂不可用。',
        howToComplete: '请确保作品数据索引已成功构建。',
      },
      bandTop: 0,
      bandHeight: 0,
      bands: [],
    }
  }

  const layoutNodes = Array.isArray(layout && layout.nodes) ? layout.nodes : []

  // Collect chapter nodes and map by ordinal
  const chapterNodeByOrdinal = new Map()
  let maxChapterBottom = 0

  for (const node of layoutNodes) {
    if (!node || node.kind !== 'chapter') continue
    const bottom = (Number(node.y) || 0) + (Number(node.height) || 0)
    if (bottom > maxChapterBottom) {
      maxChapterBottom = bottom
    }
    const ord = (node.meta && typeof node.meta.ordinal === 'number')
      ? node.meta.ordinal
      : (typeof node.ordinal === 'number' ? node.ordinal : null)
    if (ord != null && !chapterNodeByOrdinal.has(ord)) {
      chapterNodeByOrdinal.set(ord, node)
    }
  }

  if (maxChapterBottom === 0 && layout && layout.bounds && typeof layout.bounds.maxY === 'number') {
    maxChapterBottom = layout.bounds.maxY
  }

  const bandTop = maxChapterBottom + TRACK_BAND_GAP

  // Determine column bands from chapter nodes.
  // Chapters in the same column share node.x and node.width (or volumeIndex).
  // Each column band spans [left, right].
  const columnMap = new Map()
  for (const [, node] of chapterNodeByOrdinal.entries()) {
    const left = Number(node.x) || 0
    const width = Number(node.width) || 0
    const right = left + width
    if (!columnMap.has(left)) {
      columnMap.set(left, { left, right })
    } else {
      const col = columnMap.get(left)
      if (right > col.right) col.right = right
    }
  }

  // Sort columns by horizontal coordinate
  const columns = Array.from(columnMap.values()).sort((a, b) => a.left - b.left)

  function getColumnIndex(node) {
    if (!node) return -1
    const nx = Number(node.x) || 0
    return columns.findIndex((col) => col.left === nx)
  }

  const threads = Array.isArray(index.threads) ? index.threads : []
  const chapterCount = Number(index.chapter_count) || (Array.isArray(index.chapters) ? index.chapters.length : 0)
  // Same two-unit rule the radar applies: the chapter ordinal is exact and
  // decides when stated; the volume ordinal is the coarser planning unit and only
  // applies on its own. `null` (nothing written yet, or an older index) leaves the
  // volume rule inert rather than guessing a cursor.
  const currentVolume = typeof index.current_volume_ordinal === 'number' ? index.current_volume_ordinal : null

  const bands = []

  threads.forEach((thread, bandIndex) => {
    if (!thread) return

    const threadId = String(thread.id || '')
    const label = String(thread.title || thread.text || thread.id || '')
    const priority = String(thread.priority || 'medium')
    const state = String(thread.state || 'planted')
    const status = state
    const registered = thread.known !== false && thread.registered !== false
    const open = state !== 'resolved'
    const targetPayoff = typeof thread.expected_before_chapter === 'number'
      ? thread.expected_before_chapter
      : (typeof thread.targetPayoffChapter === 'number' ? thread.targetPayoffChapter : null)
    const targetPayoffVolume = typeof thread.expected_before_volume === 'number'
      ? thread.expected_before_volume
      : null
    const overdue = open && (
      (targetPayoff != null && targetPayoff < chapterCount)
      || (targetPayoff == null && targetPayoffVolume != null && currentVolume != null && targetPayoffVolume < currentVolume)
    )

    const rowY = bandTop + bandIndex * TRACK_ROW_HEIGHT + TRACK_ROW_HEIGHT / 2

    const events = Array.isArray(thread.events) ? thread.events : []
    const markersMap = new Map()

    const firstPlanted = typeof thread.first_planted_ordinal === 'number'
      ? thread.first_planted_ordinal
      : (typeof thread.first_planted_chapter === 'number'
        ? thread.first_planted_chapter
        : (typeof thread.introducedChapter === 'number' ? thread.introducedChapter : null))

    const resolvedChapter = typeof thread.resolved_ordinal === 'number'
      ? thread.resolved_ordinal
      : (typeof thread.resolved_chapter === 'number'
        ? thread.resolved_chapter
        : (typeof thread.resolvedChapter === 'number' ? thread.resolvedChapter : null))

    if (events.length > 0) {
      for (const ev of events) {
        if (!ev) continue
        const ord = typeof ev.chapter_ordinal === 'number'
          ? ev.chapter_ordinal
          : (typeof ev.ordinal === 'number' ? ev.ordinal : null)
        if (ord == null) continue
        const node = chapterNodeByOrdinal.get(ord)
        if (!node) continue // If unmounted, skip rather than guessing

        const x = (Number(node.x) || 0) + (Number(node.width) || 0) / 2
        const kind = (ev.action === 'resolve')
          ? 'resolve'
          : ((ev.action === 'plant' || ev.action === 'add') ? 'add' : 'advance')
        const title = String(ev.description || ev.text || label)
        markersMap.set(ord, { ordinal: ord, kind, x, y: rowY, title })
      }

      // If firstPlanted or resolvedChapter exists and no marker yet, add if node mounted
      if (typeof firstPlanted === 'number' && !markersMap.has(firstPlanted)) {
        const node = chapterNodeByOrdinal.get(firstPlanted)
        if (node) {
          markersMap.set(firstPlanted, {
            ordinal: firstPlanted,
            kind: 'add',
            x: (Number(node.x) || 0) + (Number(node.width) || 0) / 2,
            y: rowY,
            title: label,
          })
        }
      }
      if (typeof resolvedChapter === 'number' && !markersMap.has(resolvedChapter)) {
        const node = chapterNodeByOrdinal.get(resolvedChapter)
        if (node) {
          markersMap.set(resolvedChapter, {
            ordinal: resolvedChapter,
            kind: 'resolve',
            x: (Number(node.x) || 0) + (Number(node.width) || 0) / 2,
            y: rowY,
            title: label,
          })
        }
      }
    } else {
      // Registry entry with no events: exactly two markers (introduce / resolve),
      // and no invented midpoints. If resolvedChapter is null, one marker only.
      if (typeof firstPlanted === 'number') {
        const node = chapterNodeByOrdinal.get(firstPlanted)
        if (node) {
          markersMap.set(firstPlanted, {
            ordinal: firstPlanted,
            kind: 'add',
            x: (Number(node.x) || 0) + (Number(node.width) || 0) / 2,
            y: rowY,
            title: label,
          })
        }
      }
      if (typeof resolvedChapter === 'number') {
        const node = chapterNodeByOrdinal.get(resolvedChapter)
        if (node) {
          markersMap.set(resolvedChapter, {
            ordinal: resolvedChapter,
            kind: 'resolve',
            x: (Number(node.x) || 0) + (Number(node.width) || 0) / 2,
            y: rowY,
            title: label,
          })
        }
      }
    }

    const markers = Array.from(markersMap.values()).sort((a, b) => a.ordinal - b.ordinal)

    // Compute segments: per-column horizontal runs.
    // If consecutive markers fall in different columns, do NOT draw cross-column line.
    // Emit intra-column runs only.
    const segments = []
    for (let i = 0; i < markers.length - 1; i += 1) {
      const m1 = markers[i]
      const m2 = markers[i + 1]
      const node1 = chapterNodeByOrdinal.get(m1.ordinal)
      const node2 = chapterNodeByOrdinal.get(m2.ordinal)
      const colIdx1 = getColumnIndex(node1)
      const colIdx2 = getColumnIndex(node2)

      if (colIdx1 === -1 || colIdx2 === -1) {
        continue
      }

      if (colIdx1 === colIdx2) {
        // Intra-column between m1 and m2
        if (m1.x !== m2.x) {
          segments.push({
            x1: Math.min(m1.x, m2.x),
            y1: rowY,
            x2: Math.max(m1.x, m2.x),
            y2: rowY,
          })
        }
      } else if (colIdx1 < colIdx2) {
        // Left to right across columns: emit intra-column runs for each spanned column
        // 1. In start column: from m1.x to column right edge
        const c1 = columns[colIdx1]
        if (m1.x < c1.right) {
          segments.push({ x1: m1.x, y1: rowY, x2: c1.right, y2: rowY })
        }
        // 2. Intermediate columns: span the full column
        for (let k = colIdx1 + 1; k < colIdx2; k += 1) {
          const ck = columns[k]
          segments.push({ x1: ck.left, y1: rowY, x2: ck.right, y2: rowY })
        }
        // 3. In end column: from column left edge to m2.x
        const c2 = columns[colIdx2]
        if (c2.left < m2.x) {
          segments.push({ x1: c2.left, y1: rowY, x2: m2.x, y2: rowY })
        }
      } else {
        // Right to left (colIdx1 > colIdx2)
        const c1 = columns[colIdx1]
        if (c1.left < m1.x) {
          segments.push({ x1: c1.left, y1: rowY, x2: m1.x, y2: rowY })
        }
        for (let k = colIdx2 + 1; k < colIdx1; k += 1) {
          const ck = columns[k]
          segments.push({ x1: ck.left, y1: rowY, x2: ck.right, y2: rowY })
        }
        const c2 = columns[colIdx2]
        if (m2.x < c2.right) {
          segments.push({ x1: m2.x, y1: rowY, x2: c2.right, y2: rowY })
        }
      }
    }

    bands.push({
      threadId,
      label,
      priority,
      state,
      status,
      overdue,
      open,
      registered,
      markers,
      segments,
    })
  })

  const bandHeight = bands.length * TRACK_ROW_HEIGHT

  return {
    unavailable: null,
    bandTop,
    bandHeight,
    bands,
  }
}

/**
 * Compute active and dimmed keys for solo highlight mode.
 *
 * @param {Array<{threadId: string}>} bands - track bands.
 * @param {string|null|undefined} threadId - target threadId to solo.
 * @returns {{
 *   soloThreadId: string|null,
 *   activeKeys: string[],
 *   dimmedKeys: string[],
 * }}
 */
function soloHighlight(bands, threadId) {
  const allKeys = Array.isArray(bands)
    ? bands.map((b) => b && b.threadId).filter(Boolean)
    : []

  if (!threadId) {
    return {
      soloThreadId: null,
      activeKeys: allKeys,
      dimmedKeys: [],
    }
  }

  const strId = String(threadId)
  return {
    soloThreadId: strId,
    activeKeys: [strId],
    dimmedKeys: allKeys.filter((key) => key !== strId),
  }
}
