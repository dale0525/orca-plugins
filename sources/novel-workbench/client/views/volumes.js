// Novel Workbench workbench — the 卷与章 stage.
//
// This stage replaces the infinite canvas as the place a book's structure is read.
// The canvas described every asset at once and left the ordinary question — which
// volumes exist, what is in each, how long each chapter is — behind a pan-and-zoom
// gesture. A book's table of contents does not need a camera.
//
// It also owns the one picture the canvas never drew: relations and foreshadowing
// are changes that happen AT a chapter, and reading them apart from the chapter
// axis made the order of a plant and its payoff a research task. The timeline below
// the list puts both on the same axis, so a thread's whole life is one glance.
//
// The two dedicated pictures (关系画布 / 伏笔画布) stay stages of their own; this
// page is where they are entered from, beside the chapter that made them change.

// The continuity panels' switch list. 伏笔轨 is deliberately absent: the timeline
// below the chapter list already draws every plant, advance and payoff on the
// chapter axis, so a fourth switch would open a panel that repeats it.
const STORY_TOGGLE_IDS = ['radar', 'lint', 'ripple']

const STORY_TOGGLE_TITLES = {
  radar: '伏笔雷达',
  lint: '巡检',
  ripple: '影响波纹',
}

/**
 * The continuity layers' view state for one work.
 *
 * The settings come from the shared continuity key, so a writer's radar threshold
 * and open layers survive the move off the canvas. The rest is per-mount: a thread
 * id or an entity id from one visit means nothing on the next.
 *
 * @param {string|null} projectId - project identity, for settings.
 * @returns {object} initial state.
 */
function createStoryState(projectId) {
  return {
    settings: readStorySettings(projectId),
    index: null,
    loading: false,
    error: '',
    lint: null,
    lintLoading: false,
    lintError: '',
    soloThreadId: null,
    entityId: null,
    entityQuery: '',
    tier: 't1',
    preview: null,
    dispatch: null,
    running: false,
    routingError: '',
    routingNote: '',
    // The model and effort the last dispatched review actually ran with. Shown on
    // the result card, because a review whose provenance is invisible cannot be
    // judged.
    lastRoutedWith: null,
    confirmStatus: '',
  }
}

const VOLUME_STATUS_LABELS = {
  active: '进行中',
  // `planned` is the only other value the schema admits, and it is what a freshly
  // outlined work carries: 《示例作品》has eight of its ten volumes in this state.
  // Without this entry the chip printed the raw enum, so the writer read `planned`
  // beside `进行中` — one Chinese label and one English keyword in the same column.
  planned: '待写',
  draft: '草稿',
  done: '已完成',
  archived: '已归档',
}

// Frame 15's volume chip: 进行中 is teal, everything else is the bare hairline chip.
const VOLUME_STATUS_CHIP = 'px-1.5 py-0.5 rounded text-[10px] font-mono flex-none border '
const VOLUME_STATUS_CLASS = {
  active: VOLUME_STATUS_CHIP + 'bg-accent/10 text-accent border-accent/20',
  planned: VOLUME_STATUS_CHIP + 'bg-transparent text-ink-3 border-line',
  draft: VOLUME_STATUS_CHIP + 'bg-transparent text-ink-3 border-line',
  done: VOLUME_STATUS_CHIP + 'bg-ok/10 text-ok border-ok/20',
  archived: VOLUME_STATUS_CHIP + 'bg-transparent text-ink-3 border-line',
}

const CHAPTER_STATUS_LABELS = {
  reviewed: '已定稿',
  // `generated` is a summary the machine wrote and the writer has not accepted yet.
  // It is the state every freshly summarised chapter carries, and without this entry
  // the chip printed the raw enum, so the list read `已定稿` beside `generated` — one
  // Chinese label and one English keyword in the same column. Same wording as the
  // review queue's own badge, because it is the same state.
  generated: '待审',
  draft: '草稿',
  empty: '待写',
  pending: '待写',
}

// Frame 15's four chapter chips: reviewed emerald, draft amber, and the two
// unwritten states as a bare hairline chip.
const CHAPTER_STATUS_CHIP = 'px-1.5 py-0.5 rounded text-[10px] font-mono flex-none border '
const CHAPTER_STATUS_CLASS = {
  reviewed: CHAPTER_STATUS_CHIP + 'bg-ok/10 text-ok border-ok/20',
  generated: CHAPTER_STATUS_CHIP + 'bg-warn/10 text-warn border-warn/20',
  draft: CHAPTER_STATUS_CHIP + 'bg-warn/10 text-warn border-warn/20',
  empty: CHAPTER_STATUS_CHIP + 'bg-transparent text-ink-3 border-line',
  pending: CHAPTER_STATUS_CHIP + 'bg-transparent text-ink-3 border-line',
}

// The timeline's three filters. 全部 is the default because the page's whole point
// is that the two kinds of change are read together.
// The two narrow views come first and 全部 closes the row, exactly as the frame
// draws them: the writer's usual move is to isolate one row, and 全部 is the way
// back to the whole axis.
const TIMELINE_FILTERS = [
  { id: 'relations', label: '关系' },
  { id: 'foreshadowing', label: '伏笔' },
  { id: 'all', label: '全部' },
]

/**
 * The book's volumes, in blueprint order, with any chapter whose volume_id names
 * a volume the blueprint does not declare gathered separately.
 *
 * A chapter with no volume at all and a chapter naming a volume that does not
 * exist are different faults and are drawn apart: the first is a chapter not yet
 * filed, the second is a reference the writer has to fix. Collapsing them hid the
 * only one that needs action.
 *
 * @param {object|null} project - the work.
 * @param {Array} chapters - chapter rows, already normalised.
 * @returns {{volumes: Array, unfiled: Array, unknown: Array}} the grouped book.
 */
function groupChaptersByVolume(project, chapters) {
  const declared = Array.isArray(project && project.blueprint && project.blueprint.volumes)
    ? project.blueprint.volumes
    : (Array.isArray(project && project.volumes) ? project.volumes : [])
  const sorted = declared.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
  const byId = new Map(sorted.map((volume) => [String(volume.id), volume]))

  const unfiled = []
  const unknown = []
  const grouped = new Map(sorted.map((volume) => [String(volume.id), []]))

  for (const chapter of chapters) {
    const volumeId = chapter.volume_id
    if (volumeId === null || volumeId === undefined || volumeId === '') {
      unfiled.push(chapter)
      continue
    }
    const key = String(volumeId)
    if (!byId.has(key)) {
      unknown.push(chapter)
      continue
    }
    grouped.get(key).push(chapter)
  }

  const volumes = sorted.map((volume) => ({
    id: String(volume.id),
    title: volume.title || String(volume.id),
    status: volume.status || '',
    summary: volume.summary || '',
    narrativeGoal: volume.narrative_goal || '',
    endingHook: volume.ending_hook || '',
    climaxPayoff: volume.climax_payoff || '',
    chapters: (grouped.get(String(volume.id)) || []).slice().sort((a, b) => a.ordinal - b.ordinal),
  }))

  return { volumes, unfiled, unknown }
}

/**
 * The per-work view state of this page.
 *
 * The four continuity panels' settings live in the shared continuity settings —
 * the same key the canvas used — so a writer's radar threshold and open layers
 * survive the stage swap. Only what is genuinely this page's own lives here.
 *
 * @param {string|null} projectId - project identity.
 * @returns {object} initial state.
 */
function createVolumesState(projectId) {
  return {
    filter: 'all',
    panelsOpen: false,
  }
}

/**
 * The 卷与章 stage.
 *
 * @param {{project: object, onStatus?: Function, onCatalogChanged?: Function,
 *   onSelectStage?: Function, onOpenChapter?: Function, onOpenOutline?: Function,
 *   onOpenEvent?: Function, onOpenUnit?: Function, activeFilePath?: string,
 *   view?: string, onSelectView?: Function}} props -
 *   the work, the workbench status line, the catalogue reload hook, the stage
 *   switcher, the chapter opener, the volume-outline opener, the event and unit
 *   openers, the file the writer currently has open, and which of the stage's two
 *   views is showing.
 * @returns {object} React element.
 */
