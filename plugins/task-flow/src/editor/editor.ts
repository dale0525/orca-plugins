// The full-width five-lane board. It reads live state from the worker and never writes to the
// anchor `.taskflow` document: the file only gives this tab a place to live.「待分配」is the local
// todo list (create / edit / delete / start), while the other four lanes hold exactly one card per
// orchestrator session with its downstream bots and workers nested inside. Dragging a card to
// 「已完成」asks the worker to start the automatic closeout; a safety-redline refusal surfaces as a
// plain Chinese toast, never a multi-choice dialog.
import {
  LANES,
  LANE_TITLES,
  snapshotSignature,
  type BoardCard,
  type CardParticipant,
  type FlowCardNode,
  type FlowCardStatus,
  type FocusTarget,
  type LaneId,
  type ProjectOption,
  type Snapshot,
  type TodoProjectBinding,
} from '../protocol.ts'
import {
  heartbeatNeedsReload,
  loadRepaintPlan,
  localSelectionFor,
  overlayOpenFor,
  shouldDeferColumnsRender,
} from './board-sync.ts'
import { avatarHtml } from '../ui/avatar.ts'
import { hydrateBotAvatars, type AvatarFetch } from '../ui/bot-avatars.ts'
import { mountNeedsYouDrawer, mountSettingsDrawer } from '../ui/drawer.ts'
import { mountWatchdogDrawer } from '../ui/watchdog-drawer.ts'
import {
  activeParticipants,
  escapeHtml,
  FOCUSABLE_SELECTOR,
  botOptionsHtml,
  dedupeActiveWorkers,
  flowStatusMeta,
  trapFocusTargetElement,
  formatDuration,
  laneDotClass,
  participantFaceSplit,
  projectOptionsHtml,
  resolveTodoProject,
  todoClock,
  workerFocusPlan,
} from '../ui/format.ts'
import { icon } from '../ui/icons.ts'
import { patchKeyedList } from '../ui/keyed.ts'
import {
  CLEANUP_GENERIC_ERROR,
  DONE_PAGE_SIZE,
  finishButtonState,
  loadMoreLabel,
  paginateDoneCards,
  renderBoardNote,
  safeCleanupMessage,
  sanitizeCleanupReasonText,
  shouldLoadMoreOnScroll,
  showsCleanupStrip,
  watchdogPillModel,
} from '../ui/board-logic.ts'

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Task Flow board: #${id} is missing`)
  return element as T
}

const board = must('board')
const columns = must('columns')

/** Pull a bot's avatar bytes on demand (the snapshot only carries a reference). */
const fetchAvatar: AvatarFetch = (botId) => orca.plugin.request('taskflow.getAvatar', { botId })
const searchInput = must<HTMLInputElement>('search')
const repoFilter = must<HTMLSelectElement>('repo-filter')
const refreshButton = must<HTMLButtonElement>('refresh')
const collapseToggle = must<HTMLInputElement>('collapse-toggle')
const settingsButton = must<HTMLButtonElement>('open-settings')
const orchestratorPill = must<HTMLButtonElement>('orchestrator-pill')
const orchestratorLabel = must('orchestrator-label')
const orchestratorDot = must('orchestrator-dot')
const errorBar = must('board-error')
const noteBar = must('board-note')
const toastElement = must('toast')
// The floating toast must stay above every overlay and remain clickable/announced while the board
// is made inert under a drawer or modal, so it lives directly on the body.
document.body.appendChild(toastElement)
const todoModalRoot = must('todo-modal-root')
const drawerRoot = must('drawer-root')
const watchdogRoot = must('watchdog-drawer-root')
const needsYouRoot = must('needs-you-drawer-root')
const watchdogPill = must<HTMLButtonElement>('watchdog-pill')

must('brand-icon').innerHTML = icon('kanban', 18)
must('search-icon').innerHTML = icon('search', 15)
must('repo-filter-chevron').innerHTML = icon('chevron-down', 14)
must('orchestrator-chevron').innerHTML = icon('chevron-down', 14)
must('collapse-icon').innerHTML = icon('unfold-less', 15)
refreshButton.innerHTML = icon('refresh', 17)
settingsButton.innerHTML = icon('settings', 17)

let snapshot: Snapshot | null = null
let loading = true
let syncing = false
let error: string | null = null
/** Multilevel delegation: downstream branch rows indent up to this depth; deeper levels clamp here. */
const CAP_DESKTOP = 3

/**
 * The first-run card's transient state. The select values live in the DOM (so a poll never rewrites
 * what the person picked or is typing); only the feedback and a signature that decides whether the
 * card can be rebuilt without stealing a half-typed orca path live here.
 */
let onboardingBusy = false
let onboardingError: string | null = null
let onboardingNotice: string | null = null
let onboardingSignature: string | null = null
/** The person's current picks, kept across every repaint so a failed save never resets them. */
let onboardingPick: { orchestrator: string; closeout: string } | null = null
let query = ''
let repoFilterValue = 'all'
let collapseOld = true
let draggingCardId: string | null = null
let dragSourceLane: LaneId | null = null
let dropLane: LaneId | null = null
/** A poll that lands mid-drag or behind a modal defers the column rebuild until it can be seen. */
let pendingColumnsRender = false
let toastTimer: ReturnType<typeof setTimeout> | null = null
let toastAction: (() => void) | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null
/** When the last snapshot push arrived, so the fallback poll only pulls when pushes have gone quiet. */
let lastPushAt = 0
/** The content key of the last rendered snapshot, so an identical push/pull never re-renders. */
let lastRenderedSignature: string | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null

/**
 * The five lane shells (created once, then patched in place) and which screen `columns` currently
 * holds. `null` means「not built yet」, `board` the keyed five-lane board, `onboarding` the first-run card.
 */
type ColumnShell = { section: HTMLElement; list: HTMLElement; count: HTMLElement }
const columnShells = new Map<LaneId, ColumnShell>()
let columnsMode: 'board' | 'onboarding' | null = null
/** Guards against repainting the filters/refresh button/modal when nothing they show changed. */
let lastRepoSignature: string | null = null
let lastSyncing: boolean | null = null
/** Cards whose jump is in flight, so a double click never fires two requests. */
const openingCards = new Set<string>()

/** Todo ids a start request is already running for, so a double click cannot create two chats. */
const startingTodoIds = new Set<string>()
/** Card ids whose「完成收尾」preflight/complete request is in flight, so a double click never re-fires. */
const movingCardIds = new Set<string>()
/** Card ids whose「一键重试关闭」request is in flight, so a double click never re-fires. */
const retryingCloseCards = new Set<string>()
/** How many「已完成」cards are currently rendered; grows by `DONE_PAGE_SIZE` on「加载更多」, kept across polls. */
let doneVisibleLimit = DONE_PAGE_SIZE
/** Downstream branches the person expanded; survives the 15s poll because it is module state. */
const expandedBranches = new Set<string>()
/**
 * The card a click just revealed, so its highlight is immediate and independent of the snapshot. A
 * snapshot that reports an active conversation takes over again (see `adoptSnapshot`).
 */
let localSelectedChatId: string | null = null

/* ---------------------------------------------------------------- v0.16.0 dual-end enhancements */

const VIEW_STATE_MAX_CHARS = 16384
type RestoredViewState = {
  query: string
  repoFilterValue: string
  collapseOld: boolean
  scrollTop: Record<string, number>
  selectedChatId: string | null
}
type ViewStateDocument = {
  getViewState?: () => unknown
  setViewState?: (state: unknown) => void
}
let restoredSelectedChatId: string | null = null
let viewStateScrollTops: Record<string, number> = {}
let lastSavedViewStateJson: string | null = null
let viewStateRestorePending = false
let viewStateRestoreBlocked = false
let viewStateUserChangedSinceRestore = false
let viewStateRestoreGeneration = 0
let viewStateDirtyDuringRestore = false
let viewStateTouched = {
  query: false,
  repoFilterValue: false,
  collapseOld: false,
  scrollTop: false,
  selectedChatId: false,
}
let doneScrollRestorePending = false
let doneScrollRestorePages = 0

function viewStateDocument(): ViewStateDocument | null {
  try {
    if (!orca.document || typeof orca.document !== 'object') return null
    return orca.document as unknown as ViewStateDocument
  } catch {
    return null
  }
}

function currentSelectedChatId(): string | null {
  return localSelectedChatId ?? restoredSelectedChatId ?? snapshot?.focus?.chatId ?? null
}

function sanitizeViewStateScroll(raw: unknown): Record<string, number> {
  const result: Record<string, number> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  const record = raw as Record<string, unknown>
  for (const lane of LANES) {
    const value = Number(record[lane])
    if (Number.isFinite(value) && value >= 0) result[lane] = Math.min(1_000_000, Math.round(value))
  }
  return result
}

function parseViewStateValue(raw: unknown): Partial<RestoredViewState> | null {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const result: Partial<RestoredViewState> = {}
  if (typeof record.query === 'string') result.query = record.query.slice(0, 2000)
  if (typeof record.repoFilterValue === 'string') result.repoFilterValue = record.repoFilterValue.slice(0, 200)
  if (typeof record.collapseOld === 'boolean') result.collapseOld = record.collapseOld
  if (record.scrollTop && typeof record.scrollTop === 'object' && !Array.isArray(record.scrollTop)) {
    result.scrollTop = sanitizeViewStateScroll(record.scrollTop)
  }
  if (typeof record.selectedChatId === 'string') {
    result.selectedChatId = record.selectedChatId.trim().slice(0, 256) || null
  } else if (record.selectedChatId === null) {
    result.selectedChatId = null
  }
  return result
}

function captureColumnScrollTops(): void {
  const bodies = columns.querySelectorAll<HTMLElement>('[data-lane-body]')
  bodies.forEach((body) => {
    const lane = body.dataset.laneBody as LaneId | undefined
    if (!lane || !LANES.includes(lane)) return
    const top = Number(body.scrollTop)
    if (Number.isFinite(top) && top >= 0) viewStateScrollTops[lane] = Math.min(1_000_000, Math.round(top))
  })
}

function applyRestoredScrollTops(): void {
  for (const lane of LANES) {
    const top = viewStateScrollTops[lane]
    if (!Number.isFinite(top)) continue
    const body = columns.querySelector<HTMLElement>(`[data-lane-body="${lane}"]`)
    if (!body) continue
    if (body.scrollTop !== top) body.scrollTop = top
    if (lane !== 'done' || top <= 0) continue
    // Multi-page restore: the saved offset may exceed the first page's rendered height. Keep loading
    // the next page until the saved offset fits (or the done list is exhausted), then reapply it.
    const maxScroll = Math.max(0, Number(body.scrollHeight) - Number(body.clientHeight))
    if (top <= maxScroll + 1) continue
    if (!snapshot || doneScrollRestorePages >= 50) continue
    const filteredDone = (snapshot.cards ?? []).filter((card) => card.lane === 'done').filter(matches)
    const page = paginateDoneCards(filteredDone, doneVisibleLimit)
    if (!page.hasMore) continue
    if (doneScrollRestorePending) continue
    doneScrollRestorePending = true
    doneScrollRestorePages += 1
    Promise.resolve().then(() => {
      doneScrollRestorePending = false
      if (columnsMode !== 'board' || draggingCardId !== null) return
      const nextFiltered = (snapshot?.cards ?? []).filter((card) => card.lane === 'done').filter(matches)
      const nextPage = paginateDoneCards(nextFiltered, doneVisibleLimit)
      if (!nextPage.hasMore) return
      doneVisibleLimit += DONE_PAGE_SIZE
      renderBoardColumns()
    })
  }
}

function applyRestoredViewState(partial: Partial<RestoredViewState> | null): boolean {
  if (!partial) return false
  let applied = false
  if (typeof partial.query === 'string' && !viewStateTouched.query) {
    query = partial.query
    searchInput.value = query
    applied = true
  }
  if (typeof partial.repoFilterValue === 'string' && !viewStateTouched.repoFilterValue) {
    repoFilterValue = partial.repoFilterValue || 'all'
    repoFilter.value = repoFilterValue
    applied = true
  }
  if (typeof partial.collapseOld === 'boolean' && !viewStateTouched.collapseOld) {
    collapseOld = partial.collapseOld
    collapseToggle.checked = collapseOld
    applied = true
  }
  if (partial.scrollTop && !viewStateTouched.scrollTop) {
    viewStateScrollTops = { ...partial.scrollTop }
    applied = true
  }
  if (
    Object.prototype.hasOwnProperty.call(partial, 'selectedChatId') &&
    !viewStateTouched.selectedChatId
  ) {
    restoredSelectedChatId = partial.selectedChatId ?? null
    applied = true
  }
  return applied
}

function finishViewStateRestore(generation: number, applied: boolean, failed: boolean): void {
  if (generation !== viewStateRestoreGeneration) return
  viewStateRestorePending = false
  if (failed) viewStateRestoreBlocked = true
  const touchedAny = Object.values(viewStateTouched).some(Boolean)
  const dirty = viewStateDirtyDuringRestore || touchedAny
  viewStateTouched = {
    query: false,
    repoFilterValue: false,
    collapseOld: false,
    scrollTop: false,
    selectedChatId: false,
  }
  viewStateDirtyDuringRestore = false
  if (applied || dirty) {
    // Repaint after an async restore so the restored controls, selected card and per-column scroll
    // land in the live DOM even though load() already rendered the default view.
    render()
  }
  if (dirty && !failed) saveViewState(true)
  else if (dirty && failed) {
    viewStateUserChangedSinceRestore = true
    saveViewState(true)
  }
}

function readViewStateOnLoad(): void {
  const generation = ++viewStateRestoreGeneration
  viewStateRestorePending = true
  let rawValue: unknown
  let isAsync = false
  try {
    const doc = viewStateDocument()
    const host = orca.document
    if (!doc || !host || typeof host !== 'object' || !('getViewState' in host)) {
      finishViewStateRestore(generation, false, true)
      return
    }
    const getter = (doc as { getViewState?: unknown }).getViewState
    if (typeof getter !== 'function') {
      finishViewStateRestore(generation, false, true)
      return
    }
    rawValue = (getter as () => unknown).call(doc)
    if (rawValue && (typeof rawValue === 'object' || typeof rawValue === 'function')) {
      const then = (rawValue as { then?: unknown }).then
      isAsync = typeof then === 'function'
    }
  } catch {
    // A broken host getter must never block the board or spam the console.
    finishViewStateRestore(generation, false, true)
    return
  }
  if (!isAsync) {
    const applied = applyRestoredViewState(parseViewStateValue(rawValue))
    finishViewStateRestore(generation, applied, false)
    return
  }
  let pending: Promise<unknown>
  try {
    pending = Promise.resolve(rawValue)
  } catch {
    finishViewStateRestore(generation, false, true)
    return
  }
  void pending.then(
    (value) => {
      if (generation !== viewStateRestoreGeneration) return
      const applied = applyRestoredViewState(parseViewStateValue(value))
      finishViewStateRestore(generation, applied, false)
    },
    () => finishViewStateRestore(generation, false, true),
  )
}

function serializeViewStatePayload(): string {
  const scrollTop: Record<string, number> = {}
  for (const lane of LANES) {
    const value = viewStateScrollTops[lane]
    if (Number.isFinite(value) && value >= 0) scrollTop[lane] = Math.min(1_000_000, Math.round(value))
  }
  const payload: RestoredViewState & { version: number } = {
    version: 1,
    query: String(query ?? '').slice(0, 2000),
    repoFilterValue: String(repoFilterValue ?? 'all').slice(0, 200),
    collapseOld: Boolean(collapseOld),
    scrollTop,
    selectedChatId: currentSelectedChatId(),
  }
  let json = JSON.stringify(payload)
  if (json.length <= VIEW_STATE_MAX_CHARS) return json
  // Priority truncation: drop scroll offsets first, then shorten text filters, then selected chat.
  const scrollKeys = Object.keys(payload.scrollTop).reverse()
  for (const key of scrollKeys) {
    delete payload.scrollTop[key]
    json = JSON.stringify(payload)
    if (json.length <= VIEW_STATE_MAX_CHARS) return json
  }
  for (const field of ['query', 'repoFilterValue'] as const) {
    let value = payload[field]
    while (json.length > VIEW_STATE_MAX_CHARS && value.length > 0) {
      const overflow = json.length - VIEW_STATE_MAX_CHARS
      value = value.slice(0, Math.max(0, value.length - Math.max(1, overflow)))
      payload[field] = value
      json = JSON.stringify(payload)
    }
    if (json.length <= VIEW_STATE_MAX_CHARS) return json
  }
  if (payload.selectedChatId !== null) {
    payload.selectedChatId = null
    json = JSON.stringify(payload)
  }
  if (json.length > VIEW_STATE_MAX_CHARS) {
    payload.query = ''
    payload.repoFilterValue = 'all'
    payload.scrollTop = {}
    json = JSON.stringify(payload)
  }
  return json
}

