// Novel Workbench workbench — Foreshadowing Radar client fragment.
//
// Pure aggregation over StoryIndex: scans threads for overdue payoffs,
// dormant periods, unregistered references, unadvanced progress, and
// resolution without planting.

const RADAR_DEFAULT_DORMANT_THRESHOLD = 100

/**
 * Build the foreshadowing radar analysis from a StoryIndex.
 *
 * @param {object} index - StoryIndex object.
 * @param {object} [options] - aggregation options.
 * @param {number} [options.dormantThreshold=100] - dormant chapter count threshold.
 * @returns {{
 *   total: number,
 *   resolvedCount: number,
 *   openCount: number,
 *   dormantThreshold: number,
 *   unavailable: {reason: string, howToComplete: string}|null,
 *   entries: Array<{
 *     threadId: string,
 *     text: string,
 *     priority: string,
 *     status: string,
 *     severity: 'high'|'medium'|'low',
 *     codes: string[],
 *     message: string,
 *     introducedChapter: number|null,
 *     lastEventChapter: number|null,
 *     dormantFor: number|null,
 *     targetPayoffChapter: number|null,
 *     expected_before_volume: number|null,
 *   }>,
 *   unregistered: Array<{ id: string, chapters: number[] }>,
 *   byCode: {
 *     overdue: number,
 *     dormant: number,
 *     unregistered: number,
 *     never_advanced: number,
 *     resolve_without_add: number,
 *   }
 * }}
 */