function VolumesView(props) {
  const { sessionId, project, onStatus, onCatalogChanged, onSelectStage, onOpenChapter, onOpenOutline, onOpenEvent, onOpenUnit, activeFilePath, view, onSelectView, onLaunch } = props || {}
  const projectId = project ? project.project_id : null
  const projectPath = project ? project.path : null
  // A read-only server refuses writes; disabling the controls keeps the writer
  // from triggering a request that can only fail. The shell passes the flag, and
  // the shared runtime flag covers shells that learn it from `/api/novel/context`.
  const readOnly = props?.readOnly === true
    || (typeof __NW_READ_ONLY !== 'undefined' && __NW_READ_ONLY === true)
  // 大纲 is the stage's default reading: the plan the prose is written from comes
  // before what it has been cut into. `chapters` has to be named explicitly.
  const activeView = view === 'chapters' ? 'chapters' : 'outline'

  const [state, setState] = React.useState(() => createVolumesState(projectId))
  const [index, setIndex] = React.useState(null)
  const [collapsed, setCollapsed] = React.useState({})
  // Keys are `volume:<id>` / `unit:<id>`; absent means closed.
  const [expanded, setExpanded] = React.useState({})
  const [deleteConfirm, setDeleteConfirm] = React.useState(null)
  const [story, setStory] = React.useState(() => createStoryState(projectId))

  // The index is read once per work and shared by the timeline and the four
  // continuity panels, exactly as the canvas did: the panels and the timeline must
  // never disagree about what a chapter contains.
  React.useEffect(() => {
    if (!projectPath) return undefined
    let cancelled = false
    setStory((previous) => ({ ...previous, loading: true, error: '' }))
    fetchStoryIndex(sessionId, projectPath)
      .then((value) => {
        if (cancelled) return
        setIndex(value)
        setStory((previous) => ({ ...previous, index: value, loading: false }))
      })
      .catch((reason) => {
        if (cancelled) return
        const message = String((reason && reason.message) || reason)
        setStory((previous) => ({ ...previous, loading: false, error: message }))
      })
    return () => { cancelled = true }
  }, [sessionId, projectPath])

  // The lint report is fetched when the 巡检 layer is asked for, not on mount: it is
  // a Host-side analysis over every chapter, and running it for a page the writer
  // only scrolled past would make opening a work expensive.
  const lintWanted = story.settings.toggles.lint
  React.useEffect(() => {
    if (!projectPath || !lintWanted || story.lint || story.lintLoading) return undefined
    let cancelled = false
    setStory((previous) => ({ ...previous, lintLoading: true, lintError: '' }))
    fetchStoryLint(sessionId, projectPath, story.settings.dormantThreshold)
      .then((value) => {
        if (cancelled) return
        setStory((previous) => ({ ...previous, lint: value, lintLoading: false }))
      })
      .catch((reason) => {
        if (cancelled) return
        setStory((previous) => ({ ...previous, lintLoading: false, lintError: String((reason && reason.message) || reason) }))
      })
    return () => { cancelled = true }
  }, [sessionId, projectPath, lintWanted, story.settings.dormantThreshold, story.lint, story.lintLoading])

  const patchStory = React.useCallback((patch) => {
    setStory((previous) => ({ ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) }))
  }, [])

  const chapters = React.useMemo(() => chapterAssetsFor(project), [project])
  const grouped = React.useMemo(() => groupChaptersByVolume(project, chapters), [project, chapters])
  const timeline = React.useMemo(() => buildChapterTimeline(index), [index])
  // Effects run after the first paint, so `story.loading` is still false while the
  // index is null. Treat that first frame as loading instead of flashing the
  // "作品数据未加载" empty state before the fetch has even started.
  const storyLoading = story.loading || (Boolean(projectPath) && index === null && !story.error)
  // The outline view reads the Host's projection rather than the outline itself:
  // whether an event has prose yet is a join between the outline and the files on
  // disk, and the Host is the only side that can see both.
  const outlineProjection = React.useMemo(() => {
    const projected = project && project.outline_events
    if (!projected || !Array.isArray(projected.units)) return null
    return projected
  }, [project])
  const outlineSummary = React.useMemo(() => {
    if (!outlineProjection) return '大纲不可读'
    const units = outlineProjection.units.length
    return '共 ' + units + ' 单元 · ' + outlineProjection.event_count + ' 事件 · 已写 '
      + outlineProjection.written_count + ' 事件'
  }, [outlineProjection])

  const wordTotal = React.useMemo(
    () => chapters.reduce((sum, chapter) => sum + (Number(chapter.word_count) || 0), 0),
    [chapters],
  )


  const handleToggleVolume = React.useCallback((volumeId) => {
    setCollapsed((previous) => ({ ...previous, [volumeId]: !previous[volumeId] }))
  }, [])

  // The outline tree carries its own open/closed state, and its default is the
  // opposite of the chapter list's. A work holds a few dozen chapters but thousands
  // of outline events (《示例作品二》alone has 5177, up to 220 in one unit), so a tree
  // that started open would render every event row the moment the view is shown.
  // The chapter list is a short list and stays open; the outline tree opens on demand.
  const handleToggleOutline = React.useCallback((key) => {
    setExpanded((previous) => ({ ...previous, [key]: !previous[key] }))
  }, [])

  const handleOpenChapter = React.useCallback((chapter) => {
    if (onOpenChapter && chapter && chapter.ordinal != null) {
      onOpenChapter(chapter.ordinal)
      return
    }
    if (onSelectStage) onSelectStage('novel')
  }, [onOpenChapter, onSelectStage])

  const handleOpenOutline = React.useCallback((volume) => {
    if (onOpenOutline && volume && volume.id) onOpenOutline(volume.id)
  }, [onOpenOutline])

  const handleCreateChapter = React.useCallback(async (volumeId) => {
    if (readOnly) {
      if (onStatus) onStatus({ label: '只读模式，不可修改文件', tone: 'info' })
      return
    }
    if (!projectPath) return
    if (onStatus) onStatus({ label: '正在创建新章节…', tone: '' })
    try {
      const url = chaptersUrl(projectPath)
      const payload = { volume_id: volumeId || null, title: '新章' }
      const preview = await requestJson(sessionId, url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
      }, '创建章节预览')
      if (!preview.response.ok) throw new Error(preview.value.error || '创建章节失败')
      const confirm = await requestJson(sessionId, url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ...payload, confirm_token: preview.value.confirm_token }),
      }, '创建章节确认')
      if (!confirm.response.ok) throw new Error(confirm.value.error || '创建章节确认失败')
      const created = confirm.value.chapter || preview.value.chapter
      if (onCatalogChanged) onCatalogChanged()
      if (onStatus) onStatus({ label: created ? ('已创建章节：第 ' + created.ordinal + ' 章') : '已创建章节', tone: 'ok' })
    } catch (error) {
      if (onStatus) onStatus({ label: '创建章节失败：' + ((error && error.message) || error), tone: 'danger' })
    }
  }, [sessionId, projectPath, onCatalogChanged, onStatus, readOnly])

  // two-phase delete, unchanged from the canvas. The refusal for a
  // chapter a screenplay scene references is confirmed in a Modal that lists the
  // scenes and asks for the chapter token: a native confirm cannot show the
  // reference table the refusal exists to explain.
  const handleRemoveChapter = React.useCallback(async (chapter) => {
    if (readOnly) {
      if (onStatus) onStatus({ label: '只读模式，不可修改文件', tone: 'info' })
      return
    }
    if (!projectPath || !chapter) return
    const chapterId = chapter.id
    try {
      if (onStatus) onStatus({ label: '正在检查章节引用…', tone: '' })
      const first = await requestChapterDelete(sessionId, projectPath, chapterId, null, false)
      if (!first.ok) throw new Error(first.value.error || '删除章节失败')
      if (first.value.status === 'needs_confirmation') {
        const referenced = await requestChapterDelete(sessionId, projectPath, chapterId, null, true)
        if (!referenced.ok) throw new Error(referenced.value.error || '删除章节失败')
        const token = referenced.value.confirm_token
        const fileCount = (referenced.value.files && referenced.value.files.length)
          || (referenced.value.summary && referenced.value.summary.total)
          || 1
        setDeleteConfirm({
          chapter,
          chapterId,
          ordinal: chapter.ordinal || '',
          references: first.value.references || [],
          token,
          fileCount,
          typedToken: '',
          busy: false,
        })
        return
      }
      const applied = await requestChapterDelete(sessionId, projectPath, chapterId, first.value.confirm_token, false)
      const failure = chapterDeleteFailure(applied)
      if (failure) throw new Error(failure)
      if (onCatalogChanged) onCatalogChanged()
      if (onStatus) onStatus({ label: '已删除章节：' + chapterId, tone: 'ok' })
    } catch (reason) {
      if (onStatus) onStatus({ label: '删除失败：' + String((reason && reason.message) || reason), tone: 'danger' })
    }
  }, [sessionId, projectPath, onCatalogChanged, onStatus, readOnly])

  const handleExecuteConfirmedDelete = React.useCallback(async () => {
    if (readOnly) {
      if (onStatus) onStatus({ label: '只读模式，不可修改文件', tone: 'info' })
      return
    }
    if (!deleteConfirm || !projectPath) return
    const { chapterId, token, fileCount, typedToken } = deleteConfirm
    const expectedToken = token || writeConfirmationToken(fileCount)
    if (typedToken !== expectedToken) return
    setDeleteConfirm((previous) => (previous ? { ...previous, busy: true } : null))
    try {
      const applied = await requestChapterDelete(sessionId, projectPath, chapterId, expectedToken, true)
      const failure = chapterDeleteFailure(applied)
      if (failure) throw new Error(failure)
      setDeleteConfirm(null)
      if (onCatalogChanged) onCatalogChanged()
      if (onStatus) onStatus({ label: '已删除章节：' + chapterId, tone: 'ok' })
    } catch (reason) {
      const message = String((reason && reason.message) || reason)
      if (onStatus) onStatus({ label: '删除失败：' + message, tone: 'danger' })
      setDeleteConfirm((previous) => (previous ? { ...previous, busy: false, error: message } : null))
    }
  }, [sessionId, deleteConfirm, projectPath, onCatalogChanged, onStatus, readOnly])

  // 序号空洞修复: the Host's 紧缩 action renumbers ordinals to 1..N in one atomic
  // batch. The entry is offered only while a hole exists — a control that repairs
  // something the book does not have is a control with nothing to do.
  // Where a chapter started from the stage header belongs.
  //
  // It used to go to `grouped.volumes[0]` unconditionally, so on 《示例作品》— eight
  // volumes — every chapter started from this button landed in 第一卷 no matter what
  // the writer was reading. The book's own order decides instead: the volume holding
  // the open chapter, else the last volume that holds chapters (writing continues at
  // the end), else the first volume.
  const nextChapterVolumeId = React.useCallback(() => {
    const holding = activeFilePath
      ? grouped.volumes.find((volume) => volume.chapters.some((chapter) => chapter.path === activeFilePath))
      : null
    if (holding) return holding.id
    for (let at = grouped.volumes.length - 1; at >= 0; at -= 1) {
      if (grouped.volumes[at].chapters.length > 0) return grouped.volumes[at].id
    }
    return grouped.volumes.length > 0 ? grouped.volumes[0].id : null
  }, [grouped.volumes, activeFilePath])

  const handleCompactOrdinals = React.useCallback(async () => {
    if (readOnly) {
      if (onStatus) onStatus({ label: '只读模式，不可修改文件', tone: 'info' })
      return
    }
    if (!projectPath) return
    try {
      if (onStatus) onStatus({ label: '正在检查章节序号连续性…', tone: '' })
      const url = chaptersUrl(projectPath)
      const preview = await requestJson(sessionId, url, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'compact' }),
      }, '紧缩章节序号预览')
      if (!preview.response.ok) throw new Error(preview.value.error || '紧缩序号失败')
      // The Host reports `rewritten` and `unchanged` as arrays. `Boolean([])` is
      // true, so treating `unchanged` as a flag made every preview look like a
      // no-op and the repair never ran.
      const isUnchanged = Array.isArray(preview.value.rewritten)
        ? preview.value.rewritten.length === 0
        : Boolean(preview.value.unchanged)
      if (isUnchanged) {
        if (onStatus) onStatus({ label: '章节序号连续，无需修复', tone: 'info' })
        return
      }
      const confirm = await requestJson(sessionId, url, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'compact', confirm_token: preview.value.confirm_token }),
      }, '紧缩章节序号确认')
      if (!confirm.response.ok) throw new Error(confirm.value.error || '紧缩序号确认失败')
      if (onCatalogChanged) onCatalogChanged()
      const rewritten = (confirm.value.rewritten && confirm.value.rewritten.length)
        || (preview.value.rewritten && preview.value.rewritten.length)
        || 0
      if (onStatus) onStatus({ label: '已修复序号空洞，紧缩 ' + rewritten + ' 章', tone: 'ok' })
    } catch (error) {
      if (onStatus) onStatus({ label: '修复序号空洞失败：' + ((error && error.message) || error), tone: 'danger' })
    }
  }, [sessionId, projectPath, onCatalogChanged, onStatus, readOnly])

  const setToggle = React.useCallback((toggleId) => {
    setStory((previous) => {
      const toggles = { ...previous.settings.toggles, [toggleId]: !previous.settings.toggles[toggleId] }
      const settings = { ...previous.settings, toggles }
      writeStorySettings(projectId, settings)
      return { ...previous, settings }
    })
  }, [projectId])

  const updateSettings = React.useCallback((settings) => {
    writeStorySettings(projectId, settings)
    patchStory({ settings })
  }, [projectId, patchStory])

  if (!project) return null

  const timelineFilter = state.filter
  const showRelations = timelineFilter !== 'foreshadowing'
  const showThreads = timelineFilter !== 'relations'

  const renderChapterRow = (chapter, siblings) => {
    const statusKey = chapter.summary_status || 'empty'
    // The chapter the writer has open is marked 当前工作区, as the frame draws it:
    // without the mark the list cannot answer "where am I" once the work grows past
    // a screenful.
    const isActive = Boolean(activeFilePath) && chapter.path === activeFilePath
    // Frame 15 draws the open chapter as the row with the raised fill and the teal
    // left rule; every other row is a plain hover row.
    return h('div', {
      key: chapter.id,
      // The row's own facts (word count, status, delete) are all flex-none, so on a
      // phone they cannot shrink and the title had nowhere left to go. The row stacks
      // there instead of running the two groups into each other.
      className: (isActive
        ? 'group flex flex-col gap-0.5 md:flex-row md:items-center md:justify-between px-4 py-1 bg-raised border-l-2 border-accent cursor-pointer'
        : 'group flex flex-col gap-0.5 md:flex-row md:items-center md:justify-between px-4 py-1 hover:bg-raised/70 transition-colors duration-100 cursor-pointer'),
      'data-dn-chapter-row': chapter.id,
      ...(isActive ? { 'data-dn-chapter-current': 'true' } : {}),
      onClick: () => handleOpenChapter(chapter),
    },
    h('div', { className: 'flex items-center gap-3 min-w-0' },
      // No grip: the row carried a drag handle that no drag was ever wired to, so it
      // promised reordering and did nothing. The host route does support reorder and
      // move, but until the list offers them the affordance has no business here.
      h('span', {
        className: isActive
          ? 'font-mono text-accent font-semibold w-14 flex-none'
          : 'font-mono text-ink-2 w-14 flex-none',
      }, '第 ' + String(chapter.ordinal).padStart(2, '0') + ' 章'),
      h('span', {
        className: isActive ? 'text-ink font-medium truncate' : 'text-ink truncate',
      }, chapter.title),
      isActive
        ? h('span', { className: 'px-1.5 py-0.5 rounded text-[10px] bg-accent/20 text-accent border border-accent/30 font-mono flex-none' }, '当前工作区')
        : null,
    ),
    h('div', { className: 'flex items-center gap-4 md:flex-none pl-7 md:pl-0' },
      h('span', { className: 'font-mono text-[11px] ' + (isActive ? 'text-ink-2' : 'text-ink-3') }, (Number(chapter.word_count) || 0).toLocaleString('en-US') + ' 字'),
      h('span', { className: CHAPTER_STATUS_CLASS[statusKey] || CHAPTER_STATUS_CLASS.empty, 'data-dn-chapter-status': statusKey }, CHAPTER_STATUS_LABELS[statusKey] || statusKey),
      h('div', { className: isActive ? 'flex items-center gap-1 opacity-100' : 'flex items-center gap-1 opacity-0 group-hover:opacity-100' },
        h('button', {
          type: 'button',
          className: 'appearance-none bg-transparent border-0 p-0.5 text-ink-2 hover:text-danger',
          'data-dn-chapter-action': 'delete',
          disabled: readOnly,
          'aria-disabled': readOnly ? 'true' : undefined,
          title: readOnly ? '只读模式，不可修改文件' : '删除章节',
          'aria-label': '删除 ' + chapter.title,
          onClick: (event) => { event.stopPropagation(); handleRemoveChapter(chapter) },
        }, h(Icon, { name: 'trash', size: 13 })),
      ),
    ),
    )
  }

  const renderVolume = (volume) => {
    const isCollapsed = collapsed[volume.id] === true
    const words = volume.chapters.reduce((sum, chapter) => sum + (Number(chapter.word_count) || 0), 0)
    return h('section', {
      key: volume.id,
      className: 'rounded-lg border border-line bg-panel overflow-hidden flex flex-col flex-shrink-0',
      'data-dn-volume-row': volume.id,
    },
    h('div', { className: 'flex flex-col gap-1 md:flex-row md:items-center md:justify-between px-4 py-1.5 bg-raised border-b border-line' },
      h('div', { className: 'flex items-center gap-2.5 min-w-0' },
        h('span', { className: 'text-violet flex' }, h(Icon, { name: 'book', size: 15 })),
        h('span', { className: 'font-semibold text-xs text-ink truncate' }, volume.title),
        volume.status
          ? h('span', { className: VOLUME_STATUS_CLASS[volume.status] || VOLUME_STATUS_CLASS.draft, 'data-dn-volume-status': volume.status }, VOLUME_STATUS_LABELS[volume.status] || volume.status)
          : null,
        h('span', { className: 'text-[11px] font-mono text-ink-3 flex-none' }, volume.chapters.length + ' 章 · ' + words.toLocaleString('en-US') + ' 字'),
      ),
      h('div', { className: 'flex items-center gap-2 md:flex-none pl-6 md:pl-0' },
        // An empty volume carries this action on its empty row instead, so one card
        // never shows the same button twice a line apart.
        volume.chapters.length === 0
          ? null
          : h('button', {
            type: 'button',
            className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150'
              + (readOnly ? ' opacity-50 cursor-not-allowed' : ''),
            'data-dn-volume-action': 'add-chapter',
            disabled: readOnly,
            'aria-disabled': readOnly ? 'true' : undefined,
            title: readOnly ? '只读模式，不可修改文件' : undefined,
            onClick: () => handleCreateChapter(volume.id),
          }, '+ 新增章节'),
        h('button', {
          type: 'button',
          className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150',
          'data-dn-volume-action': 'outline',
          onClick: () => handleOpenOutline(volume),
        }, '卷纲'),
        h('button', {
          type: 'button',
          className: 'appearance-none bg-transparent border-0 p-0.5 rounded text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150',
          'data-dn-volume-action': 'toggle',
          title: isCollapsed ? '展开' : '收起',
          'aria-label': (isCollapsed ? '展开 ' : '收起 ') + volume.title,
          onClick: () => handleToggleVolume(volume.id),
        }, h(Icon, { name: isCollapsed ? 'chevronRight' : 'chevronDown', size: 13 })),
      ),
    ),
    isCollapsed
      ? null
      : h('div', { className: 'divide-y divide-line/40 text-xs' },
        volume.chapters.length === 0
          // Most volumes of a work in progress are empty — 《示例作品》has seven of
          // its eight in this state — and an empty volume used to render as a header
          // with a blank strip under it, which reads as a failed load. The row names
          // the state and carries the same action the header does.
          ? h('button', {
            type: 'button',
            className: 'appearance-none w-full flex items-center justify-between gap-2 px-4 py-1.5 text-left text-[11px] text-ink-3 hover:text-ink hover:bg-raised/70 transition-colors duration-100'
              + (readOnly ? ' opacity-50 cursor-not-allowed' : ''),
            'data-dn-volume-empty': volume.id,
            'data-dn-volume-action': 'add-chapter',
            disabled: readOnly,
            'aria-disabled': readOnly ? 'true' : undefined,
            title: readOnly ? '只读模式，不可修改文件' : undefined,
            onClick: () => handleCreateChapter(volume.id),
          },
          h('span', null, '这一卷还没有章节'),
          h('span', { className: 'whitespace-nowrap' }, '+ 新增章节'),
          )
          : volume.chapters.map((chapter) => renderChapterRow(chapter, volume.chapters)),
      ),
    )
  }

  // A chapter the blueprint does not place is drawn in its own group rather than
  // silently dropped from the book: the list is the writer's only view of what the
  // work contains, so anything the work contains has to be somewhere on it.
  const renderStagingGroup = (id, title, hint, rows) => {
    if (rows.length === 0) return null
    const sorted = rows.slice().sort((a, b) => a.ordinal - b.ordinal)
    return h('section', {
      key: id,
      className: 'rounded-lg border border-line bg-panel overflow-hidden flex flex-col flex-shrink-0',
      'data-dn-volume-row': id,
    },
    h('div', { className: 'flex items-center gap-2.5 px-4 py-1.5 bg-raised border-b border-line' },
      h('span', { className: 'text-violet flex' }, h(Icon, { name: 'reference', size: 15 })),
      h('span', { className: 'font-semibold text-xs text-ink' }, title),
      h('span', { className: 'text-[11px] font-mono text-ink-3' }, hint),
    ),
    h('div', { className: 'divide-y divide-line/40 text-xs' }, sorted.map((chapter) => renderChapterRow(chapter, sorted))),
    )
  }

  // On a phone the stage is ONE scroller, not a fixed stage with a scroller inside
  // it: at 390px the pinned timeline and continuity cards took 390 of the 826px
  // column, so the chapter list — the thing this stage exists for — was left with a
  // ~400px window on a work with eight volumes. The whole column scrolls there, and
  // the desktop form keeps its own scroller with the timeline pinned below it.
  return h('div', {
    className: 'flex-1 flex flex-col px-4 md:px-6 py-3 overflow-y-auto md:overflow-hidden gap-2',
    'data-dn-volumes-stage': 'true',
  },
  // A phone has no room for the title, the tally and two actions on one line, so the
  // header stacks there instead of squeezing every label onto two characters a line.
  h('div', { className: 'flex flex-col gap-2 md:flex-row md:items-center md:justify-between pb-1.5 border-b border-line flex-shrink-0' },
    h('div', { className: 'flex items-baseline gap-3 flex-wrap' },
      h('h1', { className: 'text-sm font-bold tracking-tight text-ink whitespace-nowrap' }, '卷与章'),
      h('div', { className: 'text-[11px] font-mono text-ink-2' },
        activeView === 'outline'
          ? outlineSummary
          : '共 ' + grouped.volumes.length + ' 卷 · ' + chapters.length + ' 章 · ' + wordTotal.toLocaleString('en-US') + ' 字',
      ),
    ),
    h('div', { className: 'flex items-center gap-2' },
      // The two views read the same book from two angles: what the prose has been cut
      // into, and what it is meant to be written from. A segmented control rather than
      // a second stage, because they are two readings of one subject and a writer
      // moves between them constantly.
      h('div', {
        className: 'flex items-center rounded border border-line bg-bg overflow-hidden',
        role: 'group',
        'aria-label': '大纲或章节',
        'data-dn-volumes-view-seg': 'true',
      },
      h('button', {
        type: 'button',
        className: 'appearance-none whitespace-nowrap px-2.5 py-1 text-xs transition-colors duration-150 '
          + (activeView === 'outline' ? 'bg-raised text-ink' : 'bg-transparent text-ink-2 hover:text-ink'),
        'data-dn-volumes-view': 'outline',
        'aria-pressed': activeView === 'outline' ? 'true' : 'false',
        onClick: () => { if (onSelectView) onSelectView('outline') },
      }, '大纲'),
      h('button', {
        type: 'button',
        className: 'appearance-none whitespace-nowrap px-2.5 py-1 text-xs transition-colors duration-150 '
          + (activeView === 'chapters' ? 'bg-raised text-ink' : 'bg-transparent text-ink-2 hover:text-ink'),
        'data-dn-volumes-view': 'chapters',
        'aria-pressed': activeView === 'chapters' ? 'true' : 'false',
        onClick: () => { if (onSelectView) onSelectView('chapters') },
      }, '章节'),
      ),
      activeView === 'outline'
        ? null
        : h('button', {
          type: 'button',
          className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150'
            + (readOnly ? ' opacity-50 cursor-not-allowed' : ''),
          'data-dn-volumes-action': 'compact',
          'aria-label': '修复序号空洞',
          disabled: readOnly,
          'aria-disabled': readOnly ? 'true' : undefined,
          title: readOnly ? '只读模式，不可修改文件' : '修复序号空洞',
          onClick: handleCompactOrdinals,
        }, '修复序号空洞'),
      activeView === 'outline'
        ? null
        : h('button', {
          type: 'button',
          className: 'appearance-none px-2.5 py-1 rounded text-xs bg-accent text-accent-ink font-semibold hover:bg-accent-hover transition-colors duration-150 flex items-center gap-1'
            + (readOnly ? ' opacity-50 cursor-not-allowed' : ''),
          'data-dn-volumes-action': 'add-chapter',
          disabled: readOnly,
          'aria-disabled': readOnly ? 'true' : undefined,
          title: readOnly ? '只读模式，不可修改文件' : undefined,
          onClick: () => handleCreateChapter(nextChapterVolumeId()),
        }, h(Icon, { name: 'plus', size: 13 }), '新增章节'),
    ),
  ),

  activeView === 'outline'
    ? h(OutlineTree, {
      projection: outlineProjection,
      volumes: grouped.volumes,
      expanded,
      onToggle: handleToggleOutline,
      onOpenEvent,
      onOpenUnit,
      onOpenOutline,
      activeFilePath,
    })
    : h('div', { className: 'md:flex-1 md:min-h-0 md:overflow-y-auto flex flex-col gap-1.5', 'data-dn-volumes-list': 'true' },
    grouped.volumes.length === 0 && grouped.unfiled.length === 0 && grouped.unknown.length === 0
      ? h(Empty, {
        icon: 'novel',
        title: '这部作品还没有章节',
        hint: '新增第一章，它就会出现在这里；卷在作品大纲里建立。',
      })
      : null,
    grouped.volumes.map(renderVolume),
    renderStagingGroup('__unfiled__', '未归卷章节', '尚未指定所属卷', grouped.unfiled),
    renderStagingGroup('__unknown__', '卷引用无效', '所指定的卷在大纲中不存在', grouped.unknown),
    h('section', {
      className: 'rounded-lg border border-dashed border-line text-ink-3 hover:text-ink hover:border-line-strong text-xs py-2 text-center cursor-pointer transition-colors flex-shrink-0',
      'data-dn-volumes-action': 'add-volume',
    }, '+ 新增一卷'),
  ),

  // The timeline and the continuity panels are readings of the CHAPTER axis — a
  // relation changes at a chapter, a thread is planted at a chapter — so they stay
  // with the chapter list rather than following the writer into the outline.
  activeView === 'outline'
    ? null
    : h('section', { className: 'rounded-lg border border-line bg-panel p-2.5 flex flex-col justify-between flex-shrink-0', 'data-dn-timeline': 'true' },
    // The heading and its two panoramas wrap rather than share a line: at phone width
    // the single line squeezed the title to one character per row.
    h('div', { className: 'flex flex-wrap items-center justify-between gap-2 border-b border-line pb-1.5' },
      h('div', { className: 'flex items-center gap-2 min-w-0' },
        h('span', { className: 'text-accent flex flex-none' }, h(Icon, { name: 'timeline', size: 16 })),
        h('div', { className: 'flex flex-wrap items-center gap-x-2 gap-y-0.5' },
          h('h2', { className: 'text-xs font-semibold text-ink whitespace-nowrap' }, '关系与伏笔时间线'),
          h('span', { className: 'text-[11px] text-ink-3' }, '按章节推进的实体动态与线索网络'),
        ),
      ),
      h('div', { className: 'flex flex-wrap items-center gap-2.5' },
        h('div', { className: 'flex items-center bg-bg p-0.5 rounded border border-line' },
          TIMELINE_FILTERS.map((filter) => h('button', {
            key: filter.id,
            type: 'button',
            className: 'appearance-none border-0 bg-transparent px-2 py-0.5 text-[10px] ' + (timelineFilter === filter.id
              ? 'font-medium bg-raised text-accent rounded'
              : 'text-ink-2 hover:text-ink'),
            'data-dn-timeline-filter': filter.id,
            'aria-pressed': timelineFilter === filter.id ? 'true' : 'false',
            onClick: () => setState((previous) => ({ ...previous, filter: filter.id })),
          }, filter.label)),
        ),
        h('div', { className: 'flex items-center gap-1.5' },
          h('button', {
            type: 'button',
            className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line bg-raised text-ink-2 hover:text-ink flex items-center gap-1 transition-colors duration-150',
            'data-dn-timeline-entry': 'relations',
            onClick: () => { if (onSelectStage) onSelectStage('relations') },
          }, h(Icon, { name: 'relations', size: 12 }), '关系网络全景'),
          h('button', {
            type: 'button',
            className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line bg-raised text-ink-2 hover:text-ink flex items-center gap-1 transition-colors duration-150',
            'data-dn-timeline-entry': 'foreshadowing',
            onClick: () => { if (onSelectStage) onSelectStage('foreshadowing') },
          }, h(Icon, { name: 'foreshadowing', size: 12 }), '伏笔全景'),
        ),
      ),
    ),

    storyLoading
      ? h(Empty, { icon: 'info', title: '正在构建故事索引…' })
      : timeline.unavailable
      ? h(Empty, { icon: 'alert', title: timeline.unavailable.reason, hint: timeline.unavailable.howToComplete })
      : null,
    !timeline.unavailable && timeline.chapters.length === 0
      ? h(Empty, { icon: 'reference', title: '还没有可画在轴上的章节', hint: '新增章节后，它的关系变化与伏笔动作会画在这里。' })
      : null,
    !timeline.unavailable && timeline.chapters.length > 0
      ? h(VolumesTimeline, { timeline, showRelations, showThreads, onOpenChapter: handleOpenChapter })
      : null,
  ),

  // The timeline and the continuity panels are readings of the CHAPTER axis — a
  // relation changes at a chapter, a thread is planted at a chapter — so they stay
  // with the chapter list rather than following the writer into the outline.
  activeView === 'outline'
    ? null
    : h('section', { className: 'rounded-lg border border-line bg-panel p-2.5 flex flex-col justify-between flex-shrink-0', 'data-dn-volumes-panels': 'true' },
    h('div', { className: 'flex items-center justify-between' },
      h('div', { className: 'flex items-center gap-2' },
        h('span', { className: 'text-accent flex' }, h(Icon, { name: 'reference', size: 16 })),
        h('h2', { className: 'text-xs font-semibold text-ink' }, '故事连续性'),
      ),
      h('button', {
        type: 'button',
        className: 'appearance-none px-2 py-0.5 rounded text-[11px] border border-line bg-raised text-ink-2 hover:text-ink transition-colors duration-150',
        'data-dn-volumes-panels-toggle': 'true',
        onClick: () => setState((previous) => ({ ...previous, panelsOpen: !previous.panelsOpen })),
      }, state.panelsOpen ? '收起' : '展开'),
    ),
    state.panelsOpen
      ? h('div', { className: 'dn-volumes-panels-body', 'data-dn-volumes-panels-body': 'true' },
        h('div', { className: 'dn-story-switches' }, STORY_TOGGLE_IDS.map((id) => h('button', {
          key: id,
          type: 'button',
          className: 'dn-hud-filter' + (story.settings.toggles[id] ? ' is-active' : ''),
          'data-dn-story-switch': id,
          'aria-pressed': story.settings.toggles[id] ? 'true' : 'false',
          onClick: () => setToggle(id),
        }, STORY_TOGGLE_TITLES[id]))),
        storyLoading ? h(Empty, { icon: 'info', title: '正在构建故事索引…' }) : null,
        story.error ? h(Note, { tone: 'danger', icon: 'alert' }, '故事索引不可用：', h('div', null, story.error)) : null,
        story.settings.toggles.radar
          ? h(StoryRadarPanel, {
            radar: story.index ? buildForeshadowingRadar(story.index, { dormantThreshold: story.settings.dormantThreshold }) : null,
            index: story.index,
            threshold: story.settings.dormantThreshold,
            onThresholdChange: (value) => updateSettings({ ...story.settings, dormantThreshold: value }),
            soloThreadId: story.soloThreadId,
            onSelectThread: (threadId) => patchStory({ soloThreadId: threadId }),
            onOpenChapter: (ordinal) => handleOpenChapter({ ordinal }),
          })
          : null,
        story.settings.toggles.lint
          ? h(StoryLintPanel, {
            report: story.lint,
            loading: story.lintLoading,
            error: story.lintError,
            projectPath: projectPath,
            onOpenChapter: (ordinal) => handleOpenChapter({ ordinal }),
            onSoloThread: (threadId) => patchStory({ soloThreadId: threadId }),
          })
          : null,
        story.settings.toggles.ripple
          ? h(StoryRipplePanel, {
            index: story.index,
            selectedEntityId: story.entityId,
            ripple: story.index ? buildRipple(story.index, story.entityId) : null,
            query: story.entityQuery,
            onQuery: (value) => patchStory({ entityQuery: value }),
            onSelectEntity: (value) => patchStory({ entityId: value }),
            onOpenChapter: (ordinal) => handleOpenChapter({ ordinal }),
            onSoloThread: (threadId) => patchStory({ soloThreadId: threadId }),
          })
          : null,
        h(StoryRoutingPanel, {
          settings: story.settings,
          onSettingsChange: updateSettings,
          tier: story.tier,
          onTierChange: (value) => patchStory({ tier: value }),
          preview: story.preview,
          running: story.running,
          error: story.routingError,
          degradedNote: story.routingNote,
          lastResult: story.lastRoutedWith ? { actual: story.lastRoutedWith } : null,
          disabled: !story.index,
          onRun: async () => {
            try {
              const value = await postContinuityCommand(sessionId, {
                command: { action: 'preview', tier: story.tier, dormant_threshold: story.settings.dormantThreshold },
                project_path: projectPath,
              })
              patchStory({ preview: value.preview || value, routingNote: value.routing_note || '', routingError: '' })
            } catch (error) {
              patchStory({ routingError: String((error && error.message) || error) })
            }
          },
          onConfirm: async () => {
            try {
              patchStory({ running: true })
              const value = await postContinuityCommand(sessionId, {
                command: { action: 'dispatch', tier: story.tier, dormant_threshold: story.settings.dormantThreshold },
                project_path: projectPath,
                confirm: true,
              })
              // Without a bridge `onLaunch` is absent and the existing paste-ready
              // instruction remains the only path. The standalone shell supplies it,
              // so 「确认并派发」 really dispatches instead of asking for a manual copy.
              const launched = typeof onLaunch === 'function'
                ? await onLaunch({
                  mode: 'orchestrated',
                  kind: 'continuity-patrol',
                  prompt: continuityInstructionFor(value.command, value.dispatch),
                  payload: { command: value.command, dispatch: value.dispatch },
                  routing: value.command ? value.command.routing : undefined,
                })
                : null
              patchStory({
                running: false,
                confirmStatus: launched && launched.ok
                  ? (launched.bot
                    ? '已发送到 ' + launched.bot + '（专题 Chat）；巡检由 subagent 按路由配置运行。'
                    : '已派发到作品仓 Agent；巡检由 subagent 按路由配置运行。')
                  : typeof onLaunch === 'function'
                    ? (launched && launched.reason === 'local_only'
                      ? (launched.message || '仅支持在本机 Orca 中操作')
                      : launched && launched.copied
                        ? 'Orca 桥接不可用，指令已复制到剪贴板；请粘贴到 Orca Chat 执行。'
                        : 'Orca 桥接不可用，且自动复制失败，请手动复制指令后执行。')
                    : '已派发。请在 Orca Chat 中执行该指令；巡检由 subagent 按路由配置运行。',
                routingNote: value.routing_note || story.routingNote,
                lastRoutedWith: value.command ? value.command.routing : story.lastRoutedWith,
              })
            } catch (error) {
              patchStory({ running: false, routingError: String((error && error.message) || error) })
            }
          },
        }),
      )
      : null,
  ),

  deleteConfirm
    ? h(Modal, {
      title: '删除章节',
      onClose: () => setDeleteConfirm(null),
      width: 560,
      label: '删除章节确认',
      actions: [
        h('button', {
          key: 'cancel',
          type: 'button',
          className: 'dn-btn',
          onClick: () => setDeleteConfirm(null),
        }, '取消'),
        h('button', {
          key: 'confirm',
          type: 'button',
          className: 'dn-btn is-danger',
          'data-dn-delete-confirm': 'true',
          disabled: deleteConfirm.busy || deleteConfirm.typedToken !== (deleteConfirm.token || writeConfirmationToken(deleteConfirm.fileCount)),
          onClick: handleExecuteConfirmedDelete,
        }, deleteConfirm.busy ? '删除中…' : '确认删除'),
      ],
    },
    h('div', { className: 'dn-dialog-section' },
      h('div', { className: 'dn-dialog-section-head' },
        h('span', { className: 'dn-dialog-section-title' }, '引用清单（' + deleteConfirm.references.length + '）'),
      ),
      h('div', { className: 'dn-meta' },
        '第 ' + deleteConfirm.ordinal + ' 章被以下剧本场次引用。删除后场次保留原引用并标记为悬空，不会被自动改写：',
      ),
      // Every reference is drawn with the fields the Host reports on it
      // (scene_id / episode_id / role / coverage), and every one of them blocks the
      // delete — which is exactly why the confirmation exists.
      deleteConfirm.references.map((reference) => h('div', {
        key: reference.scene_id,
        className: 'dn-dialog-ref is-blocking',
      },
      h('span', { className: 'dn-dialog-ref-chip' }, '镜头板'),
      h('span', { className: 'dn-dialog-ref-text' },
        '场次 ' + reference.scene_id
        + (reference.episode_id ? '（第 ' + reference.episode_id + ' 集）' : '')
        + ' 以 ' + (reference.role || '未标注') + ' 关系改编自本章，覆盖度 ' + (reference.coverage || '未标注') + '。',
      ),
      h('span', { className: 'dn-dialog-ref-flag' }, '需先处理'),
      )),
    ),
    h('p', null, '请输入确认口令以继续：', h('code', { className: 'dn-mono' }, deleteConfirm.token || writeConfirmationToken(deleteConfirm.fileCount))),
    h(TextField, {
      label: '确认口令',
      value: deleteConfirm.typedToken,
      onChange: (value) => setDeleteConfirm((previous) => (previous ? { ...previous, typedToken: value } : null)),
      placeholder: deleteConfirm.token || writeConfirmationToken(deleteConfirm.fileCount),
    }),
    deleteConfirm.error ? h(Note, { tone: 'danger', icon: 'alert' }, deleteConfirm.error) : null,
    )
    : null,
  )
}