function saveViewState(userInitiated = false): void {
  if (userInitiated) {
    viewStateUserChangedSinceRestore = true
    if (viewStateRestorePending) {
      viewStateDirtyDuringRestore = true
      return
    }
  } else if (viewStateRestorePending) {
    return
  }
  if (viewStateRestoreBlocked && !viewStateUserChangedSinceRestore) return
  let doc: ViewStateDocument | null = null
  let setter: ((state: unknown) => unknown) | null = null
  try {
    doc = viewStateDocument()
    if (!doc || typeof doc.setViewState !== 'function') return
    setter = doc.setViewState as (state: unknown) => unknown
  } catch {
    return
  }
  let json = ''
  try {
    json = serializeViewStatePayload()
    if (json === lastSavedViewStateJson || json.length > VIEW_STATE_MAX_CHARS) return
  } catch {
    return
  }
  const previous = lastSavedViewStateJson
  try {
    const value = JSON.parse(json) as unknown
    lastSavedViewStateJson = json
    let result: unknown
    try {
      result = setter.call(doc, value)
    } catch {
      if (lastSavedViewStateJson === json) lastSavedViewStateJson = previous
      return
    }
    if (result && (typeof result === 'object' || typeof result === 'function')) {
      try {
        const then = (result as { then?: unknown }).then
        if (typeof then === 'function') {
          void Promise.resolve(result).then(
            () => undefined,
            () => {
              if (lastSavedViewStateJson === json) lastSavedViewStateJson = previous
            },
          )
        }
      } catch {
        if (lastSavedViewStateJson === json) lastSavedViewStateJson = previous
      }
    }
  } catch {
    if (lastSavedViewStateJson === json) lastSavedViewStateJson = previous
  }
}

