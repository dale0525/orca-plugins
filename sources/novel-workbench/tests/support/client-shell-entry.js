// Novel Workbench workbench V2 — root component and plugin registration.
//
// The workbench takes over the shell ONLY when the current session belongs to
// the Novel Workbench workspace and the host anchors are available. Every other
// workspace renders nothing at all: no DOM, no styles, no observers.

const NOVEL_WORKBENCH_LAYOUT_KEY = 'NOVEL_WORKBENCH_LAYOUT_V3'

// The work the writer is browsing belongs to one conversation, not to the tab. The
// Host injects it into that conversation's system prompt, so a position that outlives
// its own conversation tells the next one it is about a work nobody opened there.
// Chrome - the chat column's width and the workbench's own open state - stays
// tab-wide, because it describes the screen rather than the work.
function defaultLayout() {
  return {
    layoutVersion: 3,
    chatWidth: CHAT_DEFAULT,
    chatCollapsed: false,
    worktableOpen: true,
    selectedProjectId: null,
    selectedStage: 'library',
    selectedFile: null,
    // 卷与章 is the one stage with documents nested below it: a chapter, an outline
    // event's prose, a unit's concatenated prose and 卷纲 all open into the same
    // stage instead of leaving for 小说. The pane lives here rather than inside the
    // stage because the breadcrumb above it has to name and route to the level the
    // writer is actually on.
    volumesPane: 'list',
    // Which of the stage's two views is showing: the outline tree or the chapter
    // list. 大纲 is the default — see VOLUMES_VIEWS.
    volumesView: 'outline',
    volumesOutlineId: null,
    // The unit whose concatenated prose is open. A unit is a derived page rather
    // than a file, so its id is the whole address and there is no path to record.
    volumesUnitId: null,
  }
}

/** The stored blob, or null when there is nothing usable to read. */
function readBlob() {
  if (typeof localStorage === 'undefined') return null
  try {
    const parsed = JSON.parse(localStorage.getItem(NOVEL_WORKBENCH_LAYOUT_KEY) || 'null')
    if (!parsed || parsed.layoutVersion !== 3) return null
    return parsed
  } catch {
    return null
  }
}

/** One conversation's browsed position, with every field validated on the way in. */
function normalizeRecord(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    projectId: typeof source.projectId === 'string' ? source.projectId : null,
    stage: NAV_VIEW_IDS.indexOf(source.stage) >= 0 ? source.stage : null,
    file: typeof source.file === 'string' ? source.file : null,
    volumesPane: VOLUMES_PANES.indexOf(source.volumesPane) >= 0 ? source.volumesPane : 'list',
    volumesView: VOLUMES_VIEWS.indexOf(source.volumesView) >= 0 ? source.volumesView : 'outline',
    volumesOutlineId: typeof source.volumesOutlineId === 'string' ? source.volumesOutlineId : null,
    volumesUnitId: typeof source.volumesUnitId === 'string' ? source.volumesUnitId : null,
  }
}

/** The stored record for one conversation, or null when it has never browsed. */
function pickRecord(blob, sessionId) {
  if (!blob || !sessionId) return null
  const records = blob.records
  if (!records || typeof records !== 'object') return null
  const raw = records[sessionId]
  return raw && typeof raw === 'object' ? normalizeRecord(raw) : null
}

function recordFromLayout(layout) {
  return normalizeRecord({
    projectId: layout.selectedProjectId,
    stage: layout.selectedStage,
    file: layout.selectedFile,
    volumesPane: layout.volumesPane,
    volumesView: layout.volumesView,
    volumesOutlineId: layout.volumesOutlineId,
    volumesUnitId: layout.volumesUnitId,
  })
}

function readLayout(sessionId) {
  const fallback = defaultLayout()
  const blob = readBlob()
  // A conversation that has never opened a work lands on the gallery: no session at
  // all is the same answer, because there is no conversation to attribute it to.
  const record = pickRecord(blob, sessionId)
  const position = record
    ? {
      selectedProjectId: record.projectId,
      // A work with no stage recorded opens its own front page; with no work at all
      // the only page there is is the gallery.
      selectedStage: record.stage || (record.projectId ? 'overview' : 'library'),
      selectedFile: record.file,
      volumesPane: record.volumesPane,
      volumesView: record.volumesView,
      volumesOutlineId: record.volumesOutlineId,
      volumesUnitId: record.volumesUnitId,
    }
    : {
      selectedProjectId: null,
      selectedStage: 'library',
      selectedFile: null,
      volumesPane: 'list',
      volumesView: 'outline',
      volumesOutlineId: null,
      volumesUnitId: null,
    }
  if (!blob) return { ...fallback, ...position }
  return {
    ...fallback,
    ...position,
    chatWidth: clampNumber(blob.chatWidth, CHAT_MIN, CHAT_MAX),
    chatCollapsed: blob.chatCollapsed === true,
    worktableOpen: blob.worktableOpen !== false,
  }
}

function persistLayout(layout, sessionId) {
  if (typeof localStorage === 'undefined') return
  try {
    const blob = readBlob()
    const records = { ...((blob && blob.records) || {}) }
    // Only the named conversation's record is replaced: a write made in one
    // conversation must leave every other conversation's position alone.
    if (sessionId) records[sessionId] = recordFromLayout(layout)
    localStorage.setItem(NOVEL_WORKBENCH_LAYOUT_KEY, JSON.stringify({
      layoutVersion: 3,
      chatWidth: layout.chatWidth,
      chatCollapsed: layout.chatCollapsed,
      worktableOpen: layout.worktableOpen,
      records,
    }))
  } catch {
    // Storage is a convenience, never a gate on using the workbench.
  }
}

// One Novel Workbench process serves every checkout, so the workspace root is resolved per
// session and cached per session. A single shared slot would let the first session to
// load decide what every other session's workbench displays.
//
// The cache is keyed by session AND by where that session's tools run: 「选择工作目录」
// moves a conversation between checkouts without creating a new one
// (orca-worktree-session), so the same session id answers differently before and after
// the move. Keyed by id alone, the remembered answer outlived the move, the gate
// compared the new cwd against the old root, and the workbench vanished with no way
// back but a reload.
let cachedWorkspaceRoots = new Map()
let workspaceRootPromises = new Map()

function workspaceRootKey(sessionId, cwd) {
  return String(sessionId) + '\u0000' + String(cwd || '')
}

// The plugin context, captured in `apply` so slot components can reach services
// the slot contract does not pass down. Slot components never receive `ctx`.
let moduleCtx = null

/**
 * Copy text to the clipboard, preferring the async Clipboard API and falling
 * back to the legacy selection trick. Returns whether a copy landed.
 * @param {string} text - text to place on the clipboard.
 * @returns {Promise<boolean>} true when the copy succeeded.
 */
async function copyTextToClipboard(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
    if (typeof document !== 'undefined' && document.body && document.execCommand) {
      const fallback = document.createElement('textarea')
      fallback.value = text
      fallback.setAttribute('readonly', '')
      fallback.style.position = 'fixed'
      fallback.style.opacity = '0'
      document.body.appendChild(fallback)
      fallback.select()
      const copied = document.execCommand('copy')
      document.body.removeChild(fallback)
      return Boolean(copied)
    }
  } catch {
    return false
  }
  return false
}