/**
 * The 大纲 view: 卷 > 单元 > 事件.
 *
 * Three levels rather than the chapter list's two, because the outline is the plan
 * the prose is written from rather than what it was cut into. An event is a single
 * outline sentence, and clicking it opens that event's prose — the writing entry
 * point. A unit is not a file: its prose is its events' bodies concatenated, and it
 * is reached through the unit row's own 单元正文 button rather than by clicking the
 * row, because clicking a row in a tree means open or close.
 *
 * Each event row is numbered by its position in the unit. The number is display
 * only — it is not written back to the outline, and it is not the event file's
 * `ordinal` (which can have gaps).
 *
 * A long work holds thousands of events (5177 in one of the works on disk), so the
 * tree renders a unit's events only while that unit is open. Rendering every event
 * of every unit would build tens of thousands of rows to show a handful.
 *
 * @param {{projection: object|null, volumes: Array<object>, collapsed: object,
 *   onToggle: Function, onOpenEvent: Function, onOpenUnit: Function,
 *   onOpenOutline: Function, activeFilePath: string}} props - the Host's outline
 *   projection, the volume registry, the collapsed-unit set, and the four openers.
 * @returns {object} React element.
 */
function OutlineTree({ projection, volumes, expanded, onToggle, onOpenEvent, onOpenUnit, onOpenOutline, activeFilePath }) {
  if (!projection) {
    return h('div', { className: 'flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5', 'data-dn-outline-tree': 'true' },
      h(Empty, {
        icon: 'outline',
        title: '这部作品还没有大纲',
        hint: '在作品大纲里建立卷、单元与事件，它们会出现在这里。',
      }),
    )
  }

  const units = projection.units
  const volumeList = Array.isArray(volumes) ? volumes : []
  const known = new Map(volumeList.map((volume) => [String(volume.id), volume]))
  // Units whose volume the blueprint does not declare are grouped rather than
  // dropped: the outline is the writer's plan, and a unit pointing at a volume that
  // does not exist is a defect to see, not one to hide.
  const groups = []
  for (const volume of volumeList) {
    groups.push({ id: String(volume.id), title: volume.title || String(volume.id), volume, units: [] })
  }
  const byId = new Map(groups.map((group) => [group.id, group]))
  const orphans = { id: '__orphan__', title: '未归卷单元', volume: null, units: [] }
  for (const unit of units) {
    const group = unit.volume_id === null ? null : byId.get(String(unit.volume_id))
    if (group === undefined || group === null) orphans.units.push(unit)
    else group.units.push(unit)
  }
  if (orphans.units.length > 0) groups.push(orphans)

  const renderEvent = (unit, event, position) => {
    const isActive = Boolean(activeFilePath && event.path === activeFilePath)
    const written = event.status === 'written'
    return h('div', {
      key: unit.id + ':' + position,
      className: 'flex items-start gap-2 px-3 py-1 cursor-pointer transition-colors duration-150 '
        + (isActive ? 'bg-accent/10' : 'hover:bg-raised'),
      'data-dn-outline-event': event.path || (unit.id + ':' + position),
      ...(written ? {} : { 'data-dn-outline-event-missing': 'true' }),
      onClick: () => { if (onOpenEvent) onOpenEvent(event.path) },
    },
    // 行首编号是「本单元第几个事件」，按事件在单元里的位置算，只用来定位与指认；
    // 它不写回大纲，也不等于事件文件名的 ordinal——序号可能有空洞，位置没有。
    h('span', {
      className: 'font-mono text-[10px] w-6 flex-none mt-0.5 text-right ' + (written ? 'text-ink-3' : 'text-ink-2'),
      title: '本单元第 ' + (position + 1) + ' 个事件',
    }, String(position + 1)),
    written
      ? null
      : h('span', { className: 'font-mono text-[10px] flex-none mt-0.5 text-warn', title: '尚无正文' }, '待写'),
    h('span', { className: 'flex-1 min-w-0 text-xs leading-5 ' + (written ? 'text-ink' : 'text-ink-2') }, event.outline_text),
    written && event.word_count > 0
      ? h('span', { className: 'font-mono text-[10px] text-ink-3 flex-none mt-0.5' }, event.word_count.toLocaleString('en-US') + ' 字')
      : null,
    )
  }

  const renderUnit = (unit) => {
    // Absent means closed: the tree opens on demand, never by default.
    const isExpanded = expanded['unit:' + unit.id] === true
    const written = unit.events.filter((event) => event.status === 'written').length
    const words = unit.events.reduce((sum, event) => sum + (Number(event.word_count) || 0), 0)
    return h('section', {
      key: unit.id,
      className: 'border-t border-line/40 first:border-t-0',
      'data-dn-outline-unit': unit.id,
    },
    // The whole row is the unit's switch: clicking a unit opens its events, and the
    // unit's prose is a separate destination behind its own button. Reading the unit
    // and opening the unit are two different intents, and the row belongs to the
    // first — a writer scanning the tree is opening and closing, not reading.
    h('div', {
      className: 'flex items-center justify-between gap-2 px-3 py-1.5 cursor-pointer hover:bg-raised transition-colors duration-150',
      'data-dn-outline-unit-head': unit.id,
      onClick: () => onToggle('unit:' + unit.id),
    },
    h('div', { className: 'flex items-center gap-2.5 min-w-0' },
      h('button', {
        type: 'button',
        className: 'appearance-none bg-transparent border-0 p-0.5 rounded text-ink-2 hover:text-ink transition-colors duration-150 flex-none',
        'data-dn-outline-unit-toggle': unit.id,
        title: isExpanded ? '收起' : '展开',
        'aria-label': (isExpanded ? '收起 ' : '展开 ') + (unit.title || unit.id),
        onClick: (event) => { event.stopPropagation(); onToggle('unit:' + unit.id) },
      }, h(Icon, { name: isExpanded ? 'chevronDown' : 'chevronRight', size: 13 })),
      h('span', { className: 'text-xs font-medium text-ink truncate' }, unit.title || unit.id),
      h('span', { className: 'font-mono text-[10px] text-ink-3 flex-none' }, unit.id),
      h('span', { className: 'text-[11px] font-mono text-ink-3 flex-none' },
        written + '/' + unit.events.length + ' 事件 · ' + words.toLocaleString('en-US') + ' 字',
      ),
      unit.unbound.length > 0
        ? h('span', {
          className: 'px-1.5 py-0.5 rounded text-[10px] font-mono flex-none border border-warn/40 bg-warn/10 text-warn',
          'data-dn-outline-unbound': unit.id,
          title: '这些正文所对应的大纲事件已不在本单元里，需要人工决定怎么处理',
        }, '待重新挂接 ' + unit.unbound.length)
        : null,
    ),
    // The unit's prose is entered from here and only from here: the row above is the
    // switch. `stopPropagation` keeps one click from both opening the prose and
    // toggling the row underneath it.
    h('button', {
      type: 'button',
      className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150 flex-none',
      'data-dn-outline-unit-open': unit.id,
      title: '阅读单元正文',
      onClick: (event) => { event.stopPropagation(); if (onOpenUnit) onOpenUnit(unit.id) },
    }, '单元正文'),
    ),
    isExpanded
      ? h('div', { className: 'divide-y divide-line/30' },
        unit.events.length === 0
          ? h('div', { className: 'px-3 py-1.5 text-[11px] text-ink-3' }, '这个单元还没有事件。')
          : unit.events.map((event, index) => renderEvent(unit, event, index)),
      )
      : null,
    )
  }

  const renderGroup = (group) => {
    const isExpanded = expanded['volume:' + group.id] === true
    const eventCount = group.units.reduce((sum, unit) => sum + unit.events.length, 0)
    const writtenCount = group.units.reduce(
      (sum, unit) => sum + unit.events.filter((event) => event.status === 'written').length,
      0,
    )
    return h('section', {
      key: group.id,
      className: 'rounded-lg border border-line bg-panel overflow-hidden flex flex-col flex-shrink-0',
      'data-dn-outline-volume': group.id,
    },
    // Like the unit row, the volume's header is its switch: the 卷纲 button is the
    // only other action on it, so the rest of the row belongs to open/close.
    h('div', {
      className: 'flex flex-col gap-1 md:flex-row md:items-center md:justify-between px-4 py-1.5 bg-raised border-b border-line cursor-pointer hover:bg-raised transition-colors duration-150',
      'data-dn-outline-volume-head': group.id,
      onClick: () => onToggle('volume:' + group.id),
    },
      h('div', { className: 'flex items-center gap-2.5 min-w-0' },
        h('span', { className: 'text-violet flex' }, h(Icon, { name: 'book', size: 15 })),
        h('span', { className: 'font-semibold text-xs text-ink truncate' }, group.title),
        h('span', { className: 'text-[11px] font-mono text-ink-3 flex-none' },
          group.units.length + ' 单元 · ' + eventCount + ' 事件 · 已写 ' + writtenCount,
        ),
      ),
      h('div', { className: 'flex items-center gap-2 md:flex-none pl-6 md:pl-0' },
        group.volume
          ? h('button', {
            type: 'button',
            className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150',
            'data-dn-outline-volume-action': 'outline',
            onClick: (event) => { event.stopPropagation(); if (onOpenOutline) onOpenOutline(group.volume.id) },
          }, '卷纲')
          : null,
        h('button', {
          type: 'button',
          className: 'appearance-none bg-transparent border-0 p-0.5 rounded text-ink-2 hover:text-ink hover:bg-panel transition-colors duration-150',
          'data-dn-outline-volume-toggle': group.id,
          title: isExpanded ? '收起' : '展开',
          'aria-label': (isExpanded ? '收起 ' : '展开 ') + group.title,
          onClick: (event) => { event.stopPropagation(); onToggle('volume:' + group.id) },
        }, h(Icon, { name: isExpanded ? 'chevronDown' : 'chevronRight', size: 13 })),
      ),
    ),
    isExpanded
      ? (group.units.length === 0
        ? h('div', { className: 'px-4 py-2 text-[11px] text-ink-3' }, '这一卷还没有单元。')
        : h('div', null, group.units.map(renderUnit)))
      : null,
    )
  }

  const hasAnyUnit = units.length > 0
  return h('div', {
    className: 'flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5',
    'data-dn-outline-tree': 'true',
  },
  !hasAnyUnit
    ? h(Empty, {
      icon: 'outline',
      title: '这部作品还没有单元',
      hint: '在作品大纲里建立卷、单元与事件，它们会出现在这里。',
    })
    : null,
  hasAnyUnit ? groups.map(renderGroup) : null,
  )
}