function t4Escape(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function ensureT4Styles(): void {
  if (document.getElementById('tf-t4-style')) return
  const style = document.createElement('style')
  style.id = 'tf-t4-style'
  style.textContent = `
    .tf-deny-btn { display:inline-flex; align-items:center; min-height:28px; padding:0 9px; border:1px solid var(--tf-danger-line); border-radius:var(--tf-r-xs); background:var(--tf-surface); color:var(--tf-danger); font-size:11px; line-height:14px; font-weight:600; cursor:pointer; }
    .tf-deny-btn:hover:not(:disabled) { background:var(--tf-danger-soft); }
    .tf-deny-btn:disabled { opacity:.6; cursor:default; }
    .tf-worker-approval, .tf-worker-guidance { display:inline-block; margin-top:4px; color:var(--tf-text-secondary); font-size:11px; line-height:15px; overflow-wrap:anywhere; }
    .tf-board-note__choice { flex:1 1 240px; min-width:0; padding:4px 8px; border:1px solid var(--tf-border); border-radius:var(--tf-r-xs); background:var(--tf-surface); color:var(--tf-text-secondary); font-size:12px; line-height:16px; overflow-wrap:anywhere; }
    .tf-deny-backdrop { position:fixed; inset:0; z-index:120; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.52); }
    .tf-deny-dialog { width:min(440px,100%); max-height:90vh; overflow:auto; display:flex; flex-direction:column; gap:10px; padding:16px; border:1px solid var(--tf-border); border-radius:var(--tf-r-md); background:var(--tf-surface); color:var(--tf-text); box-shadow:0 12px 32px rgba(0,0,0,.32); }
    .tf-deny-dialog h2 { margin:0; font-size:15px; line-height:20px; }
    .tf-deny-note { margin:0; color:var(--tf-text); font-size:12px; line-height:18px; }
    .tf-deny-meta { margin:0; color:var(--tf-text-secondary); font-size:12px; line-height:16px; overflow-wrap:anywhere; }
    .tf-deny-field { display:flex; flex-direction:column; gap:5px; color:var(--tf-text); font-size:12px; line-height:16px; }
    .tf-deny-reason { min-height:84px; padding:8px 10px; border:1px solid var(--tf-border); border-radius:var(--tf-r-sm); background:var(--tf-canvas); color:var(--tf-text); font:inherit; resize:vertical; }
    .tf-deny-reason::placeholder { color:var(--tf-text-muted); }
    .tf-deny-error { margin:0; padding:7px 9px; border:1px solid var(--tf-danger-line); border-radius:var(--tf-r-sm); background:var(--tf-danger-soft); color:var(--tf-danger); font-size:12px; line-height:16px; }
    .tf-deny-actions { display:flex; justify-content:flex-end; gap:8px; }
    .tf-deny-actions button { min-height:30px; padding:0 12px; border:1px solid var(--tf-border); border-radius:var(--tf-r-sm); background:var(--tf-surface); color:var(--tf-text); font-size:12px; font-weight:600; cursor:pointer; }
    .tf-deny-actions .tf-deny-confirm { border-color:var(--tf-danger-line); background:var(--tf-danger-soft); color:var(--tf-danger); }
    .tf-deny-actions button:disabled { opacity:.6; cursor:default; }
    .tf-ny-approvals { display:flex; flex-direction:column; gap:6px; margin:8px 12px 0; padding:8px 10px; border:1px solid var(--tf-border); border-radius:var(--tf-r-sm); background:var(--tf-surface); color:var(--tf-text-secondary); font-size:12px; line-height:16px; }
    .tf-ny-approval-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0; }
    .tf-ny-approval-row span { min-width:0; overflow-wrap:anywhere; }
    .tf-ny-now { display:flex; align-items:center; gap:6px; min-height:44px; color:var(--tf-text); font-size:12px; line-height:16px; cursor:pointer; }
    .tf-ny-now input { width:16px; height:16px; margin:0; accent-color:var(--tf-accent); }
    .tf-ny-now__hint { margin-left:6px; color:var(--tf-text-secondary); font-weight:400; }
  `
  document.head.appendChild(style)
}

/* ---------------------------------------------------------------- choices conflict notice */

function resolveOrchestratorBotForChoices(
  bots: Snapshot['bots'],
  selector: string,
): Snapshot['bots'][number] | undefined {
  const needle = selector.trim()
  if (needle.length === 0) return undefined
  // Same ID-before-name precedence as graph-builder's resolveBot (exact id, then exact name,
  // then case-insensitive name); IDs never match case-insensitively.
  const lowered = needle.toLowerCase()
  return (
    bots.find((bot) => String(bot.id ?? '') === needle) ??
    bots.find((bot) => String(bot.name ?? '') === needle) ??
    bots.find((bot) => String(bot.name ?? '').toLowerCase() === lowered)
  )
}

function choicesConflictNotice(snap: Snapshot | null): string {
  if (!snap || !Array.isArray(snap.bots)) return ''
  const bots = snap.bots.filter((bot): bot is Snapshot['bots'][number] => Boolean(bot && typeof bot === 'object'))
  const orchestrator = resolveOrchestratorBotForChoices(
    bots,
    String(snap.settings?.orchestratorBot ?? ''),
  )
  const orchestratorSelf =
    Boolean(orchestrator?.choices && typeof orchestrator.choices === 'object') &&
    orchestrator?.choices?.codeWork === 'self'
  const chatQuestionBots = bots.filter(
    (bot) =>
      bot !== orchestrator &&
      bot.choices &&
      typeof bot.choices === 'object' &&
      bot.choices.questions === 'chat',
  )
  if (!orchestratorSelf && chatQuestionBots.length === 0) return ''
  const names = chatQuestionBots
    .map((bot) => String(bot.name ?? bot.id ?? '').trim())
    .filter((name) => name.length > 0)
    .slice(0, 2)
    .join('、')
  const warning =
    orchestratorSelf && chatQuestionBots.length > 0
      ? `编排 Bot 倾向于自己写代码，而下游 Bot${names ? `（${names}）` : ''}会把问题发在对话里`
      : orchestratorSelf
        ? '编排 Bot 倾向于自己写代码'
        : `下游 Bot${names ? `（${names}）` : ''}会把问题发在对话里`
  return `当前配置下${warning}，待确认内容可能不会汇总到这里的看板；可到设置里按需调整。`
}

/* ---------------------------------------------------------------- on-demand approval deny */

type DenyModalState = {
  dispatchId: string
  approvalId: string
  title: string
  reason: string
  busy: boolean
  error: string | null
  trigger: HTMLElement | null
  onDenied?: () => void
}
let denyModal: DenyModalState | null = null
const denyModalRoot = document.createElement('div')
denyModalRoot.id = 'deny-modal-root'
document.body.appendChild(denyModalRoot)
const WORKER_APPROVAL_CACHE_LIMIT = 200
const WORKER_APPROVAL_TTL_MS = 10_000
let workerApprovalRequestToken = 0
const workerApprovals = new Map<
  string,
  { approvalId: string | null; loading: boolean; at: number; state: string; token: number; error?: string }
>()
const workerApprovalInFlight = new Map<string, { token: number; state: string }>()

function trimWorkerApprovals(): void {
  if (workerApprovals.size <= WORKER_APPROVAL_CACHE_LIMIT) return
  for (const [dispatchId, entry] of [...workerApprovals]) {
    if (workerApprovals.size <= WORKER_APPROVAL_CACHE_LIMIT) break
    if (entry.loading) continue
    workerApprovals.delete(dispatchId)
  }
}

function currentWorkerState(dispatchId: string): string | null {
  for (const card of snapshot?.cards ?? []) {
    for (const participant of card.participants ?? []) {
      for (const worker of [...(participant.directActiveWorkers ?? []), ...(participant.activeWorkers ?? [])]) {
        if (stripWorkerPrefix(String(worker?.dispatchId ?? '')) !== dispatchId) continue
        return String(worker?.state ?? '').trim().toLowerCase()
      }
    }
    for (const entry of card.embeddedNodes ?? []) {
      if (entry.kind !== 'worker' || stripWorkerPrefix(String(entry.nodeId ?? '')) !== dispatchId) continue
      return String(entry.status ?? '').trim().toLowerCase()
    }
  }
  return null
}

function pruneWorkerApprovalCache(snap: Snapshot): void {
  for (const [dispatchId, entry] of [...workerApprovals]) {
    const live = currentWorkerStateForSnapshot(snap, dispatchId)
    if (live !== null && live !== entry.state) workerApprovals.delete(dispatchId)
  }
  for (const [dispatchId, entry] of [...workerApprovalInFlight]) {
    const live = currentWorkerStateForSnapshot(snap, dispatchId)
    if (live !== null && live !== entry.state) workerApprovalInFlight.delete(dispatchId)
  }
}

function currentWorkerStateForSnapshot(snap: Snapshot, dispatchId: string): string | null {
  for (const card of snap.cards ?? []) {
    for (const participant of card.participants ?? []) {
      for (const worker of [...(participant.directActiveWorkers ?? []), ...(participant.activeWorkers ?? [])]) {
        if (stripWorkerPrefix(String(worker?.dispatchId ?? '')) !== dispatchId) continue
        return String(worker?.state ?? '').trim().toLowerCase()
      }
    }
    for (const entry of card.embeddedNodes ?? []) {
      if (entry.kind !== 'worker' || stripWorkerPrefix(String(entry.nodeId ?? '')) !== dispatchId) continue
      return String(entry.status ?? '').trim().toLowerCase()
    }
  }
  return null
}

function denyModalKeyAction(key: string, busy: boolean): 'close' | 'trap' | 'block-escape' | 'consume' {
  if (key === 'Escape') return busy ? 'block-escape' : 'close'
  if (key === 'Tab') return 'trap'
  return 'consume'
}

function renderDenyModal(): void {
  if (!denyModal) {
    denyModalRoot.innerHTML = ''
    return
  }
  const modal = denyModal
  const disabled = modal.busy || modal.reason.trim().length === 0
  denyModalRoot.innerHTML = `<div class="tf-deny-backdrop" data-role="deny-backdrop">
    <div class="tf-deny-dialog" role="dialog" aria-modal="true" aria-labelledby="tf-deny-title" tabindex="-1">
      <h2 id="tf-deny-title">拒绝权限请求</h2>
      <p class="tf-deny-note">仅本次拒绝并带原因续跑，不会停止 Worker</p>
      ${modal.title ? `<p class="tf-deny-meta">Worker：${t4Escape(modal.title)}</p>` : ''}
      <label class="tf-deny-field">
        <span>拒绝原因（必填）</span>
        <textarea class="tf-deny-reason" data-role="deny-reason" rows="3" placeholder="说明为什么只拒绝本次权限请求…"${modal.busy ? ' disabled' : ''}>${t4Escape(modal.reason)}</textarea>
      </label>
      ${modal.error ? `<p class="tf-deny-error" role="alert">${t4Escape(modal.error)}</p>` : ''}
      <div class="tf-deny-actions">
        <button type="button" data-role="deny-cancel"${modal.busy ? ' disabled' : ''}>取消</button>
        <button type="button" class="tf-deny-confirm" data-role="deny-confirm"${disabled ? ' disabled' : ''}>${modal.busy ? '处理中…' : '确认拒绝'}</button>
      </div>
    </div>
  </div>`
}

function focusDenyReturnTarget(trigger: HTMLElement | null, dispatchId: string): void {
  if (trigger && trigger.isConnected !== false && typeof trigger.focus === 'function') {
    trigger.focus()
    return
  }
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return
  const escaped = dispatchId.replace(/["\\]/g, '\\$&')
  const candidates = dispatchId
    ? [
        `.tf-branch__worker[data-dispatch-id="${escaped}"]`,
        `.tf-ny-approval-row[data-dispatch-id="${escaped}"]`,
        `[data-dispatch-id="${escaped}"]`,
      ]
    : []
  for (const selector of candidates) {
    const target = document.querySelector<HTMLElement>(selector)
    if (target && typeof target.focus === 'function') {
      target.focus()
      return
    }
  }
  const fallback = document.querySelector<HTMLElement>('#needs-you-drawer-root') ?? document.querySelector<HTMLElement>('#board')
  if (fallback) {
    if (typeof fallback.setAttribute === 'function' && (!fallback.getAttribute || !fallback.getAttribute('tabindex'))) {
      fallback.setAttribute('tabindex', '-1')
    }
    if (typeof fallback.focus === 'function') fallback.focus()
  }
}

function closeDenyModal(restoreFocus = true): void {
  const modal = denyModal
  denyModal = null
  renderDenyModal()
  if (restoreFocus && modal) focusDenyReturnTarget(modal.trigger, modal.dispatchId)
}

function openDenyModal(input: {
  dispatchId: string
  approvalId: string
  title?: string
  onDenied?: () => void
  trigger?: HTMLElement | null
}): void {
  if (!input.dispatchId || !input.approvalId) return
  const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
  denyModal = {
    dispatchId: input.dispatchId,
    approvalId: input.approvalId,
    title: input.title ?? '',
    reason: '',
    busy: false,
    error: null,
    trigger: input.trigger ?? active ?? null,
    ...(input.onDenied ? { onDenied: input.onDenied } : {}),
  }
  renderDenyModal()
  const inputEl = denyModalRoot.querySelector<HTMLTextAreaElement>('[data-role="deny-reason"]')
  if (inputEl && typeof inputEl.focus === 'function') inputEl.focus()
}

async function submitDenyModal(): Promise<void> {
  const modal = denyModal
  if (!modal || modal.busy) return
  const reason = modal.reason.trim()
  if (reason.length === 0) {
    modal.error = '请填写拒绝原因'
    renderDenyModal()
    return
  }
  modal.busy = true
  modal.error = null
  renderDenyModal()
  try {
    const answer = (await orca.plugin.request('taskflow.denyWorkerApproval', {
      dispatchId: modal.dispatchId,
      approvalId: modal.approvalId,
      reason,
    })) as { ok?: boolean; message?: string; error?: string } | null
    if (denyModal !== modal) return
    if (!answer || answer.ok !== true) {
      modal.busy = false
      modal.error = answer?.message || answer?.error || '拒绝权限请求失败，请稍后重试'
      renderDenyModal()
      return
    }
    workerApprovals.delete(modal.dispatchId)
    workerApprovalInFlight.delete(modal.dispatchId)
    try {
      modal.onDenied?.()
    } catch {
      // A stale drawer callback must never turn a successful deny into an error.
    }
    closeDenyModal(true)
    showToast(answer.message || '已拒绝本次权限请求并带原因续跑，Worker 未停止')
    void load(true)
  } catch (failure) {
    if (denyModal !== modal) return
    modal.busy = false
    modal.error = `拒绝权限请求失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderDenyModal()
  }
}

denyModalRoot.addEventListener('input', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.dataset.role !== 'deny-reason' || !denyModal) return
  denyModal.reason = (target as HTMLTextAreaElement).value
  denyModal.error = null
  const confirm = denyModalRoot.querySelector<HTMLButtonElement>('[data-role="deny-confirm"]')
  if (confirm) confirm.disabled = denyModal.busy || denyModal.reason.trim().length === 0
})

denyModalRoot.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  const role = target?.dataset.role
  if (role === 'deny-backdrop') {
    if (denyModal && !denyModal.busy) closeDenyModal()
    return
  }
  if (role === 'deny-cancel') {
    if (denyModal && !denyModal.busy) closeDenyModal()
    return
  }
  if (role === 'deny-confirm') {
    void submitDenyModal()
  }
})

function workerApprovalCacheEntry(worker: BranchWorkerRow) {
  const inFlight = workerApprovalInFlight.get(worker.dispatchId)
  if (inFlight) {
    if (inFlight.state !== worker.state) {
      workerApprovalInFlight.delete(worker.dispatchId)
      return null
    }
    return {
      approvalId: null,
      loading: true,
      at: Date.now(),
      state: inFlight.state,
      token: inFlight.token,
    }
  }
  const existing = workerApprovals.get(worker.dispatchId)
  if (!existing) return null
  if (existing.state !== worker.state) {
    workerApprovals.delete(worker.dispatchId)
    return null
  }
  if (!existing.loading && Date.now() - existing.at >= WORKER_APPROVAL_TTL_MS) {
    workerApprovals.delete(worker.dispatchId)
    return null
  }
  return existing
}

function requestWorkerApprovals(card: BoardCard, participant: CardParticipant): void {
  for (const worker of branchWorkerRows(card, participant)) {
    const existing = workerApprovals.get(worker.dispatchId)
    if (existing && existing.state !== worker.state) workerApprovals.delete(worker.dispatchId)
    if (worker.state !== 'waiting' && worker.state !== 'blocked') continue
    const inFlight = workerApprovalInFlight.get(worker.dispatchId)
    if (inFlight) {
      if (inFlight.state === worker.state) continue
      workerApprovalInFlight.delete(worker.dispatchId)
    }
    if (workerApprovalCacheEntry(worker)) continue
    const token = ++workerApprovalRequestToken
    workerApprovalInFlight.set(worker.dispatchId, { token, state: worker.state })
    const apply = (entry: { approvalId: string | null; error?: string }): void => {
      const current = workerApprovalInFlight.get(worker.dispatchId)
      if (!current || current.token !== token) return
      workerApprovalInFlight.delete(worker.dispatchId)
      const liveState = currentWorkerState(worker.dispatchId)
      if (liveState !== null && liveState !== current.state) return
      workerApprovals.delete(worker.dispatchId)
      workerApprovals.set(worker.dispatchId, {
        ...entry,
        loading: false,
        at: Date.now(),
        state: current.state,
        token,
      })
      trimWorkerApprovals()
    }
    void orca.plugin
      .request('taskflow.getWorkerApproval', { dispatchId: worker.dispatchId })
      .then((answer) => {
        const approvalId =
          answer && answer.ok && typeof answer.approvalId === 'string' ? answer.approvalId.trim() : ''
        apply({
          approvalId: approvalId || null,
          ...(answer && answer.ok === false ? { error: answer.message || answer.error || '读取失败' } : {}),
        })
      })
      .catch(() => {
        apply({ approvalId: null, error: '读取失败' })
      })
      .finally(() => {
        if (columnsMode === 'board') renderBoardColumns()
      })
  }
}

type TodoModalState = {
  mode: 'create' | 'edit'
  id?: string
  title: string
  description: string
  /** Optional first-round bot name; empty means「由编排 Bot 自动判断」. */
  targetBot: string
  /** Optional bound project; null means「不绑定项目」. */
  project: TodoProjectBinding | null
  /** The binding the todo had when the modal opened, kept so switching away and back never clears it. */
  initialProject: TodoProjectBinding | null
  /** The project options rendered into the picker when the modal opened (polls cannot shift them). */
  projectOptions: ProjectOption[]
}
let todoModal: TodoModalState | null = null
/** Whether the todo modal's DOM is currently built, so a poll never rewrites it and steals input. */
let todoModalRendered = false
let todoBusy = false
let todoError: string | null = null
let todoLastFocus: HTMLElement | null = null

/** A drawer opening/closing updates the board lock and releases any deferred column repaint. */
function handleOverlayLockChange(): void {
  refreshBoardLock()
  flushDeferredColumns()
}

const drawer = mountSettingsDrawer(drawerRoot, {
  snapshot: () => snapshot,
  onLockChange: handleOverlayLockChange,
  onSaved: () => {
    showToast('配置已保存', 1500)
    void load(true)
  },
  onScanned: (watchdog) => {
    if (snapshot) snapshot = { ...snapshot, watchdog }
    renderWatchdogPill()
  },
})

const watchdogDrawer = mountWatchdogDrawer(watchdogRoot, {
  snapshot: () => snapshot,
  onLockChange: handleOverlayLockChange,
  onWatchdog: (watchdog) => {
    if (snapshot) snapshot = { ...snapshot, watchdog }
    renderWatchdogPill()
  },
  onJump: ({ chatId, botId }) => {
    if (!chatId) return
    const targetBotId = botId ?? botIdForChat(chatId)
    // A jump can fail when the chat is gone or its Bot was deleted: await the answer and surface the
    // backend's already-Chinese failure message, staying silent on success (the chat simply opens).
    void (async () => {
      try {
        const answer = await orca.plugin.request('taskflow.openNode', {
          chatId,
          ...(targetBotId ? { botId: targetBotId } : {}),
        })
        if (!answer.ok) showToast(answer.message || '打开会话失败，请刷新后重试')
      } catch {
        showToast('打开会话失败：会话可能已不存在或所属 Bot 已删除，请稍后重试')
      }
    })()
  },
  onToast: (message, action, ms) => {
    if (action) showActionToast(message, action.label, action.onClick, ms ?? 5000)
    else showToast(message, ms ?? 3000)
  },
})

// The「待你确认」card opens this wide (600px) review drawer instead of jumping away, so the person can
// read the full pre-decision explanation and submit the decision without leaving the board.
const needsYouDrawer = mountNeedsYouDrawer(needsYouRoot, {
  botIdForChat,
  snapshot: () => snapshot,
  onDenyApproval: (input) => openDenyModal(input),
  onJump: (chatId, botId) => {
    void openChat(chatId, botId ?? null)
  },
  onLockChange: handleOverlayLockChange,
  onToast: (message) => showToast(message),
  onSubmitted: () => void load(true),
  onFinishCard: (cardId) => moveToDone(cardId, { suppressBlockedToast: true }),
  onSentFollowUp: () => {
    void load(true)
  },
  onClosed: (chatId) => {
    // Re-find the card after any deferred repaint: the node that opened the drawer may be replaced.
    const card = [...columns.querySelectorAll<HTMLElement>('.tf-card')].find(
      (element) => element.dataset.chatId === chatId || element.dataset.cardId === chatId,
    )
    if (card) {
      card.focus()
      return true
    }
    // The card may be gone after a repaint; keep focus in the top bar instead of leaving it on body.
    orchestratorPill.focus()
    return true
  },
})

/** The「巡检 N」pill is absent until the scan actually finds something. */
function renderWatchdogPill(): void {
  // Strong findings are strictly `critical + warning`: low-noise hints never turn the pill red/yellow.
  // `watchdogPillModel` keeps counts strictly on `snapshot.watchdog`.
  const model = watchdogPillModel(snapshot)
  const strongTotal = model.strongTotal
  const critical = model.critical
  const infoCount = model.infoCount
  if (!model.visible) {
    watchdogPill.classList.add('tf-hidden')
    watchdogPill.innerHTML = ''
    watchdogPill.removeAttribute('title')
    // A hidden pill must not keep the last scan's description for assistive tech.
    watchdogPill.removeAttribute('aria-label')
    return
  }
  if (strongTotal > 0) {
    watchdogPill.className = `tf-watchdog-pill ${critical > 0 ? 'tf-watchdog-pill--danger' : 'tf-watchdog-pill--warning'}`
    watchdogPill.innerHTML = `<span class="tf-watchdog-pill__dot" aria-hidden="true"></span><span>巡检 ${strongTotal}</span>`
    const title = `健康巡检：${critical} 项红线 · ${strongTotal - critical} 项待处置${
      infoCount > 0 ? ` · ${infoCount} 条低噪提示` : ''
    }（点击查看）`
    watchdogPill.title = title
    watchdogPill.setAttribute('aria-label', title)
    return
  }
  if (infoCount > 0) {
    // Only low-noise hints left: a neutral pill with no red/yellow dot keeps the top bar quiet.
    watchdogPill.className = 'tf-watchdog-pill tf-watchdog-pill--info'
    watchdogPill.innerHTML = `<span>巡检 · ${infoCount} 条提示</span>`
    const title = `健康巡检：${infoCount} 条低噪提示（点击查看）`
    watchdogPill.title = title
    watchdogPill.setAttribute('aria-label', title)
    return
  }
}

/* ------------------------------------------------------------------ derived data */

function matches(card: BoardCard): boolean {
  if (repoFilterValue !== 'all' && !card.projects.includes(repoFilterValue)) return false
  const needle = query.trim().toLowerCase()
  if (needle.length > 0) {
    const haystack = [
      card.title,
      card.subStatus,
      card.todo?.description ?? '',
      ...card.projects,
      ...card.branches,
      ...card.embeddedNodes.flatMap((node) => [node.title, node.botName, node.agent ?? '']),
    ]
      .join(' ')
      .toLowerCase()
    if (!haystack.includes(needle)) return false
  }
  if (collapseOld && (card.archived || card.cleanupState === 'reclaimed')) {
    const hours = snapshot?.settings.autoCollapseArchivedHours ?? 24
    if (Date.now() - card.updatedAt > hours * 3_600_000) return false
  }
  return true
}

function anyFilterActive(): boolean {
  return query.trim().length > 0 || repoFilterValue !== 'all'
}

/** The orchestrator card's own status, derived from its lane and cleanup progress. */
function orchStatus(card: BoardCard): FlowCardStatus {
  // An archived card is done, never a red failed/blocked card.
  if (card.archived) return 'done'
  switch (card.lane) {
    case 'in_progress':
      return 'working'
    case 'blocked':
      return 'blocked'
    case 'needs_confirm':
      return 'needs_you'
    case 'done':
      if (card.cleanupState === 'closing_out' || card.cleanupState === 'cleaning') return 'working'
      if (card.cleanupState === 'blocked') return 'failed'
      return 'done'
    default:
      return 'idle'
  }
}

function statusBadge(status: FlowCardStatus, label?: string): string {
  const meta = flowStatusMeta(status)
  return `<span class="tf-flow-status tf-flow-status--${meta.tone}"><span class="tf-flow-status__dot${meta.breathe ? ' tf-breathe' : ''}"></span>${escapeHtml(label ?? meta.label)}</span>`
}

/* ------------------------------------------------------------------ card rendering */

function cleanupStrip(card: BoardCard): string {
  const retryBusy = retryingCloseCards.has(card.cardId)
  switch (card.cleanupState) {
    case 'closing_out':
      return `<div class="tf-card__cleanup tf-card__cleanup--running"><span class="tf-card__cleanup-text"><span class="tf-dot tf-dot--accent tf-pulse"></span> 正在清理文件与分支…</span></div>`
    case 'cleaning': {
      // P2-1: x/y from the accurate CleanupProgress.total/closed (items are capped at 20 and would
      // distort the denominator); fall back to the per-item count only when those fields are missing.
      const progress = card.cleanupProgress
      const items = Array.isArray(progress?.items) ? progress.items : []
      const total = typeof progress?.total === 'number' ? progress.total : items.length
      const closed =
        typeof progress?.closed === 'number'
          ? progress.closed
          : items.filter((item) => item?.state === 'closed').length
      const text = total > 0 ? `正在关闭对话（已关 ${closed}/${total}）…` : '正在关闭对话…'
      return `<div class="tf-card__cleanup tf-card__cleanup--running" data-cleanup-kind="progress"><span class="tf-card__cleanup-text"><span class="tf-dot tf-dot--accent tf-pulse"></span> ${escapeHtml(text)}</span></div>`
    }
    case 'reclaimed':
      return `<div class="tf-card__cleanup tf-card__cleanup--done"><span class="tf-card__cleanup-text"><span class="tf-success">${icon('check-circle', 13)}</span> 已收尾</span></div>`
    case 'blocked': {
      // Legacy snapshots may still carry a raw cleanupMessage (paths / raw English errors / chatId):
      // always pass it through the sanitizer and fall back to generic Chinese「清理异常」.
      const safeReason = safeCleanupMessage(card.cleanupMessage)
      const reason = safeReason === CLEANUP_GENERIC_ERROR ? CLEANUP_GENERIC_ERROR : `清理异常：${safeReason}`
      const retryButton = `<button class="tf-card__cleanup-link" type="button" data-action="retry-close" data-card-id="${escapeHtml(card.cardId)}"${retryBusy ? ' disabled' : ''} title="重试收尾">${retryBusy ? '重试中…' : '重试'}</button>`
      return `<div class="tf-card__cleanup tf-card__cleanup--error" data-cleanup-kind="blocked">
        <span class="tf-card__cleanup-text" title="${escapeHtml(reason)}">${escapeHtml(reason)}</span>
        <span class="tf-card__cleanup-actions">${retryButton}</span>
      </div>`
    }
    default:
      return ''
  }
}

function todoCardHtml(card: BoardCard): string {
  const todo = card.todo
  if (!todo) return ''
  const starting = todo.starting === true || startingTodoIds.has(todo.id)
  const boundProject = todo.project
  const projectName = boundProject?.name || card.projects[0] || ''
  const projectTitle = boundProject
    ? `${boundProject.name}${boundProject.path ? ` · ${boundProject.path}` : ''}`
    : projectName
  const projectBadge = projectName
    ? `<div class="tf-todo-card__project"><span class="tf-orch-project tf-mono-sm tf-truncate" title="${escapeHtml(projectTitle)}">${escapeHtml(projectName)}</span></div>`
    : ''
  const description = todo.description
    ? `<div class="tf-todo-card__desc" title="${escapeHtml(todo.description)}">${escapeHtml(todo.description)}</div>`
    : ''
  return `<article class="tf-card tf-todo-card${draggingCardId === card.cardId ? ' is-dragging' : ''}"
      data-card-id="${escapeHtml(card.cardId)}"
      data-lane="unassigned"
      draggable="true"
      tabindex="0"
      role="button"
      aria-label="${escapeHtml(todo.title)}"
      aria-grabbed="${draggingCardId === card.cardId ? 'true' : 'false'}">
    <div class="tf-todo-card__head">
      <h3 class="tf-todo-card__title tf-title-sm" title="${escapeHtml(todo.title)}">${escapeHtml(todo.title)}</h3>
      <div class="tf-todo-card__actions">
        <button class="tf-icon-btn" type="button" data-action="edit-todo" data-todo-id="${escapeHtml(todo.id)}" title="编辑" aria-label="编辑待办">${icon('edit', 14)}</button>
        <button class="tf-icon-btn" type="button" data-action="delete-todo" data-todo-id="${escapeHtml(todo.id)}" title="删除" aria-label="删除待办">${icon('trash', 14)}</button>
      </div>
    </div>
    ${projectBadge}
    ${description}
    <div class="tf-todo-card__foot">
      <span class="tf-todo-card__time" title="${escapeHtml(todoClock(todo.createdAt, Date.now()))}">${escapeHtml(todoClock(todo.createdAt, Date.now()))}</span>
      <button class="tf-todo-card__start" type="button" data-action="start-todo" data-card-id="${escapeHtml(card.cardId)}"${starting ? ' disabled' : ''}>${starting ? '启动中…' : '开始'}</button>
    </div>
  </article>`
}

function participantNode(card: BoardCard, chatId: string): FlowCardNode | undefined {
  return card.embeddedNodes.find((node) => node.focusTarget.chatId === chatId)
}

/** `运行 14m` / `已等你 2h` / `阻塞 28m`: one phase clock, tinted by lane. */
function phaseClock(card: BoardCard): { text: string; tone: string } {
  const since = card.waitingSince || card.updatedAt || 0
  // A missing/zero stamp must never render as a 57-year runtime.
  if (!Number.isFinite(since) || since <= 0) return { text: '—', tone: 'idle' }
  const elapsed = formatDuration(Math.max(0, Date.now() - since))
  switch (card.lane) {
    case 'blocked':
      return { text: `阻塞 ${elapsed}`, tone: 'danger' }
    case 'needs_confirm':
      return { text: `已等你 ${elapsed}`, tone: 'confirm' }
    case 'in_progress':
      return { text: `运行 ${elapsed}`, tone: 'working' }
    case 'done':
      return { text: '已完成', tone: 'idle' }
    default:
      return { text: '待开始', tone: 'idle' }
  }
}

/** The 1:N participant face group: three faces stay flat, the rest collapse into a「+N」chip, so a
 * five-or-more-bot card can never push its secondary row past the card's right edge. */
function participantAvatars(card: BoardCard): string {
  // Only unresolved active branches get a face. Delivered branches are gone entirely (no grey
  // avatars, no「已交付」fold); a fully delivered card therefore shows a clean main card only.
  const participants = activeParticipants(card.participants)
  if (participants.length === 0) return ''
  const { shown, hidden } = participantFaceSplit(participants)
  const faces = shown
    .map(
      (participant) =>
        `<span class="tf-participant-avatar" title="${escapeHtml(participant.botName)}">${avatarHtml(participant.avatar, 'sm')}</span>`,
    )
    .join('')
  // The chip names every active participant, so nothing is lost when four or more faces fold away.
  const names = participants.map((participant) => participant.botName).join('、')
  const overflow =
    hidden.length > 0
      ? `<span class="tf-orch-avatars__more" title="${escapeHtml(`${participants.length} 个下游 Bot：${names}`)}">+${hidden.length}</span>`
      : ''
  return `<span class="tf-orch-avatars" aria-label="下游 Bot（共 ${participants.length} 个）">${faces}${overflow}</span>`
}

/** One worker row on a branch: its state dot, task title, elapsed time, owner tag and「直达 ↗」. */
type BranchWorkerRow = {
  dispatchId: string
  focusNodeId: string
  title: string
  state: 'working' | 'waiting' | 'blocked'
  elapsedMs: number
  ownerBotName?: string
  focusTarget: {
    kind: 'worker' | 'chat'
    chatId?: string
    terminalId?: string
    botId?: string
    botName?: string
    workspaceId?: string
  }
}

/**
 * The active workers directly under one branch. Prefers the strict-direct `directActiveWorkers[]` the
 * backend ships (never another downstream Bot's workers); older snapshots that only carry
 * `embeddedNodes` fall back to those direct worker nodes, so a stale payload still lists something clickable.
 */
function stripWorkerPrefix(nodeId: string): string {
  return nodeId.trim().replace(/^worker:/, '')
}

function branchWorkerRows(card: BoardCard, participant: CardParticipant): BranchWorkerRow[] {
  const rows: BranchWorkerRow[] = []
  const indexById = new Map<string, number>()
  const add = (row: BranchWorkerRow): void => {
    const dispatchId = stripWorkerPrefix(row.dispatchId)
    if (!dispatchId) return
    const existingIndex = indexById.get(dispatchId)
    if (existingIndex === undefined) {
      indexById.set(dispatchId, rows.length)
      rows.push({ ...row, dispatchId, focusNodeId: row.focusNodeId || `worker:${dispatchId}` })
      return
    }
    const existing = rows[existingIndex]
    if (
      existing &&
      row.state !== 'working' &&
      (existing.state === 'working' || (row.state === 'blocked' && existing.state !== 'blocked'))
    ) {
      rows[existingIndex] = {
        ...existing,
        state: row.state,
        focusNodeId: existing.focusNodeId || row.focusNodeId,
        focusTarget: existing.focusTarget || row.focusTarget,
      }
    }
  }
  const direct = Array.isArray(participant.directActiveWorkers)
    ? dedupeActiveWorkers(participant.directActiveWorkers)
    : []
  for (const worker of direct) {
    const rawState = String(worker.state ?? '').trim().toLowerCase()
    const state = rawState === 'blocked' ? 'blocked' : rawState === 'waiting' ? 'waiting' : 'working'
    add({
      dispatchId: worker.dispatchId,
      focusNodeId: `worker:${stripWorkerPrefix(worker.dispatchId)}`,
      title: worker.title,
      state,
      elapsedMs: worker.elapsedMs,
      ownerBotName: worker.ownerBotName,
      focusTarget: worker.focusTarget,
    })
  }
  for (const entry of card.embeddedNodes) {
    if (
      entry.kind !== 'worker' ||
      entry.parentNodeId !== `session:${participant.chatId}` ||
      (entry.status !== 'working' && entry.status !== 'waiting' && entry.status !== 'blocked')
    ) {
      continue
    }
    add({
      dispatchId: stripWorkerPrefix(entry.nodeId),
      focusNodeId: entry.nodeId,
      title: entry.title,
      state: entry.status === 'blocked' ? 'blocked' : entry.status === 'waiting' ? 'waiting' : 'working',
      elapsedMs: entry.startedAt && entry.startedAt > 0 ? Date.now() - entry.startedAt : 0,
      focusTarget: {
        kind: entry.focusTarget.kind === 'chat' ? 'chat' : 'worker',
        chatId: entry.focusTarget.chatId,
        terminalId: entry.focusTarget.terminalId,
        botId: entry.focusTarget.botId,
        botName: entry.focusTarget.botName,
        workspaceId: entry.focusTarget.workspaceId,
      },
    })
  }
  return rows
}

function workerRowHtml(worker: BranchWorkerRow, participantBotName: string): string {
  const dotTone = worker.state === 'blocked' ? 'tf-dot--danger' : 'tf-dot--working'
  const breathe = worker.state === 'working' ? ' tf-pulse' : ''
  const owner =
    worker.ownerBotName && worker.ownerBotName !== participantBotName
      ? `<span class="tf-branch__worker-owner" title="由 ${escapeHtml(worker.ownerBotName)} 派发">${escapeHtml(worker.ownerBotName)}</span>`
      : ''
  return `<div class="tf-branch__worker" data-dispatch-id="${escapeHtml(worker.dispatchId)}" tabindex="-1">
    <span class="tf-branch__worker-dot ${dotTone}${breathe}" aria-hidden="true"></span>
    <span class="tf-branch__worker-title tf-truncate" title="${escapeHtml(worker.title)}">${escapeHtml(worker.title)}</span>
    <span class="tf-branch__worker-time">${escapeHtml(formatDuration(worker.elapsedMs))}</span>
    ${owner}
    <button class="tf-branch__worker-jump" type="button" data-action="open-worker" data-focus-kind="${escapeHtml(worker.focusTarget.kind ?? 'worker')}" data-chat-id="${escapeHtml(worker.focusTarget.chatId ?? '')}" data-bot-id="${escapeHtml(worker.focusTarget.botId ?? '')}" data-bot-name="${escapeHtml(worker.focusTarget.botName ?? '')}" data-workspace-id="${escapeHtml(worker.focusTarget.workspaceId ?? '')}" data-terminal-id="${escapeHtml(worker.focusTarget.terminalId ?? '')}" data-node-id="${escapeHtml(worker.focusNodeId)}" data-dispatch-id="${escapeHtml(worker.dispatchId)}">直达 ↗</button>
    ${workerApprovalActionHtml(worker)}
  </div>`
}

function workerApprovalActionHtml(worker: BranchWorkerRow): string {
  const stuck = worker.state === 'waiting' || worker.state === 'blocked'
  if (!stuck) return ''
  const cached = workerApprovalCacheEntry(worker)
  if (cached?.loading) {
    return `<span class="tf-worker-approval">正在检查权限请求…</span>`
  }
  if (cached?.approvalId) {
    return `<button class="tf-deny-btn" type="button" data-action="deny-approval" data-dispatch-id="${escapeHtml(worker.dispatchId)}" data-approval-id="${escapeHtml(cached.approvalId)}" data-worker-title="${escapeHtml(worker.title ?? '')}">拒绝并说明原因</button>`
  }
  return `<span class="tf-worker-guidance">前往 Orca 窗口处理</span>`
}

/** The expanded detail of one active branch: full activity, worktree, deduped workers and「查看现场」. */
function branchDetailHtml(card: BoardCard, participant: CardParticipant): string {
  if (!expandedBranches.has(participant.chatId)) return ''
  // Rendering is display-only: approval fetches happen when a row is expanded or a new snapshot arrives.
  const node = participantNode(card, participant.chatId)
  const project = node ? [node.projectName, node.branch].filter((part): part is string => Boolean(part)).join(' · ') : ''
  const workers = branchWorkerRows(card, participant)
    .map((worker) => workerRowHtml(worker, participant.botName))
    .join('')
  return `<div class="tf-branch__detail">
    <p class="tf-branch__detail-text">${escapeHtml(participant.activityText)}</p>
    ${project ? `<div class="tf-branch__detail-meta tf-mono-sm" title="${escapeHtml(project)}">${escapeHtml(project)}</div>` : ''}
    ${workers}
    <button class="tf-branch__open" type="button" data-action="focus-chat" data-chat-id="${escapeHtml(participant.chatId)}" data-bot-id="${escapeHtml(participant.botId ?? '')}">${icon('arrow-right', 13)}查看现场</button>
  </div>`
}

/** One compact active downstream branch row; clicking it expands the detail inline. */
function branchRowHtml(card: BoardCard, participant: CardParticipant): string {
  const expanded = expandedBranches.has(participant.chatId)
  // Multilevel delegation: old snapshots omit `depth`, so a missing value renders as the first level;
  // anything past CAP_DESKTOP collapses onto the deepest defined indent instead of drifting further.
  const depth = Math.min(participant.depth ?? 1, CAP_DESKTOP)
  const depthClass = depth > 1 ? ` tf-branch--d${depth}` : ''
  const meta = flowStatusMeta(participant.status)
  const workerCount = branchWorkerRows(card, participant).length
  const workers =
    workerCount > 0
      ? `<span class="tf-branch__workers" title="${workerCount} 个活跃 Worker">${workerCount} 个 Worker</span>`
      : ''
  // The main card already says「待你确认」in its own badge and lane, so a downstream branch that
  // came back for a sign-off only keeps a compact dot; only live work and real faults keep a label.
  const status =
    participant.status === 'needs_you'
      ? `<span class="tf-branch__signal tf-branch__signal--confirm" title="已回传，等你拍板" aria-label="已回传，等你拍板"></span>`
      : `<span class="tf-flow-status tf-flow-status--${meta.tone}"><span class="tf-flow-status__dot${meta.breathe ? ' tf-breathe' : ''}"></span>${escapeHtml(meta.label)}</span>`
  return `<div class="tf-branch${depthClass}${participant.isActiveFocus ? ' is-focus' : ''}" data-depth="${depth}" data-chat-id="${escapeHtml(participant.chatId)}">
    <button class="tf-branch__row" type="button" data-action="toggle-branch" data-chat-id="${escapeHtml(participant.chatId)}" aria-expanded="${expanded ? 'true' : 'false'}">
      ${avatarHtml(participant.avatar, 'sm')}
      <span class="tf-branch__text">
        <span class="tf-branch__top">
          <span class="tf-branch__name tf-truncate" title="${escapeHtml(participant.botName)}">${escapeHtml(participant.botName)}</span>
          ${status}
        </span>
        <span class="tf-branch__activity tf-truncate" title="${escapeHtml(participant.activityText)}">${escapeHtml(participant.activityText)}</span>
      </span>
      ${workers}
      <span class="tf-branch__caret">${icon(expanded ? 'chevron-down' : 'chevron-right', 14)}</span>
    </button>
    ${branchDetailHtml(card, participant)}
  </div>`
}

function orchidCardHtml(card: BoardCard): string {
  const selected = (localSelectedChatId ?? restoredSelectedChatId ?? snapshot?.focus.chatId) === card.orchestratorChatId
  const clock = phaseClock(card)
  const moving = finishButtonState(movingCardIds, card.cardId)
  const project = card.projects[0]
  const projectTitle = [card.projects.join(' · '), card.branches.join(' · ')]
    .filter((part) => part.length > 0)
    .join(' ｜ ')
  const projectBadge = project
    ? `<span class="tf-orch-project tf-mono-sm tf-truncate" title="${escapeHtml(projectTitle || project)}">${escapeHtml(project)}</span>`
    : ''
  const activity = card.activityText || card.confirmSummary || card.subStatus
  const activityTone =
    card.lane === 'blocked'
      ? 'danger'
      : card.lane === 'needs_confirm'
        ? 'confirm'
        : card.lane === 'in_progress'
          ? 'working'
          : 'idle'
  const branches = activeParticipants(card.participants)
    .map((participant) => branchRowHtml(card, participant))
    .join('')
  const cleanup = showsCleanupStrip(card.lane, card.cleanupState) ? cleanupStrip(card) : ''
  // A main card in「待你确认」says so itself, and only its still-open downstream branches keep a
  // compact「已回传」dot. A card in the finish-line transition says「收尾中」instead of「推进中」.
  const cleaning = card.cleanupState === 'closing_out' || card.cleanupState === 'cleaning'
  const badgeLabel = cleaning ? '收尾中' : card.lane === 'needs_confirm' ? '待你确认' : undefined
  // Ruling 3A: every card that is neither「待办」nor「已完成」offers a light「✓ 完成收尾」in its corner.
  // While its preflight/complete is in flight it shows a spinner and is disabled, so a double click
  // can never fire twice.
  const finish =
    card.lane !== 'done' && card.lane !== 'unassigned'
      ? `<div class="tf-orch-card__foot"><button class="tf-orch-card__finish${moving.busy ? ' is-busy' : ''}" type="button" data-action="finish-card" data-card-id="${escapeHtml(card.cardId)}" title="完成并自动收尾（安全红线不通过时会提示原因）"${moving.busy ? ' disabled' : ''}>${moving.busy ? `<span class="tf-spin">${icon('refresh', 13)}</span>` : icon('check', 13)}${escapeHtml(moving.label)}</button></div>`
      : ''
  return `<article class="tf-card tf-orch-card${selected ? ' is-selected' : ''}${moving.busy ? ' is-busy' : ''}${draggingCardId === card.cardId ? ' is-dragging' : ''}"
      data-card-id="${escapeHtml(card.cardId)}"
      data-lane="${card.lane}"
      data-chat-id="${escapeHtml(card.orchestratorChatId)}"
      draggable="true"
      tabindex="0"
      role="button"
      aria-label="${escapeHtml(`${card.title}，${card.subStatus}`)}"
      aria-grabbed="${draggingCardId === card.cardId ? 'true' : 'false'}"${openingCards.has(card.cardId) ? ' aria-busy="true"' : ''}>
    <div class="tf-orch-card__head">
      <div class="tf-orch-card__ident">
        <div class="tf-orch-card__title-row">
          <h3 class="tf-title-sm tf-orch-card__title" title="${escapeHtml(card.title)}">${escapeHtml(card.title)}</h3>
          ${statusBadge(orchStatus(card), badgeLabel)}
        </div>
        <div class="tf-orch-card__sub">
          ${projectBadge}
          <span class="tf-orch-clock tf-orch-clock--${clock.tone}">${escapeHtml(clock.text)}</span>
          ${participantAvatars(card)}
        </div>
      </div>
    </div>
    <div class="tf-orch-activity tf-orch-activity--${activityTone}" title="${escapeHtml(activity)}">${escapeHtml(activity)}</div>
    ${branches ? `<div class="tf-branches">${branches}</div>` : ''}
    ${cleanup}
    ${finish}
  </article>`
}

/* ------------------------------------------------------------------ columns */

function dropzoneHtml(lane: LaneId): string {
  const restoring = dragSourceLane === 'done' && lane !== 'done'
  const creating = dragSourceLane === 'unassigned' && lane === 'in_progress'
  const label = creating
    ? '释放以创建编排会话并开始'
    : restoring
      ? `释放以恢复为${LANE_TITLES[lane]}`
      : `释放以移入${LANE_TITLES[lane]}`
  return `<div class="tf-dropzone" data-dropzone="${lane}">${icon('move-in', 16)}<span>${escapeHtml(label)}</span></div>`
}

function columnIndicator(lane: LaneId): string {
  switch (lane) {
    case 'in_progress':
      return `<span class="tf-dot tf-dot--8 tf-dot--working tf-pulse"></span>`
    case 'blocked':
      return `<span class="tf-dot tf-dot--8 tf-dot--danger"></span>`
    case 'needs_confirm':
      return `<span class="tf-dot tf-dot--8 tf-dot--confirm"></span>`
    case 'done':
      return `<span class="tf-column__check">${icon('check-circle', 16)}</span>`
    default:
      return ''
  }
}

function unassignedColumn(visible: BoardCard[]): string {
  const cards = visible.map(todoCardHtml).join('')
  const empty =
    visible.length === 0
      ? `<div class="tf-column__empty tf-column__empty--dashed"><span>暂无待办，点击上方按钮创建</span></div>`
      : ''
  return `<section class="tf-column tf-column--unassigned" data-lane="unassigned">
    <div class="tf-column__head">
      <div class="tf-column__title">
        <span class="tf-dot tf-dot--8 tf-dot--idle"></span>
        <h2 class="tf-title-md tf-column__name">${escapeHtml(LANE_TITLES.unassigned)}</h2>
        <span class="tf-column__count">${visible.length}</span>
      </div>
      <span class="tf-column__sub">本地 Todo</span>
    </div>
    <div class="tf-column__body tf-scroll" data-lane-body="unassigned">
      <button class="tf-create-todo" type="button" data-action="create-todo">${icon('plus', 16)}<span>创建待办</span></button>
      <div class="tf-column__list">${cards}${empty}</div>
    </div>
  </section>`
}

/** Build one detached card node from its rendered HTML (its top-level `<article>`). */
function createCardNode(html: string): HTMLElement {
  const holder = document.createElement('div')
  holder.innerHTML = html.trim()
  return holder.firstElementChild as HTMLElement
}

/** The cards a lane shows, honouring the「no orchestrator ⇒ empty bot lanes」rule. */
function laneVisible(lane: LaneId): BoardCard[] {
  const all = (snapshot?.cards ?? []).filter((card) => card.lane === lane)
  return snapshot?.orchestratorConfigured === false && lane !== 'unassigned' ? [] : all.filter(matches)
}

/** The empty placeholder a lane shows when it has no visible cards. */
function emptyHtmlFor(lane: LaneId): string {
  return lane === 'unassigned'
    ? `<div class="tf-column__empty tf-column__empty--dashed"><span>暂无待办，点击上方按钮创建</span></div>`
    : `<div class="tf-column__empty"><span>暂无${escapeHtml(LANE_TITLES[lane])}任务</span></div>`
}

/** The keyed items (cards + an optional empty placeholder) a lane's list should currently show. */
function columnItems(lane: LaneId, visible: BoardCard[]): { key: string; html: string }[] {
  // First paint, before any snapshot: show the skeleton placeholders the old full rebuild drew.
  if (loading && !snapshot && lane !== 'unassigned') {
    return [
      { key: '__skeleton_1__', html: '<div class="tf-skeleton-card"></div>' },
      { key: '__skeleton_2__', html: '<div class="tf-skeleton-card"></div>' },
    ]
  }
  const items = visible.map((card) => ({
    key: card.cardId,
    html: lane === 'unassigned' ? todoCardHtml(card) : orchidCardHtml(card),
  }))
  const showEmpty =
    lane === 'unassigned'
      ? visible.length === 0
      : visible.length === 0 && snapshot?.orchestratorConfigured !== false
  if (showEmpty) items.push({ key: '__empty__', html: emptyHtmlFor(lane) })
  return items
}

/** The static shell of the「待分配」lane: head + body + create button + (empty) list, built once. */
function unassignedShellHtml(): string {
  return `<section class="tf-column tf-column--unassigned" data-lane="unassigned">
    <div class="tf-column__head">
      <div class="tf-column__title">
        <span class="tf-dot tf-dot--8 tf-dot--idle"></span>
        <h2 class="tf-title-md tf-column__name">${escapeHtml(LANE_TITLES.unassigned)}</h2>
        <span class="tf-column__count">0</span>
      </div>
      <span class="tf-column__sub">本地 Todo</span>
    </div>
    <div class="tf-column__body tf-scroll" data-lane-body="unassigned">
      <button class="tf-create-todo" type="button" data-action="create-todo">${icon('plus', 16)}<span>创建待办</span></button>
      <div class="tf-column__list"></div>
    </div>
  </section>`
}

/** The static shell of a session lane: head + body + (empty) list, built once. */
function sessionShellHtml(lane: LaneId): string {
  return `<section class="tf-column" data-lane="${lane}">
    <div class="tf-column__head">
      <div class="tf-column__title">
        <span class="tf-dot tf-dot--8 ${laneDotClass(lane)}"></span>
        <h2 class="tf-title-md tf-column__name">${escapeHtml(LANE_TITLES[lane])}</h2>
        <span class="tf-column__count">0</span>
      </div>
      ${columnIndicator(lane)}
    </div>
    <div class="tf-column__body tf-scroll" data-lane-body="${lane}">
      <div class="tf-column__list"></div>
    </div>
  </section>`
}

/** Build the five lane shells exactly once (and whenever we return from the first-run card). */
function buildColumnShells(): void {
  columns.innerHTML = ''
  columnShells.clear()
  for (const lane of LANES) {
    const holder = document.createElement('div')
    holder.innerHTML = lane === 'unassigned' ? unassignedShellHtml() : sessionShellHtml(lane)
    const section = holder.firstElementChild as HTMLElement
    columns.appendChild(section)
    const list = section.querySelector<HTMLElement>('.tf-column__list')
    const count = section.querySelector<HTMLElement>('.tf-column__count')
    if (list && count) columnShells.set(lane, { section, list, count })
  }
  columnsMode = 'board'
}

/** Render the board by patching each lane's list in place — the columns and scroll containers never
 *  leave the DOM, so `scrollTop` and decoded avatars are stable across a data refresh.「已完成」is
 *  paged (first `doneVisibleLimit`, newest-updated first) with a stable「加载更多」tail; the badge
 *  keeps the full filtered total. */
function renderBoardColumns(): void {
  if (columnsMode !== 'board' || columnShells.size !== LANES.length) buildColumnShells()
  for (const lane of LANES) {
    const shell = columnShells.get(lane)
    if (!shell) continue
    const allVisible = laneVisible(lane)
    let items = columnItems(lane, allVisible)
    let count = allVisible.length
    if (lane === 'done') {
      const page = paginateDoneCards(allVisible, doneVisibleLimit)
      items = columnItems(lane, page.visible)
      if (page.hasMore) {
        items.push({
          key: '__load_more__',
          html: `<button class="tf-load-more" type="button" data-action="load-more-done">${icon('chevron-down', 14)}<span>${escapeHtml(loadMoreLabel(page.loaded, page.total))}</span></button>`,
        })
      }
      count = page.total
    }
    patchKeyedList(shell.list, items, createCardNode)
    const countText = String(count)
    if (shell.count.textContent !== countText) shell.count.textContent = countText
  }
  hydrateBotAvatars(columns, fetchAvatar)
  applyRestoredScrollTops()
}

/** The board shows the first-run card instead of four empty bot lanes until an orchestrator is set. */
function onboardingMode(): boolean {
  return snapshot?.orchestratorConfigured === false && !loading
}

/** Whether the first-run card must be rebuilt, keeping a half-typed path in place otherwise. */
function onboardingSignatureOf(): string {
  const settings = snapshot?.settings
  return [
    snapshot?.cliError ?? '',
    (snapshot?.bots ?? []).map((bot) => `${bot.id}:${bot.name}`).join(','),
    settings?.orchestratorBot ?? '',
    settings?.closeoutBot ?? '',
    settings?.orcaCli ?? '',
    onboardingPick?.orchestrator ?? '',
    onboardingPick?.closeout ?? '',
    onboardingBusy ? '1' : '0',
    onboardingError ?? '',
    onboardingNotice ?? '',
  ].join('|')
}

function onboardingCardHtml(): string {
  const bots = snapshot?.bots ?? []
  const settings = snapshot?.settings
  const saved = settings?.orchestratorBot?.trim() ?? ''
  const pick = onboardingPick ?? { orchestrator: saved, closeout: settings?.closeoutBot ?? '' }
  const cliError = snapshot?.cliError ?? null
  const cliFailure = cliError !== null && cliError.length > 0 ? cliError : null
  // With a saved Bot but a dead CLI the「欢迎使用 · 首次配置」title would contradict the screen.
  const title = cliFailure !== null && saved ? '已配置，但无法连接 orca CLI' : '欢迎使用 Task Flow · 首次配置'
  const rows = cliFailure !== null
    ? `<div class="tf-onboarding__diag" role="alert">
          <div class="tf-onboarding__diag-head">${icon('warning', 14)}<span>无法调用 orca CLI${saved ? `（已保留你的配置「${escapeHtml(saved)}」）` : ''}</span></div>
          <p class="tf-onboarding__diag-body">${escapeHtml(cliFailure)}</p>
          <div class="tf-onboarding__diag-row">
            <input class="tf-input" type="text" data-onboarding="cli" spellcheck="false" autocomplete="off" aria-label="orca 命令路径" placeholder="orca 命令绝对路径（留空自动探测）" value="${escapeHtml(settings?.orcaCli ?? '')}" />
            <button class="tf-secondary-btn" type="button" data-action="onboarding-retry"${onboardingBusy ? ' disabled' : ''}>${icon('refresh', 14)}重试检测</button>
          </div>
        </div>`
    : bots.length === 0
      ? `<div class="tf-onboarding__empty">${icon('robot', 14)}<span>当前本机还没有创建任何 Bot，请先在 Orca 创建 Bot 后点击刷新</span></div>`
      : ''
  const hint =
    onboardingError !== null
      ? `<span class="tf-onboarding__hint tf-onboarding__hint--error">${escapeHtml(onboardingError)}</span>`
      : onboardingNotice !== null
        ? `<span class="tf-onboarding__hint">${escapeHtml(onboardingNotice)}</span>`
        : `<span class="tf-onboarding__hint">下拉列表来自本机实时 orca bot list；本地待办保留在左侧「待办」列。</span>`
  return `<section class="tf-onboarding" data-lane="onboarding" aria-label="首次配置">
    <div class="tf-onboarding__card">
      <header class="tf-onboarding__head">
        <div class="tf-onboarding__intro">
          <h2 class="tf-title-md tf-onboarding__title">${title}</h2>
          <p class="tf-onboarding__sub">选择编排 Bot 后，编排会话即可按五列泳道组织；本地待办始终保留在左侧「待办」列。</p>
        </div>
        <button class="tf-secondary-btn" type="button" data-action="onboarding-refresh"${onboardingBusy ? ' disabled' : ''}>${icon('refresh', 14)}${onboardingBusy ? '刷新中…' : '刷新 Bot 列表'}</button>
      </header>
      ${rows}
      <div class="tf-onboarding__fields">
        <label class="tf-field">
          <span class="tf-field__label">编排 Bot（必选）</span>
          <span class="tf-select-wrap">
            <select class="tf-select" data-onboarding="orchestrator">${botOptionsHtml(bots, pick.orchestrator, '（请选择编排 Bot）')}</select>
            <span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span>
          </span>
        </label>
        <label class="tf-field">
          <span class="tf-field__label">收尾 Bot（可选）</span>
          <span class="tf-select-wrap">
            <select class="tf-select" data-onboarding="closeout">${botOptionsHtml(bots, pick.closeout, '（暂不指定，由一级执行 Bot 处理）')}</select>
            <span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span>
          </span>
        </label>
      </div>
      <footer class="tf-onboarding__foot">
        ${hint}
        <button class="tf-primary-btn" type="button" data-action="onboarding-save"${onboardingBusy || pick.orchestrator.trim().length === 0 ? ' disabled' : ''}>${onboardingBusy ? '保存中…' : '保存并进入看板'}</button>
      </footer>
    </div>
  </section>`
}

function renderColumns(): void {
  dropLane = null
  if (onboardingMode()) {
    // Seed the picks once from the saved settings; afterwards they belong to the person.
    if (!onboardingPick) {
      onboardingPick = {
        orchestrator: snapshot?.settings?.orchestratorBot?.trim() ?? '',
        closeout: snapshot?.settings?.closeoutBot?.trim() ?? '',
      }
    }
    const visible = (snapshot?.cards ?? []).filter((card) => card.lane === 'unassigned').filter(matches)
    const signature = onboardingSignatureOf()
    // A poll while the card is shown must not blank what the person is typing into the orca path:
    // when nothing the card depends on changed, only the todo column is redrawn.
    if (columns.querySelector('.tf-onboarding') && signature === onboardingSignature) {
      const current = columns.querySelector('[data-lane="unassigned"]')
      const holder = document.createElement('div')
      holder.innerHTML = unassignedColumn(visible)
      const fresh = holder.firstElementChild
      if (current && fresh) current.replaceWith(fresh)
      return
    }
    onboardingSignature = signature
    columns.innerHTML = `${unassignedColumn(visible)}${onboardingCardHtml()}`
    columnsMode = 'onboarding'
    columns.classList.add('tf-columns--onboarding')
    hydrateBotAvatars(columns, fetchAvatar)
    return
  }
  onboardingSignature = null
  onboardingPick = null
  columns.classList.remove('tf-columns--onboarding')
  renderBoardColumns()
}

function renderFilters(): void {
  const cards = snapshot?.cards ?? []
  const repos = [...new Set(cards.flatMap((card) => card.projects))].sort()
  const signature = repos.join('\u0000')
  // Only refill the `<option>` list when the set of projects actually changed.
  if (signature !== lastRepoSignature) {
    lastRepoSignature = signature
    repoFilter.innerHTML = ['<option value="all">全部项目</option>']
      .concat(repos.map((repo) => `<option value="${escapeHtml(repo)}">${escapeHtml(repo)}</option>`))
      .join('')
  }
  if (snapshot) {
    const previous = repoFilterValue
    repoFilterValue = repos.includes(previous) ? previous : 'all'
  }
  if (repoFilter.value !== repoFilterValue) repoFilter.value = repoFilterValue
}

function renderTopbar(): void {
  const settings = snapshot?.settings
  const name = settings?.orchestratorBot?.trim()
  orchestratorLabel.textContent = name && name.length > 0 ? name : '未配置编排 Bot'
  orchestratorPill.title = name && name.length > 0 ? `编排 Bot：${name}（点击配置）` : '未配置编排 Bot（点击配置）'
  // A dead CLI must not paint a green「已就绪」dot: it is a warning, not a success.
  const tone = snapshot?.cliError ? 'tf-dot--warning' : name && name.length > 0 ? 'tf-dot--success' : 'tf-dot--idle'
  orchestratorDot.className = `tf-dot ${tone}`
  collapseToggle.checked = collapseOld
}

/** Load failures only; a CLI failure is worded by the first-run card (it never reads as「未配置」). */
function renderError(): void {
  if (!error) {
    errorBar.classList.add('tf-hidden')
    errorBar.innerHTML = ''
    return
  }
  errorBar.classList.remove('tf-hidden')
  errorBar.innerHTML = `<span class="tf-truncate" title="${escapeHtml(error)}">${icon('warning', 14)} ${escapeHtml(error)}</span>
    <button class="tf-icon-btn" type="button" data-action="retry" aria-label="重试" title="重试">${icon('refresh', 14)}</button>`
}

/**
 * One banner combining independent hints: a filter that matches nothing (with its clear action), a
 * persistence warning, and the auto-close degradation hint never mask one another.
 */
function renderNote(): void {
  const view = renderBoardNote(
    snapshot?.cards ?? [],
    snapshot?.warnings ?? [],
    anyFilterActive(),
    matches,
  )
  const choiceNotice = choicesConflictNotice(snapshot)
  noteBar.classList.toggle('tf-hidden', view.hidden && choiceNotice.length === 0)
  noteBar.classList.toggle('tf-board-note--warning', view.warningTone)
  const choiceHtml = choiceNotice
    ? `<span class="tf-board-note__choice" role="status">${t4Escape(choiceNotice)}</span>`
    : ''
  noteBar.innerHTML = `${view.html}${choiceHtml}`
}

function renderRefresh(): void {
  // Only touch the button when the syncing state actually flips, so a poll never re-parses its icon.
  if (syncing === lastSyncing) return
  lastSyncing = syncing
  refreshButton.innerHTML = icon('refresh', 17, syncing ? 'tf-spin' : '')
  refreshButton.disabled = syncing
}

function render(): void {
  renderTopbar()
  renderFilters()
  // A poll landing mid-drag must never tear down the source card or its drop slot, and a repaint
  // behind an open modal is invisible work: defer both until the gesture/modal finishes.
  if (
    shouldDeferColumnsRender({
      dragging: draggingCardId !== null,
      overlayOpen: overlayOpenFor({
        modalOpen: Boolean(todoModal),
        drawerOpen: drawer.isOpen() || needsYouDrawer.isOpen(),
        watchdogDrawerOpen: watchdogDrawer.isOpen(),
      }),
    })
  ) {
    pendingColumnsRender = true
  } else {
    pendingColumnsRender = false
    renderColumns()
  }
  renderError()
  renderNote()
  renderRefresh()
  renderWatchdogPill()
  renderTodoModal()
  drawer.refresh()
  watchdogDrawer.refresh()
  needsYouDrawer.refresh()
}

/* ------------------------------------------------------------------ toast */

/** A plain, non-blocking status line. */
function showToast(message: string, ms = 3000): void {
  toastAction = null
  if (toastTimer) clearTimeout(toastTimer)
  toastElement.innerHTML = ''
  toastElement.textContent = message
  toastElement.classList.remove('tf-hidden')
  toastTimer = setTimeout(hideToast, ms)
}

/** Ruling 5B: a bottom-centred floating toast with a high-contrast jump action and a ≥24px close. */
function showActionToast(message: string, actionLabel: string, onAction: () => void, ms = 8000): void {
  if (toastTimer) clearTimeout(toastTimer)
  toastAction = onAction
  toastElement.innerHTML = `<span class="tf-toast__text">${escapeHtml(message)}</span>` +
    `<button class="tf-toast__action" type="button" data-role="toast-action">${escapeHtml(actionLabel)}</button>` +
    `<button class="tf-toast__close" type="button" data-role="toast-close" aria-label="关闭" title="关闭">${icon('close', 13)}</button>`
  toastElement.classList.remove('tf-hidden')
  toastTimer = setTimeout(hideToast, ms)
}

function hideToast(): void {
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = null
  toastAction = null
  toastElement.classList.add('tf-hidden')
  toastElement.innerHTML = ''
}

/* ------------------------------------------------------------------ board lock */

/** Guarded so a repaint that changes no lock state never touches the board's attributes again. */
let lastBoardLocked = false

/** One lock owner for every overlay: the todo modal and both drawers all write through this state. */
function refreshBoardLock(): void {
  const locked = Boolean(
    todoModal || drawer.isOpen() || needsYouDrawer.isOpen() || watchdogDrawer.isOpen(),
  )
  if (locked === lastBoardLocked) return
  lastBoardLocked = locked
  if (locked) {
    board.setAttribute('aria-hidden', 'true')
    board.classList.add('tf-locked')
  } else {
    board.removeAttribute('aria-hidden')
    board.classList.remove('tf-locked')
  }
}

/** Run a repaint deferred while dragging or behind an overlay as soon as the board is visible again. */
function flushDeferredColumns(): void {
  if (!pendingColumnsRender) return
  if (
    shouldDeferColumnsRender({
      dragging: draggingCardId !== null,
      overlayOpen: overlayOpenFor({
        modalOpen: Boolean(todoModal),
        drawerOpen: drawer.isOpen() || needsYouDrawer.isOpen(),
        watchdogDrawerOpen: watchdogDrawer.isOpen(),
      }),
    })
  ) {
    return
  }
  pendingColumnsRender = false
  renderColumns()
}

/* ------------------------------------------------------------------ modal (view D: todo) */

function updateTodoSubmitState(): void {
  const submit = todoModalRoot.querySelector<HTMLButtonElement>('[data-role="todo-submit"]')
  const titleInput = todoModalRoot.querySelector<HTMLInputElement>('[data-role="todo-title-input"]')
  if (!submit || !titleInput) return
  submit.disabled = todoBusy || titleInput.value.trim().length === 0
}

/** Resolve the project picker's value using the live snapshot plus the modal's own frozen options. */
function resolveModalTodoProject(value: string): TodoProjectBinding | null {
  return resolveTodoProject(value, {
    snapshotProjects: snapshot?.projects ?? [],
    modalProjectOptions: todoModal?.projectOptions ?? [],
    modalCurrentProject: todoModal?.project ?? null,
    modalInitialProject: todoModal?.initialProject ?? null,
  })
}

function botSelectOptions(selected: string): string {
  const bots = snapshot?.bots ?? []
  const orchestrator = (snapshot?.settings.orchestratorBot ?? '').trim().toLowerCase()
  const options = ['<option value="">由编排 Bot 自动判断</option>']
  for (const bot of bots) {
    // Only real bot names, never an agent/model label; the orchestrator itself is not a first-round bot.
    if (!bot.name) continue
    if (bot.id.toLowerCase() === orchestrator || bot.name.toLowerCase() === orchestrator) continue
    options.push(
      `<option value="${escapeHtml(bot.name)}"${bot.name === selected ? ' selected' : ''}>${escapeHtml(bot.name)}</option>`,
    )
  }
  return options.join('')
}

function renderTodoModal(force = false): void {
  if (!todoModal) {
    todoModalRoot.innerHTML = ''
    todoModalRendered = false
    refreshBoardLock()
    return
  }
  // A poll-driven render never rewrites the open modal's DOM: that would steal focus and wipe the
  // half-typed title/description. Only the first open, a mode switch, or an explicit force
  // (submit error) rebuilds it; otherwise just keep the submit button in step.
  if (todoModalRendered && !force) {
    updateTodoSubmitState()
    return
  }
  const isEdit = todoModal.mode === 'edit'
  const dialogTitle = isEdit ? '编辑待办事项' : '创建待办事项'
  const primary = isEdit ? '保存修改' : '创建待办'
  todoModalRoot.innerHTML = `
    <div class="tf-modal-backdrop" data-role="todo-backdrop">
      <div class="tf-modal tf-todo-modal" role="dialog" aria-modal="true" aria-labelledby="tf-todo-heading">
        <div class="tf-modal__head">
          <div class="tf-modal__title-row">
            <h2 class="tf-headline-sm tf-modal__title" id="tf-todo-heading">${dialogTitle}</h2>
            <button class="tf-icon-btn" type="button" data-role="todo-close" aria-label="关闭" title="关闭"${todoBusy ? ' disabled' : ''}>${icon('close', 18)}</button>
          </div>
        </div>
        <form class="tf-todo-form" data-role="todo-form" novalidate>
          <div class="tf-field">
            <label class="tf-field__label" for="tf-todo-title-input">要做什么 <span class="tf-danger">*</span></label>
            <input id="tf-todo-title-input" class="tf-input" type="text" data-role="todo-title-input" value="${escapeHtml(todoModal.title)}" placeholder="补齐 OAuth2 PKCE 降级单测" autocomplete="off" />
            <p class="tf-todo-validation tf-hidden" data-role="todo-validation">请输入待办标题</p>
          </div>
          <div class="tf-field">
            <label class="tf-field__label" for="tf-todo-desc-input">补充说明与验收目标（可选）</label>
            <textarea id="tf-todo-desc-input" class="tf-input tf-todo-textarea" rows="4" data-role="todo-desc-input" placeholder="填写背景、约束条件或期望验收标准…">${escapeHtml(todoModal.description)}</textarea>
          </div>
          <div class="tf-field">
            <label class="tf-field__label" for="tf-todo-bot-input">指定首轮处理 Bot（可选）</label>
            <div class="tf-select-wrap">
              <select id="tf-todo-bot-input" class="tf-input tf-select" data-role="todo-bot-select">${botSelectOptions(todoModal.targetBot)}</select>
              <span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span>
            </div>
          </div>
          <div class="tf-field">
            <label class="tf-field__label" for="tf-todo-project-input">绑定项目（可选）</label>
            <div class="tf-select-wrap">
              <select id="tf-todo-project-input" class="tf-input tf-select" data-role="todo-project-select">${projectOptionsHtml(todoModal.projectOptions, todoModal.project)}</select>
              <span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span>
            </div>
          </div>
          <p class="tf-todo-hint">创建后加入「待办」列，点击「开始」即可在后台创建编排会话并留在当前看板。</p>
          ${todoError ? `<div class="tf-modal__error" role="alert">${icon('warning', 14)}<span>${escapeHtml(todoError)}</span></div>` : ''}
          <div class="tf-todo-foot">
            <button class="tf-ghost-btn" type="button" data-role="todo-cancel"${todoBusy ? ' disabled' : ''}>取消</button>
            <button class="tf-primary-btn" type="submit" data-role="todo-submit"${todoBusy ? ' disabled' : ''}>${todoBusy ? (isEdit ? '保存中…' : '创建中…') : primary}</button>
          </div>
        </form>
      </div>
    </div>
  `
  refreshBoardLock()
  todoModalRendered = true
  updateTodoSubmitState()
}

function openTodoModal(mode: 'create' | 'edit', card?: BoardCard): void {
  const initialProject = mode === 'edit' && card?.todo ? (card.todo.project ?? null) : null
  todoModal = {
    mode,
    ...(mode === 'edit' && card?.todo
      ? {
          id: card.todo.id,
          title: card.todo.title,
          description: card.todo.description,
          targetBot: card.todo.targetBot ?? '',
        }
      : { title: '', description: '', targetBot: '' }),
    project: initialProject,
    initialProject,
    projectOptions: [...(snapshot?.projects ?? [])],
  }
  todoModalRendered = false
  todoBusy = false
  todoError = null
  todoLastFocus = document.activeElement as HTMLElement | null
  renderTodoModal()
  const input = todoModalRoot.querySelector<HTMLInputElement>('[data-role="todo-title-input"]')
  input?.focus()
  input?.setSelectionRange(input.value.length, input.value.length)
}

function closeTodoModal(): void {
  todoModal = null
  todoBusy = false
  todoError = null
  renderTodoModal()
  flushDeferredColumns()
  todoLastFocus?.focus()
  todoLastFocus = null
}

async function submitTodo(): Promise<void> {
  if (!todoModal || todoBusy) return
  const titleInput = todoModalRoot.querySelector<HTMLInputElement>('[data-role="todo-title-input"]')
  const descInput = todoModalRoot.querySelector<HTMLTextAreaElement>('[data-role="todo-desc-input"]')
  const botInput = todoModalRoot.querySelector<HTMLSelectElement>('[data-role="todo-bot-select"]')
  const projectInput = todoModalRoot.querySelector<HTMLSelectElement>('[data-role="todo-project-select"]')
  const title = titleInput?.value.trim() ?? ''
  const description = descInput?.value ?? ''
  const targetBot = botInput?.value ?? todoModal.targetBot
  const selectedProject = resolveModalTodoProject(projectInput?.value ?? todoModal.project?.id ?? '')
  if (title.length === 0) {
    const validation = todoModalRoot.querySelector<HTMLElement>('[data-role="todo-validation"]')
    validation?.classList.remove('tf-hidden')
    titleInput?.focus()
    return
  }
  todoBusy = true
  todoError = null
  const submit = todoModalRoot.querySelector<HTMLButtonElement>('[data-role="todo-submit"]')
  if (submit) {
    submit.disabled = true
    submit.textContent = todoModal.mode === 'edit' ? '保存中…' : '创建中…'
  }
  try {
    // `project: null` explicitly clears the binding on edit; on create it simply means「不绑定项目」.
    const submitTarget = { targetBot, project: selectedProject }
    const answer =
      todoModal.mode === 'edit' && todoModal.id
        ? await orca.plugin.request('taskflow.updateTodo', { id: todoModal.id, title, description, ...submitTarget })
        : await orca.plugin.request('taskflow.createTodo', { title, description, ...submitTarget })
    if (!answer.ok) {
      todoBusy = false
      todoError = answer.message ?? '保存失败'
      todoModal.title = title
      todoModal.description = description
      todoModal.project = selectedProject
      renderTodoModal(true)
      return
    }
    const message = todoModal.mode === 'edit' ? '已保存待办' : '已创建待办'
    closeTodoModal()
    showToast(message)
    await load(true)
  } catch (failure) {
    todoBusy = false
    todoError = `保存失败：${failure instanceof Error ? failure.message : String(failure)}`
    todoModal.title = title
    todoModal.description = description
    todoModal.project = selectedProject
    renderTodoModal(true)
  }
}

/* ------------------------------------------------------------------ data flow */

/**
 * A snapshot is authoritative: as soon as it reports an active conversation, that focus owns the
 * highlight again and the click's local override is dropped (so following the middle bar resumes).
 */
const seenArchivedNotices = new Map<string, string>()
let archivedNoticesInitialized = false

/** Toast once when a card transitions into the archived state (clean「已归档」). */
function syncArchivedNoticeToasts(next: Snapshot): void {
  const current = new Map<string, string>()
  for (const card of next.cards ?? []) {
    const notice = card.archived ? '已归档' : ''
    if (notice) current.set(card.cardId, notice)
  }
  if (!archivedNoticesInitialized) {
    archivedNoticesInitialized = true
    seenArchivedNotices.clear()
    for (const [cardId, notice] of current) seenArchivedNotices.set(cardId, notice)
    return
  }
  let fresh: string | null = null
  for (const [cardId, notice] of current) {
    if (seenArchivedNotices.get(cardId) !== notice) fresh = notice
  }
  seenArchivedNotices.clear()
  for (const [cardId, notice] of current) seenArchivedNotices.set(cardId, notice)
  if (fresh) {
    showToast(fresh, 6000)
  }
}

function adoptSnapshot(next: Snapshot): void {
  snapshot = next
  pruneWorkerApprovalCache(next)
  for (const card of next.cards ?? []) {
    for (const participant of card.participants ?? []) {
      if (expandedBranches.has(participant.chatId)) requestWorkerApprovals(card, participant)
    }
  }
  if (localSelectedChatId && next.focus.chatId !== null) localSelectedChatId = null
  syncArchivedNoticeToasts(next)
  // Once an orchestrator is configured the first-run card is gone: its transient feedback is stale.
  if (next.orchestratorConfigured) {
    onboardingBusy = false
    onboardingError = null
    onboardingNotice = null
    onboardingSignature = null
    onboardingPick = null
  }
  saveViewState()
}

async function load(force = false): Promise<void> {
  let changed = false
  let hadError = false
  const wasLoading = loading
  try {
    const next = await orca.plugin.request('taskflow.getSnapshot', force ? { refresh: true } : {})
    adoptSnapshot(next)
    // A successful pull is a rendered snapshot too: mark it like a push so the first poll tick after
    // a static first screen goes through the cheap heartbeat instead of a redundant full `load()`.
    lastPushAt = Date.now()
    hadError = error !== null
    error = null
    const key = snapshotSignature(next)
    if (key !== lastRenderedSignature) {
      lastRenderedSignature = key
      changed = true
    }
  } catch (failure) {
    error = `读取快照失败：${failure instanceof Error ? failure.message : String(failure)}`
    changed = true
  } finally {
    loading = false
    // A first paint, an error, or a genuinely different snapshot repaints; a byte-identical one is not
    // redrawn a second time just because `load()` and the push both delivered it. A pull that changed
    // nothing still clears a stale error bar (and the loading skeleton) instead of leaving it behind.
    const plan = loadRepaintPlan({ changed, force, wasLoading, hadError })
    if (plan.full) render()
    else if (plan.errorBar) renderError()
    schedule()
  }
}

function schedule(): void {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  // A hidden board pauses its timer entirely (the visibility handler restarts it on return), so the
  // backend's `boardActive()` really reflects「no one is looking」and it can idle down to 60s.
  if (typeof document !== 'undefined' && document.hidden) return
  const seconds = snapshot?.settings.refreshSeconds ?? 15
  pollTimer = setTimeout(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    if (lastPushAt === 0) {
      // No push has ever arrived: pull once so the board has data, then rely on heartbeats.
      void load()
      return
    }
    // Pushes may have gone quiet because nothing changed. A heartbeat carries the worker's content
    // signature, so only a different one means this board is behind; an unchanged board stays silent
    // with zero `getSnapshot` calls instead of degrading to a full pull every poll.
    void orca.plugin
      .request('taskflow.heartbeat', {})
      .then((beat) => {
        if (heartbeatNeedsReload(beat, lastRenderedSignature)) {
          void load()
          return
        }
        schedule()
      })
      .catch(() => {
        // The worker is unreachable: pull so its error surfaces instead of a silent stall.
        void load()
      })
  }, Math.max(5, seconds) * 1000)
}

async function refreshNow(): Promise<void> {
  if (syncing) return
  syncing = true
  renderRefresh()
  await load(true)
  syncing = false
  renderRefresh()
}

/** The first-run card's current picks, read straight from the DOM so a poll never overwrites them. */
function onboardingValues(): { orchestrator: string; closeout: string; cliPath: string | null } {
  const cliInput = columns.querySelector<HTMLInputElement>('[data-onboarding="cli"]')
  return {
    orchestrator: columns.querySelector<HTMLSelectElement>('[data-onboarding="orchestrator"]')?.value ?? '',
    closeout: columns.querySelector<HTMLSelectElement>('[data-onboarding="closeout"]')?.value ?? '',
    // `null` when the diagnostic row (and its path input) is not shown: never touch the saved path then.
    cliPath: cliInput ? cliInput.value.trim() : null,
  }
}

/**
 * 「重试检测」: save the typed orca path (only when it changed) and force a fresh snapshot, so a
 * newly installed / fixed `orca` is picked up at once — never from the 15s cache.
 */
async function retryOnboardingCli(): Promise<void> {
  if (onboardingBusy) return
  // Read before the busy render rebuilds the row from the saved setting.
  const { cliPath } = onboardingValues()
  onboardingBusy = true
  onboardingError = null
  onboardingNotice = null
  renderColumns()
  try {
    const changed = cliPath !== null && cliPath !== (snapshot?.settings.orcaCli ?? '')
    if (changed) {
      // saveSettings already rebuilds with `refresh(true)`, which re-probes the binary.
      await orca.plugin.request('taskflow.saveSettings', { orcaCli: cliPath })
      await load()
    } else {
      // Unchanged input: a plain load would hit the cache, so force a fresh re-probe of `orca`.
      await load(true)
    }
    if (!snapshot?.orchestratorConfigured) {
      onboardingNotice = snapshot?.cliError ? '仍未检测到 orca，请检查路径' : 'orca CLI 已可用，请选择编排 Bot'
    }
  } catch (failure) {
    onboardingError = `重试失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    onboardingBusy = false
    renderColumns()
  }
}

/**
 * 「刷新 Bot 列表」: force a fresh snapshot (bypassing the 15s cache) with a busy guard and a receipt,
 * so the按钮 never looks dead and cannot be double-fired.
 */
async function refreshOnboardingBots(): Promise<void> {
  if (onboardingBusy) return
  onboardingBusy = true
  onboardingError = null
  onboardingNotice = null
  renderColumns()
  try {
    await load(true)
    const count = snapshot?.bots.length ?? 0
    if (snapshot?.cliError) onboardingError = `刷新失败：${snapshot.cliError}`
    else onboardingNotice = count > 0 ? `已刷新 Bot 列表（${count} 个）` : '本机仍没有 Bot，请先在 Orca 创建 Bot'
  } catch (failure) {
    onboardingError = `刷新失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    onboardingBusy = false
    renderColumns()
  }
}

/** 「保存并进入看板」: persist the picks; the next snapshot drops the card into the full board. */
async function saveOnboarding(): Promise<void> {
  if (onboardingBusy) return
  const { orchestrator, closeout, cliPath } = onboardingValues()
  if (orchestrator.trim().length === 0) {
    onboardingError = '请先选择一个编排 Bot'
    renderColumns()
    return
  }
  onboardingPick = { orchestrator, closeout }
  onboardingBusy = true
  onboardingError = null
  onboardingNotice = null
  renderColumns()
  try {
    const patch: { orchestratorBot: string; closeoutBot: string; orcaCli?: string } = {
      orchestratorBot: orchestrator,
      closeoutBot: closeout,
    }
    if (cliPath !== null && cliPath !== (snapshot?.settings.orcaCli ?? '')) patch.orcaCli = cliPath
    await orca.plugin.request('taskflow.saveSettings', patch)
    await load()
    // A saved Bot whose CLI is still dead cannot enter the board: say so instead of looking dead.
    if (!snapshot?.orchestratorConfigured && snapshot?.cliError) {
      onboardingError = `已保存编排 Bot「${orchestrator}」，但仍无法连接 orca CLI，请填写正确路径后重试。`
    }
  } catch (failure) {
    onboardingError = `保存失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    onboardingBusy = false
    renderColumns()
  }
}

/**
 * One click reveals the conversation at once: the card's highlight lands immediately from local state
 * and the jump is fired without waiting for any snapshot refresh (a full refresh costs 60+ child
 * processes, which used to make a click feel like a 2–4s freeze).
 */
function openChat(chatId: string, botId?: string | null): Promise<void> {
  selectChatLocally(chatId)
  return orca.plugin
    .request('taskflow.openNode', { chatId, ...(botId ? { botId } : {}) })
    .then(() => undefined)
    .catch((failure: unknown) => {
      error = `打开会话失败：${failure instanceof Error ? failure.message : String(failure)}`
      renderError()
    })
}

/** Highlight the card that owns this chat right now, before any snapshot can arrive. */
function selectChatLocally(chatId: string): void {
  const selected = localSelectionFor(snapshot, chatId)
  if (!selected) return
  localSelectedChatId = selected
  restoredSelectedChatId = null
  viewStateTouched.selectedChatId = true
  saveViewState(true)
  // Go through the keyed patch (which rewrites the cached HTML and replaces only the changed cards)
  // instead of toggling classes by hand: a raw toggle leaves the cache out of sync, and a later
  // render that reproduces the pre-click HTML can leave a ghost highlight on the old card.
  if (draggingCardId !== null) pendingColumnsRender = true
  else if (columnsMode === 'board') renderBoardColumns()
}

/**
 * Open a worker (or its owning chat) from a branch row without ever triggering the card jump.
 * A worker focus target always names a terminal: `kind === 'worker'` or a `terminalId` focuses the
 * worker node/terminal (`taskflow.focusNode`), and only a pure chat target opens the owning chat.
 */
function openWorkerFocus(target: {
  kind: 'worker' | 'chat'
  chatId?: string
  botId?: string
  botName?: string
  workspaceId?: string
  terminalId?: string
  nodeId?: string
  dispatchId?: string
}): void {
  const plan = workerFocusPlan(target)
  // Fall back to the owning chat when the terminal plan has no usable identity; never fail silently.
  if (!plan) {
    if (target.chatId) openChat(target.chatId, target.botId ?? null)
    else {
      error = '无法定位 Worker 终端或所属会话，请刷新后重试'
      renderError()
    }
    return
  }
  if (plan.method === 'focusNode') {
    void orca.plugin
      .request('taskflow.focusNode', { nodeId: plan.nodeId, focusTarget: plan.focusTarget })
      .then((answer) => {
        if (answer?.ok) return
        // The runtime could not focus the terminal: fall back to the owning chat rather than no-op.
        if (target.chatId) openChat(target.chatId, target.botId ?? null)
        else {
          error = `打开 Worker 失败：${answer?.message ?? '未知原因'}`
          renderError()
        }
      })
      .catch((failure: unknown) => {
        if (target.chatId) {
          openChat(target.chatId, target.botId ?? null)
          return
        }
        error = `打开 Worker 失败：${failure instanceof Error ? failure.message : String(failure)}`
        renderError()
      })
    return
  }
  void openChat(plan.chatId, plan.botId ?? null)
}

/** Card-body activation: the「待你确认」lane opens the wide review drawer; every other lane jumps. */
function activateCard(card: BoardCard): void {
  if (card.lane === 'needs_confirm') {
    needsYouDrawer.open({
      chatId: card.orchestratorChatId,
      cardId: card.cardId,
      title: card.title,
      summary: card.confirmSummary || card.activityText || card.subStatus,
      subStatus: card.subStatus,
      isDeliveredPendingClose:
        card.subStatus === '已交付·待收尾' ||
        (card as BoardCard & { allDownstreamDone?: boolean }).allDownstreamDone === true,
    })
    return
  }
  openCard(card)
}

function openCard(card: BoardCard): void {
  // A double click on the same card must not fire two jumps: lock it and show a busy hint until it lands.
  if (openingCards.has(card.cardId)) return
  openingCards.add(card.cardId)
  // Paint the busy state through the keyed patch, not on the captured node: the selection update inside
  // `openChat` replaces this card's DOM, so an attribute set by hand would be lost on the very next paint.
  if (columnsMode === 'board') renderBoardColumns()
  void openChat(card.orchestratorChatId, card.orchestratorBotId).finally(() => {
    openingCards.delete(card.cardId)
    if (columnsMode === 'board') renderBoardColumns()
  })
}

async function retryCloseChats(cardId: string): Promise<void> {
  if (retryingCloseCards.has(cardId)) return
  retryingCloseCards.add(cardId)
  renderColumns()
  try {
    const answer = (await orca.plugin.request('taskflow.retryCloseChats', { cardId })) as
      | { ok?: boolean; message?: string }
      | null
    if (answer?.ok) showToast(answer.message || '已重试关闭', 1800)
    else showToast(answer?.message || '重试关闭失败', 2400)
    await load(true)
  } catch (failure) {
    showToast(`重试关闭失败：${failure instanceof Error ? failure.message : String(failure)}`, 2400)
    await load()
  } finally {
    retryingCloseCards.delete(cardId)
    renderColumns()
  }
}

async function startTodo(cardId: string): Promise<void> {
  const card = snapshot?.cards.find((candidate) => candidate.cardId === cardId)
  const todo = card?.todo
  if (!todo || startingTodoIds.has(todo.id)) return
  startingTodoIds.add(todo.id)
  renderColumns()
  try {
    const answer = await orca.plugin.request('taskflow.startTodo', { id: todo.id }, { timeoutMs: 120_000 })
    startingTodoIds.delete(todo.id)
    await load(true)
    const newChatId = answer.ok ? answer.newChatId ?? null : null
    if (newChatId) {
      // Ruling 5B: stay on the board; offer a jump in a bottom-centred toast instead of navigating.
      showActionToast(`已创建编排会话「${todo.title}」`, '立即前往对话', () => {
        // P1-6: a just-created chat may not be in the snapshot yet. Fall back to any known owner of
        // that chat, then to the configured orchestrator (id from the bot list, else its name).
        const target = snapshot?.cards.find((candidate) => candidate.orchestratorChatId === newChatId)
        const configured = (snapshot?.settings.orchestratorBot ?? '').trim()
        const configuredId = snapshot?.bots.find(
          (bot) =>
            bot.id.toLowerCase() === configured.toLowerCase() ||
            bot.name.toLowerCase() === configured.toLowerCase(),
        )?.id
        const botId =
          target?.orchestratorBotId ?? botIdForChat(newChatId) ?? configuredId ?? (configured || null)
        openChat(newChatId, botId)
      })
    } else {
      showToast(answer.ok ? answer.message || '已创建编排会话' : answer.message)
    }
  } catch (failure) {
    startingTodoIds.delete(todo.id)
    error = `创建编排会话失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
    await load(true)
  }
}

async function deleteTodo(todoId: string): Promise<void> {
  try {
    const answer = await orca.plugin.request('taskflow.deleteTodo', { id: todoId })
    showToast(answer.ok ? '已删除待办' : answer.message ?? '删除失败')
    await load(true)
  } catch (failure) {
    error = `删除待办失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
  }
}

/** The bot that owns a chat, so `openNode` can open it as `--bot <bot>` (a bare chatId is ambiguous). */
function botIdForChat(chatId: string | null | undefined): string | undefined {
  if (!chatId || !snapshot) return undefined
  const card = snapshot.cards.find((candidate) => candidate.orchestratorChatId === chatId)
  if (card?.orchestratorBotId) return card.orchestratorBotId
  const node = snapshot.cards.flatMap((entry) => entry.embeddedNodes).find((entry) => entry.focusTarget.chatId === chatId)
  return node?.focusTarget.botId
}

type MoveToDoneResult = {
  ok: boolean
  requiresInspection?: boolean
  reasons?: string[]
  error?: string
}

type MoveToDoneOptions = {
  /** The review drawer renders refusals inline, so its finish action must not add a second toast. */
  suppressBlockedToast?: boolean
}

async function moveToDone(cardId: string, options: MoveToDoneOptions = {}): Promise<MoveToDoneResult> {
  // Re-entrancy guard: a double click on「完成收尾」or a fast drag-drop must not fire two requests.
  if (movingCardIds.has(cardId)) return { ok: false, error: '该卡片正在收尾中，请稍候' }
  movingCardIds.add(cardId)
  renderColumns()
  try {
    const answer = await orca.plugin.request('taskflow.moveCard', { cardId, toLane: 'done' }, { timeoutMs: 120_000 })
    if (answer.requiresInspection) {
      // `requiresInspection` now means a safety-redline refusal only: show the plain Chinese reason(s),
      // never a multi-choice dialog, and never start any cleanup.
      const inspection = answer.inspection
      const rawReasons = inspection && Array.isArray(inspection.reasons) ? inspection.reasons : []
      const reasons = rawReasons
        .map((reason) => sanitizeCleanupReasonText(String(reason ?? '')))
        .filter((reason) => reason.length > 0)
      if (!options.suppressBlockedToast) {
        showToast(reasons.length > 0 ? reasons.join('；') : '当前无法收尾，请稍后重试', 4000)
      }
      return {
        ok: false,
        requiresInspection: true,
        ...(reasons.length > 0 ? { reasons } : {}),
      }
    }
    if (answer && answer.ok === false) {
      const message = typeof answer.message === 'string' && answer.message.trim() ? answer.message.trim() : '当前无法收尾，请稍后重试'
      if (!options.suppressBlockedToast) showToast(message, 4000)
      return { ok: false, error: message }
    }
    showToast('已开始收尾')
    await load(true)
    return { ok: true }
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure)
    error = `移入「已完成」失败：${message}`
    renderError()
    await load(true)
    return { ok: false, error: message }
  } finally {
    movingCardIds.delete(cardId)
    renderColumns()
  }
}

/* ------------------------------------------------------------------ drag & drop */

function allowedDrop(target: LaneId): boolean {
  if (!dragSourceLane) return false
  // A local todo「待分配」card starts a session by dropping it on「进行中」.
  if (dragSourceLane === 'unassigned') return target === 'in_progress'
  // Only a local todo belongs in「待分配」, so a done card dragged back out can never land there.
  if (dragSourceLane === 'done') return target !== 'done' && target !== 'unassigned'
  return target === 'done'
}

function clearDropzone(): void {
  for (const node of columns.querySelectorAll('.tf-dropzone')) node.remove()
  for (const column of columns.querySelectorAll('.tf-column.is-drop-target')) column.classList.remove('is-drop-target')
  dropLane = null
}

/** Mount the dashed slot in the hovered lane. Never re-renders: the dragged card must stay alive. */
function showDropzone(lane: LaneId): void {
  if (dropLane === lane) return
  clearDropzone()
  const body = columns.querySelector<HTMLElement>(`[data-lane-body="${lane}"]`)
  if (!body) return
  const holder = document.createElement('div')
  holder.innerHTML = dropzoneHtml(lane)
  const node = holder.firstElementChild
  if (!node) return
  const list = body.querySelector<HTMLElement>('.tf-column__list')
  if (list) list.prepend(node)
  else body.prepend(node)
  body.closest('.tf-column')?.classList.add('is-drop-target')
  dropLane = lane
}

function clearDrag(): void {
  clearDropzone()
  for (const card of columns.querySelectorAll('.tf-card.is-dragging')) {
    card.classList.remove('is-dragging')
    card.setAttribute('aria-grabbed', 'false')
  }
  draggingCardId = null
  dragSourceLane = null
}

columns.addEventListener('dragstart', (event) => {
  const card = (event.target as HTMLElement | null)?.closest<HTMLElement>('.tf-card')
  if (!card) return
  const cardId = card.dataset.cardId
  const lane = card.dataset.lane as LaneId | undefined
  if (!cardId || !lane) return
  draggingCardId = cardId
  dragSourceLane = lane
  event.dataTransfer?.setData('text/plain', cardId)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  card.classList.add('is-dragging')
  card.setAttribute('aria-grabbed', 'true')
})

columns.addEventListener('dragend', () => {
  clearDrag()
  // Flush any column rebuild a poll deferred while the drag was live.
  flushDeferredColumns()
})

columns.addEventListener('dragover', (event) => {
  const body = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-lane-body]')
  if (!body || !draggingCardId) return
  const lane = body.dataset.laneBody as LaneId | undefined
  if (!lane) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = allowedDrop(lane) ? 'move' : 'none'
  if (allowedDrop(lane)) showDropzone(lane)
  else if (dropLane) clearDropzone()
})

columns.addEventListener('dragleave', (event) => {
  const body = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-lane-body]')
  if (!body) return
  const related = event.relatedTarget as Node | null
  if (related && body.contains(related)) return
  clearDropzone()
})

