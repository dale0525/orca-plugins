// Standalone browser shell.
//
// This is the only shell piece the standalone build replaces besides the
// prelude. Everything below it — every stage, the prose surface, the Tailwind
// roles, the graph models — is the same concatenated fragment set the Orca
// plugin ships. The shell supplies what a host normally supplies: the viewport
// frame, the workspace id, the launch transport, and the live file stream.

const STANDALONE_LAYOUT_KEY = 'novel-standalone-layout'
const STANDALONE_THEME_KEY = 'novel-standalone-theme'
const STANDALONE_STAGE_IDS = STAGE_ITEMS.map((item) => item.id)

const STANDALONE_URL_WORKSPACE_ID = (function () {
  try {
    return new URLSearchParams(window.location.search).get('workspace_id') || null
  } catch (error) {
    return null
  }
})()
const STANDALONE_WORKSPACE_ID = STANDALONE_URL_WORKSPACE_ID || 'default'
const STANDALONE_URL_THEME = (function () {
  try {
    const value = new URLSearchParams(window.location.search).get('theme')
    return value === 'dark' || value === 'light' ? value : null
  } catch (error) {
    return null
  }
})()

function standaloneLayoutKey(workspaceId) {
  return STANDALONE_LAYOUT_KEY + ':' + workspaceId
}

function standaloneDefaultLayout() {
  return {
    selectedProjectId: null,
    selectedStage: 'library',
    selectedFile: null,
    volumesPane: 'list',
    volumesView: 'outline',
    volumesOutlineId: null,
    volumesUnitId: null,
  }
}

function readStandaloneLayout(workspaceId) {
  const fallback = standaloneDefaultLayout()
  try {
    if (typeof localStorage === 'undefined') return fallback
    const parsed = JSON.parse(localStorage.getItem(standaloneLayoutKey(workspaceId)) || 'null')
    if (!parsed || typeof parsed !== 'object') return fallback
    return {
      selectedProjectId: typeof parsed.selectedProjectId === 'string' ? parsed.selectedProjectId : null,
      selectedStage: STANDALONE_STAGE_IDS.indexOf(parsed.selectedStage) >= 0 ? parsed.selectedStage : 'library',
      selectedFile: typeof parsed.selectedFile === 'string' ? parsed.selectedFile : null,
      volumesPane: VOLUMES_PANES.indexOf(parsed.volumesPane) >= 0 ? parsed.volumesPane : 'list',
      volumesView: VOLUMES_VIEWS.indexOf(parsed.volumesView) >= 0 ? parsed.volumesView : 'outline',
      volumesOutlineId: typeof parsed.volumesOutlineId === 'string' ? parsed.volumesOutlineId : null,
      volumesUnitId: typeof parsed.volumesUnitId === 'string' ? parsed.volumesUnitId : null,
    }
  } catch (error) {
    return fallback
  }
}

function persistStandaloneLayout(layout, workspaceId) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(standaloneLayoutKey(workspaceId), JSON.stringify(layout))
  } catch {
    // Storage is a convenience, never a gate on using the workbench.
  }
}

function standaloneIsDark() {
  // Either signal means dark: the class Orca puts on <html>, or the attribute the
  // standalone preview page writes. The workbench's dark palette keys off both.
  if (typeof document === 'undefined') return false
  return document.documentElement.classList.contains('dark')
    || document.body.hasAttribute('data-ds-dark-theme')
}

function standaloneSetDark(dark) {
  if (typeof document === 'undefined') return
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.classList.toggle('light', !dark)
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  try {
    localStorage.setItem(STANDALONE_THEME_KEY, dark ? 'dark' : 'light')
  } catch {
    // See above.
  }
}

function standaloneViewportWidth() {
  if (typeof window === 'undefined') return 0
  return window.innerWidth || document.documentElement.clientWidth || 0
}

// The active project and the bridge's configured dispatch target are read by the
// module-level dispatcher, which the component keeps in sync. Keeping it out of
// the component avoids threading two more props through every view.
const standaloneDispatchContext = {
  dispatchTarget: null,
  projectPath: null,
  projectSlug: null,
  workTitle: null,
}

function updateStandaloneDispatchContext(patch) {
  Object.assign(standaloneDispatchContext, patch)
}