/**
 * A unit's prose: its events' bodies concatenated in outline order.
 *
 * This page is derived, not stored — there is no unit file, and the text is the sum
 * of the event files. It is therefore read-only: saving it would mean deciding how
 * to split an edited whole back into events, which is a different feature. Editing
 * happens one event at a time, and each block here opens its own event's editor.
 *
 * The bodies come from the Story Index rather than the catalogue: a long work holds
 * thousands of events, so the catalogue carries each event's state without its text.
 *
 * @param {{sessionId: string, project: object, unit: object, onStatus?: Function,
 *   onOpenEvent?: Function}} props - the conversation, the work, the projected unit,
 *   the status line and the event opener.
 * @returns {object} React element.
 */
function UnitProseView({ sessionId, project, unit, onStatus, onOpenEvent }) {
  const projectPath = project ? project.path : null
  const unitId = unit ? unit.id : null
  const [blocks, setBlocks] = React.useState(null)
  const [error, setError] = React.useState('')

  // The joined prose comes from its own route rather than the story index: the text
  // of a whole outline is megabytes, and a unit is read one at a time. The join is
  // the Host's, so a block here cannot disagree with the projection about which
  // event it is.
  React.useEffect(() => {
    if (!projectPath || !unitId) return undefined
    let cancelled = false
    setBlocks(null)
    setError('')
    fetchUnitProse(sessionId, projectPath, unitId)
      .then((value) => {
        if (cancelled) return
        setBlocks(value.blocks)
      })
      .catch((reason) => {
        if (cancelled) return
        setError(String((reason && reason.message) || reason))
      })
    return () => { cancelled = true }
  }, [sessionId, projectPath, unitId])

  if (!unit) {
    return h(Pane, { flush: true, ariaLabel: '单元正文' },
      h(Empty, { icon: 'outline', title: '尚未选择单元', hint: '从大纲视图中选择一个单元。' }),
    )
  }

  const events = Array.isArray(unit.events) ? unit.events : []
  const written = events.filter((event) => event.status === 'written')
  const words = events.reduce((sum, event) => sum + (Number(event.word_count) || 0), 0)
  const loading = blocks === null && !error
  // Until the join arrives the projection's own events are drawn, so the page shows
  // the unit's real shape immediately instead of an empty frame.
  const rows = blocks === null ? events : blocks

  const renderBlock = (event, index) => {
    const body = typeof event.body === 'string' ? event.body : ''
    const rendered = body.trim() ? renderMarkdown(body, { breakOnLine: true }) : null
    return h('section', {
      key: event.path || index,
      className: 'border-t border-line first:border-t-0 pt-5 first:pt-0',
      'data-dn-unit-event': event.path || String(index),
    },
    h('div', { className: 'flex items-baseline gap-2.5 flex-wrap' },
      h('span', { className: 'font-mono text-[10px] text-ink-3' }, event.status === 'written' ? String(event.ordinal) : '待写'),
      h('span', { className: 'text-xs text-ink-2 flex-1 min-w-0' }, event.outline_text),
      h('button', {
        type: 'button',
        className: 'appearance-none whitespace-nowrap px-2 py-0.5 rounded text-[11px] border border-line text-ink-2 hover:text-ink hover:bg-raised transition-colors duration-150',
        'data-dn-unit-event-open': event.path || String(index),
        onClick: () => { if (onOpenEvent) onOpenEvent(event.path) },
      }, event.status === 'written' ? '编辑正文' : '开始写'),
    ),
    loading
      ? h('div', { className: 'text-[11px] text-ink-3 mt-2' }, '正在读取…')
      : (rendered
        ? h('div', { className: 'dn-reader-md mt-2 select-text', 'data-dn-unit-event-body': event.path || String(index) }, rendered)
        : h('div', { className: 'text-[11px] text-ink-3 mt-2' }, '这个事件还没有正文。')),
    )
  }

  return h(Pane, { flush: true, ariaLabel: '单元正文' },
  h('header', { className: 'min-h-16 px-4 md:px-6 py-2 bg-panel border-b border-line flex flex-wrap items-center justify-between gap-2 flex-shrink-0' },
    h('div', { className: 'flex flex-col justify-center gap-1 min-w-0' },
      h('div', { className: 'flex items-center gap-3 min-w-0' },
        h('h1', { className: 'text-base font-semibold text-ink tracking-tight truncate', 'data-dn-unit-title': 'true' }, unit.title || unit.id),
        h(Badge, null, '单元正文'),
      ),
      h('div', { className: 'flex items-center gap-4 text-xs text-ink-3' },
        h('span', { className: 'text-ink-2' }, written.length + '/' + events.length + ' 事件 · ' + words.toLocaleString('en-US') + ' 字'),
        h('span', null, '由事件正文拼接而成，只读'),
      ),
    ),
  ),
  error ? h(Note, { tone: 'danger', icon: 'alert' }, '单元正文读取失败：', h('div', null, error)) : null,
  h('div', { className: 'flex-1 overflow-y-auto px-4 py-6 md:px-12 md:py-10 flex justify-center' },
    h('div', { className: 'w-full max-w-3xl space-y-6' },
      events.length === 0
        ? h(Empty, { icon: 'outline', title: '这个单元还没有事件', hint: '在作品大纲里为它添加事件。' })
        : rows.map(renderBlock),
    ),
  ),
  )
}