columns.addEventListener('drop', (event) => {
  const body = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-lane-body]')
  if (!body) return
  event.preventDefault()
  const target = body.dataset.laneBody as LaneId | undefined
  const cardId = event.dataTransfer?.getData('text/plain') || draggingCardId
  const source = dragSourceLane
  const allowed = target ? allowedDrop(target) : false
  clearDrag()
  if (!target || !cardId || !source) return
  if (!allowed) {
    showToast('泳道由 Orca 会话/Item 状态自动派生，拖入『已完成』可触发收尾与清理')
    return
  }
  if (target === 'done') {
    void moveToDone(cardId)
    return
  }
  if (source === 'unassigned' && target === 'in_progress') {
    void startTodo(cardId)
    return
  }
  // Dragging back out of「已完成」restores the card (the worker clears its archive flag).
  void orca.plugin
    .request('taskflow.moveCard', { cardId, toLane: target })
    .then(() => load(true))
    .catch((failure: unknown) => {
      error = `恢复卡片失败：${failure instanceof Error ? failure.message : String(failure)}`
      renderError()
    })
})

/* ------------------------------------------------------------------ events */

function trapFocus(container: HTMLElement, event: KeyboardEvent): void {
  const active = document.activeElement as HTMLElement | null
  const target = trapFocusTargetElement(container, active, FOCUSABLE_SELECTOR, event.shiftKey)
  if (target) {
    event.preventDefault()
    target.focus()
    return
  }
  if (event.key !== 'Tab') return
  const className = typeof (container as HTMLElement).className === 'string' ? (container as HTMLElement).className : ''
  const isDenyDialog =
    typeof (container as HTMLElement).matches === 'function'
      ? (container as HTMLElement).matches('.tf-deny-dialog')
      : container.classList?.contains('tf-deny-dialog') === true ||
        className.split(/\s+/).includes('tf-deny-dialog')
  if (!isDenyDialog) return
  // Only a deny dialog with genuinely zero enabled focusable controls (busy state) swallows Tab;
  // a normal middle-of-list Tab returns null above and must fall through to the browser default.
  const enabledFocusable = [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) =>
      element.offsetParent !== null &&
      !(element as HTMLButtonElement).disabled &&
      element.getAttribute('aria-disabled') !== 'true',
  )
  if (enabledFocusable.length > 0) return
  event.preventDefault()
  if (typeof (container as HTMLElement).focus === 'function') (container as HTMLElement).focus()
}

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.closest('#todo-modal-root')) return // handled by the todo modal's own listeners
  if (target?.closest('#needs-you-drawer-root')) return // handled by the needs-you drawer's own listeners

  const actionElement = target?.closest<HTMLElement>('[data-action]')
  const action = actionElement?.dataset.action
  if (action) {
    if (action === 'clear-filters') {
      query = ''
      searchInput.value = ''
      repoFilterValue = 'all'
      repoFilter.value = 'all'
      viewStateTouched.query = true
      viewStateTouched.repoFilterValue = true
      doneVisibleLimit = DONE_PAGE_SIZE
      saveViewState(true)
      render()
      return
    }
    if (action === 'retry') {
      error = null
      renderError()
      void load(true)
      return
    }
    if (action === 'retry-close') {
      const cardId = actionElement?.dataset.cardId
      if (cardId) void retryCloseChats(cardId)
      return
    }
    if (action === 'start-todo') {
      const cardId = actionElement?.dataset.cardId
      if (cardId) void startTodo(cardId)
      return
    }
    if (action === 'create-todo') {
      openTodoModal('create')
      return
    }
    if (action === 'edit-todo') {
      const todoId = actionElement?.dataset.todoId
      const card = snapshot?.cards.find((candidate) => candidate.todo?.id === todoId)
      if (card) openTodoModal('edit', card)
      return
    }
    if (action === 'delete-todo') {
      const todoId = actionElement?.dataset.todoId
      if (todoId) void deleteTodo(todoId)
      return
    }
    if (action === 'toggle-branch') {
      const chatId = actionElement?.dataset.chatId
      if (!chatId) return
      if (expandedBranches.has(chatId)) expandedBranches.delete(chatId)
      else {
        expandedBranches.add(chatId)
        for (const candidateCard of snapshot?.cards ?? []) {
          const participant = candidateCard.participants.find((entry) => entry.chatId === chatId)
          if (participant) {
            requestWorkerApprovals(candidateCard, participant)
            break
          }
        }
      }
      renderColumns()
      return
    }
    if (action === 'deny-approval') {
      event.stopPropagation()
      openDenyModal({
        dispatchId: actionElement?.dataset.dispatchId ?? '',
        approvalId: actionElement?.dataset.approvalId ?? '',
        title: actionElement?.dataset.workerTitle ?? '',
        trigger: actionElement ?? null,
      })
      return
    }
    if (action === 'open-worker') {
      // Never let a「直达 ↗」click also bubble into the card's own jump.
      event.stopPropagation()
      const kind = actionElement?.dataset.focusKind === 'chat' ? 'chat' : 'worker'
      openWorkerFocus({
        kind,
        chatId: actionElement?.dataset.chatId || undefined,
        botId: actionElement?.dataset.botId || undefined,
        terminalId: actionElement?.dataset.terminalId || undefined,
        nodeId: actionElement?.dataset.nodeId || undefined,
        dispatchId: actionElement?.dataset.dispatchId || undefined,
        botName: actionElement?.dataset.botName || undefined,
        workspaceId: actionElement?.dataset.workspaceId || undefined,
      })
      return
    }
    if (action === 'focus-chat') {
      const chatId = actionElement?.dataset.chatId
      const botId = actionElement?.dataset.botId
      if (chatId) openChat(chatId, botId || null)
      return
    }
    if (action === 'finish-card') {
      const cardId = actionElement?.dataset.cardId
      if (cardId) void moveToDone(cardId)
      return
    }
    if (action === 'load-more-done') {
      doneVisibleLimit += DONE_PAGE_SIZE
      renderColumns()
      return
    }
    if (action === 'onboarding-refresh') {
      void refreshOnboardingBots()
      return
    }
    if (action === 'onboarding-retry') {
      void retryOnboardingCli()
      return
    }
    if (action === 'onboarding-save') {
      void saveOnboarding()
      return
    }
  }

  const card = target?.closest<HTMLElement>('.tf-card')
  if (card && !target?.closest('button')) {
    const cardId = card.dataset.cardId
    const found = snapshot?.cards.find((candidate) => candidate.cardId === cardId)
    if (found && !found.todo) activateCard(found)
  }
})