async function dispatchViaBridge(request) {
  const structured = request && typeof request === 'object' ? request : null
  const text = String(structured ? (structured.prompt ?? '') : (request == null ? '' : request))
  // M2 will send `mode: 'orchestrated'` with payload/routing; today the bridge
  // accepts both shapes, so the call sites do not have to change twice.
  const body = structured
    ? {
      mode: typeof structured.mode === 'string' ? structured.mode : 'chat',
      kind: structured.kind,
      prompt: text,
      payload: structured.payload,
      routing: structured.routing,
      subject: structured.subject,
      projectPath: structured.projectPath ?? standaloneDispatchContext.projectPath,
      projectSlug: structured.projectSlug ?? standaloneDispatchContext.projectSlug,
      workTitle: structured.workTitle ?? standaloneDispatchContext.workTitle,
      dispatchTarget: structured.dispatchTarget ?? standaloneDispatchContext.dispatchTarget ?? undefined,
    }
    : {
      mode: 'chat',
      prompt: text,
      projectPath: standaloneDispatchContext.projectPath,
      projectSlug: standaloneDispatchContext.projectSlug,
      workTitle: standaloneDispatchContext.workTitle,
      dispatchTarget: standaloneDispatchContext.dispatchTarget ?? undefined,
    }
  try {
    const response = await fetch('/api/novel/bridge/dispatch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const value = await response.json().catch(() => null)
    if (response.ok && value && value.ok === true) {
      return {
        ok: true,
        dispatchTarget: value.dispatchTarget,
        bot: value.bot,
        chatId: value.chatId,
      }
    }
    // A LAN view reaches here only if a disabled control was bypassed; surface the
    // server's own local-only message instead of the clipboard fallback so the
    // writer reads a reason, not a silent "bridge unavailable".
    if (value && value.error === 'local_only') {
      return { ok: false, reason: 'local_only', message: readableErrorFromValue(value, LOCAL_ONLY_MESSAGE) }
    }
  } catch {
    // The clipboard path below is the documented fallback.
  }
  const copied = await copyStandaloneText(text)
  return { ok: false, copied, reason: 'orca_bridge_unavailable' }
}

function StandaloneWorkbench() {
  const [workspaceId, setWorkspaceId] = React.useState(STANDALONE_WORKSPACE_ID)
  const [layout, setLayout] = React.useState(() => readStandaloneLayout(STANDALONE_WORKSPACE_ID))
  const [catalog, setCatalog] = React.useState(null)
  const [catalogError, setCatalogError] = React.useState(null)
  const [catalogRevision, setCatalogRevision] = React.useState(0)
  const [catalogLoads, setCatalogLoads] = React.useState(0)
  const [externalEventRev, setExternalEventRev] = React.useState(0)
  const [status, setStatus] = React.useState(null)
  const [readOnly, setReadOnly] = React.useState(false)
  // The active-project report is a write. Wait for the context response that says
  // whether this server accepts writes, so the first selection never races into a
  // 403 on a read-only launch.
  const [contextReady, setContextReady] = React.useState(false)
  // The access scope the server reports for this request, and the LAN-link state the
  // top bar chip renders. `contextScope` stays null until the context arrives so the
  // first paint can fall back to the hostname (see `isLanScope` below).
  const [contextScope, setContextScope] = React.useState(null)
  const [lanEnabled, setLanEnabled] = React.useState(false)
  const [lanUrls, setLanUrls] = React.useState([])
  const [viewportWidth, setViewportWidth] = React.useState(standaloneViewportWidth)
  const [dark, setDark] = React.useState(() => (STANDALONE_URL_THEME ? STANDALONE_URL_THEME === 'dark' : standaloneIsDark()))
  const [bridgeState, setBridgeState] = React.useState({ connected: false, agents: [] })
  const [connectionLost, setConnectionLost] = React.useState(false)
  const [lastFileEvent, setLastFileEvent] = React.useState(null)
  const [pendingOpen, setPendingOpen] = React.useState(null)
  const [pendingRelationsFocus, setPendingRelationsFocus] = React.useState(null)
  const [pendingCanonTarget, setPendingCanonTarget] = React.useState(null)
  const activeFileRef = React.useRef(null)
  const reloadTimerRef = React.useRef(null)

  // LAN scope: the server's `scope` wins once it arrives; until then (or on an older
  // server) the hostname decides, so the local first paint is never disabled and a
  // LAN first paint is never briefly live. Computed before the effects below so the
  // active-project report and the bridge poll can react to it, and published to
  // `__NW_LAN_SCOPE` so every shared view disables its local-only entry without
  // threading a prop through six components.
  const locationHostname = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
    ? window.location.hostname
    : ''
  const isLanScope = resolveLanScope(contextScope, locationHostname)
  globalThis.__NW_LAN_SCOPE = isLanScope

  React.useEffect(() => {
    const dispose = installWorkbenchStyles()
    return () => dispose()
  }, [])

  React.useEffect(() => {
    persistStandaloneLayout(layout, workspaceId)
  }, [layout, workspaceId])

  // The server is started with `--workspace-id`; the URL is the fast path, but a
  // bare launch has no query string. Ask the server once so the layout scope and
  // every `session_id` match the instance rather than the literal "default", and
  // learn whether this instance is read-only before any write control is offered.
  React.useEffect(() => {
    let cancelled = false
    fetchWorkspaceContext('')
      .then((value) => {
        if (cancelled) return
        const next = value && typeof value.workspaceId === 'string' && value.workspaceId !== ''
          ? value.workspaceId
          : 'default'
        const readOnlyMode = Boolean(value && value.readOnly === true)
        setReadOnly(readOnlyMode)
        globalThis.__NW_READ_ONLY = readOnlyMode
        setContextScope(value && (value.scope === 'local' || value.scope === 'lan') ? value.scope : null)
        setLanEnabled(Boolean(value && value.lanEnabled === true))
        setLanUrls(Array.isArray(value && value.lanUrls)
          ? value.lanUrls.filter((url) => typeof url === 'string' && url !== '')
          : [])
        setContextReady(true)
        if (STANDALONE_URL_WORKSPACE_ID) return
        if (next !== workspaceId) {
          setWorkspaceId(next)
          setLayout(readStandaloneLayout(next))
        }
      })
      .catch(() => { if (!cancelled) setContextReady(true) })
    return () => { cancelled = true }
  }, [])

  React.useEffect(() => {
    const win = typeof window === 'undefined' ? null : window
    if (!win || typeof win.addEventListener !== 'function') return undefined
    const onResize = () => setViewportWidth(standaloneViewportWidth())
    win.addEventListener('resize', onResize)
    return () => win.removeEventListener('resize', onResize)
  }, [])

  React.useEffect(() => {
    let cancelled = false
    setCatalogError(null)
    requestJson(workspaceId, CATALOG_URL, { headers: { accept: 'application/json' } }, '目录读取')
      .then(({ response, value }) => {
        if (cancelled) return
        if (!response.ok) throw new Error(value.error || '目录读取失败')
        setCatalog(value)
        setConnectionLost(false)
      })
      .catch((reason) => {
        if (!cancelled) setCatalogError(String(reason && reason.message ? reason.message : reason))
      })
      .finally(() => {
        if (!cancelled) setCatalogLoads((value) => value + 1)
      })
    return () => { cancelled = true }
  }, [catalogRevision, workspaceId])

  // Live file stream. The server already suppresses this tab's own echo; the
  // editor applies the second and third layers (hash equality and IME/dirty state).
  React.useEffect(() => {
    if (typeof EventSource !== 'function') return undefined
    const source = new EventSource('/api/novel/events?client_id=' + encodeURIComponent(__NW_CLIENT_ID))
    const onReady = () => setConnectionLost(false)
    const onShutdown = () => setConnectionLost(true)
    const onFileChanged = (event) => {
      let value = null
      try { value = JSON.parse(event.data) } catch { return }
      // Only the open document's event drives the editor's state matrix. Another
      // file's event still bumps the catalogue, but it must not replace a pending
      // event for the file the writer is looking at.
      if (value && value.path === activeFileRef.current) setLastFileEvent(value)
      if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current)
      reloadTimerRef.current = setTimeout(() => {
        reloadTimerRef.current = null
        // The current file is reloaded by the editor's own state matrix; the
        // catalogue still needs the new word count and chapter rows.
        setCatalogRevision((revision) => revision + 1)
        // Ledgers and other read-only views (jobs.jsonl) are not part of the
        // catalogue; this revision is their debounced "disk changed" signal.
        setExternalEventRev((revision) => revision + 1)
      }, 500)
    }
    source.addEventListener('ready', onReady)
    source.addEventListener('shutdown', onShutdown)
    source.addEventListener('file_changed', onFileChanged)
    source.onerror = () => setConnectionLost(true)
    return () => {
      if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current)
      source.close()
    }
  }, [])

  React.useEffect(() => {
    // `/api/novel/bridge/status` is local-only; a LAN view cannot read it, so skip
    // the poll rather than log a 403 every 15s and stay honestly "独立模式". The
    // dependency is `isLanScope` (not `[]`) so a scope that resolves from the
    // hostname fallback (local) into the server's `lan` on the context response
    // stops the poll already running instead of leaving it to 403 forever.
    if (isLanScope) return undefined
    let cancelled = false
    const load = async () => {
      try {
        const response = await fetch('/api/novel/bridge/status', { headers: { accept: 'application/json' } })
        const value = await response.json()
        if (!cancelled) setBridgeState(value && typeof value === 'object' ? value : { connected: false, agents: [] })
      } catch {
        if (!cancelled) setBridgeState({ connected: false, agents: [] })
      }
    }
    load()
    const timer = setInterval(load, 15000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [isLanScope])

  // A dropped SSE connection can miss changes while the tab is hidden. Coming
  // back to the page re-reads the catalogue even if the stream has not noticed.
  React.useEffect(() => {
    const win = typeof window === 'undefined' ? null : window
    if (!win || typeof win.addEventListener !== 'function') return undefined
    const refresh = () => setCatalogRevision((revision) => revision + 1)
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') refresh()
    }
    win.addEventListener('focus', refresh)
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      if (typeof win.removeEventListener === 'function') win.removeEventListener('focus', refresh)
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [])

  const projects = Array.isArray(catalog && catalog.projects) ? catalog.projects : []
  const voices = Array.isArray(catalog && catalog.voices) ? catalog.voices : []
  const selectedProject = projects.find((project) => project.project_id === layout.selectedProjectId) || null
  const selectedStage = layout.selectedStage
  const chapters = selectedProject ? projectChapters(selectedProject) : []
  const activeFilePath = selectedProject ? (layout.selectedFile || selectedProject.first_chapter_path) : null
  const volumesPane = VOLUMES_PANES.indexOf(layout.volumesPane) >= 0 ? layout.volumesPane : 'list'
  const volumesView = VOLUMES_VIEWS.indexOf(layout.volumesView) >= 0 ? layout.volumesView : 'outline'
  const volumesDocPath = (volumesPane === 'chapter' || volumesPane === 'event') ? layout.selectedFile : null
  const volumesChapterPath = volumesPane === 'chapter' ? volumesDocPath : null
  const volumesChapter = volumesChapterPath
    ? chapters.find((chapter) => chapter && chapter.path === volumesChapterPath) || null
    : null
  const volumesEventPath = volumesPane === 'event' ? volumesDocPath : null
  const declaredVolumes = Array.isArray(selectedProject && selectedProject.volumes)
    ? selectedProject.volumes
    : (Array.isArray(selectedProject && selectedProject.blueprint && selectedProject.blueprint.volumes)
      ? selectedProject.blueprint.volumes
      : [])
  const volumesOutline = volumesPane === 'volume-outline' && layout.volumesOutlineId
    ? declaredVolumes.find((volume) => volume && String(volume.id) === String(layout.volumesOutlineId)) || null
    : null
  const outlineUnits = Array.isArray(selectedProject && selectedProject.outline_events && selectedProject.outline_events.units)
    ? selectedProject.outline_events.units
    : []
  const volumesUnit = volumesPane === 'unit' && layout.volumesUnitId
    ? outlineUnits.find((unit) => unit && unit.id === layout.volumesUnitId) || null
    : null
  const volumesEvent = volumesEventPath
    ? outlineUnits
      .flatMap((unit) => (Array.isArray(unit.events) ? unit.events.map((event) => ({ unit, event })) : []))
      .find((entry) => entry.event && entry.event.path === volumesEventPath) || null
    : null
  const volumesEventSeed = volumesEvent && volumesEvent.event.status !== 'written'
    ? {
      schema: selectedProject && selectedProject.outline_events ? selectedProject.outline_events.schema_id : null,
      unit_id: volumesEvent.unit.id,
      ordinal: volumesEvent.event.ordinal,
      outline_text: volumesEvent.event.outline_text,
      word_count: 0,
    }
    : null
  const chapterLabelFor = (path) => {
    if (!path) return ''
    const found = chapters.find((chapter) => chapter && chapter.path === path)
    return (found && chapterDisplayTitle(found)) || pathBasename(path)
  }
  const fileLabel = selectedStage === 'novel' && activeFilePath
    ? chapterLabelFor(activeFilePath)
    : (volumesChapter
      ? (volumesChapter.title || pathBasename(volumesChapterPath))
      : (volumesEvent
        ? (volumesEvent.unit.title || volumesEvent.unit.id)
        : (volumesUnit
          ? (volumesUnit.title || volumesUnit.id)
          : (volumesOutline ? volumesOutline.title : ''))))
  const stageItem = STAGE_ITEMS.find((item) => item.id === selectedStage) || STAGE_ITEMS[0]
  const currentDocPath = selectedStage === 'novel'
    ? activeFilePath
    : ((volumesPane === 'chapter' || volumesPane === 'event') ? volumesDocPath : null)
  const externalFileEvent = lastFileEvent && currentDocPath && lastFileEvent.path === currentDocPath ? lastFileEvent : null
  activeFileRef.current = currentDocPath

  // A stale event from the previous document must never be applied to the next
  // one when the writer switches files.
  React.useEffect(() => {
    setLastFileEvent(null)
  }, [currentDocPath])

  const updateLayout = React.useCallback((patch) => {
    setLayout((previous) => ({ ...previous, ...patch }))
  }, [])

  const handleStatus = React.useCallback((next) => {
    if (!next) { setStatus(null); return }
    setStatus(typeof next === 'string' ? { label: next, tone: '' } : next)
  }, [])

  const reloadCatalog = React.useCallback(() => setCatalogRevision((value) => value + 1), [])

  const selectProject = React.useCallback((project) => {
    updateLayout({ selectedProjectId: project.project_id, selectedFile: null, selectedStage: 'overview' })
    setStatus(null)
  }, [updateLayout])

  const selectStage = React.useCallback((stage, options) => {
    updateLayout({
      selectedStage: stage,
      ...(stage === 'volumes'
        ? {
          volumesPane: 'list',
          volumesView: (options && options.volumesView) || 'outline',
          volumesOutlineId: null,
          volumesUnitId: null,
        }
        : {}),
    })
    setStatus(null)
    setPendingRelationsFocus((options && options.focusEntityId) || null)
    setPendingCanonTarget((options && options.canonPath) || null)
  }, [updateLayout])

  const selectFile = React.useCallback((path) => {
    updateLayout({ selectedFile: path, selectedStage: 'novel' })
  }, [updateLayout])

  const openVolumesChapter = React.useCallback((path) => {
    updateLayout({ selectedFile: path, selectedStage: 'volumes', volumesPane: 'chapter' })
  }, [updateLayout])
  const openVolumesEvent = React.useCallback((path) => {
    updateLayout({ selectedFile: path, selectedStage: 'volumes', volumesPane: 'event' })
  }, [updateLayout])
  const openVolumesUnit = React.useCallback((unitId) => {
    updateLayout({ selectedStage: 'volumes', volumesPane: 'unit', volumesUnitId: unitId, selectedFile: null })
  }, [updateLayout])
  const openVolumesOutline = React.useCallback((volumeId) => {
    updateLayout({ selectedStage: 'volumes', volumesPane: 'volume-outline', volumesOutlineId: volumeId })
  }, [updateLayout])

  const openLibrary = React.useCallback(() => {
    updateLayout({ selectedStage: 'library', selectedFile: null })
    setStatus(null)
  }, [updateLayout])
  const openOverview = React.useCallback(() => {
    updateLayout({ selectedStage: 'overview', selectedFile: null })
    setStatus(null)
  }, [updateLayout])

  const handleWorkCreated = React.useCallback((report) => {
    const targetId = (report && (report.projectId || report.project_id)) || null
    const targetPath = (report && report.projectPath) || null
    if (targetId || targetPath) setPendingOpen({ id: targetId, path: targetPath, loadsAtCreation: catalogLoads, retried: false })
    reloadCatalog()
  }, [catalogLoads, reloadCatalog])

  React.useEffect(() => {
    if (projects.length === 0 || layout.selectedProjectId === null) return
    if (projects.some((project) => project.project_id === layout.selectedProjectId)) return
    updateLayout({ selectedProjectId: null, selectedFile: null })
  }, [projects, layout.selectedProjectId, updateLayout])

  React.useEffect(() => {
    // The active-project report is a write to the Host; the server rejects it from a
    // LAN origin (403 `local_only`) so switching a work on a tablet never hijacks
    // the local Orca status bar or its agent context. Skip it on a LAN view rather
    // than fire a request that can only 403. Local behaviour is unchanged.
    if (!contextReady || readOnly || isLanScope) return
    if (!selectedProject || selectedStage === 'library') {
      publishActiveProject(workspaceId, null).catch(() => {})
      return
    }
    publishActiveProject(workspaceId, {
      ...selectedProject,
      stage: selectedStage,
      file: currentDocPath || null,
    }).catch(() => {})
  }, [contextReady, readOnly, isLanScope, selectedProject, selectedStage, currentDocPath, workspaceId])

  React.useEffect(() => {
    updateStandaloneDispatchContext({
      dispatchTarget: typeof bridgeState.dispatchTarget === 'string' ? bridgeState.dispatchTarget : null,
      projectPath: selectedProject ? selectedProject.path || null : null,
      projectSlug: selectedProject && selectedProject.path
        ? pathBasename(selectedProject.path)
        : (selectedProject ? selectedProject.project_id || null : null),
      workTitle: selectedProject ? selectedProject.title || null : null,
    })
  }, [bridgeState.dispatchTarget, selectedProject])

  React.useEffect(() => {
    if (!pendingOpen) return
    const match = projects.find((project) => {
      if (pendingOpen.id && project.project_id === pendingOpen.id) return true
      if (pendingOpen.path && project.path === pendingOpen.path) return true
      return false
    })
    if (match) {
      selectProject(match)
      setPendingOpen(null)
      return
    }
    if (catalogLoads > pendingOpen.loadsAtCreation) {
      if (!pendingOpen.retried) {
        setPendingOpen((previous) => (previous ? { ...previous, retried: true, loadsAtCreation: catalogLoads } : null))
        reloadCatalog()
      } else {
        setPendingOpen(null)
        handleStatus(`新建作品 ${pendingOpen.id || pendingOpen.path || ''} 未在目录中找到，请检查磁盘或手动刷新。`)
      }
    }
  }, [projects, pendingOpen, catalogLoads, reloadCatalog, selectProject, handleStatus])

  function renderStage() {
    if (!selectedProject || selectedStage === 'library') {
      return h(LibraryView, {
        key: 'library',
        sessionId: workspaceId,
        projects,
        selectedProject,
        onOpenProject: selectProject,
        onCatalogChanged: reloadCatalog,
        onCreated: handleWorkCreated,
        onLaunch: dispatchViaBridge,
        onStatus: handleStatus,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'chapter' && volumesChapterPath) {
      return h(NovelView, {
        key: selectedProject.project_id + ':volumes-chapter:' + volumesChapterPath,
        sessionId: workspaceId,
        project: selectedProject,
        filePath: volumesChapterPath,
        onStatus: handleStatus,
        externalFileEvent: externalFileEvent && externalFileEvent.path === volumesChapterPath ? externalFileEvent : null,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'event' && volumesEventPath) {
      return h(NovelView, {
        key: selectedProject.project_id + ':volumes-event:' + volumesEventPath,
        sessionId: workspaceId,
        project: selectedProject,
        filePath: volumesEventPath,
        surface: 'event',
        seed: volumesEventSeed,
        onStatus: handleStatus,
        onOpenEvent: openVolumesEvent,
        externalFileEvent: externalFileEvent && externalFileEvent.path === volumesEventPath ? externalFileEvent : null,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'unit' && volumesUnit) {
      return h(UnitProseView, {
        key: selectedProject.project_id + ':volumes-unit:' + volumesUnit.id,
        sessionId: workspaceId,
        project: selectedProject,
        unit: volumesUnit,
        onStatus: handleStatus,
        onOpenEvent: openVolumesEvent,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'volume-outline' && volumesOutline) {
      return h(VolumeOutlineView, {
        key: selectedProject.project_id + ':volumes-outline:' + volumesOutline.id,
        sessionId: workspaceId,
        project: selectedProject,
        volume: volumesOutline,
        onStatus: handleStatus,
        onCatalogChanged: reloadCatalog,
      })
    }
    if (selectedStage === 'volumes') {
      return h(VolumesView, {
        key: selectedProject.project_id + ':volumes',
        sessionId: workspaceId,
        project: selectedProject,
        onStatus: handleStatus,
        onCatalogChanged: reloadCatalog,
        onSelectStage: selectStage,
        activeFilePath,
        view: volumesView,
        readOnly,
        onSelectView: (next) => updateLayout({
          selectedStage: 'volumes', volumesView: next, volumesPane: 'list', volumesOutlineId: null, volumesUnitId: null,
        }),
        onOpenChapter: (ordinal) => {
          const chapter = chapters.find((entry) => entry.ordinal === ordinal)
          if (chapter && chapter.path) openVolumesChapter(chapter.path)
        },
        onOpenOutline: openVolumesOutline,
        onOpenEvent: openVolumesEvent,
        onOpenUnit: openVolumesUnit,
        onLaunch: dispatchViaBridge,
      })
    }
    if (selectedStage === 'canon') {
      return h(SettingStageView, {
        key: selectedProject.project_id + ':canon-stage',
        sessionId: workspaceId,
        project: selectedProject,
        onStatus: handleStatus,
        initialRecordPath: pendingCanonTarget,
        onInitialRecordPathConsumed: () => setPendingCanonTarget(null),
        onSelectStage: selectStage,
      })
    }
    if (selectedStage === 'overview') {
      return h(OverviewView, {
        key: selectedProject.project_id + ':overview',
        project: selectedProject,
        onSelectStage: selectStage,
        onEditBook: () => selectStage('canon', { canonPath: 'canon/book.yaml' }),
        onContinue: (target) => {
          if (target && target.written && target.event && target.event.path) {
            openVolumesEvent(target.event.path)
            return
          }
          selectStage('volumes')
        },
      })
    }
    if (selectedStage === 'novel') {
      return h(NovelStageView, {
        key: selectedProject.project_id + ':novel:' + (activeFilePath || ''),
        sessionId: workspaceId,
        project: selectedProject,
        filePath: activeFilePath,
        onStatus: handleStatus,
        onOpenChapter: selectFile,
        externalFileEvent: externalFileEvent && externalFileEvent.path === activeFilePath ? externalFileEvent : null,
      })
    }
    if (selectedStage === 'screenplay') {
      return h(ScreenplayView, { key: selectedProject.project_id + ':screenplay', sessionId: workspaceId, project: selectedProject, onStatus: handleStatus })
    }
    if (selectedStage === 'production') {
      return h(ProductionView, {
        key: selectedProject.project_id + ':production',
        sessionId: workspaceId,
        project: selectedProject,
        onStatus: handleStatus,
        onLaunch: dispatchViaBridge,
        externalEventRev,
      })
    }
    if (selectedStage === 'voices') {
      return h(VoicesView, { key: selectedProject.project_id + ':voices', sessionId: workspaceId, voices, selectedProject, onStatus: handleStatus })
    }
    if (selectedStage === 'relations') {
      return h(RelationsCanvasView, {
        key: selectedProject.project_id + ':relations',
        sessionId: workspaceId,
        project: selectedProject,
        initialEntityId: pendingRelationsFocus,
        onInitialEntityIdConsumed: () => setPendingRelationsFocus(null),
        onOpenEntityDetail: (entityId) => selectStage('canon', { canonPath: 'canon/entities/' + entityId + '.yaml' }),
        onOpenChapter: (ordinal) => {
          const chapter = chapters.find((entry) => entry.ordinal === ordinal)
          if (chapter && chapter.path) selectFile(chapter.path)
        },
      })
    }
    if (selectedStage === 'foreshadowing') {
      return h(ForeshadowingCanvasView, {
        key: selectedProject.project_id + ':foreshadowing',
        sessionId: workspaceId,
        project: selectedProject,
        onStatus: handleStatus,
        onOpenChapter: (ordinal) => {
          const chapter = chapters.find((entry) => entry.ordinal === ordinal)
          if (chapter && chapter.path) selectFile(chapter.path)
        },
      })
    }
    return h(LibraryView, {
      key: 'library',
      sessionId: workspaceId,
      projects,
      selectedProject,
      onOpenProject: selectProject,
      onCatalogChanged: reloadCatalog,
      onCreated: handleWorkCreated,
      onLaunch: dispatchViaBridge,
      onStatus: handleStatus,
    })
  }

  const mobile = isMobileForm(viewportWidth)
  const back = selectedStage === 'library'
    ? null
    : selectedStage === 'overview'
      ? { label: '返回作品库', onClick: openLibrary }
      : selectedStage === 'volumes' && volumesPane !== 'list'
        ? { label: '返回' + stageItem.label, onClick: () => updateLayout({ volumesPane: 'list' }) }
        : (selectedProject ? { label: '返回作品总览', onClick: openOverview } : null)

  const statusItems = []
  if (catalogError) statusItems.push('目录读取失败')
  else if (connectionLost) statusItems.push('实时连接中断')
  else if (selectedProject) statusItems.push('已加载')
  if (selectedProject && !catalogError) {
    statusItems.push(selectedProject.chapter_count + ' 章')
    statusItems.push(formatWordCount(totalChapterWords(chapters)) + ' 字')
  }
  if (selectedStage === 'novel' && activeFilePath) statusItems.push(pathBasename(activeFilePath))
  statusItems.push(bridgeState.connected ? '已连 Orca' : '独立模式')
  if (bridgeState.connected) {
    statusItems.push(bridgeState.dispatchTarget === 'workspace-agent'
      ? '派发：作品仓 Agent'
      : '派发：' + (bridgeState.linkedBotName || '白金网络作家') + '（专题 Chat）')
  }

  return h('div', {
    className: mobile ? 'dn-root is-mobile' : 'dn-root',
    'data-dn-workbench': 'true',
    style: {
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 'auto',
      height: 'auto',
      border: 0,
      borderRadius: 0,
      boxShadow: 'none',
      zIndex: 0,
    },
    'aria-label': 'Novel Workbench 创作工作台',
  },
  h(WorkbenchTopBar, {
    project: selectedStage === 'library' ? null : selectedProject,
    stageLabelText: stageItem.label,
    fileLabel,
    back,
    mobile,
    status,
    canToggleChat: false,
    onOpenLibrary: openLibrary,
    onOpenOverview: openOverview,
    onOpenStage: () => { if (selectedStage === 'volumes') selectStage('volumes') },
    extraActions: h(React.Fragment, null,
      h(LanStatusChip, { lanEnabled, lanUrls, onStatus: handleStatus }),
      readOnly
        ? h('span', {
          className: 'px-2 py-1 rounded border border-warn/30 bg-warn/10 text-warn text-[11px] font-medium',
          'data-dn-read-only': 'true',
          title: '当前工作台以只读模式启动，写操作不会发起',
        }, '只读模式')
        : null,
      h('button', {
        type: 'button',
        className: 'p-1.5 border border-border hover:border-line-strong rounded bg-raised text-secondary hover:text-primary transition-colors text-[11px]',
        'aria-label': dark ? '切换到浅色主题' : '切换到深色主题',
        title: dark ? '切换到浅色主题' : '切换到深色主题',
        onClick: () => {
          const next = !dark
          setDark(next)
          standaloneSetDark(next)
        },
      }, dark ? '浅色' : '深色'),
    ),
  }),
  h('div', { className: 'dn-body' },
    h('main', { className: 'dn-main' },
      catalogError
        ? h('div', { className: 'dn-pane-body' }, h(Note, { tone: 'danger', icon: 'alert' },
          h('div', null, '目录读取失败：' + catalogError),
          h('button', {
            type: 'button',
            className: 'dn-btn dn-btn-primary mt-2',
            onClick: reloadCatalog,
          }, '重试连接'),
        ))
        : renderStage(),
    ),
  ),
  h(WorkbenchStatus, { items: statusItems }),
  )
}

const standaloneRoot = document.getElementById('dn-standalone-root')
ReactDOM.createRoot(standaloneRoot).render(h(StandaloneWorkbench))