function buildForeshadowingRadar(index, options) {
  const dormantThreshold = (options && typeof options.dormantThreshold === 'number' && options.dormantThreshold > 0)
    ? options.dormantThreshold
    : RADAR_DEFAULT_DORMANT_THRESHOLD

  const byCode = {
    overdue: 0,
    dormant: 0,
    unregistered: 0,
    never_advanced: 0,
    resolve_without_add: 0,
  }

  // Completeness check: when foreshadowing_registry is marked present:false,
  // the radar must not synthesize approximate status from events.
  const completenessItems = Array.isArray(index && index.completeness && index.completeness.items)
    ? index.completeness.items
    : null

  let registryItem = null
  if (completenessItems) {
    registryItem = completenessItems.find((item) => item && item.key === 'foreshadowing_registry')
  }

  if (registryItem && registryItem.present === false) {
    return {
      total: 0,
      resolvedCount: 0,
      openCount: 0,
      dormantThreshold,
      unavailable: {
        reason: registryItem.reason || '作品缺少伏笔登记表，伏笔雷达暂不可用。',
        howToComplete: registryItem.howToComplete || '请在 canon/foreshadowing/ 中创建伏笔定义。',
      },
      entries: [],
      unregistered: [],
      byCode,
    }
  }

  if (!index) {
    return {
      total: 0,
      resolvedCount: 0,
      openCount: 0,
      dormantThreshold,
      unavailable: {
        reason: '作品数据未加载，伏笔雷达暂不可用。',
        howToComplete: '请确保作品数据索引已成功构建。',
      },
      entries: [],
      unregistered: [],
      byCode,
    }
  }

  const rawThreads = Array.isArray(index.threads) ? index.threads : []
  const chapterCount = Number(index.chapter_count) || (Array.isArray(index.chapters) ? index.chapters.length : 0)
  // The volume the work has reached. Absent on indexes built before volume-stated
  // targets existed, and null before the first chapter is written; in both cases
  // the volume rule stays inert rather than guessing a cursor.
  const currentVolume = typeof index.current_volume_ordinal === 'number' ? index.current_volume_ordinal : null

  let resolvedCount = 0
  let openCount = 0

  for (const thread of rawThreads) {
    if (!thread) continue
    if (thread.state === 'resolved') {
      resolvedCount += 1
    } else {
      openCount += 1
    }
  }
  const total = resolvedCount + openCount

  const entries = []
  const unregisteredMap = new Map()

  for (const thread of rawThreads) {
    if (!thread) continue

    const threadId = String(thread.id || '')
    const isRegistered = thread.known !== false && thread.registered !== false
    const state = String(thread.state || 'planted')
    const status = state
    const isResolved = state === 'resolved'
    const title = String(thread.title || thread.text || thread.id || '')
    const priority = String(thread.priority || 'medium')
    const events = Array.isArray(thread.events) ? thread.events : []

    // Collect unregistered thread occurrences
    if (!isRegistered) {
      if (!unregisteredMap.has(threadId)) {
        unregisteredMap.set(threadId, new Set())
      }
      for (const ev of events) {
        if (ev && typeof ev.ordinal === 'number') {
          unregisteredMap.get(threadId).add(ev.ordinal)
        }
      }
    }

    // Rules check:
    // codes: overdue, dormant, unregistered, never_advanced, resolve_without_add
    const codes = []
    const messages = []

    const lastEventChapter = typeof thread.last_advanced_ordinal === 'number'
      ? thread.last_advanced_ordinal
      : (typeof thread.last_advanced_chapter === 'number'
        ? thread.last_advanced_chapter
        : (typeof thread.lastEventChapter === 'number' ? thread.lastEventChapter : null))
    const dormantChapters = typeof thread.dormant_chapters === 'number'
      ? thread.dormant_chapters
      : (typeof thread.dormantFor === 'number'
        ? thread.dormantFor
        : (lastEventChapter != null && chapterCount > 0 ? chapterCount - lastEventChapter : null))
    const targetPayoff = typeof thread.expected_before_chapter === 'number'
      ? thread.expected_before_chapter
      : (typeof thread.targetPayoffChapter === 'number' ? thread.targetPayoffChapter : null)
    // A promise may be stated in volumes instead of chapters — the only unit a
    // blueprint that fixes no chapter numbers can honour. The chapter ordinal is
    // the finer of the two, so when a thread states both it decides; the volume
    // ordinal is the fallback, never a second independent alarm.
    const targetPayoffVolume = typeof thread.expected_before_volume === 'number'
      ? thread.expected_before_volume
      : null
    const firstPlantedChapter = typeof thread.first_planted_ordinal === 'number'
      ? thread.first_planted_ordinal
      : (typeof thread.first_planted_chapter === 'number'
        ? thread.first_planted_chapter
        : (typeof thread.introducedChapter === 'number' ? thread.introducedChapter : null))

    // 1. overdue: !isResolved && the stated payoff point is already behind us.
    // A chapter ordinal is exact, so it decides whenever it is stated; a volume
    // ordinal is the coarser planning unit and only applies on its own. Judging a
    // volume target against the chapter count would flag every such promise the
    // moment chapter 9 was written, which is why the two units stay separate.
    if (!isResolved && targetPayoff != null && targetPayoff < chapterCount) {
      codes.push('overdue')
      messages.push('已过预定回收章（第 ' + targetPayoff + ' 章，当前第 ' + chapterCount + ' 章）')
    } else if (!isResolved && targetPayoff == null && targetPayoffVolume != null && currentVolume != null && targetPayoffVolume < currentVolume) {
      codes.push('overdue')
      messages.push('已过预定回收卷（第 ' + targetPayoffVolume + ' 卷，当前第 ' + currentVolume + ' 卷）')
    }

    // 2. dormant: !isResolved && dormantChapters >= dormantThreshold
    if (!isResolved && dormantChapters != null && dormantChapters >= dormantThreshold) {
      codes.push('dormant')
      messages.push('已沉寂 ' + dormantChapters + ' 章未推进（阈值 ' + dormantThreshold + ' 章）')
    }

    // 3. unregistered: thread cited in chapter events but missing from registry
    if (!isRegistered) {
      codes.push('unregistered')
      messages.push('未在故事圣经伏笔登记表中登记')
    }

    // 4. never_advanced: (status === 'in_progress' || status === 'advancing') but never had an advance event
    const hasAdvance = events.some((e) => e && (e.action === 'advance' || e.action === 'escalate' || e.action === 'trigger'))
    if ((status === 'in_progress' || status === 'advancing') && !hasAdvance) {
      codes.push('never_advanced')
      messages.push('状态为推进中但从未出现推进事件')
    }

    // 5. resolve_without_add: resolve event appears, but previously no add/plant and not registered
    const hasResolve = events.some((e) => e && e.action === 'resolve')
    const hasAdd = events.some((e) => e && (e.action === 'add' || e.action === 'plant'))
    if (hasResolve && !hasAdd && !isRegistered) {
      codes.push('resolve_without_add')
      messages.push('出现回收事件但此前无埋设事件且未登记')
    }

    // entries only contains unrecovered items (!isResolved) with codes.length > 0
    if (!isResolved && codes.length > 0) {
      let severity = 'low'
      if (
        codes.includes('overdue') ||
        codes.includes('resolve_without_add') ||
        (codes.includes('dormant') && priority === 'high')
      ) {
        severity = 'high'
      } else if (codes.includes('dormant') || codes.includes('unregistered')) {
        severity = 'medium'
      }

      entries.push({
        threadId,
        title,
        text: title,
        priority,
        state,
        status,
        severity,
        codes,
        message: messages.join('；'),
        first_planted_chapter: firstPlantedChapter,
        introducedChapter: firstPlantedChapter,
        last_advanced_chapter: lastEventChapter,
        lastEventChapter,
        dormant_chapters: dormantChapters,
        dormantFor: dormantChapters,
        expected_before_chapter: targetPayoff,
        targetPayoffChapter: targetPayoff,
        expected_before_volume: targetPayoffVolume,
      })
    }
  }

  // Sort: severity 'high' -> 'medium' -> 'low', then dormantChapters descending, then threadId ascending
  const SEVERITY_WEIGHT = { high: 3, medium: 2, low: 1 }
  entries.sort((a, b) => {
    const sDiff = (SEVERITY_WEIGHT[b.severity] || 0) - (SEVERITY_WEIGHT[a.severity] || 0)
    if (sDiff !== 0) return sDiff
    const aDorm = typeof a.dormant_chapters === 'number' ? a.dormant_chapters : (typeof a.dormantFor === 'number' ? a.dormantFor : -1)
    const bDorm = typeof b.dormant_chapters === 'number' ? b.dormant_chapters : (typeof b.dormantFor === 'number' ? b.dormantFor : -1)
    if (bDorm !== aDorm) return bDorm - aDorm
    return a.threadId.localeCompare(b.threadId)
  })

  // Format unregistered array
  const unregistered = []
  for (const [id, ordinalsSet] of unregisteredMap.entries()) {
    const chapters = Array.from(ordinalsSet).sort((a, b) => a - b)
    unregistered.push({ id, chapters })
  }
  unregistered.sort((a, b) => a.id.localeCompare(b.id))

  // Accumulate byCode from entries
  for (const entry of entries) {
    for (const code of entry.codes) {
      if (Object.prototype.hasOwnProperty.call(byCode, code)) {
        byCode[code] += 1
      }
    }
  }

  return {
    total,
    resolvedCount,
    openCount,
    dormantThreshold,
    unavailable: null,
    entries,
    unregistered,
    byCode,
  }
}