document.addEventListener('keydown', (event) => {
  if (denyModal) {
    const action = denyModalKeyAction(event.key, denyModal.busy)
    if (action === 'close') {
      event.preventDefault()
      closeDenyModal()
      return
    }
    if (action === 'block-escape') {
      event.preventDefault()
      return
    }
    if (action === 'trap') {
      const dialog = denyModalRoot.querySelector<HTMLElement>('.tf-deny-dialog')
      trapFocus(dialog ?? denyModalRoot, event)
      return
    }
    return
  }
  if (todoModal) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!todoBusy) closeTodoModal()
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void submitTodo()
      return
    }
    if (event.key === 'Tab') {
      trapFocus(todoModalRoot, event)
      return
    }
    return
  }
  if (needsYouDrawer.isOpen()) {
    // The review drawer owns Escape and focus while it is open, so the board's card shortcuts and
    // Enter/space activation can never fire underneath it.
    if (event.key === 'Escape') {
      event.preventDefault()
      needsYouDrawer.close()
      return
    }
    if (event.key === 'Tab') {
      trapFocus(needsYouRoot, event)
      return
    }
    return
  }
  if (event.key !== 'Enter' && event.key !== ' ') return
  // A key pressed inside a card's own button/input must activate that control, not open the card.
  if ((event.target as HTMLElement | null)?.closest('button, input, textarea, select, a')) return
  const card = (event.target as HTMLElement | null)?.closest<HTMLElement>('.tf-card')
  if (!card) return
  event.preventDefault()
  const found = snapshot?.cards.find((candidate) => candidate.cardId === card.dataset.cardId)
  if (found && !found.todo) activateCard(found)
})