/**
 * Deliver one inception instruction into an existing session.
 *
 * This is a command-style callback, never a render-phase function: it calls no
 * React Hook. `sessionId` is resolved during render and captured in the closure,
 * which is why the hook rule and the scope rule can both hold.
 *
 * Nothing here calls a model API. The plugin only hands a user message to a
 * session channel the platform already owns (F9).
 * @param {string|undefined} sessionId - the session to address.
 * @param {string} prompt - the compiled inception task.
 * @returns {Promise<{ok: boolean, copied?: boolean, reason?: string}>} launch outcome.
 */
async function launchInChat(sessionId, prompt) {
  const text = String(prompt == null ? '' : prompt)
  const fallback = async (reason) => {
    const copied = await copyTextToClipboard(text)
    return { ok: false, copied, reason }
  }
  if (!sessionId) return fallback('当前会话尚未就绪')
  if (!moduleCtx || !moduleCtx.sessions || typeof moduleCtx.sessions.scope !== 'function') {
    return fallback('会话服务不可用')
  }
  try {
    const actx = moduleCtx.sessions.scope(sessionId)
    if (!actx) return fallback('会话作用域尚未绑定')
    const conversation = typeof actx.get === 'function' ? actx.get('conversation') : undefined
    if (!conversation || typeof conversation.send !== 'function') return fallback('对话服务不可用')
    await conversation.send(text)
    return { ok: true }
  } catch (err) {
    return fallback(String(err && err.message ? err.message : err))
  }
}

function getCachedWorkspaceRoot(sessionId, cwd) {
  return cachedWorkspaceRoots.get(workspaceRootKey(sessionId, cwd)) || null
}

function setCachedWorkspaceRoot(sessionId, cwd, root) {
  if (root) cachedWorkspaceRoots.set(workspaceRootKey(sessionId, cwd), root)
}

function ensureWorkspaceRoot(sessionId, cwd) {
  const key = workspaceRootKey(sessionId, cwd)
  const cached = cachedWorkspaceRoots.get(key)
  if (cached) return Promise.resolve(cached)
  let pending = workspaceRootPromises.get(key)
  if (!pending) {
    pending = fetchWorkspaceContext(sessionId)
      .then((context) => {
        // `fetchWorkspaceContext` returns the whole context value; the root is the
        // one field this cache holds. Accept a bare string too so a caller that
        // still hands one keeps working.
        const root = typeof context === 'string' ? context : context && context.root
        cachedWorkspaceRoots.set(key, root)
        workspaceRootPromises.delete(key)
        return root
      })
      .catch((err) => {
        workspaceRootPromises.delete(key)
        throw err
      })
    workspaceRootPromises.set(key, pending)
  }
  return pending
}

const layoutListeners = new Set()

function subscribeWorkbenchLayout(fn) {
  layoutListeners.add(fn)
  return () => { layoutListeners.delete(fn) }
}

function updateWorkbenchLayout(patch, sessionId) {
  const next = { ...readLayout(sessionId), ...patch, layoutVersion: 3 }
  persistLayout(next, sessionId)
  // The writing conversation travels with the notification: a listener mounted for
  // another one must not adopt a position that is not its own.
  for (const listener of layoutListeners) {
    try { listener(next, sessionId) } catch {}
  }
  return next
}

function useWorkbenchLayout(sessionId) {
  // The position belongs to one conversation and the occupants stay mounted across a
  // switch, so the state carries the conversation it was read for: a switch re-reads
  // instead of showing the previous conversation's work.
  const [state, setState] = React.useState(() => ({ sessionId, layout: readLayout(sessionId) }))
  React.useEffect(() => {
    return subscribeWorkbenchLayout((layout, owner) => {
      if (owner === sessionId) setState({ sessionId, layout })
    })
  }, [sessionId])
  const layout = state.sessionId === sessionId ? state.layout : readLayout(sessionId)
  const update = React.useCallback((patch) => updateWorkbenchLayout(patch, sessionId), [sessionId])
  return [layout, update]
}


/**
 * Resolve the open session id from the host's session list.
 * The host's SessionListState is {ids, byId, phase, subagentsByParent, jobsBySession}
 * and has NO `current` field. The header toggle kept working because the host hands
 * it a `sessionId` prop, but the workbench panel receives no such prop - it read the
 * non-existent `current`, fell through to the "most recent workspace" fallback, and
 * resolved to whichever workspace was touched last, so isWithinWorkspace answered
 * other-workspace and the workbench never mounted.
 * The open session is read the way the host itself reads it (mainSessionId() in
 * dsh-client-ui-workspace): the row the main view is retaining.
 * @param {object|undefined} state - session list snapshot.
 * @returns {string|undefined} session id, or undefined when none is open.
 */
function resolveCurrentSessionId(state) {
  if (!state || !state.byId) return undefined
  return Object.values(state.byId).find(
    (row) => row && row.retainedBy && (row.retainedBy.mainView || 0) > 0,
  )?.id
}

/**
 * Resolve the effective working directory / workspace path for the current session.
 * In an existing session with messages, row.cwd contains the directory path.
 * In a new / blank session (e.g. freshly created conversation in DSH), row.cwd is
 * undefined, but the session is accounted in useWorkspaces under its owning workspace.
 * @param {object} props - slot occupant props (may include sessionId, useSessions, useWorkspaces).
 * @returns {string|undefined} resolved directory path or undefined.
 */