/**
 * The chapter axis, with relation changes above it and foreshadowing below.
 *
 * Both rows are placed by the chapter's position on the axis rather than by a pixel
 * centre: the axis is the single source of "where chapter N is", so a marker can
 * never sit under a different chapter than the one it describes.
 *
 * @param {{timeline: object, showRelations: boolean, showThreads: boolean,
 *   onOpenChapter: Function}} props - the projection and the two row switches.
 * @returns {object} React element.
 */
// The volume outline is the one document behind a 卷纲 button: the volume's own
// entry in blueprint.yaml. It is a Spec record, so it saves through the two-phase
// story-save route rather than the generic file PUT — the same contract the canon
// form uses, which is why the form is that form's renderer rather than a second
// one written against the same descriptors.
//
// The chapter list below the form is read-only on purpose. Re-homing a chapter is
// the chapter's own business and already has an owner; a second control here would
// be a second truth about which volume a chapter belongs to.
function VolumeOutlineView({ sessionId, project, volume, onStatus, onCatalogChanged }) {
  const projectPath = project && project.path ? project.path : null
  const volumeId = volume && volume.id ? String(volume.id) : null
  const [snapshot, setSnapshot] = React.useState(null)
  const [formData, setFormData] = React.useState(null)
  const [initialData, setInitialData] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState('')
  const [recovery, setRecovery] = React.useState(null)

  const filePath = projectPath ? projectPath + '/01_novel/outlines/blueprint.yaml' : null

  const chapters = React.useMemo(
    () => (project ? chapterAssetsFor(project) : []).slice().sort((a, b) => a.ordinal - b.ordinal),
    [project],
  )
  const volumeChapters = React.useMemo(
    () => chapters.filter((chapter) => String(chapter.volume_id || '') === String(volumeId || '')),
    [chapters, volumeId],
  )
  const wordTotal = volumeChapters.reduce((sum, chapter) => sum + (Number(chapter.word_count) || 0), 0)

  const loadData = React.useCallback(async () => {
    if (!filePath) return
    setBusy(true)
    setStatus('读取卷纲中…')
    try {
      const { response, value } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } }, '卷纲读取')
      if (!response.ok) throw new Error(value.error || '卷纲读取失败')
      setSnapshot(value)
      if (value.data === undefined || value.data === null) {
        setFormData({})
        setInitialData({})
        setStatus('该文件无法解析')
        return
      }
      // The form edits ONE volume, but it saves the whole file: the descriptor table
      // is the file's, and a save that sent only this volume would drop every other.
      // The state therefore stays the whole document, and the renderer is handed this
      // volume's descriptors re-rooted onto its own index in that document.
      setFormData(value.data)
      setInitialData(value.data)
      setRecovery(null)
      setStatus('')
    } catch (reason) {
      setStatus('读取失败：' + String((reason && reason.message) || reason))
    } finally {
      setBusy(false)
    }
  }, [sessionId, filePath])

  React.useEffect(() => { loadData() }, [loadData])

  const isDirty = React.useMemo(
    () => JSON.stringify(formData) !== JSON.stringify(initialData),
    [formData, initialData],
  )

  const volumeIndex = React.useMemo(() => {
    const all = formData && Array.isArray(formData.volumes) ? formData.volumes : []
    return all.findIndex((entry) => entry && String(entry.id) === String(volumeId))
  }, [formData, volumeId])

  const descriptors = React.useMemo(() => {
    if (volumeIndex < 0) return []
    const collection = (CANON_FORMS.blueprint || []).find((desc) => desc.path === 'volumes')
    if (!collection || !Array.isArray(collection.itemFields)) return []
    const root = 'volumes.' + volumeIndex
    // Only the top level is re-rooted. A nested field is rendered with its parent's
    // resolved path as the prefix (`renderFormField` prepends it), so re-rooting the
    // children here would prefix them twice and every value under 高潮兑现 would read
    // back as undefined — the fields would render empty against a file that has them.
    const reroot = (field) => ({ ...field, path: root + '.' + field.path })
    // The volume id and its ordinal are how the file's other volumes are indexed and
    // how chapters find their home; the writer reads them in the header instead of
    // retyping them here, where a typo would orphan every chapter in the volume.
    return collection.itemFields
      .filter((field) => field.path !== 'id' && field.path !== 'order')
      .map(reroot)
  }, [volumeIndex])

  const updateField = (path, value) => {
    setFormData((previous) => setByPath(previous, path, value))
  }
  const clearField = (path) => {
    setFormData((previous) => unsetByPath(previous, path))
  }
  const updateFields = (entries) => {
    setFormData((previous) => entries.reduce((acc, [path, value]) => setByPath(acc, path, value), previous))
  }

  async function save() {
    if (!snapshot || !formData || busy || recovery) return
    setBusy(true)
    setStatus('保存中…')
    try {
      const files = [{ path: filePath, kind: 'yaml', data: formData, baseVersion: snapshot.version }]
      const preview = await postStorySave(sessionId, { project_path: projectPath, files })
      if (preview.blocking && preview.blocking.length > 0) {
        setRecovery({ message: (preview.blocking[0] && preview.blocking[0].message) || '文件已在磁盘上被修改' })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }
      const applied = await postStorySave(sessionId, { project_path: projectPath, files, confirm_token: preview.confirm_token })
      const written = applied.written && applied.written[0]
      setSnapshot({
        path: filePath,
        content: written ? written.content : snapshot.content,
        version: written ? written.version : snapshot.version,
      })
      setInitialData(formData)
      setStatus('已保存')
      if (onCatalogChanged) onCatalogChanged()
    } catch (reason) {
      if (reason && (reason.status === 412 || reason.code === 'version_mismatch')) {
        setRecovery({ message: reason.message || '文件已在磁盘上被修改' })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }
      setStatus('保存失败：' + String((reason && reason.message) || reason))
    } finally {
      setBusy(false)
    }
  }

  if (!volume) {
    return h(Pane, { flush: true, ariaLabel: '卷纲' },
      h(Empty, { icon: 'reference', title: '该卷已不在大纲中', hint: '返回卷与章列表，重新选择一卷。' }),
    )
  }

  return h('div', { className: 'flex-1 flex flex-col px-6 py-3 overflow-y-auto gap-3', 'data-dn-volume-outline': volumeId },
    h('div', { className: 'flex items-center justify-between pb-1.5 border-b border-line flex-shrink-0' },
      h('div', { className: 'flex items-baseline gap-3' },
        h('h1', { className: 'text-sm font-bold tracking-tight text-ink' }, volume.title || volumeId),
        h('div', { className: 'text-[11px] font-mono text-ink-2' },
          (VOLUME_STATUS_LABELS[volume.status] || volume.status || '') + ' · 共 '
            + volumeChapters.length + ' 章 · ' + wordTotal.toLocaleString('en-US') + ' 字',
        ),
      ),
      h('div', { className: 'flex items-center gap-2' },
        isDirty ? h(Badge, { tone: 'warn' }, '未保存') : null,
        h('button', {
          type: 'button',
          className: 'appearance-none px-2.5 py-1 rounded text-xs bg-accent text-accent-ink font-semibold hover:bg-accent-hover transition-colors duration-150 flex items-center gap-1 disabled:opacity-50',
          'data-dn-outline-action': 'save',
          disabled: busy || !isDirty,
          onClick: save,
        }, h(Icon, { name: 'save', size: 13 }), '保存卷纲'),
      ),
    ),

    recovery ? h(Note, { tone: 'danger', icon: 'conflict' }, recovery.message) : null,
    status && status.indexOf('失败') >= 0 ? h(Note, { tone: 'danger', icon: 'alert' }, status) : null,

    h('div', { className: 'flex flex-col gap-3' },
      h('section', { className: 'bg-panel border border-line rounded-lg p-4' },
        volumeIndex < 0
          ? h(Empty, { icon: 'alert', title: '该卷已不在大纲中', hint: '返回卷与章列表，重新选择一卷。' })
          : renderFormByDescriptors(descriptors, formData, updateField, {
            spec: 'blueprint',
            allEntities: [],
            entityNameMap: {},
            setFormData,
            clearField,
            updateFields,
          }),
      ),

      h('section', { className: 'bg-panel border border-line rounded-lg overflow-hidden', 'data-dn-outline-chapters': 'true' },
        h('div', { className: 'flex items-center justify-between px-4 py-2 border-b border-line' },
          h('h2', { className: 'text-xs font-semibold text-ink' }, '本卷章节一览'),
          h('span', { className: 'text-[11px] font-mono text-ink-3' }, '共 ' + volumeChapters.length + ' 章 · 只读参照'),
        ),
        volumeChapters.length === 0
          ? h(Empty, { icon: 'novel', title: '这一卷还没有章节', hint: '在卷与章列表里为它新增一章。' })
          : h('ol', { className: 'divide-y divide-line/40 text-xs' }, volumeChapters.map((chapter) => h('li', {
            key: chapter.id || chapter.ordinal,
            className: 'flex items-center gap-3 px-4 py-1 hover:bg-raised/70 transition-colors duration-100',
            'data-dn-outline-chapter': String(chapter.ordinal),
          },
          h('span', { className: 'font-mono text-ink-2 w-14 flex-none' }, '第 ' + String(chapter.ordinal).padStart(2, '0') + ' 章'),
          h('span', { className: 'text-ink truncate' }, chapter.title),
          h('span', { className: 'flex-1' }),
          h('span', { className: 'font-mono text-ink-3 text-[11px] flex-none' }, (Number(chapter.word_count) || 0).toLocaleString('en-US') + ' 字'),
          h('span', { className: CHAPTER_STATUS_CLASS[chapter.summary_status] || CHAPTER_STATUS_CLASS.empty }, CHAPTER_STATUS_LABELS[chapter.summary_status] || chapter.summary_status || ''),
          ))),
      ),
    ),
  )
}