// Todo modal interactions: it lives outside the board, so it gets its own delegated listeners.
todoModalRoot.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  const roleElement = target?.closest<HTMLElement>('[data-role]')
  const role = roleElement?.dataset.role
  if (role === 'todo-close' || role === 'todo-cancel') {
    if (!todoBusy) closeTodoModal()
    return
  }
  // Clicking the blank backdrop must NOT close the create/edit todo modal: only the explicit close
  // / cancel buttons, Esc, or a successful submit close it (protects unsaved input from misclicks).
})

// Enable / disable the primary button live, mirror typed values into the modal state (so a poll
// never loses them) and reveal the "required" hint on blur.
todoModalRoot.addEventListener('input', (event) => {
  const target = event.target as HTMLElement | null
  const role = target?.dataset.role
  if (role === 'todo-title-input') {
    if (todoModal) todoModal.title = (target as HTMLInputElement).value
    const validation = todoModalRoot.querySelector<HTMLElement>('[data-role="todo-validation"]')
    if (validation && (target as HTMLInputElement).value.trim().length > 0) validation.classList.add('tf-hidden')
    updateTodoSubmitState()
    return
  }
  if (role === 'todo-desc-input' && todoModal) {
    todoModal.description = (target as HTMLTextAreaElement).value
  }
})