/**
 * Compute deterministic risk score (0–100) for a foreshadowing radar entry.
 *
 * @param {object} entry - radar entry.
 * @returns {number} score between 0 and 100.
 */
function computeRadarScore(entry) {
  if (!entry) return 0
  const severity = String(entry.severity || '').toLowerCase()
  let base = 15
  if (severity === 'high') {
    base = 60
  } else if (severity === 'medium') {
    base = 35
  } else if (severity === 'low') {
    base = 15
  }

  const codes = Array.isArray(entry.codes) ? entry.codes : []
  const codesLength = codes.length
  const multiRuleBonus = codesLength > 1 ? 10 * (codesLength - 1) : 0

  const dormant = typeof entry.dormant_chapters === 'number'
    ? entry.dormant_chapters
    : (typeof entry.dormantFor === 'number' ? entry.dormantFor : 0)
  const dormantBonus = Math.min(20, Math.floor(Math.max(0, dormant) / 10))

  const overdueBonus = codes.includes('overdue') ? 10 : 0

  const total = base + multiRuleBonus + dormantBonus + overdueBonus
  return Math.max(0, Math.min(100, total))
}

/**
 * Select axes for foreshadowing radar chart preserving existing sort order.
 * Takes up to 5 entries without padding with zero-axes.
 *
 * @param {Array<object>} entries - sorted radar entries.
 * @returns {Array<object>} axes (0 to 5 entries).
 */
