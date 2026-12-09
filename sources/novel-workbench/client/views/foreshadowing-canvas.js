// Novel Workbench workbench — the foreshadowing canvas.
//
// The foreshadowing tracks used to be drawn as a band under the main canvas's
// chapter columns. That band was the only reason the main canvas carried a track
// layer, a solo mode, and a framing reservation for a strip below the book — three
// concerns that belong to the foreshadowing picture rather than to the book's own
// layout. They live here now: this view lays the chapters out on their own axis and
// draws the tracks against it, and the main canvas is left to describe the book.

const FORESHADOW_CANVAS_PAD = 40

/**
 * The work's real foreshadowing records, independent of whether any chapter
 * exists. A work with zero chapters still has a Canon foreshadowing registry;
 * `buildTrackBands` only produces bands for `index.threads`, which is empty in
 * that case, so the canvas cannot use bands as its definition of "has threads".
 *
 * @param {object|null} index - the story index.
 * @param {Array<object>} [bands] - track bands, when the index produced any.
 * @returns {Array<object>} normalized records, one per thread id.
 */
function foreshadowRecordsFromIndex(index, bands) {
  const records = new Map()
  const add = (row) => {
    if (!row || typeof row !== 'object') return
    const id = String(row.id ?? row.threadId ?? '')
    if (!id) return
    const record = records.get(id) || {
      id,
      label: id,
      priority: '',
      category: '',
      state: 'unplanted',
      description: '',
      relatedEntityIds: [],
      target: '',
    }
    const label = row.title ?? row.text ?? row.label
    if (label != null && String(label).trim() !== '') record.label = String(label)
    if (row.priority != null && String(row.priority).trim() !== '') record.priority = String(row.priority)
    if (row.category != null && String(row.category).trim() !== '') record.category = String(row.category)
    if (row.state != null && String(row.state).trim() !== '') record.state = String(row.state)
    if (row.description != null && String(row.description).trim() !== '') record.description = String(row.description)
    const related = Array.isArray(row.related_entity_ids)
      ? row.related_entity_ids
      : (Array.isArray(row.relatedEntityIds) ? row.relatedEntityIds : null)
    if (related) record.relatedEntityIds = related.map(String)
    const chapterTarget = row.expected_before_chapter
      ?? (row.target && row.target.expected_before_chapter)
    const volumeTarget = row.expected_before_volume
      ?? (row.target && row.target.expected_before_volume)
    if (chapterTarget != null) record.target = '第 ' + chapterTarget + ' 章前回收'
    else if (volumeTarget != null) record.target = '第 ' + volumeTarget + ' 卷前回收'
    records.set(id, record)
  }
  const addAll = (list) => {
    if (Array.isArray(list)) list.forEach(add)
  }
  addAll(index && index.bible && index.bible.foreshadowing)
  addAll(index && index.bible_summary && index.bible_summary.foreshadowing)
  addAll(index && index.foreshadowing)
  if (Array.isArray(index && index.threads)) {
    addAll(index.threads)
  } else if (index && index.threads && typeof index.threads === 'object') {
    Object.values(index.threads).forEach(add)
  }
  if (index && index.thread_map && typeof index.thread_map === 'object') {
    Object.values(index.thread_map).forEach(add)
  }
  if (index && index.ledger && index.ledger.threads && typeof index.ledger.threads === 'object') {
    Object.values(index.ledger.threads).forEach(add)
  }
  if (Array.isArray(bands)) {
    bands.forEach((band) => add({
      id: band.threadId,
      label: band.label,
      priority: band.priority,
      state: band.state,
    }))
  }
  return [...records.values()]
}

/**
 * The foreshadowing canvas: every thread's plant / advance / resolve on one axis.
 *
 * @param {{sessionId: string, project: object, onStatus?: Function,
 *   onOpenChapter?: Function}} props - the conversation, the work, the workbench
 *   status line, and the chapter opener the axis ticks use.
 * @returns {object} React element.
 */