function useActiveWorkspaceCwd(props) {
  const useSessions = props && props.useSessions
  const useWorkspaces = props && props.useWorkspaces
  const propSessionId = props && props.sessionId

  // The host's SessionListState has no `current` field, so the open session has to
  // be resolved from mainView retention - see resolveCurrentSessionId.
  const currentSessionId = typeof useSessions === 'function'
    ? useSessions(resolveCurrentSessionId)
    : undefined
  const sessionId = propSessionId || currentSessionId

  const sessionRow = typeof useSessions === 'function'
    ? useSessions((state) => {
      if (!sessionId || !state || !state.byId) return undefined
      return state.byId[sessionId]
    })
    : undefined

  // `cwd` is where the Session was CREATED and never changes; `workingDirectory` is
  // where its tools run, which differs exactly when it was moved into a worktree. The
  // gate compares this against the workspace root the Host resolved the same session's
  // requests against, so reading `cwd` here made every moved conversation look foreign
  // and the workbench refused to open. The projection wins when it exists; every
  // session that never moved has no such value and falls back to `cwd`.
  const projectedCwd = sessionRow && sessionRow.projectionValues
    ? sessionRow.projectionValues.workingDirectory
    : undefined
  const sessionRowCwd = typeof projectedCwd === 'string' && projectedCwd !== ''
    ? projectedCwd
    : (sessionRow ? sessionRow.cwd : undefined)
  const parentSessionId = sessionRow ? sessionRow.parentSessionId : undefined

  const sessionsById = typeof useSessions === 'function'
    ? useSessions((state) => (state && state.byId) || undefined)
    : undefined

  const workspacePath = typeof useWorkspaces === 'function'
    ? useWorkspaces((state) => {
      if (!state || !Array.isArray(state.items) || state.items.length === 0) return undefined
      // 1. Find the workspace that directly accounts this session ID
      if (sessionId) {
        const direct = state.items.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId))
        if (direct && direct.path) return direct.path
      }
      // 2. Find the workspace of parent session (for subagents or forked sessions)
      if (parentSessionId) {
        const parent = state.items.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(parentSessionId))
        if (parent && parent.path) return parent.path
      }
      // 3. Fallback when there is only a single workspace registered in DSH
      if (state.items.length === 1 && state.items[0] && state.items[0].path) {
        return state.items[0].path
      }
      // 4. Fallback when sessionId is undefined: resolve most recent workspace matching DSH recentWorkspace logic
      if (!sessionId && sessionsById) {
        let selectedPath = undefined
        let selectedTime = Number.NEGATIVE_INFINITY
        for (const item of state.items) {
          let latest = Number.NEGATIVE_INFINITY
          if (Array.isArray(item.sessionIds)) {
            for (const sId of item.sessionIds) {
              const s = sessionsById[sId]
              if (s && typeof s.updatedAt === 'number') latest = Math.max(latest, s.updatedAt)
            }
          }
          if (latest > selectedTime) {
            selectedPath = item.path
            selectedTime = latest
          }
        }
        if (selectedPath) return selectedPath
      }
      return undefined
    })
    : undefined

  return sessionRowCwd || workspacePath || undefined
}