function selectRadarAxes(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return []
  return entries.slice(0, 5)
}

/**
 * Foreshadowing Radar Chart component.
 * Renders SVG radar chart where axes represent foreshadowing threads.
 *
 * @param {{entries: Array<object>, soloThreadId?: string|null, onSelectThread?: Function}} props
 * @returns {object|null} React element
 */
function StoryRadarChart({ entries, soloThreadId = null, onSelectThread }) {
  const allEntries = Array.isArray(entries) ? entries : []
  const axes = selectRadarAxes(allEntries)
  if (axes.length === 0) return null

  const size = 320
  const height = 260
  const cx = 160
  const cy = 125
  const radius = 75

  const n = axes.length

  const getCoord = (index, ratio) => {
    let angle = -Math.PI / 2
    if (n > 1) {
      angle = -Math.PI / 2 + (2 * Math.PI * index) / n
    }
    const r = radius * ratio
    return {
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
      angle,
    }
  }

  // 5 concentric grid rings (20%, 40%, 60%, 80%, 100%)
  const gridRings = [0.2, 0.4, 0.6, 0.8, 1.0]
  const gridElements = gridRings.map((ratio, ringIdx) => {
    if (n >= 3) {
      const ringPoints = axes.map((_, i) => {
        const pt = getCoord(i, ratio)
        return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`
      }).join(' ')
      return h('polygon', {
        key: 'grid-' + ringIdx,
        points: ringPoints,
        fill: 'none',
        stroke: 'var(--dn-line-soft)',
        strokeWidth: '1',
        strokeDasharray: ringIdx === 4 ? 'none' : '2 2',
      })
    } else {
      return h('circle', {
        key: 'grid-' + ringIdx,
        cx,
        cy,
        r: (radius * ratio).toFixed(1),
        fill: 'none',
        stroke: 'var(--dn-line-soft)',
        strokeWidth: '1',
        strokeDasharray: ringIdx === 4 ? 'none' : '2 2',
      })
    }
  })

  // Radial axis lines
  const axisLines = axes.map((axis, i) => {
    const pt = getCoord(i, 1.0)
    return h('line', {
      key: 'axis-line-' + axis.threadId,
      x1: cx,
      y1: cy,
      x2: pt.x.toFixed(1),
      y2: pt.y.toFixed(1),
      stroke: 'var(--dn-line-soft)',
      strokeWidth: '1',
    })
  })

  // Scored points and vertices
  const scoredPoints = axes.map((axis, i) => {
    const score = computeRadarScore(axis)
    const ratio = Math.max(0.06, score / 100)
    const pt = getCoord(i, ratio)
    return {
      axis,
      score,
      x: pt.x,
      y: pt.y,
    }
  })

  let polygonElement = null
  if (n >= 3) {
    const pointsStr = scoredPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
    polygonElement = h('polygon', {
      points: pointsStr,
      fill: 'var(--dn-accent)',
      fillOpacity: '0.22',
      stroke: 'var(--dn-accent)',
      strokeWidth: '2',
      className: 'dn-radar-polygon',
    })
  } else if (n === 2) {
    polygonElement = h('line', {
      x1: scoredPoints[0].x.toFixed(1),
      y1: scoredPoints[0].y.toFixed(1),
      x2: scoredPoints[1].x.toFixed(1),
      y2: scoredPoints[1].y.toFixed(1),
      stroke: 'var(--dn-accent)',
      strokeWidth: '2',
      className: 'dn-radar-polygon',
    })
  } else if (n === 1) {
    polygonElement = h('line', {
      x1: cx,
      y1: cy,
      x2: scoredPoints[0].x.toFixed(1),
      y2: scoredPoints[0].y.toFixed(1),
      stroke: 'var(--dn-accent)',
      strokeWidth: '2',
      className: 'dn-radar-polygon',
    })
  }

  // Vertex markers (data-dn-radar-vertex)
  const vertexElements = scoredPoints.map((p) => {
    const isSelected = soloThreadId === p.axis.threadId
    return h('circle', {
      key: 'vertex-' + p.axis.threadId,
      'data-dn-radar-vertex': p.axis.threadId,
      cx: p.x.toFixed(1),
      cy: p.y.toFixed(1),
      r: isSelected ? '5' : '3.5',
      fill: 'var(--dn-accent)',
      stroke: 'var(--dn-surface, currentColor)',
      strokeWidth: '1.5',
      style: { cursor: onSelectThread ? 'pointer' : 'default' },
      onClick: onSelectThread ? () => onSelectThread(p.axis.threadId) : undefined,
    })
  })

  // Outside axis text labels carrying thread Chinese name (not stages)
  const axisLabels = axes.map((axis, i) => {
    const labelR = radius + 18
    let angle = -Math.PI / 2
    if (n > 1) {
      angle = -Math.PI / 2 + (2 * Math.PI * i) / n
    }
    const lx = cx + labelR * Math.cos(angle)
    const ly = cy + labelR * Math.sin(angle)

    let textAnchor = 'middle'
    const cosVal = Math.cos(angle)
    if (cosVal > 0.35) textAnchor = 'start'
    else if (cosVal < -0.35) textAnchor = 'end'

    let dy = '0.35em'
    const sinVal = Math.sin(angle)
    if (sinVal < -0.6) dy = '-0.3em'
    else if (sinVal > 0.6) dy = '0.95em'

    const name = axis.title || axis.text || axis.threadId
    const isSelected = soloThreadId === axis.threadId

    return h('text', {
      key: 'axis-lbl-' + axis.threadId,
      x: lx.toFixed(1),
      y: ly.toFixed(1),
      textAnchor,
      dy,
      fill: isSelected ? 'var(--dn-accent)' : 'var(--dn-fg)',
      fontSize: '11px',
      className: 'dn-radar-axis-label',
      style: { cursor: onSelectThread ? 'pointer' : 'default' },
      onClick: onSelectThread ? () => onSelectThread(axis.threadId) : undefined,
    }, name)
  })

  // Legend listing threads by name
  const legendElement = h('div', {
    className: 'dn-radar-legend',
    'data-dn-radar-legend': 'true',
    style: { display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'center', marginTop: '8px' },
  },
    axes.map((axis) => {
      const isSelected = soloThreadId === axis.threadId
      const score = computeRadarScore(axis)
      const name = axis.title || axis.text || axis.threadId
      return h('button', {
        key: 'lg-' + axis.threadId,
        type: 'button',
        className: 'dn-chip' + (isSelected ? ' is-active' : ''),
        style: { cursor: onSelectThread ? 'pointer' : 'default' },
        onClick: onSelectThread ? () => onSelectThread(axis.threadId) : undefined,
      },
        h('span', { className: 'dn-radar-legend-name' }, name),
        h('span', { className: 'dn-meta', style: { marginLeft: '4px' } }, `${score}分`),
      )
    })
  )

  // Extra entries note (>5)
  const remainingCount = allEntries.length - axes.length
  const noteElement = remainingCount > 0
    ? h('div', {
        className: 'dn-meta dn-radar-more-note',
        style: { textAlign: 'center', marginTop: '6px', fontSize: '12px' },
      }, `另有 ${remainingCount} 条见列表`)
    : null

  return h('div', { className: 'dn-radar-chart-container', 'data-dn-radar-chart': 'true', style: { marginBottom: '12px' } },
    h('svg', {
      className: 'dn-radar-chart-svg',
      'data-dn-radar-svg': 'true',
      viewBox: `0 0 ${size} ${height}`,
      width: '100%',
      height: String(height),
      style: { display: 'block', margin: '0 auto', overflow: 'visible' },
    },
      gridElements,
      axisLines,
      polygonElement,
      vertexElements,
      axisLabels,
    ),
    legendElement,
    noteElement,
  )
}

if (typeof window !== 'undefined') {
  window.StoryRadarChart = StoryRadarChart
  window.computeRadarScore = computeRadarScore
  window.selectRadarAxes = selectRadarAxes
}