function ForeshadowingCanvasView({ sessionId, project, onStatus, onOpenChapter }) {
  const projectPath = project ? project.path : null
  const [index, setIndex] = React.useState(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState('')
  const [soloThreadId, setSoloThreadId] = React.useState(null)
  const [selectedThreadId, setSelectedThreadId] = React.useState(null)

  React.useEffect(() => {
    if (!projectPath) return undefined
    let cancelled = false
    setLoading(true)
    setError('')
    fetchStoryIndex(sessionId, projectPath)
      .then((value) => { if (!cancelled) { setIndex(value); setLoading(false) } })
      .catch((reason) => {
        if (cancelled) return
        setLoading(false)
        setError(String((reason && reason.message) || reason))
      })
    return () => { cancelled = true }
  }, [sessionId, projectPath])

  // The chapters get their own layout. `buildTrackBands` aligns a marker to a
  // chapter card's centre, so the band needs the same layout the cards would have
  // had — computed here from the work's chapter list rather than borrowed from the
  // main canvas, which the writer may have rearranged by hand.
  const layout = React.useMemo(() => {
    if (!project) return { nodes: [], groups: [], bounds: null }
    return layoutPipeline({ chapters: chapterAssetsFor(project) })
  }, [project])

  const tracks = React.useMemo(() => (
    // `buildTrackBands` takes no options it reads: the dormant threshold belongs to
    // the radar, which judges a thread; the band only places markers on the axis.
    index ? buildTrackBands(index, layout) : null
  ), [index, layout])

  const chapterNodes = React.useMemo(() => (
    layout.nodes.filter((node) => node.kind === 'chapter' && node.meta && !node.meta.isAddSlot)
  ), [layout])

  // A band exists for every registered thread, including the ones still waiting
  // to be planted. `CanvasTrackLayer` draws nothing without a marker or segment,
  // so a book whose threads are all 待埋设 used to leave the whole world blank.
  const hasTimelineNodes = Boolean(tracks) && tracks.bands.some(
    (band) => (Array.isArray(band.markers) && band.markers.length > 0)
      || (Array.isArray(band.segments) && band.segments.length > 0),
  )
  const foreshadowRecords = React.useMemo(
    () => foreshadowRecordsFromIndex(index, tracks && tracks.bands),
    [index, tracks],
  )
  // The registry count is authoritative even when the index only ships a capped
  // list: `bible_summary.counts.foreshadowing` is measured from every Canon file.
  const totalForeshadowCount = React.useMemo(() => {
    const counted = Number(index && index.bible_summary && index.bible_summary.counts
      && index.bible_summary.counts.foreshadowing)
    return Math.max(foreshadowRecords.length, Number.isFinite(counted) ? counted : 0)
  }, [index, foreshadowRecords])
  const selectedThread = selectedThreadId
    ? foreshadowRecords.find((record) => record.id === selectedThreadId) || null
    : null

  if (loading) {
    return h('div', { className: 'dn-foreshadow-canvas', 'data-dn-foreshadow-canvas': 'true' },
      h(Empty, { icon: 'info', title: '正在构建故事索引…' }),
    )
  }
  if (error) {
    return h('div', { className: 'dn-foreshadow-canvas', 'data-dn-foreshadow-canvas': 'true' },
      h(Empty, { icon: 'alert', title: '故事索引不可用', hint: error }),
    )
  }
  if (tracks && tracks.unavailable) {
    return h('div', { className: 'dn-foreshadow-canvas', 'data-dn-foreshadow-canvas': 'true' },
      h(Empty, {
        icon: 'alert',
        title: tracks.unavailable.reason,
        hint: '补齐方式：' + tracks.unavailable.howToComplete,
      }),
    )
  }
  if (totalForeshadowCount === 0) {
    return h('div', { className: 'dn-foreshadow-canvas', 'data-dn-foreshadow-canvas': 'true' },
      h(Empty, {
        icon: 'reference',
        title: '这部作品还没有伏笔',
        hint: '在 canon 的伏笔资产里登记第一条伏笔，它埋设、推进、回收的章节就会画在这里。',
      }),
    )
  }

  // The world box spans the chapters and the band below them, padded so the first
  // and last markers are not clipped by the scroll edge. Coordinates are absolute:
  // both the ticks and `CanvasTrackLayer` position themselves in the layout's own
  // space, so nothing here has to be translated twice.
  const bounds = layout.bounds || { x: 0, y: 0, width: 0, height: 0 }
  const worldWidth = bounds.x + bounds.width + FORESHADOW_CANVAS_PAD
  const bandTop = tracks ? (Number(tracks.bandTop) || 0) : 0
  const bandHeight = tracks ? (Number(tracks.bandHeight) || 0) : 0
  const worldHeight = bandTop + bandHeight + FORESHADOW_CANVAS_PAD

  return h('div', {
    className: 'dn-foreshadow-canvas',
    'data-dn-foreshadow-canvas': 'true',
  },
    h('header', { className: 'dn-foreshadow-head' },
      h('div', null,
        h('div', { className: 'dn-foreshadow-title' }, '伏笔画布'),
        h('div', { className: 'dn-meta' },
          '共 ' + totalForeshadowCount + ' 条伏笔 · ' + chapterNodes.length + ' 章',
        ),
      ),
      h('div', { className: 'dn-spacer' }),
      soloThreadId
        ? h('button', {
          type: 'button',
          className: 'dn-btn is-small',
          'data-dn-foreshadow-clear-solo': 'true',
          onClick: () => setSoloThreadId(null),
        }, '退出聚焦')
        : null,
    ),
    h('div', { className: 'dn-foreshadow-legend-row' }, h(StoryTracksLegend)),
    h('div', { className: 'dn-foreshadow-scroll' },
      hasTimelineNodes
        ? h('div', {
          className: 'dn-foreshadow-world',
          style: { width: worldWidth + 'px', height: worldHeight + 'px' },
        },
          // The chapter axis. `buildTrackBands` aligns every marker to a chapter
          // card's centre, so the ticks are drawn from the same nodes that produced
          // those centres: a tick can never sit on a different chapter than the
          // marker above it.
          chapterNodes.map((node) => h('button', {
            key: node.id,
            type: 'button',
            className: 'dn-foreshadow-tick',
            'data-dn-foreshadow-tick': String((node.meta && node.meta.ordinal) || ''),
            style: { left: node.x + 'px', width: node.width + 'px' },
            title: node.title,
            onClick: onOpenChapter && node.meta && node.meta.ordinal != null
              ? () => onOpenChapter(node.meta.ordinal)
              : undefined,
          },
            h('span', { className: 'dn-foreshadow-tick-label' }, '第 ' + ((node.meta && node.meta.ordinal) || '?') + ' 章'),
          )),
          // `CanvasTrackLayer` positions itself in the same world coordinates the
          // ticks use, so it needs no wrapper to translate it.
          h(CanvasTrackLayer, {
            tracks,
            soloThreadId,
            onSelectThread: (threadId) => {
              setSoloThreadId((current) => (current === threadId ? null : threadId))
              if (onStatus) onStatus({ label: '已聚焦伏笔：' + threadId, tone: 'ok' })
            },
          }),
        )
        : h('div', { className: 'dn-foreshadow-empty', 'data-dn-foreshadow-empty': 'true' },
          h(Empty, {
            icon: 'reference',
            title: '共 ' + totalForeshadowCount + ' 条伏笔，当前均处于待埋设阶段',
            hint: '还没有任何一条伏笔被埋设、推进或回收，所以时间轴上没有节点。在正文或大纲中埋设后，它们会按阅读序出现在这里。',
          }),
          h('div', { className: 'dn-foreshadow-pending-list', 'data-dn-foreshadow-pending-list': 'true' },
            foreshadowRecords.map((record) => h('button', {
              key: record.id,
              type: 'button',
              className: 'dn-foreshadow-pending-item'
                + (selectedThreadId === record.id ? ' is-selected' : ''),
              'data-dn-foreshadow-pending': record.id,
              'aria-pressed': selectedThreadId === record.id ? 'true' : 'false',
              title: record.label,
              onClick: () => setSelectedThreadId((current) => (current === record.id ? null : record.id)),
            }, record.label)),
          ),
          selectedThread
            ? h('div', {
              className: 'dn-foreshadow-detail',
              'data-dn-foreshadow-detail': selectedThread.id,
            },
              h('div', { className: 'dn-foreshadow-detail-head' },
                h('div', { className: 'dn-foreshadow-detail-title' }, selectedThread.label),
                h('button', {
                  type: 'button',
                  className: 'dn-btn is-small',
                  'data-dn-foreshadow-detail-close': 'true',
                  onClick: () => setSelectedThreadId(null),
                }, '关闭'),
              ),
              h('div', { className: 'dn-foreshadow-detail-meta' },
                '状态：' + (BIBLE_STATUS_LABELS[selectedThread.state] || selectedThread.state || '未植入'),
                selectedThread.priority ? ' · 优先级：' + selectedThread.priority : '',
                selectedThread.category ? ' · 类别：' + selectedThread.category : '',
                selectedThread.target ? ' · 目标：' + selectedThread.target : '',
              ),
              h('p', { className: 'dn-foreshadow-detail-desc' },
                selectedThread.description || '这条伏笔尚无描述。'),
              selectedThread.relatedEntityIds.length > 0
                ? h('div', { className: 'dn-foreshadow-detail-meta' },
                  '关联实体：' + selectedThread.relatedEntityIds.join('、'))
                : null,
              h('div', { className: 'dn-foreshadow-detail-meta' },
                '待埋设：在正文或大纲中写入埋设事件后，这里会出现阅读序时间轴节点。'),
            )
            : null,
        ),
    ),
  )
}