todoModalRoot.addEventListener('focusout', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.dataset.role !== 'todo-title-input') return
  if ((target as HTMLInputElement).value.trim().length === 0) {
    todoModalRoot.querySelector<HTMLElement>('[data-role="todo-validation"]')?.classList.remove('tf-hidden')
  }
})

todoModalRoot.addEventListener('submit', (event) => {
  event.preventDefault()
  void submitTodo()
})

todoModalRoot.addEventListener('change', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.dataset.role === 'todo-bot-select' && todoModal) {
    todoModal.targetBot = (target as HTMLSelectElement).value
  }
  if (target?.dataset.role === 'todo-project-select' && todoModal) {
    todoModal.project = resolveModalTodoProject((target as HTMLSelectElement).value)
  }
})

toastElement.addEventListener('click', (event) => {
  const role = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-role]')?.dataset.role
  if (role === 'toast-close') {
    hideToast()
    return
  }
  if (role === 'toast-action') {
    const action = toastAction
    hideToast()
    action?.()
  }
})

searchInput.addEventListener('input', () => {
  // View state must be saved immediately (no debounce); only the repaint is debounced.
  query = searchInput.value
  viewStateTouched.query = true
  saveViewState(true)
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    doneVisibleLimit = DONE_PAGE_SIZE
    renderColumns()
    renderNote()
  }, 120)
})