function VolumesTimeline({ timeline, showRelations, showThreads, onOpenChapter }) {
  const chapters = timeline.chapters
  const slotOf = (ordinal) => {
    const at = chapters.findIndex((chapter) => chapter.ordinal === ordinal)
    return at < 0 ? null : at
  }
  // A marker whose chapter is not on the axis is dropped rather than pinned to
  // slot 0: the leftmost tick is a real chapter, and drawing an unrelated change
  // there would claim it belongs to chapter one.
  const slotPercent = (ordinal) => {
    const at = slotOf(ordinal)
    if (at === null || chapters.length === 0) return null
    return ((at + 0.5) * (100 / chapters.length)) + '%'
  }
  const relations = showRelations ? timeline.relations : []
  const threads = showThreads ? timeline.threads : []

  // A marker's label is centred on its chapter, and a centred label that sits near
  // either end of the axis runs off the card: measured at a 390px viewport, the
  // rightmost thread marker started at x=275 with a 178px label and ended at x=453,
  // 88px past the card's right edge — the text was cut by the stage's own overflow.
  // Anchoring by position keeps every label inside the axis without moving the tick
  // it belongs to: the anchor point stays the chapter, only the label's direction
  // changes. The middle half keeps the centred form the frame draws.
  const labelAlign = (at) => {
    const share = chapters.length > 0 ? at / chapters.length : 0.5
    if (share <= 0.25) return 'translateX(0)'
    if (share >= 0.75) return 'translateX(-100%)'
    return 'translateX(-50%)'
  }

  // The axis is the app's own percentage layout rather than frame 15's 12-column
  // grid, so the positions stay; only the frame's colours and type come across.
  return h('div', { className: 'relative w-full py-1 select-none' },
    h('div', { className: 'relative h-5', 'data-dn-timeline-relations': 'true' }, relations.map((relation, at) => {
      const left = slotPercent(relation.ordinal)
      if (left === null) return null
      const slot = slotOf(relation.ordinal)
      return h('button', {
        key: relation.ordinal + ':' + at,
        type: 'button',
        className: 'absolute top-0 text-[10px] font-mono text-accent whitespace-nowrap hover:text-ink transition-colors max-w-[70%] overflow-hidden text-ellipsis',
        'data-dn-timeline-relation': String(relation.ordinal),
        style: { left, transform: labelAlign(slot) },
        title: relation.label + '：' + relation.change,
        onClick: () => onOpenChapter({ ordinal: relation.ordinal }),
      }, relation.label + '　' + relation.change)
    })),

    // Each tick is placed by the same slotPercent the markers use: the axis is the
    // single source of "where chapter N is", so a tick without a `left` would stack
    // every chapter at the axis origin while the markers sat under their own
    // chapters — the tick and the marker would name different positions.
    h('div', { className: 'relative w-full h-10' },
      h('div', { className: 'absolute left-0 right-0 top-1/2 h-[1px] bg-line -translate-y-1/2' }),
      chapters.map((chapter, at) => h('button', {
        key: chapter.ordinal,
        type: 'button',
        className: 'absolute -translate-x-1/2 top-1/2 -translate-y-1/2 flex flex-col items-center gap-1 group',
        'data-dn-timeline-tick': String(chapter.ordinal),
        style: { left: ((at + 0.5) * (100 / chapters.length)) + '%' },
        title: chapter.title,
        onClick: () => onOpenChapter(chapter),
      },
      h('span', { className: 'w-2.5 h-2.5 rounded-full bg-panel border-2 border-ink-3 group-hover:border-accent transition-colors' }),
      h('span', { className: 'font-mono text-[10px] text-ink-3' }, String(chapter.ordinal).padStart(2, '0'))))),

    h('div', { className: 'relative', 'data-dn-timeline-threads': 'true' }, threads.map((thread) => {
      const placed = thread.markers
        .map((marker) => ({ marker, left: slotPercent(marker.ordinal) }))
        .filter((entry) => entry.left !== null)
      if (placed.length === 0) return null
      return h('div', {
        key: thread.threadId,
        className: 'relative h-5',
        'data-dn-timeline-thread': thread.threadId,
      }, placed.map((entry) => h('button', {
        key: entry.marker.ordinal,
        type: 'button',
        className: 'absolute top-0 text-[10px] font-mono text-ink-2 whitespace-nowrap hover:text-ink transition-colors flex items-center gap-1 max-w-[70%] overflow-hidden',
        'data-dn-timeline-marker': entry.marker.action,
        style: { left: entry.left, transform: labelAlign(slotOf(entry.marker.ordinal)) },
        title: thread.label + '：' + timelineActionLabel(entry.marker.action)
          + (entry.marker.description ? ('　' + entry.marker.description) : ''),
        onClick: () => onOpenChapter({ ordinal: entry.marker.ordinal }),
      },
      h('span', null, timelineActionMark(entry.marker.action)),
      h('span', null, timelineActionLabel(entry.marker.action) + ' ' + thread.label),
      )))
    })),

    h('div', { className: 'flex flex-wrap items-center gap-3 text-[10px] text-ink-3 mt-1' },
      h('span', null, timelineActionMark('plant') + ' ' + timelineActionLabel('plant')),
      h('span', null, timelineActionMark('advance') + ' ' + timelineActionLabel('advance')),
      h('span', null, timelineActionMark('escalate') + ' ' + timelineActionLabel('escalate')),
      h('span', null, timelineActionMark('trigger') + ' ' + timelineActionLabel('trigger')),
      h('span', null, timelineActionMark('resolve') + ' ' + timelineActionLabel('resolve')),
    ),
  )
}