function NovelWorkbenchWorkbench(props) {
  const cwd = useActiveWorkspaceCwd(props)

  const useSessions = props && props.useSessions
  const currentSessionId = typeof useSessions === 'function'
    ? useSessions(resolveCurrentSessionId)
    : undefined
  const sessionId = (props && props.sessionId) || currentSessionId

  // the session id is resolved HERE, in the render phase, and captured by
  // the callback below. `useSessions` is a Hook and must never be called from the
  // async launch path, so the callback itself is purely imperative.
  const launchInSession = React.useCallback(
    (prompt) => launchInChat(sessionId, prompt),
    [sessionId],
  )

  const [layout, updateLayout] = useWorkbenchLayout(sessionId)
  const [workspaceRoot, setWorkspaceRoot] = React.useState(() => getCachedWorkspaceRoot(sessionId, cwd))
  const [contextError, setContextError] = React.useState(null)
  const [anchors, setAnchors] = React.useState(null)
  const [anchorsMissing, setAnchorsMissing] = React.useState(false)
  const [yielded, setYielded] = React.useState(false)
  const [frameWidth, setFrameWidth] = React.useState(0)
  const [viewportWidth, setViewportWidth] = React.useState(readViewportWidth)
  const [columns, setColumns] = React.useState({ sidebar: 0, rightbarTrack: 0 })
  // The catalogue carries the conversation it was read for. The panel outlives the
  // conversation, so the previous one's works are still in state on the commit where
  // the next one becomes open — and painting them for that commit shows the writer
  // another conversation's works beside a composer entry that names the right one.
  const [catalogState, setCatalogState] = React.useState(() => ({ sessionId, catalog: null }))
  const catalog = catalogState.sessionId === sessionId ? catalogState.catalog : null
  const setCatalog = React.useCallback((value) => setCatalogState({ sessionId, catalog: value }), [sessionId])
  const [catalogError, setCatalogError] = React.useState(null)
  // Bumped after a work is created so the catalogue is re-read without a reload.
  const [catalogRevision, setCatalogRevision] = React.useState(0)
  const [status, setStatus] = React.useState(null)
  const warnedRef = React.useRef('')

  // The workspace root comes from the Host, so the Client never hardcodes a path.
  // `cwd` is a dependency, not just the session: a conversation moved to another
  // checkout keeps its id and changes this, and the Host's answer changes with it.
  React.useEffect(() => {
    if (!sessionId) return undefined
    let cancelled = false
    setWorkspaceRoot(getCachedWorkspaceRoot(sessionId, cwd))
    ensureWorkspaceRoot(sessionId, cwd)
      .then((root) => {
        if (!cancelled && root) {
          setWorkspaceRoot(root)
          setCachedWorkspaceRoot(sessionId, cwd, root)
        }
      })
      .catch((reason) => { if (!cancelled) setContextError(String(reason && reason.message ? reason.message : reason)) })
    return () => { cancelled = true }
  }, [sessionId, cwd])


  // Passive measurement: read the host's live column solve without installing a
  // single observer or stylesheet. A foreign workspace stops here, so it never
  // sees any trace of this plugin.
  const inWorkspace = isWithinWorkspace(cwd, workspaceRoot)

  React.useEffect(() => {
    if (!inWorkspace) {
      setAnchors(null)
      return undefined
    }
    let current = resolveHostAnchors()
    if (!current) {
      setAnchorsMissing(true)
      return undefined
    }
    setAnchorsMissing(false)
    setAnchors(current)
    setYielded(centerIsClaimed(current.center))

    const measure = () => {
      // The frame can be replaced by the host; re-resolve instead of reading a detached node.
      if (!current.frame.isConnected || !current.center.isConnected) {
        const next = resolveHostAnchors()
        if (!next) {
          setAnchorsMissing(true)
          return
        }
        current = next
        setAnchors(next)
        setYielded(centerIsClaimed(next.center))
      }
      setFrameWidth(current.frame.getBoundingClientRect().width)
      setViewportWidth(readViewportWidth())
      setColumns(readHostColumns(current.frame))
    }

    // A media query rewrites the frame's solved tracks without firing anything this
    // effect can hear: no attribute changes and, on a resize, no correct value at the
    // moment the resize event arrives — measured crossing 1400 to 834, the listener
    // read the old 280px sidebar and computed a 528px centre out of an 810px frame,
    // so the workbench went inactive at a width where it fits and stayed that way.
    // Every measurement is therefore followed by one deferred re-read, which lands
    // after the layout has settled. It is one extra read per event, not a poll, and it
    // only reads: a foreign workspace still sees nothing of this plugin.
    let settleTimer = null
    const measureSoon = () => {
      if (typeof setTimeout !== 'function') return
      if (settleTimer !== null) clearTimeout(settleTimer)
      settleTimer = setTimeout(() => { settleTimer = null; measure() }, 250)
    }
    const onResize = () => { measure(); measureSoon() }

    measure()
    measureSoon()
    // A single resize listener keeps a narrow window able to engage once it grows;
    // it only reads and reports, so an inactive workbench still touches nothing.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', onResize)
    }
    return () => {
      if (settleTimer !== null) clearTimeout(settleTimer)
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onResize)
      }
    }
  }, [inWorkspace])

  const geometry = React.useMemo(() => computeGeometry({
    viewportWidth,
    frameWidth,
    sidebar: columns.sidebar,
    rightbarTrack: columns.rightbarTrack,
    chatWidth: layout.chatWidth,
    chatCollapsed: layout.chatCollapsed,
  }), [viewportWidth, frameWidth, columns.sidebar, columns.rightbarTrack, layout.chatWidth, layout.chatCollapsed])

  // A foreign reservation is detected synchronously as well as by the observer:
  // the first paint must never cover another engine's claim, and the squeeze
  // effect below refuses to write over one either.
  const claimedNow = anchors ? centerIsClaimed(anchors.center) : false
  const yielding = yielded || claimedNow

  // Eligibility ignores our own collapse, so the restore affordance appears only
  // where the workbench would otherwise take over.
  const eligible = React.useMemo(() => decideActivation({
    cwd,
    root: workspaceRoot,
    geometry,
    anchorsAvailable: Boolean(anchors) && !anchorsMissing,
    yielded: yielding,
    worktableOpen: true,
  }), [cwd, workspaceRoot, geometry, anchors, anchorsMissing, yielding])

  const active = eligible.active && layout.worktableOpen !== false

  // Commit effect: everything with a visible or durable side effect lives here and
  // exists only while the workbench is actually in charge. Leaving the workspace,
  // collapsing the workbench, or unmounting all release it through this cleanup.
  React.useEffect(() => {
    if (!active || !anchors) return undefined
    if (centerIsClaimed(anchors.center)) {
      setYielded(true)
      return undefined
    }
    const disposeStyles = installWorkbenchStyles()
    const snapshot = applySqueeze(anchors.center, geometry)

    let sizeObserver = null
    let styleObserver = null
    // Sidebar collapse/drag and right-panel open/close rewrite the inline grid
    // without resizing the frame, so the style attribute is the real signal.
    if (typeof MutationObserver === 'function') {
      styleObserver = new MutationObserver(() => {
        if (!anchors.center.isConnected) return
        const next = computeGeometry({
          viewportWidth: readViewportWidth(),
          frameWidth: anchors.frame.getBoundingClientRect().width,
          sidebar: readHostColumns(anchors.frame).sidebar,
          rightbarTrack: readHostColumns(anchors.frame).rightbarTrack,
          chatWidth: layout.chatWidth,
          chatCollapsed: layout.chatCollapsed,
        })
        setFrameWidth(next.frameWidth)
        setViewportWidth(readViewportWidth())
        setColumns({ sidebar: next.sidebar, rightbarTrack: next.rightbarTrack })
      })
      styleObserver.observe(anchors.frame, { attributes: true, attributeFilter: ['style'] })
    }
    if (typeof ResizeObserver === 'function') {
      sizeObserver = new ResizeObserver(() => {
        if (!anchors.frame.isConnected) return
        setFrameWidth(anchors.frame.getBoundingClientRect().width)
        setColumns(readHostColumns(anchors.frame))
      })
      sizeObserver.observe(anchors.frame)
    }

    return () => {
      if (styleObserver) styleObserver.disconnect()
      if (sizeObserver) sizeObserver.disconnect()
      restoreSqueeze(anchors.center, snapshot)
      disposeStyles()
    }
  }, [active, anchors, geometry.workbenchW, geometry.chatW, layout.chatWidth, layout.chatCollapsed])

  // How many catalogue fetches have *settled* — success or failure. Pending-open
  // routing must wait for a real load: the revision counter advances the instant a
  // reload is only *requested*, so comparing revisions burned the single retry
  // before the first response could arrive and then gave up on a work that was
  // about to appear.
  const [catalogLoads, setCatalogLoads] = React.useState(0)

  React.useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    setCatalogError(null)
    requestJson(sessionId, CATALOG_URL, { headers: { accept: 'application/json' } }, '目录读取')
      .then(({ response, value }) => {
        if (cancelled) return
        if (!response.ok) throw new Error(value.error || '目录读取失败')
        setCatalog(value)
      })
      .catch((reason) => {
        if (!cancelled) setCatalogError(String(reason && reason.message ? reason.message : reason))
      })
      .finally(() => {
        // A failed attempt still counts, so an unreachable catalogue cannot hang
        // the pending-open wait forever.
        if (!cancelled) setCatalogLoads((value) => value + 1)
      })
    return () => { cancelled = true }
    // The conversation is a dependency, not a constant: `shell.overlay` outlives it,
    // and the Host resolves the workspace from the id on the request. Without this
    // the panel keeps showing the outline of the checkout it first read.
  }, [active, catalogRevision, sessionId])

  const reloadCatalog = React.useCallback(() => setCatalogRevision((value) => value + 1), [])

  // D8: the Agent writes the project to disk from the conversation, so the
  // catalogue must be re-read when the author comes back to the page. Both events
  // are listened to because a window focus and a tab becoming visible are
  // different transitions, and only one of them fires in each case.
  //
  // Throttled to one reread per second: clicking the address bar or alt-tabbing
  // fires these events in millisecond bursts, and each reread is a real request.
  const lastFocusReloadRef = React.useRef(0)
  React.useEffect(() => {
    if (!active) return undefined
    // The event targets are captured now, not re-read in the cleanup: a host
    // teardown may withdraw `window` before React runs the cleanup, and a cleanup
    // that resolves a global at that moment throws instead of unsubscribing.
    const win = typeof window === 'undefined' ? null : window
    const doc = typeof document === 'undefined' ? null : document
    if (!win || typeof win.addEventListener !== 'function') return undefined
    const onWake = () => {
      if (doc && doc.visibilityState && doc.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastFocusReloadRef.current < 1000) return
      lastFocusReloadRef.current = now
      reloadCatalog()
    }
    win.addEventListener('focus', onWake)
    // `document` is not guaranteed to carry the listener surface (a non-DOM embed
    // may only implement the reading half), so it is probed separately.
    const listensToVisibility = Boolean(doc) && typeof doc.addEventListener === 'function'
    if (listensToVisibility) doc.addEventListener('visibilitychange', onWake)
    return () => {
      win.removeEventListener('focus', onWake)
      if (listensToVisibility) doc.removeEventListener('visibilitychange', onWake)
    }
  }, [active, reloadCatalog])

  // Pending-open routing for newly scaffolded projects (F19).
  // Non-persisted in localStorage; only lives during active catalogue reload.
  const [pendingOpen, setPendingOpen] = React.useState(null)

  const handleWorkCreated = React.useCallback((report) => {
    const targetId = (report && (report.projectId || report.project_id)) || null
    const targetPath = (report && report.projectPath) || null
    if (targetId || targetPath) {
      setPendingOpen({
        id: targetId,
        path: targetPath,
        loadsAtCreation: catalogLoads,
        retried: false,
      })
    }
    reloadCatalog()
  }, [catalogLoads, reloadCatalog])

  // One diagnosable line per refusal reason.
  //
  // Frame 01 band 4 enumerates the five reasons the gate can refuse, and its own
  // closing line is the constraint: 「当以上五项门禁条件中任意一项成立时，工作台不进行
  // 任何渲染，宿主界面完整保留原状」. So the reasons are NOT rendered into the page —
  // that would be exactly the DOM the gate exists to withhold. They are reported
  // out of band instead, which is what makes a refused activation explainable at
  // all. Only 缺失宿主锚点 used to be reported; the other four failed silently, so
  // a writer whose session sat in another workspace had nothing to read.
  React.useEffect(() => {
    // Only report once the probe has actually run: before the first measurement
    // the reason is the same string, and warning then would fire on every mount
    // even when the workbench goes on to activate. `host-anchors-missing` is the
    // one reason that is also true before measurement, so it keeps its own guard.
    if (eligible.active) return
    if (eligible.reason === 'host-anchors-missing' && !anchorsMissing) return
    if (warnedRef.current === eligible.reason) return
    warnedRef.current = eligible.reason
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[novel] workbench inactive (' + eligible.reason + '): '
        + GATE_REASON_TEXT[eligible.reason] + '；DSH 默认界面不受影响。')
    }
  }, [eligible.active, eligible.reason, anchorsMissing])

  // The composer entry lives in the host's own tool row, so it needs its
  // stylesheet whether or not the workbench is currently taking over the centre
  // column: a collapsed workbench is exactly when the entry is the only way back.
  const showWorkbenchEntries = Boolean(inWorkspace && workspaceRoot)

  React.useEffect(() => {
    if (!showWorkbenchEntries) return undefined
    const dispose = installWorkbenchStyles()
    return () => { dispose() }
  }, [showWorkbenchEntries])

  const projects = Array.isArray(catalog && catalog.projects) ? catalog.projects : []
  const voices = Array.isArray(catalog && catalog.voices) ? catalog.voices : []
  const selectedProject = projects.find((project) => project.project_id === layout.selectedProjectId) || null
  const selectedStage = layout.selectedStage
  const chapters = selectedProject ? projectChapters(selectedProject) : []
  const activeFilePath = selectedProject
    ? (layout.selectedFile || selectedProject.first_chapter_path)
    : null
  // 卷与章 opens its chapter in its own pane rather than leaving for 小说, so it has
  // its own document slot: reusing `selectedFile` would make opening a chapter inside
  // 卷与章 silently change what 小说 shows when the writer next visits it.
  const volumesPane = VOLUMES_PANES.indexOf(layout.volumesPane) >= 0 ? layout.volumesPane : 'list'
  const volumesView = VOLUMES_VIEWS.indexOf(layout.volumesView) >= 0 ? layout.volumesView : 'outline'
  // A chapter and an event's prose are both documents, and both open in this stage's
  // own slot. Which pane says which Spec the editor must validate against.
  const volumesDocPath = (volumesPane === 'chapter' || volumesPane === 'event') ? layout.selectedFile : null
  const volumesChapterPath = volumesPane === 'chapter' ? volumesDocPath : null
  const volumesChapter = volumesChapterPath
    ? chapters.find((chapter) => chapter && chapter.path === volumesChapterPath) || null
    : null
  const volumesEventPath = volumesPane === 'event' ? volumesDocPath : null
  // The registry is the Host's `volumes` when it attaches one, and the work's own
  // blueprint otherwise — the same two sources `groupChaptersByVolume` reads, so a
  // project record carrying only one of them still opens its outlines.
  const declaredVolumes = Array.isArray(selectedProject && selectedProject.volumes)
    ? selectedProject.volumes
    : (Array.isArray(selectedProject && selectedProject.blueprint && selectedProject.blueprint.volumes)
      ? selectedProject.blueprint.volumes
      : [])
  const volumesOutline = volumesPane === 'volume-outline' && layout.volumesOutlineId
    ? declaredVolumes.find((volume) => volume && String(volume.id) === String(layout.volumesOutlineId)) || null
    : null
  // The unit whose concatenated prose is open. It is a derived page rather than a
  // file, so the unit id is the whole address.
  const outlineUnits = Array.isArray(selectedProject && selectedProject.outline_events
    && selectedProject.outline_events.units)
    ? selectedProject.outline_events.units
    : []
  const volumesUnit = volumesPane === 'unit' && layout.volumesUnitId
    ? outlineUnits.find((unit) => unit && unit.id === layout.volumesUnitId) || null
    : null
  // The breadcrumb names the level below the stage only while that level is open.
  // It names the chapter by its title: the file on disk is called
  // `chapter_001_第一章_….md`, and printing that in the crumb told the writer a
  // filename where the design names the document.
  const chapterLabelFor = (path) => {
    if (!path) return ''
    const found = chapters.find((chapter) => chapter && chapter.path === path)
    // `chapterDisplayTitle` is the same helper the chapter rows use, so the crumb and
    // the row it came from can never disagree about what the chapter is called.
    return (found && chapterDisplayTitle(found)) || pathBasename(path)
  }
  // An event's prose has no title of its own — the outline sentence is its name — so
  // the crumb names the unit it belongs to and which event it is inside it.
  const volumesEvent = volumesEventPath
    ? outlineUnits
      .flatMap((unit) => (Array.isArray(unit.events) ? unit.events.map((event) => ({ unit, event })) : []))
      .find((entry) => entry.event && entry.event.path === volumesEventPath) || null
    : null
  // An event that has not been started has no file, so the editor is handed the
  // Frontmatter its first save will create it with. Composed from the projection's
  // own fields — its `schema_id`, the unit's id, the event's ordinal and its bound
  // sentence — rather than shipped per event, which would repeat the same four
  // values across every one of a long work's thousands of events.
  const volumesEventSeed = volumesEvent && volumesEvent.event.status !== 'written'
    ? {
      schema: selectedProject && selectedProject.outline_events ? selectedProject.outline_events.schema_id : null,
      unit_id: volumesEvent.unit.id,
      ordinal: volumesEvent.event.ordinal,
      outline_text: volumesEvent.event.outline_text,
      word_count: 0,
    }
    : null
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

  // A stale selection is dropped when its work disappears, but no work is ever
  // auto-selected: the landing state is the library itself, so the breadcrumb
  // never names a work the writer has not opened.
  React.useEffect(() => {
    if (projects.length === 0) return
    if (layout.selectedProjectId === null) return
    if (projects.some((project) => project.project_id === layout.selectedProjectId)) return
    updateLayout({ selectedProjectId: null, selectedFile: null })
  }, [projects, layout.selectedProjectId])

  // The browsed work is reported to the Host so the model can be told which work the
  // conversation is about. It follows the *selection*, not the stage: switching to the
  // library to browse does not clear the work the writer is in the middle of.
  React.useEffect(() => {
    if (!active || !sessionId) return undefined
    publishActiveProject(sessionId, selectedProject).catch(() => {})
    return undefined
  }, [active, sessionId, selectedProject])

  const selectProject = React.useCallback((project) => {
    // Land on the work's overview: it is the work's own front page, stating what the
    // work is and offering every stage as an entry, so the writer picks where to go
    // instead of being dropped into one surface.
    updateLayout({ selectedProjectId: project.project_id, selectedFile: null, selectedStage: 'overview' })
    setStatus(null)
  }, [updateLayout])

  // A stage may ask to be opened *and* to have a specific record shown once it
  // arrives — the overview's setting entries name a canon record. The request
  // therefore travels as a second argument; dropping it silently degraded those
  // entries to a bare stage switch, which looked identical to a working button.
  const [pendingRelationsFocus, setPendingRelationsFocus] = React.useState(null)
  // 设定 takes the same kind of one-shot request: 作品总览's 编辑作品信息 names the
  // record to open. A third slot rather than a shared one, for the same reason the
  // relations slot is separate — each stage consumes a different value.
  const [pendingCanonTarget, setPendingCanonTarget] = React.useState(null)
  const selectStage = React.useCallback((stage, options) => {
    // 卷与章 defaults to its outline tree: arriving at the stage is arriving at the
    // plan the prose is written from, and a stale pane would open the writer straight
    // into whichever document they happened to be reading last. `volumesView` selects
    // which of the stage's two views to land on.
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

  // Opening a chapter inside 卷与章 records it in the stage's own document slot. It
  // deliberately does not touch `selectedFile`: that is 小说's slot, and writing it
  // here would change what 小说 shows without the writer ever going there.
  const openVolumesChapter = React.useCallback((path) => {
    updateLayout({ selectedFile: path, selectedStage: 'volumes', volumesPane: 'chapter' })
  }, [updateLayout])

  // An outline event's prose opens the same way a chapter does — in this stage's
  // document slot — but the pane says it is an event, so the editor validates
  // against the Event Spec rather than the Chapter Spec.
  const openVolumesEvent = React.useCallback((path) => {
    updateLayout({ selectedFile: path, selectedStage: 'volumes', volumesPane: 'event' })
  }, [updateLayout])

  // A unit is a derived page, not a file: it has an id rather than a path.
  const openVolumesUnit = React.useCallback((unitId) => {
    updateLayout({
      selectedStage: 'volumes', volumesPane: 'unit', volumesUnitId: unitId, selectedFile: null,
    })
  }, [updateLayout])

  const openVolumesOutline = React.useCallback((volumeId) => {
    updateLayout({
      selectedStage: 'volumes', volumesPane: 'volume-outline', volumesOutlineId: volumeId,
    })
  }, [updateLayout])

  // The status bar reads `{ label, tone }` (WorkbenchTopBar renders `status.label`),
  // but callers historically passed either an object or a bare string. Storing a
  // bare string meant it was accepted and then silently dropped, so the author saw
  // no message at all. Normalising at this single choke point keeps every existing
  // call site honest instead of depending on each one remembering the shape.
  const handleStatus = React.useCallback((next) => {
    if (!next) { setStatus(null); return }
    setStatus(typeof next === 'string' ? { label: next, tone: '' } : next)
  }, [])

  // When a newly scaffolded work lands, wait for a catalogue load to *settle* and
  // only then look for it, so the route happens without an optimistic synthetic
  // project object (F19). At most one retry, then an honest message.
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
        // One retry, counted only when a load has actually settled.
        setPendingOpen((prev) => (prev ? { ...prev, retried: true, loadsAtCreation: catalogLoads } : null))
        reloadCatalog()
      } else {
        setPendingOpen(null)
        const identifier = pendingOpen.id || pendingOpen.path || '新作品'
        handleStatus(`新建作品 ${identifier} 未在目录中找到，请检查磁盘或手动刷新。`)
      }
    }
  }, [projects, pendingOpen, catalogLoads, selectProject, reloadCatalog, handleStatus])

  // The gallery is the pre-selection landing and the first crumb; a per-work stage
  // with no work selected has nothing to render, so the shell lands there too rather
  // than naming a work nobody opened.
  const openLibrary = React.useCallback(() => {
    updateLayout({ selectedStage: 'library', selectedFile: null })
    setStatus(null)
  }, [updateLayout])

  const openOverview = React.useCallback(() => {
    updateLayout({ selectedStage: 'overview', selectedFile: null })
    setStatus(null)
  }, [updateLayout])

  if (!eligible.active) return null

  // Collapsed: the workbench paints nothing, and the way back is the composer
  // entry, which is a slot occupant of its own rather than a child of this panel.
  if (!layout.worktableOpen) return null

  function renderStage() {
    // The library is the only stage that renders without a work, so an unselected
    // per-work stage (a stale localStorage value, or a work that disappeared) falls
    // back to it rather than rendering an empty frame.
    if (!selectedProject || selectedStage === 'library') {
      return h(LibraryView, {
        key: 'library',
        sessionId,
        projects,
        selectedProject,
        onOpenProject: selectProject,
        onCatalogChanged: reloadCatalog,
        onCreated: handleWorkCreated,
        onLaunch: launchInSession,
        onStatus: handleStatus,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'chapter' && volumesChapterPath) {
      // A chapter opened from 卷与章 stays inside 卷与章: the writer is working down a
      // volume's chapter list, and sending them to 小说 would leave the list behind
      // and make returning to it a navigation puzzle. The breadcrumb's stage crumb is
      // the way back.
      return h(NovelView, {
        key: selectedProject.project_id + ':volumes-chapter:' + volumesChapterPath,
        sessionId,
        project: selectedProject,
        filePath: volumesChapterPath,
        onStatus: handleStatus,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'event' && volumesEventPath) {
      // An outline event's prose is the writing entry point, and it uses the same
      // editor a chapter does — only the Spec behind it differs. An event that has
      // not been started has no file yet, so the projection's seed supplies the
      // Frontmatter the first save will create it with.
      return h(NovelView, {
        key: selectedProject.project_id + ':volumes-event:' + volumesEventPath,
        sessionId,
        project: selectedProject,
        filePath: volumesEventPath,
        surface: 'event',
        seed: volumesEventSeed,
        onStatus: handleStatus,
        // The 翻篇 band steps through the same projection the outline tree draws.
        // Both routes land in this stage's document slot, so stepping sideways never
        // leaves 卷与章.
        onOpenEvent: openVolumesEvent,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'unit' && volumesUnit) {
      // A unit's prose is derived, not stored, so this page is read-only and has
      // nothing to save. Clicking a block inside it opens that event's editor.
      return h(UnitProseView, {
        key: selectedProject.project_id + ':volumes-unit:' + volumesUnit.id,
        sessionId,
        project: selectedProject,
        unit: volumesUnit,
        onStatus: handleStatus,
        onOpenEvent: openVolumesEvent,
      })
    }
    if (selectedStage === 'volumes' && volumesPane === 'volume-outline' && volumesOutline) {
      return h(VolumeOutlineView, {
        key: selectedProject.project_id + ':volumes-outline:' + volumesOutline.id,
        sessionId,
        project: selectedProject,
        volume: volumesOutline,
        onStatus: handleStatus,
        onCatalogChanged: reloadCatalog,
      })
    }
    if (selectedStage === 'volumes') {
      return h(VolumesView, {
        key: selectedProject.project_id + ':volumes',
        sessionId,
        project: selectedProject,
        onStatus: handleStatus,
        // Creating, reordering or re-homing a chapter changes the catalogue, so the
        // page needs the same reload hook the library has. Without it a new chapter
        // would appear in the list while the work's chapter count and ordering still
        // reflected the pre-edit catalogue.
        onCatalogChanged: reloadCatalog,
        // The timeline's two entries and a chapter row's click both leave this stage
        // for another one, so the stage switcher is handed down rather than reached
        // for directly.
        onSelectStage: selectStage,
        // The row for the chapter the writer currently has open is marked 当前工作区,
        // which needs the same active file the novel stage reads.
        activeFilePath,
        // Which of the stage's two views is showing. Held in the workbench layout
        // rather than in the stage, so the breadcrumb and the back control can both
        // route to it.
        view: volumesView,
        onSelectView: (next) => updateLayout({
          selectedStage: 'volumes', volumesView: next, volumesPane: 'list', volumesOutlineId: null, volumesUnitId: null,
        }),
        // Opening a chapter and opening a volume outline both stay in this stage;
        // they change which pane it is showing rather than which stage is selected.
        onOpenChapter: (ordinal) => {
          const chapter = chapters.find((entry) => entry.ordinal === ordinal)
          if (chapter && chapter.path) openVolumesChapter(chapter.path)
        },
        onOpenOutline: openVolumesOutline,
        // The outline view's two document entry points: an event opens its prose,
        // a unit opens its concatenated prose.
        onOpenEvent: openVolumesEvent,
        onOpenUnit: openVolumesUnit,
      })
    }
    if (selectedStage === 'canon') {
      return h(SettingStageView, {
        key: selectedProject.project_id + ':canon-stage',
        sessionId,
        project: selectedProject,
        onStatus: handleStatus,
        // 作品总览's 编辑作品信息 names the record to open; the stage consumes it once.
        initialRecordPath: pendingCanonTarget,
        onInitialRecordPathConsumed: () => setPendingCanonTarget(null),
        // 关系探针 hands the entity to the 关系画布 rather than opening a second
        // detail surface; the relations stage owns that route.
        onSelectStage: selectStage,
      })
    }
    if (selectedStage === 'overview') {
      return h(OverviewView, {
        key: selectedProject.project_id + ':overview',
        project: selectedProject,
        onSelectStage: selectStage,
        // 作品信息 lives on this stage, so this is where its editor is reached from.
        onEditBook: () => selectStage('canon', { canonPath: 'canon/book.yaml' }),
        // 继续执笔 resumes the document the overview's anchor names. A written event
        // opens its prose in 卷与章's document slot; with nothing written yet there is
        // no prose to resume, so it lands on the stage that lists where to start.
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
      // the summary review surface is a sub-view of the 小说 stage, not a
      // stage of its own. `NovelStageView` owns the switch between the chapter
      // editor and the review queue; the key still carries the active file so
      // switching documents remounts the editor and cannot leak a draft.
      return h(NovelStageView, {
        key: selectedProject.project_id + ':novel:' + (activeFilePath || ''),
        sessionId,
        project: selectedProject,
        filePath: activeFilePath,
        onStatus: handleStatus,
        // the review queue's 「查看章节」 action opens the chapter in
        // the editor through the workbench's existing file selector rather than
        // reaching for the file itself.
        onOpenChapter: selectFile,
      })
    }
    if (selectedStage === 'screenplay') {
      return h(ScreenplayView, { key: selectedProject.project_id + ':screenplay', sessionId, project: selectedProject, onStatus: handleStatus })
    }
    if (selectedStage === 'production') {
      return h(ProductionView, { key: selectedProject.project_id + ':production', sessionId, project: selectedProject, onStatus: handleStatus })
    }
    if (selectedStage === 'voices') {
      return h(VoicesView, { key: selectedProject.project_id + ':voices', sessionId, voices, selectedProject, onStatus: handleStatus })
    }
    if (selectedStage === 'relations') {
      return h(RelationsCanvasView, {
        key: selectedProject.project_id + ':relations',
        sessionId,
        project: selectedProject,
        initialEntityId: pendingRelationsFocus,
        onInitialEntityIdConsumed: () => setPendingRelationsFocus(null),
        // 打开详情页 hands the entity up instead of opening a second surface: the
        // 设定 stage owns the one record detail route, so this reuses it rather than
        // teaching the relations stage to draw entity records itself.
        onOpenEntityDetail: (entityId) => selectStage('canon', {
          canonPath: 'canon/entities/' + entityId + '.yaml',
        }),
        onOpenChapter: (ordinal) => {
          const ch = chapters.find((c) => c.ordinal === ordinal)
          if (ch && ch.path) selectFile(ch.path)
        },
      })
    }
    if (selectedStage === 'foreshadowing') {
      return h(ForeshadowingCanvasView, {
        key: selectedProject.project_id + ':foreshadowing',
        sessionId,
        project: selectedProject,
        onStatus: handleStatus,
        onOpenChapter: (ordinal) => {
          const ch = chapters.find((c) => c.ordinal === ordinal)
          if (ch && ch.path) selectFile(ch.path)
        },
      })
    }
    return h(LibraryView, {
      key: 'library',
      sessionId,
      projects,
      selectedProject,
      onOpenProject: selectProject,
      onCatalogChanged: reloadCatalog,
      onCreated: handleWorkCreated,
      onLaunch: launchInSession,
      onStatus: handleStatus,
    })
  }

  // The mobile form is edge to edge: the workbench owns the whole centre column,
  // so an 8px gutter and a rounded, bordered frame would only cost the writer 16px
  // of a 372px screen and paint a card border against nothing. The desktop form
  // keeps its floating-card inset.
  //
  // The mobile width is `100%` rather than the measured track: the overlay layer is
  // inset 1px inside the frame by the frame's own border, so a computed 374px track
  // written as a literal width overhangs the column it is supposed to fill.
  const workbenchStyle = geometry.mobile === true
    ? { left: 0, top: 0, bottom: 0, width: '100%' }
    : {
      left: geometry.sidebar + WORKBENCH_GUTTER,
      top: WORKBENCH_GUTTER,
      bottom: WORKBENCH_GUTTER,
      width: Math.max(0, geometry.workbenchW - WORKBENCH_GUTTER * 2),
    }

  // Frame 01 band 3 specs the status line as 已加载 · 12 章 · 34 200 字: a load
  // state followed by what was loaded. The previous line named the work's opaque
  // `project_id`, which the writer never chose and cannot act on, while the two
  // quantities they actually track — how much prose exists and how long it is —
  // were absent.
  const statusItems = []
  if (catalogError) statusItems.push('目录读取失败')
  else if (contextError) statusItems.push('工作区上下文读取失败')
  else if (selectedProject) statusItems.push('已加载')
  if (selectedProject && !catalogError && !contextError) {
    statusItems.push(selectedProject.chapter_count + ' 章')
    statusItems.push(formatWordCount(totalChapterWords(chapters)) + ' 字')
  }
  if (selectedStage === 'novel' && activeFilePath) statusItems.push(pathBasename(activeFilePath))

  // Where the top bar's back control goes. Only the client knows the routes, so it
  // resolves the destination and hands the bar a finished control. 卷与章 is the one
  // stage with a document nested below it, so its chapter and outline return to its
  // own list; every other page returns to the work's overview, because the stages
  // that read a document directly have no separate landing to return to. The gallery
  // is the root and has no parent, so there the bar keeps its identity mark.
  const back = selectedStage === 'library'
    ? null
    : selectedStage === 'overview'
      // The overview is itself the work's landing, so its parent is the gallery. A
      // control that re-opened the overview would be a link to the page the writer
      // is already reading.
      ? { label: '返回作品库', onClick: openLibrary }
      : selectedStage === 'volumes' && volumesPane !== 'list'
        // Back returns to the view the document was opened from, so an event's prose
        // goes back to the outline tree rather than dropping the writer into the
        // chapter list they were not looking at.
        ? { label: '返回' + stageItem.label, onClick: () => updateLayout({ volumesPane: 'list' }) }
        : (selectedProject ? { label: '返回作品总览', onClick: openOverview } : null)

  return h('div', {
    className: geometry.mobile === true ? 'dn-root is-mobile' : 'dn-root',
    'data-dn-workbench': 'true',
    style: workbenchStyle,
    'aria-label': 'Novel Workbench 创作工作台',
  },
  h(WorkbenchTopBar, {
    // The chain names the work only while a work-scoped stage is on screen. On the
    // gallery the writer is looking at every work, so naming one of them as an
    // ancestor would claim a place they have not entered.
    project: selectedStage === 'library' ? null : selectedProject,
    stageLabelText: stageItem.label,
    fileLabel,
    back,
    mobile: geometry.mobile === true,
    status,
    chatCollapsed: layout.chatCollapsed,
    canToggleChat: true,
    onToggleChat: () => updateLayout({ chatCollapsed: !layout.chatCollapsed }),
    onCollapse: () => updateLayout({ worktableOpen: false }),
    onOpenLibrary: openLibrary,
    onOpenOverview: openOverview,
    // The stage crumb is the ancestor that owns the current page, so clicking it
    // has to mean "back to this stage's own landing". 卷与章 is the one stage with
    // documents nested below it (a chapter, an event's prose, a unit's prose, 卷纲),
    // so it is the one that needs the crumb to be a real route rather than a label.
    onOpenStage: () => {
      if (selectedStage === 'volumes') selectStage('volumes')
    },
  }),
  h('div', { className: 'dn-body' },
    h('main', { className: 'dn-main' },
      catalogError
        ? h('div', { className: 'dn-pane-body' }, h(Note, { tone: 'danger', icon: 'alert' }, '目录读取失败：' + catalogError))
        : renderStage(),
    ),
  ),
  statusItems.length > 0 || status ? h(WorkbenchStatus, { items: statusItems }) : null,
  )
}



/**
 * The workbench entry, rendered in the composer's own left tool row
 * (`conversation.input.left`).
 *
 * It is the only entry: the panel used to carry a floating toggle of its own and
 * a second one in the conversation header, so the same control sat in two
 * different places depending on the platform, and the header copy was hidden by
 * the theme's phone rule. The composer row exists at every width and already
 * carries the theme's chip treatment for whatever lives in this slot, so one
 * control here is reachable, consistent, and themed without new colour rules.
 *
 * The slot's own `useSessions`/`sessionId` props are used exactly as the header
 * occupant used them: the position it toggles belongs to this conversation.
 *
 * @param {{sessionId?: string, useSessions?: Function, useWorkspaces?: Function}} props - slot props.
 * @returns {object|null} React element, or null outside this workspace.
 */
function WorkbenchComposerEntry(props) {
  const cwd = useActiveWorkspaceCwd(props)

  const useSessions = props && props.useSessions
  const currentSessionId = typeof useSessions === 'function'
    ? useSessions(resolveCurrentSessionId)
    : undefined
  const sessionId = (props && props.sessionId) || currentSessionId

  const [workspaceRoot, setWorkspaceRoot] = React.useState(() => getCachedWorkspaceRoot(sessionId, cwd))
  const [layout, updateLayout] = useWorkbenchLayout(sessionId)

  React.useEffect(() => {
    if (!sessionId) return undefined
    let cancelled = false
    setWorkspaceRoot(getCachedWorkspaceRoot(sessionId, cwd))
    ensureWorkspaceRoot(sessionId, cwd)
      .then((root) => {
        if (!cancelled && root) {
          setWorkspaceRoot(root)
          setCachedWorkspaceRoot(sessionId, cwd, root)
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, cwd])

  const inWorkspace = isWithinWorkspace(cwd, workspaceRoot)

  if (!inWorkspace) return null

  const isOpen = layout.worktableOpen !== false

  return h('button', {
    type: 'button',
    className: 'dn-wb-entry',
    'data-dn-workbench-toggle': 'true',
    'aria-label': isOpen ? '收起 网文创作工作台' : '展开 网文创作工作台',
    'aria-expanded': isOpen,
    title: isOpen ? '收起小说工作台（返回全屏对话）' : '展开 Novel Workbench 创作工作台',
    onClick: () => updateLayout({ worktableOpen: !isOpen }),
  },
    // Icon size and stroke width are the row's own vocabulary: the neighbouring
    // 完全权限 / 主检出 chips draw a 14px glyph at stroke 1. The workbench's interior
    // icons stay at the 1.4 the frames were drawn with, so the width is passed here
    // rather than changed on `Icon` itself.
    h(Icon, { name: 'quill', size: 14, strokeWidth: 1 }),
    h('span', { className: 'dn-wb-entry-label' }, isOpen ? '小说工作台' : '展开工作台'),
  )
}

module.exports = {
  name: '@novel-workbench/core',
  // `sessions` is required for the launch path addresses the current
  // session's scope and hands the compiled instruction to its conversation.
  inject: ['slots', 'sessions'],
  apply(ctx) {
    if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return
    // Slot components receive props, never the context, so the plugin keeps its
    // own reference for the launch callback (same pattern as `cachedWorkspaceRoot`).
    moduleCtx = ctx
    // The workbench registers into the frame-wide overlay layer. It takes
    // space inside the centre column by reservation, and releases that
    // reservation the moment the session leaves this workspace.
    ctx.slots.inject('shell.overlay', () => {
      if (typeof ctx.slots.register !== 'function') return undefined
      return ctx.slots.register({
        id: 'novel-workbench',
        name: 'shell.overlay',
        order: 100,
      }, NovelWorkbenchWorkbench)
    })
    // The entry rides in the composer's left tool row, beside the host's own
    // chips: one position on every platform, and inside the one part of the
    // conversation surface that is never hidden at phone width. It sorts AFTER
    // 主检出 (the worktree plugin registers that at order 10), which is the order
    // the row reads in: 完全权限 / 主检出 / 小说工作台 — the two host-owned mode
    // chips first, then the workbench entry that leaves the conversation.
    ctx.slots.inject('conversation.input.left', () => {
      if (typeof ctx.slots.register !== 'function') return undefined
      return ctx.slots.register({
        id: 'novel-workbench-entry',
        name: 'conversation.input.left',
        order: 20,
      }, WorkbenchComposerEntry)
    })
  },
}