repoFilter.addEventListener('change', () => {
  repoFilterValue = repoFilter.value
  viewStateTouched.repoFilterValue = true
  saveViewState(true)
  doneVisibleLimit = DONE_PAGE_SIZE
  renderColumns()
  renderNote()
})

collapseToggle.addEventListener('change', () => {
  collapseOld = collapseToggle.checked
  viewStateTouched.collapseOld = true
  saveViewState(true)
  doneVisibleLimit = DONE_PAGE_SIZE
  renderColumns()
  renderNote()
})

// 「已完成」auto-load: scrolling near the bottom of the done column loads the next page. The scroll
// event does not bubble, so it is captured on the columns container. The「加载更多」button stays as a
// stable fallback for keyboard / short lists.
columns.addEventListener(
  'scroll',
  (event) => {
    const body = event.target as HTMLElement | null
    if (body?.dataset?.laneBody) {
      viewStateTouched.scrollTop = true
      captureColumnScrollTops()
      saveViewState(true)
    }
    if (body?.dataset?.laneBody !== 'done') return
    if (!snapshot) return
    // O(1) guard first: only filter/sort the done lane when the column is actually near its end.
    if (!shouldLoadMoreOnScroll(body.scrollTop, body.clientHeight, body.scrollHeight)) return
    const filtered = (snapshot.cards ?? []).filter((card) => card.lane === 'done').filter(matches)
    const page = paginateDoneCards(filtered, doneVisibleLimit)
    if (!page.hasMore) return
    doneVisibleLimit += DONE_PAGE_SIZE
    renderColumns()
  },
  true,
)

refreshButton.addEventListener('click', () => void refreshNow())
settingsButton.addEventListener('click', () => {
  drawer.open('board')
})
watchdogPill.addEventListener('click', () => {
  watchdogDrawer.open(watchdogPill)
})
orchestratorPill.addEventListener('click', () => {
  drawer.open('board')
})
// The save button follows the orchestrator pick: it stays disabled until one is chosen, without
// rebuilding the card (which would drop focus out of an in-progress orca path).
// Keep the picks and the save button in step with the selects without rebuilding the card (which
// would drop focus out of an in-progress orca path).
columns.addEventListener('change', (event) => {
  const target = event.target as HTMLElement | null
  const field = target?.dataset.onboarding
  if (field !== 'orchestrator' && field !== 'closeout') return
  if (!onboardingPick) return
  const value = (target as HTMLSelectElement).value
  if (field === 'orchestrator') onboardingPick.orchestrator = value
  else onboardingPick.closeout = value
  const button = columns.querySelector<HTMLButtonElement>('[data-action="onboarding-save"]')
  if (button) button.disabled = onboardingBusy || onboardingPick.orchestrator.trim().length === 0
})

orca.plugin.on('taskflow.snapshot', (next) => {
  lastPushAt = Date.now()
  adoptSnapshot(next)
  loading = false
  const key = snapshotSignature(next)
  // The snapshot push and the first-paint `load()` often carry the same content: render once, not twice.
  if (key === lastRenderedSignature) return
  lastRenderedSignature = key
  render()
})

orca.plugin.on('taskflow.cleanupProgress', () => {
  void load()
})

// Pause every infinite CSS animation and stop the poll while the board is hidden; on return, drop the
// pause class and pull the latest cached snapshot at once (the content-key guard skips a no-op repaint).
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    document.documentElement.classList.add('tf-paused')
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  } else {
    document.documentElement.classList.remove('tf-paused')
    void load()
  }
})

// Keep the anchor document's session alive so Orca keeps sending theme and document updates; the
// board itself never edits the file. A missing/throwing host document getter or session method must
// never block render/load.
try {
  const doc = orca.document as unknown as {
    session?: (input: Record<string, never>) => unknown
  } | null | undefined
  if (doc && typeof doc.session === 'function') {
    const pending = doc.session.call(doc, {})
    if (pending && typeof (pending as Promise<unknown>).then === 'function') {
      void Promise.resolve(pending).catch(() => null)
    }
  }
} catch {
  // Optional host session probe; the board still works without it.
}

ensureT4Styles()
readViewStateOnLoad()
void load()
