// The glue: binds the pure state machine to the Orca frame. Nothing here decides layout; it only
// translates DOM events into actions, runs worker requests and keeps object URLs alive exactly as
// long as the DOM that shows them.
import type { OrcaFrameApi } from 'orca/frame'
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { AvatarDescriptor, BotListItem, MetaFieldDiff, SyncDirection, SyncJobEnvelope } from '../shared/types.ts'
import type {
  ConfigForm,
  DiffTab,
  DirectionScope,
  DuplicateResolvePayload,
  FileCategory,
  FormErrors,
  PanelAction,
  PanelState,
} from './state.ts'
import {
  UNSYNCED_PAGE_SIZE,
  createInitialState,
  hasFormErrors,
  listAvatarKey,
  reduce,
  selectCleanupGate,
  selectDuplicateActionSummary,
  selectDuplicateResolvedNotice,
  selectDuplicateSubmitGate,
  selectManualPort,
  selectResidueCleanGate,
  selectResidueCleanedNotice,
  selectSubmitGate,
  validateConfigForm,
  validateHeaderRows,
} from './state.ts'
import { describeError } from './errors.ts'
import { renderPanel, setRoutesViewState } from './render.ts'
import { renderRouteConflicts } from './routes-view.ts'
import type { RouteSyncState } from '../core/worker-routes-sync.ts'
let routeState: RouteSyncState = { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null }
let routeChoices: Record<string, 'local' | 'remote' | 'skip'> = Object.create(null)
let routeConflictOpen = false
let routeResolveBusy = false
let routeResolveError = ''

const SOUL_PAGE_SIZE = 20
const FILE_SEARCH_DEBOUNCE_MS = 320
const JOB_POLL_MS = 900
const LONG_JOB_TIMEOUT_MS = 120_000
/** Four avatar requests at a time: enough to fill a list quickly, few enough to stay polite. */
const LIST_AVATAR_CONCURRENCY = 4

type JobKind = 'refresh' | 'apply' | 'publish' | 'delete-remote' | 'conflict' | 'duplicate' | 'residue'
type JobLike = SyncJobEnvelope
type ApplyResult = { hotAppliedCount?: number; remotePushedSha?: string | null; queuedColdOpsCount?: number; warnings?: string[] }

const frame = (globalThis as { orca?: OrcaFrameApi }).orca
const root = document.getElementById('app')

let state: PanelState = createInitialState()
/** `kind` is null for a job resumed from bootstrap: its kind is not part of the envelope. */
let activeJob: { jobId: string; kind: JobKind | null } | null = null
let localJobsAwaiting = 0
let bootstrapInFlight: Promise<void> | null = null
let bootstrapPending: { initial: boolean } | null = null
let pollTimer: number | null = null
let fileSearchTimer: number | null = null
const finishedJobs = new Set<string>()
/** Object URLs of the open diff's avatar panes. Released as soon as the diff closes. */
const avatarUrls = new Map<string, string>()
/** Object URLs of the Bot list, keyed by avatar content; they outlive any diff view. */
const listAvatarUrls = new Map<string, string>()
const listAvatarQueue: (() => Promise<void>)[] = []
const listAvatarInFlight = new Set<string>()
let listAvatarRunning = 0
/** Guards scope edits against a slow response overwriting a newer one. */
let scopeRequestId = 0
/** The control that opened whichever modal is open; focus returns to it when it closes. */
let modalTrigger: HTMLElement | null = null
/** The same control's stable `data-focus-key`, which survives the re-render that destroys the node. */
let modalTriggerKey: string | null = null
let noticeTimer: number | null = null
let modalWasOpen = false

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function ask<K extends keyof PluginRequests>(
  name: K,
  input?: PluginRequestInput<K>,
  options?: { timeoutMs?: number },
): Promise<PluginRequestOutput<K>> {
  if (!frame) return Promise.reject(new Error('Orca 面板 API 不可用'))
  const call = frame.plugin.request as unknown as (
    requestName: K,
    requestInput?: PluginRequestInput<K>,
    requestOptions?: { timeoutMs?: number },
  ) => Promise<PluginRequestOutput<K>>
  return call(name, input, options)
}

function dispatch(action: PanelAction): void {
  state = reduce(state, action)
  // Leaving the diff frees only the diff's own object URLs; the list keeps its avatars.
  if (!state.diff) releaseDiffAvatarUrls()
  render()
  if (
    action.type === 'bootstrap/loaded' ||
    action.type === 'bots/replaced' ||
    // Enabling a Bot replaces the list too: the new cards need their avatars just as much.
    action.type === 'pending/replaced'
  ) {
    pruneListAvatarUrls()
    queueListAvatars()
  }
}

function releaseDiffAvatarUrls(): void {
  for (const url of avatarUrls.values()) URL.revokeObjectURL(url)
  avatarUrls.clear()
}

function revokeListAvatarUrls(): void {
  for (const url of listAvatarUrls.values()) URL.revokeObjectURL(url)
  listAvatarUrls.clear()
  listAvatarQueue.length = 0
  listAvatarInFlight.clear()
}

function publishListAvatarUrls(): void {
  dispatch({ type: 'avatar/list-urls', urls: Object.fromEntries(listAvatarUrls) })
}

function setListAvatarUrl(key: string, url: string | null): void {
  const previous = listAvatarUrls.get(key)
  if (previous && previous !== url) URL.revokeObjectURL(previous)
  if (url) listAvatarUrls.set(key, url)
  else listAvatarUrls.delete(key)
  publishListAvatarUrls()
}

/** Drops the object URLs of avatars no longer in the list; a Bot that kept its avatar keeps its URL. */
function pruneListAvatarUrls(): void {
  const keep = new Set<string>()
  for (const bot of state.bots) {
    const key = listAvatarKey(bot.identityKey, bot.presence, bot.avatar)
    if (key) keep.add(key)
  }
  let changed = false
  for (const key of [...listAvatarUrls.keys()]) {
    if (keep.has(key)) continue
    const url = listAvatarUrls.get(key)
    if (url) URL.revokeObjectURL(url)
    listAvatarUrls.delete(key)
    changed = true
  }
  if (changed) publishListAvatarUrls()
}

function pumpListAvatars(): void {
  while (listAvatarRunning < LIST_AVATAR_CONCURRENCY && listAvatarQueue.length > 0) {
    const task = listAvatarQueue.shift()
    if (!task) return
    listAvatarRunning += 1
    void task().finally(() => {
      listAvatarRunning -= 1
      pumpListAvatars()
    })
  }
}

function queueListAvatars(): void {
  for (const bot of state.bots) {
    const key = listAvatarKey(bot.identityKey, bot.presence, bot.avatar)
    if (!key || listAvatarUrls.has(key) || listAvatarInFlight.has(key)) continue
    listAvatarInFlight.add(key)
    listAvatarQueue.push(async () => {
      try {
        const url = await fetchListAvatarUrl(bot)
        if (!url) return
        // The list may have been replaced or pruned while the request was in flight: drop the orphan.
        const stillWanted =
          listAvatarInFlight.has(key) &&
          state.bots.some(
            (entry) => listAvatarKey(entry.identityKey, entry.presence, entry.avatar) === key,
          )
        if (!stillWanted) {
          URL.revokeObjectURL(url)
          return
        }
        setListAvatarUrl(key, url)
      } catch {
        // An avatar that cannot be read is not an error worth failing the list over.
      } finally {
        listAvatarInFlight.delete(key)
      }
    })
  }
  pumpListAvatars()
}

function modalFocusables(modal: HTMLElement): HTMLElement[] {
  return Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getClientRects().length > 0,
  )
}

/**
 * Keeps the restart dialog a real modal: the background is inert and hidden from assistive tech,
 * focus enters the dialog when it opens and returns to the trigger when it closes.
 */
function syncModalFocus(): void {
  if (!root) return
  const modal = root.querySelector<HTMLElement>('.bs-modal')
  const background = root.querySelector<HTMLElement>('.bs-app')
  if (modal) {
    modalWasOpen = true
    if (background) {
      background.setAttribute('inert', '')
      background.setAttribute('aria-hidden', 'true')
    }
    if (!modal.contains(document.activeElement)) {
      const target =
        modal.querySelector<HTMLElement>('[data-autofocus="true"]') ?? modalFocusables(modal)[0] ?? modal
      target.focus()
    }
    return
  }
  if (background) {
    background.removeAttribute('inert')
    background.removeAttribute('aria-hidden')
  }
  // Restore focus only on the open -> closed transition; every other render must leave the
  // user's focus alone, or typing in the search box would jump to the restart button.
  if (!modalWasOpen) return
  modalWasOpen = false
  // `render()` rebuilt the DOM, so the trigger element itself is gone; its stable focus key is what
  // brings focus back to the button that opened the dialog.
  const restored = findFocusKey(root, modalTriggerKey)
  if (restored) restored.focus()
  else if (modalTrigger && document.contains(modalTrigger)) modalTrigger.focus()
  else root.querySelector<HTMLElement>('[data-action="restart-open"]')?.focus()
  modalTrigger = null
  modalTriggerKey = null
}

function findFocusKey(container: HTMLElement, key: string | null): HTMLElement | null {
  if (!key) return null
  for (const element of Array.from(container.querySelectorAll<HTMLElement>('[data-focus-key]'))) {
    if (element.dataset.focusKey === key) return element
  }
  return null
}

function focusKeyOf(element: Element | null): string | null {
  if (!(element instanceof HTMLElement)) return null
  return element.dataset.focusKey ?? null
}

function render(): void {
  if (!root) return
  const active = document.activeElement
  const key = focusKeyOf(active)
  const input = active instanceof HTMLInputElement ? active : null
  const selectionStart = input && input.type !== 'number' ? input.selectionStart : null
  const selectionEnd = input && input.type !== 'number' ? input.selectionEnd : null
  const scrollY = window.scrollY
  setRoutesViewState(routeState)
  root.innerHTML = routeConflictOpen ? renderRouteConflicts(routeState, routeChoices, routeResolveBusy, routeResolveError) : renderPanel(state)
  if (key) {
    const next = findFocusKey(root, key)
    // Buttons can carry a focus key too: toggling a header's visibility must not drop focus.
    if (next) {
      next.focus()
      if (next instanceof HTMLInputElement && selectionStart !== null && selectionEnd !== null) {
        try {
          next.setSelectionRange(selectionStart, selectionEnd)
        } catch {
          // number and email inputs reject selection ranges; focus is enough
        }
      }
    }
  }
  window.scrollTo({ top: scrollY })
  syncToastOffset()
  syncModalFocus()
}

/**
 * Keeps the toast above the sticky commit bar at any viewport: the bar's height depends on how many
 * stats and how long the button label is, so it is measured rather than guessed.
 */
function syncToastOffset(): void {
  if (!root) return
  const commit = root.querySelector<HTMLElement>('.bs-commit')
  const offset = commit ? Math.ceil(commit.getBoundingClientRect().height) + 6 : 64
  document.documentElement.style.setProperty('--bs-toast-offset', `${offset}px`)
}

function notice(tone: 'info' | 'success' | 'warning' | 'danger', text: string): void {
  dispatch({ type: 'notice', notice: { tone, text } })
  if (noticeTimer !== null) {
    window.clearTimeout(noticeTimer)
    noticeTimer = null
  }
  // Success and info toasts fade on their own; warnings and errors stay until dismissed.
  if (tone === 'success' || tone === 'info') {
    noticeTimer = window.setTimeout(() => {
      noticeTimer = null
      dispatch({ type: 'notice', notice: null })
    }, 4000)
  }
}

async function runOnceBootstrap(initial: boolean): Promise<void> {
  try {
    const bootstrap = await ask('sync.getBootstrap', undefined)
    dispatch({ type: 'bootstrap/loaded', bootstrap })
    if (!initial) dispatch({ type: 'error', error: null })
    // A job started before this panel was (re)opened keeps reporting progress in the worker; pick
    // the polling back up instead of showing a frozen bar or a stale "running" state.
    const running = bootstrap.activeJob
    if (
      running &&
      running.status === 'running' &&
      activeJob?.jobId !== running.jobId &&
      !finishedJobs.has(running.jobId)
    ) {
      startPolling(null, running.jobId)
    }
  } catch (error) {
    if (initial) dispatch({ type: 'bootstrap/failed', message: describeError(error).message })
    else dispatch({ type: 'error', error: { ...describeError(error), retry: 'bootstrap' } })
  }
}

function loadBootstrap(initial: boolean): Promise<void> {
  if (bootstrapInFlight) {
    bootstrapPending = { initial: (bootstrapPending?.initial ?? false) || initial }
    return bootstrapInFlight
  }
  bootstrapInFlight = (async () => {
    try {
      await runOnceBootstrap(initial)
      while (bootstrapPending) {
        const next = bootstrapPending
        bootstrapPending = null
        await runOnceBootstrap(next.initial)
      }
    } finally {
      bootstrapInFlight = null
      bootstrapPending = null
    }
  })()
  return bootstrapInFlight
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer)
    pollTimer = null
  }
}

function startPolling(kind: JobKind | null, jobId: string): void {
  stopPolling()
  activeJob = { jobId, kind }
  const tick = async (): Promise<void> => {
    pollTimer = null
    try {
      const job = await ask('sync.getJobStatus', { jobId })
      if (job.status === 'running') {
        dispatch({
          type: 'job/progress',
          jobId,
          ...(job.phase ? { phase: job.phase } : {}),
          ...(job.percent !== undefined ? { percent: job.percent } : {}),
          ...(job.message ? { message: job.message } : {}),
        })
        pollTimer = window.setTimeout(tick, JOB_POLL_MS)
        return
      }
      await settleJob(kind, job)
    } catch (error) {
      stopPolling()
      dispatch({ type: 'job/finished', jobId, status: 'failed', message: describeError(error).message })
      dispatch({ type: 'error', error: describeError(error) })
      if (kind === 'duplicate') {
        // The poll itself failed, so nothing confirmed a rollback: the view must ask the person to
        // verify instead of promising the remote is untouched.
        dispatch({ type: 'duplicate/error', message: describeError(error).message, rolledBack: false })
      }
      if (kind === 'residue') {
        dispatch({ type: 'residue/clean-failed', message: describeError(error).message, rolledBack: false })
      }
    }
  }
  pollTimer = window.setTimeout(tick, JOB_POLL_MS)
}

async function settleJob(kind: JobKind | null, job: JobLike): Promise<void> {
  if (finishedJobs.has(job.jobId)) return
  finishedJobs.add(job.jobId)
  stopPolling()
  activeJob = null
  dispatch({ type: 'job/finished', jobId: job.jobId, status: job.status === 'done' ? 'done' : 'failed' })
  if (job.status !== 'done') {
    const failure = job.error ?? { code: undefined, message: job.message ?? '同步任务失败' }
    if (kind === 'duplicate') {
      // The duplicate view owns its own error bar: it promises the rollback and offers a retry.
      dispatch({ type: 'duplicate/error', message: failure.message, rolledBack: job.error?.rolledBack === true })
      return
    }
    if (kind === 'residue') {
      dispatch({ type: 'residue/clean-failed', message: failure.message, rolledBack: job.error?.rolledBack === true })
      return
    }
    dispatch({
      type: 'error',
      error: { code: failure.code, message: failure.message, hint: describeError({ code: failure.code }).hint },
    })
    if (kind === 'apply') dispatch({ type: 'diff/submitting', submitting: false })
    return
  }
  if (kind === 'duplicate') {
    const result = job.result as DuplicateResolvePayload | undefined
    const identityKey = state.duplicate?.identityKey ?? null
    const removedCount = result?.removedDirs.length ?? 0
    const remaining = result?.remainingLocalDuplicates ?? 0
    dispatch({ type: 'duplicate/submitting', submitting: false })
    await loadBootstrap(false)
    if (result?.nextView === 'diff' && identityKey) await openDiff(identityKey)
    else dispatch({ type: 'duplicate/close' })
    // One toast, not two: a success toast that a warning immediately overwrote would hide the fact
    // that the cleanup did land. With local copies left the duplicate lock is still on.
    const resolved = selectDuplicateResolvedNotice(removedCount, remaining)
    notice(resolved.tone, resolved.text)
    return
  }
  if (kind === 'apply') {
    const result = job.result as ApplyResult | undefined
    const appliedIdentityKey = state.diff?.identityKey ?? null
    try {
      await loadBootstrap(false)
    } finally {
      if (!appliedIdentityKey || state.diff?.identityKey === appliedIdentityKey) {
        dispatch({ type: 'diff/submitting', submitting: false })
      }
    }
    if (appliedIdentityKey && state.diff?.identityKey === appliedIdentityKey) closeDiff()
    const hot = result?.hotAppliedCount ?? 0
    const pushed = result?.remotePushedSha ? '已推送远端' : '未产生远端提交'
    const cold = result?.queuedColdOpsCount ?? 0
    notice('success', `已应用所选变更：热生效 ${hot} 项 · ${pushed} · 待重启 ${cold} 项。`)
    if (result?.warnings && result.warnings.length > 0) {
      notice('warning', result.warnings.join('；'))
    }
    return
  }
  if (kind === 'residue') {
    const result = job.result as { removed?: string[]; bots?: BotListItem[] } | undefined
    const identityKey = state.diff?.identityKey ?? null
    const removed = result?.removed ?? []
    dispatch({ type: 'residue/cleaned', removed, ...(result?.bots ? { bots: result.bots } : {}) })
    const cleanedNotice = selectResidueCleanedNotice(removed.length)
    notice(cleanedNotice.tone, cleanedNotice.text)
    await loadBootstrap(false)
    if (identityKey && state.diff?.identityKey === identityKey) await loadOverview(identityKey)
    return
  }
  const messages: Record<JobKind, string> = {
    refresh: '已刷新远端与本机差异。',
    apply: '已应用所选变更。',
    publish: '已把本机 Bot 发布到远端仓库。',
    'delete-remote': '已从远端仓库移除该 Bot。',
    conflict: '已重新拉取远端最新状态。',
    duplicate: '已清理多余云端副本。',
    residue: '云端旧副本已清理，本机文件已保留。',
  }
  notice('success', kind ? messages[kind] : '后台同步任务已完成。')
  await loadBootstrap(false)
}

async function runJob(
  kind: JobKind,
  run: () => Promise<JobLike>,
  label: string,
): Promise<void> {
  dispatch({ type: 'error', error: null })
  localJobsAwaiting += 1
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    localJobsAwaiting -= 1
  }
  try {
    dispatch({ type: 'job/started', job: { jobId: `${kind}-pending`, status: 'running', message: label }, awaiting: true })
    const job = await run()
    dispatch({
      type: 'job/started',
      job: {
        jobId: job.jobId,
        status: job.status,
        ...(job.phase ? { phase: job.phase } : {}),
        ...(job.percent !== undefined ? { percent: job.percent } : {}),
        ...(job.message ? { message: job.message } : {}),
      },
    })
    if (job.status === 'running') {
      startPolling(kind, job.jobId)
      release()
      return
    }
    const settled = settleJob(kind, job)
    release()
    await settled
  } catch (error) {
    release()
    stopPolling()
    dispatch({ type: 'job/finished', jobId: `${kind}-pending`, status: 'failed' })
    const described = describeError(error)
    if (kind === 'duplicate') {
      dispatch({ type: 'duplicate/error', message: described.message, rolledBack: false })
      return
    }
    if (kind === 'residue') {
      dispatch({ type: 'residue/clean-failed', message: described.message, rolledBack: false })
      return
    }
    dispatch({ type: 'error', error: { ...described, retry: kind === 'refresh' ? 'refresh' : undefined } })
    if (kind === 'apply') dispatch({ type: 'diff/submitting', submitting: false })
  } finally {
    release()
  }
}

async function refresh(forceFetch: boolean): Promise<void> {
  await runJob('refresh', () => ask('sync.refresh', { forceFetch }), '正在刷新远端与本机差异…')
}

function releaseAvatarUrls(identityKey: string): void {
  for (const side of ['local', 'remote'] as const) {
    const key = `${identityKey}:${side}`
    const url = avatarUrls.get(key)
    if (url) {
      URL.revokeObjectURL(url)
      avatarUrls.delete(key)
    }
  }
}

async function fetchUploadAvatarUrl(identityKey: string, side: 'local' | 'remote'): Promise<string | null> {
  const first = await ask('diff.getAvatarChunk', { identityKey, side, chunkIndex: 0 })
  if (!first.available || !first.base64Chunk) return null
  const parts = [first.base64Chunk]
  const total = first.totalChunks ?? 1
  for (let index = 1; index < total; index += 1) {
    const next = await ask('diff.getAvatarChunk', { identityKey, side, chunkIndex: index })
    if (!next.available || !next.base64Chunk) return null
    parts.push(next.base64Chunk)
  }
  const binary = atob(parts.join(''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return URL.createObjectURL(new Blob([bytes], { type: first.mimeType ?? 'image/png' }))
}

function mascotIdOf(value: string | null): string | null {
  if (!value) return null
  const id = value.includes(':') ? value.slice(value.indexOf(':') + 1) : value
  return id.length > 0 ? id : null
}

/** Orca's own Mascot SVG, fetched as text and shown through a blob URL: never spliced into markup. */
async function fetchMascotUrl(avatar: AvatarDescriptor): Promise<string | null> {
  const mascotId = mascotIdOf(avatar.value)
  if (!mascotId) return null
  const answer = await ask('avatar.getMascotSvg', { mascotId, color: avatar.color })
  if (!answer.available || typeof answer.svg !== 'string' || answer.svg.length === 0) return null
  return URL.createObjectURL(new Blob([answer.svg], { type: answer.mimeType ?? 'image/svg+xml' }))
}

async function fetchAvatarUrl(
  identityKey: string,
  side: 'local' | 'remote',
  avatar: AvatarDescriptor,
): Promise<string | null> {
  if (avatar.kind === 'mascot') return fetchMascotUrl(avatar)
  if (avatar.kind !== 'upload') return null
  return fetchUploadAvatarUrl(identityKey, side)
}

/** One list card's avatar; the cache key is computed from the same descriptor by `state.ts`. */
async function fetchListAvatarUrl(bot: BotListItem): Promise<string | null> {
  if (bot.avatar.kind === 'mascot') return fetchMascotUrl(bot.avatar)
  if (bot.avatar.kind !== 'upload') return null
  return fetchUploadAvatarUrl(bot.identityKey, bot.presence === 'remote-only' ? 'remote' : 'local')
}

async function loadAvatarSide(identityKey: string, side: 'local' | 'remote'): Promise<void> {
  const avatar = state.diff?.identityKey === identityKey ? state.diff.avatar[side] : null
  if (!avatar) return
  dispatch({ type: 'diff/avatar-loading', side, loading: true })
  try {
    const url = await fetchAvatarUrl(identityKey, side, avatar)
    if (state.diff?.identityKey !== identityKey) {
      if (url) URL.revokeObjectURL(url)
      return
    }
    const key = `${identityKey}:${side}`
    const previous = avatarUrls.get(key)
    if (previous) URL.revokeObjectURL(previous)
    if (url) avatarUrls.set(key, url)
    else avatarUrls.delete(key)
    dispatch({ type: 'diff/avatar-url', side, url })
  } catch (error) {
    dispatch({ type: 'diff/avatar-loading', side, loading: false, error: describeError(error).message })
  }
}

async function loadOverview(identityKey: string): Promise<void> {
  dispatch({ type: 'diff/loading', loading: true })
  try {
    const overview = await ask('diff.getOverview', {
      identityKey,
      soulHunkOffset: 0,
      soulHunkLimit: SOUL_PAGE_SIZE,
      fileLimit: state.diff?.files.limit ?? 50,
    })
    dispatch({ type: 'diff/overview', overview })
    releaseAvatarUrls(identityKey)
    const avatarKinds: AvatarDescriptor['kind'][] = ['upload', 'mascot']
    if (avatarKinds.includes(overview.avatar.local.kind)) void loadAvatarSide(identityKey, 'local')
    if (avatarKinds.includes(overview.avatar.remote.kind)) void loadAvatarSide(identityKey, 'remote')
  } catch (error) {
    dispatch({ type: 'diff/failed', message: describeError(error).message })
  }
}

async function openDiff(identityKey: string): Promise<void> {
  const bot = state.bots.find((entry) => entry.identityKey === identityKey)
  if (!bot) return
  dispatch({
    type: 'diff/open',
    identityKey,
    name: bot.name,
    specialty: bot.specialty ?? bot.description ?? null,
  })
  await loadOverview(identityKey)
}

function closeDiff(): void {
  const identityKey = state.diff?.identityKey
  if (identityKey) releaseAvatarUrls(identityKey)
  dispatch({ type: 'diff/close' })
}

async function loadDuplicateOverview(identityKey: string): Promise<void> {
  dispatch({ type: 'duplicate/loading', loading: true })
  try {
    const overview = await ask('duplicate.getOverview', { identityKey })
    if (state.duplicate?.identityKey !== identityKey) return
    dispatch({ type: 'duplicate/overview', overview })
    await loadDuplicateCompare()
  } catch (error) {
    if (state.duplicate?.identityKey !== identityKey) return
    dispatch({ type: 'duplicate/failed', message: describeError(error).message })
  }
}

async function openDuplicate(identityKey: string): Promise<void> {
  const bot = state.bots.find((entry) => entry.identityKey === identityKey)
  if (!bot) return
  dispatch({ type: 'duplicate/open', identityKey, name: bot.name })
  await loadDuplicateOverview(identityKey)
}

function closeDuplicate(): void {
  dispatch({ type: 'duplicate/close' })
}

/** Compare whatever the two selects currently name; a stale answer is dropped. */
async function loadDuplicateCompare(): Promise<void> {
  const duplicate = state.duplicate
  if (!duplicate || !duplicate.leftCopyId || !duplicate.rightCopyId) return
  const identityKey = duplicate.identityKey
  const leftCopyId = duplicate.leftCopyId
  const rightCopyId = duplicate.rightCopyId
  dispatch({ type: 'duplicate/compare-loading', loading: true })
  try {
    const result = await ask('duplicate.compare', { identityKey, leftCopyId, rightCopyId })
    const current = state.duplicate
    if (!current || current.identityKey !== identityKey) return
    if (current.leftCopyId !== leftCopyId || current.rightCopyId !== rightCopyId) return
    dispatch({ type: 'duplicate/compare', compare: result })
  } catch (error) {
    // A slow answer for an abandoned selection must not overwrite the current comparison.
    const current = state.duplicate
    if (!current || current.identityKey !== identityKey) return
    if (current.leftCopyId !== leftCopyId || current.rightCopyId !== rightCopyId) return
    dispatch({ type: 'duplicate/compare-failed', message: describeError(error).message })
  }
}

function toggleDuplicateExpand(copyId: string): void {
  const duplicate = state.duplicate
  if (!duplicate || !copyId) return
  dispatch({
    type: 'duplicate/expand',
    copyId,
    expanded: duplicate.expandedCopyIds[copyId] !== true,
  })
}

async function submitDuplicate(): Promise<void> {
  const duplicate = state.duplicate
  if (!duplicate) return
  const gate = selectDuplicateSubmitGate(state)
  if (!gate.ok) {
    notice('warning', gate.reason ?? '当前不能执行清理')
    return
  }
  const summary = selectDuplicateActionSummary(state)
  const keepCopyId = summary.keepCopyId
  if (!keepCopyId || summary.removeRemoteDirs.length === 0) return
  // Flip the button and clear the previous error before the request starts; waiting for the job
  // envelope leaves the click looking ignored during a slow push.
  dispatch({ type: 'duplicate/submitting', submitting: true })
  await runJob(
    'duplicate',
    () =>
      ask(
        'duplicate.resolveRemote',
        {
          identityKey: duplicate.identityKey,
          keepCopyId,
          removeRemoteDirs: summary.removeRemoteDirs,
        },
        { timeoutMs: LONG_JOB_TIMEOUT_MS },
      ),
    '正在清理多余云端副本并推送…',
  )
}

async function loadMoreSoul(): Promise<void> {
  const diff = state.diff
  if (!diff || diff.soul.loadingMore) return
  dispatch({ type: 'diff/soul-more', loading: true })
  try {
    const overview = await ask('diff.getOverview', {
      identityKey: diff.identityKey,
      soulHunkOffset: diff.soul.hunks.length,
      soulHunkLimit: SOUL_PAGE_SIZE,
      fileLimit: diff.files.limit,
    })
    dispatch({
      type: 'diff/soul-page',
      offset: diff.soul.hunks.length,
      hunks: overview.soul.hunks,
      totalHunks: overview.soul.totalHunks,
    })
  } catch (error) {
    dispatch({ type: 'diff/soul-more', loading: false })
    notice('danger', describeError(error).message)
  }
}

async function loadFilePage(offset: number, overrides?: { category?: FileCategory; query?: string }): Promise<void> {
  const diff = state.diff
  if (!diff) return
  dispatch({ type: 'diff/file-page-loading', loading: true })
  try {
    const page = await ask('diff.getFilePage', {
      identityKey: diff.identityKey,
      offset,
      limit: diff.files.limit,
      category: overrides?.category ?? diff.files.category,
      query: overrides?.query ?? diff.files.query,
    })
    dispatch({ type: 'diff/file-page', page })
  } catch (error) {
    dispatch({ type: 'diff/file-page-loading', loading: false })
    notice('danger', describeError(error).message)
  }
}

function scheduleFilePage(): void {
  if (fileSearchTimer !== null) window.clearTimeout(fileSearchTimer)
  fileSearchTimer = window.setTimeout(() => {
    fileSearchTimer = null
    void loadFilePage(0)
  }, FILE_SEARCH_DEBOUNCE_MS)
}

async function togglePreview(relPath: string): Promise<void> {
  const diff = state.diff
  if (!diff) return
  if (diff.files.expanded[relPath]) {
    dispatch({ type: 'diff/preview-toggle', relPath })
    return
  }
  dispatch({ type: 'diff/preview-loading', relPath })
  try {
    const preview = await ask('diff.getFilePreview', { identityKey: diff.identityKey, relPath })
    dispatch({ type: 'diff/preview', relPath, preview })
  } catch (error) {
    dispatch({ type: 'diff/preview-failed', relPath, message: describeError(error).message })
  }
}

// ---------------------------------------------------------------- sync scope, unsynced, residue, 2A cleanup

function applyScopeRule(
  action: Extract<PanelAction, { type: 'scope/include' | 'scope/exclude' | 'scope/reset' }>,
): void {
  const before = state.diff?.scope
  if (!before || !before.available) return
  const signature = (scope: { include: string[]; exclude: string[] }): string =>
    `${JSON.stringify(scope.include)}|${JSON.stringify(scope.exclude)}`
  const previous = signature(before)
  dispatch(action)
  const after = state.diff?.scope
  if (!after || !after.available) return
  // A local validation error leaves the rules untouched: no request to send.
  if (signature(after) === previous) return
  void saveScope()
}

async function saveScope(): Promise<void> {
  const diff = state.diff
  if (!diff || !diff.scope.available) return
  const identityKey = diff.identityKey
  const include = [...diff.scope.include]
  const exclude = [...diff.scope.exclude]
  const requestId = ++scopeRequestId
  try {
    const result = await ask('scope.set', { identityKey, include, exclude })
    if (requestId !== scopeRequestId || state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'scope/saved', scope: result.scope, summary: result.summary, bots: result.bots })
    await loadOverview(identityKey)
  } catch (error) {
    if (requestId !== scopeRequestId || state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'scope/failed', message: describeError(error).message })
  }
}

async function loadUnsyncedPage(path: string, offset: number): Promise<void> {
  const diff = state.diff
  if (!diff) return
  const identityKey = diff.identityKey
  dispatch({ type: 'unsynced/detail-loading', path, offset })
  try {
    const page = await ask('scope.getUnsyncedPage', {
      identityKey,
      ...(path ? { path } : {}),
      offset,
      limit: UNSYNCED_PAGE_SIZE,
    })
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'unsynced/detail-page', path, page })
  } catch (error) {
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'unsynced/detail-failed', path, message: describeError(error).message })
  }
}

function toggleUnsyncedDetail(path: string): void {
  const diff = state.diff
  if (!diff || !path) return
  if (diff.unsynced.detail?.path === path) {
    dispatch({ type: 'unsynced/detail-close' })
    return
  }
  void loadUnsyncedPage(path, 0)
}

function openResidueConfirm(paths: string[]): void {
  dispatch({ type: 'residue/confirm-open', paths })
}

function submitResidueClean(paths: string[]): void {
  const diff = state.diff
  if (!diff || !diff.residue.available) return
  if (paths.length === 0) return
  if (state.job?.status === 'running' || diff.residue.submitting) return
  const identityKey = diff.identityKey
  dispatch({ type: 'residue/submitting', submitting: true, paths })
  void runJob(
    'residue',
    () =>
      ask(
        'residue.clean',
        { identityKey, paths, confirm: true },
        { timeoutMs: LONG_JOB_TIMEOUT_MS },
      ),
    '正在清理云端旧副本并推送…',
  )
}

async function includeResiduePath(path: string): Promise<void> {
  const diff = state.diff
  if (!diff || !path) return
  const identityKey = diff.identityKey
  dispatch({ type: 'residue/including', path, including: true })
  try {
    const result = await ask('residue.include', { identityKey, paths: [path] })
    if (state.diff?.identityKey !== identityKey) return
    dispatch({
      type: 'residue/included',
      path,
      scope: result.scope,
      summary: result.summary,
      bots: result.bots,
    })
    notice('success', `已保留云端旧副本并纳入同步范围：${path}。`)
    await loadOverview(identityKey)
  } catch (error) {
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'residue/include-failed', path, message: describeError(error).message })
  }
}

async function cleanLocalOldCopy(path: string): Promise<void> {
  const diff = state.diff
  if (!diff || !path) return
  const gate = selectCleanupGate(state, path)
  if (!gate.ok) {
    notice('warning', gate.reason ?? '当前不能清理本机旧副本')
    return
  }
  const identityKey = diff.identityKey
  dispatch({ type: 'cleanup/submitting', path, submitting: true })
  try {
    const result = await ask('cleanup.cleanLocal', { identityKey, path, confirm: true })
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'cleanup/cleaned', path, removed: result.removed, bots: result.bots })
    notice('success', result.removed ? `已清理本机旧副本：${path}。` : `本机旧副本已不存在：${path}。`)
    await loadBootstrap(false)
    if (state.diff?.identityKey === identityKey) await loadOverview(identityKey)
  } catch (error) {
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'cleanup/failed', path, message: describeError(error).message })
  }
}

async function keepLocalOldCopy(path: string): Promise<void> {
  const diff = state.diff
  if (!diff || !path) return
  const item = diff.cleanup.items.find((entry) => entry.prompt.path === path)
  if (!item || item.submitting) return
  const identityKey = diff.identityKey
  const cleanupId = item.prompt.cleanupId
  dispatch({ type: 'cleanup/submitting', path, submitting: true })
  try {
    const result = await ask('cleanup.keepLocal', { identityKey, path, cleanupId })
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'cleanup/kept', path, bots: result.bots })
    notice('info', `已保留本机文件，不再提示：${path}。`)
    await loadBootstrap(false)
  } catch (error) {
    if (state.diff?.identityKey !== identityKey) return
    dispatch({ type: 'cleanup/failed', path, message: describeError(error).message })
  }
}

async function submitSelection(): Promise<void> {
  const diff = state.diff
  if (!diff) return
  const gate = selectSubmitGate(state)
  if (!gate.ok) {
    notice('warning', gate.reason ?? '当前不能提交所选变更')
    return
  }
  const manualPort = selectManualPort(state)
  dispatch({ type: 'diff/submitting', submitting: true })
  await runJob(
    'apply',
    () =>
      ask(
        'sync.applyDiffSelection',
        {
          identityKey: diff.identityKey,
          soulChoices: diff.soul.choices,
          fileChoices: diff.fileChoices,
          metaChoices: diff.meta.choices as Record<MetaFieldDiff['field'], SyncDirection>,
          avatarChoice: diff.avatar.choice,
          mcpChoices: diff.mcp.choices,
          ...(diff.scope.available ? { scopeChoices: diff.scope.direction } : {}),
          ...(manualPort === null ? {} : { manualMagpiePort: manualPort }),
        },
        { timeoutMs: LONG_JOB_TIMEOUT_MS },
      ),
    '正在应用所选变更…',
  )
}

async function setBotEnabled(identityKey: string, enabled: boolean, confirmDelete: boolean): Promise<void> {
  try {
    const result = await ask('sync.setBotEnabled', {
      identityKey,
      enabled,
      ...(confirmDelete ? { confirmDelete: true } : {}),
    })
    dispatch({ type: 'pending/replaced', pendingOps: result.pendingOps, bots: result.bots })
    dispatch({ type: 'delete/expand', identityKey: null })
    if (result.warnings.length > 0) notice('warning', result.warnings.join('；'))
    else if (enabled) notice('success', '已加入待创建队列，安全重启后在本机生效。')
    else notice('success', '已加入删除队列，安全重启后从本机移除。')
  } catch (error) {
    dispatch({ type: 'error', error: describeError(error) })
  }
}

async function publishLocalBot(identityKey: string): Promise<void> {
  await runJob(
    'publish',
    () => ask('sync.publishLocalBot', { identityKey }, { timeoutMs: LONG_JOB_TIMEOUT_MS }),
    '正在发布到远端仓库…',
  )
}

async function deleteRemoteBot(identityKey: string): Promise<void> {
  dispatch({ type: 'remote-delete/expand', identityKey: null })
  await runJob(
    'delete-remote',
    () =>
      ask('sync.deleteRemoteBot', { identityKey, confirmDeleteRemote: true }, { timeoutMs: LONG_JOB_TIMEOUT_MS }),
    '正在从远端仓库移除…',
  )
}

async function resolveConflict(): Promise<void> {
  await runJob(
    'conflict',
    () => ask('sync.resolveConflict', { strategy: 'reset-to-remote' }, { timeoutMs: LONG_JOB_TIMEOUT_MS }),
    '正在重新拉取远端最新状态…',
  )
}

async function openHeadersForBot(identityKey: string): Promise<void> {
  dispatch({ type: 'headers/loading', identityKey })
  try {
    const result = await ask('mcp.getSyncHeaders', { identityKey })
    dispatch({
      type: 'headers/open',
      identityKey: result.identityKey,
      botName: result.botName,
      servers: result.servers,
    })
  } catch (error) {
    dispatch({ type: 'headers/close' })
    dispatch({ type: 'error', error: describeError(error) })
  }
}

/** From the MCP tab: the list is already in hand, so no request is needed to open it. */
function openHeadersForDiff(serverName: string): void {
  const diff = state.diff
  if (!diff) return
  dispatch({
    type: 'headers/open',
    identityKey: diff.identityKey,
    botName: diff.name,
    servers: diff.mcp.localHttpServers,
    activeServer: serverName,
  })
}

async function saveHeaders(): Promise<void> {
  const sync = state.syncHeaders
  if (!sync.open || sync.saving) return
  const validation = validateHeaderRows(sync.rows)
  if (!validation.valid) {
    dispatch({ type: 'headers/error', message: validation.formError ?? '请先修正标红的请求头' })
    return
  }
  const identityKey = sync.identityKey
  const serverName = sync.activeServer
  dispatch({ type: 'headers/saving', saving: true })
  try {
    const result = await ask('mcp.saveSyncHeaders', {
      identityKey,
      serverName,
      headers: validation.headers,
    })
    dispatch({ type: 'headers/saved', headers: result.headers, bots: result.bots })
    notice('success', `已保存「${serverName}」的同步请求头，Orca 读取后会导入本机凭据库。`)
    if (state.diff?.identityKey === identityKey) await loadOverview(identityKey)
  } catch (error) {
    dispatch({ type: 'headers/error', message: describeError(error).message })
  }
}

async function cancelPendingOp(opId: string): Promise<void> {
  try {
    const result = await ask('pending.cancel', { opId })
    dispatch({ type: 'pending/replaced', pendingOps: result.pendingOps, bots: result.bots })
    notice('success', '已撤销该项待应用变更。')
  } catch (error) {
    dispatch({ type: 'error', error: describeError(error) })
  }
}

async function dismissResult(): Promise<void> {
  dispatch({ type: 'result/dismissed' })
  try {
    await ask('pending.dismissLastResult', undefined)
  } catch {
    // the banner is already hidden locally; a failed acknowledgement is not worth a callout
  }
}

async function triggerSafeRestart(): Promise<void> {
  if (!state.restart.confirmed) return
  dispatch({ type: 'restart/launching', launching: true, message: null })
  try {
    const result = await ask('pending.triggerSafeRestart', { confirm: true })
    dispatch({ type: 'restart/launching', launching: false })
    dispatch({ type: 'restart/close' })
    notice(
      'success',
      `已启动安全重启 helper（PID ${result.helperPid}），${result.opCount} 项变更将在 Orca 重启后生效。`,
    )
  } catch (error) {
    dispatch({ type: 'restart/launching', launching: false, message: describeError(error).message })
  }
}

async function testConnection(): Promise<void> {
  const form = state.form
  const errors = validateConfigForm(form)
  if (hasFormErrors(errors)) {
    dispatch({ type: 'form/errors', errors })
    dispatch({ type: 'form/notice', notice: { tone: 'danger', text: '请先修正表单中标红的字段。' } })
    return
  }
  dispatch({ type: 'connection/testing', testing: true })
  try {
    const result = await ask('config.testConnection', {
      owner: form.owner,
      repo: form.repo,
      branch: form.branch,
      ...(form.token.trim() ? { token: form.token.trim() } : {}),
    })
    dispatch({ type: 'connection/result', result })
  } catch (error) {
    dispatch({
      type: 'connection/result',
      result: { ok: false, message: describeError(error).message },
    })
  }
}

async function saveConfig(clearToken: boolean): Promise<void> {
  const form = state.form
  // Clearing the stored token is a security action: an incomplete owner/repo must never block it.
  const errors: FormErrors = clearToken
    ? { owner: null, repo: null, branch: null, folder: null }
    : validateConfigForm(form)
  if (hasFormErrors(errors)) {
    dispatch({ type: 'form/errors', errors })
    dispatch({ type: 'form/notice', notice: { tone: 'danger', text: '请先修正表单中标红的字段。' } })
    return
  }
  dispatch({ type: 'form/saving', saving: true })
  try {
    const result = await ask('config.save', {
      owner: form.owner,
      repo: form.repo,
      branch: form.branch,
      folder: form.folder,
      ...(clearToken ? { clearToken: true } : {}),
      ...(!clearToken && form.token.trim() ? { token: form.token.trim() } : {}),
    })
    dispatch({ type: 'form/saved', config: result.config, tokenConfigured: result.tokenConfigured })
    dispatch({ type: 'form/saving', saving: false })
    dispatch({
      type: 'form/notice',
      notice: {
        tone: 'success',
        ...(clearToken ? { title: '已清除' } : {}),
        text: clearToken ? '已清除本机保存的令牌。' : '同步仓库配置已保存。',
      },
    })
    if (clearToken) return
    const configured = result.config.owner.length > 0 && result.config.repo.length > 0
    if (configured) {
      dispatch({ type: 'view/open', view: 'list' })
      await refresh(true)
    }
  } catch (error) {
    dispatch({ type: 'form/saving', saving: false })
    dispatch({ type: 'form/notice', notice: { tone: 'danger', text: describeError(error).message } })
  }
}

function handleRetry(kind: string | undefined): void {
  dispatch({ type: 'error', error: null })
  if (kind === 'diff') {
    const identityKey = state.diff?.identityKey
    if (identityKey) void loadOverview(identityKey)
    return
  }
  if (kind === 'refresh') {
    void refresh(true)
    return
  }
  void loadBootstrap(true)
}

function onToggleBot(target: HTMLInputElement): void {
  const identityKey = target.dataset.id ?? ''
  const bot = state.bots.find((entry) => entry.identityKey === identityKey)
  if (!bot) return
  if (target.checked) {
    if (bot.pendingOpKind === 'delete-bot' && bot.pendingOpId) {
      void cancelPendingOp(bot.pendingOpId)
      return
    }
    if (bot.presence === 'remote-only' && bot.pendingOpKind !== 'create-bot') {
      void setBotEnabled(identityKey, true, false)
      return
    }
    render()
    return
  }
  render()
  if (bot.pendingOpKind === 'create-bot' && bot.pendingOpId) {
    void cancelPendingOp(bot.pendingOpId)
    return
  }
  if (bot.presence === 'local-only' || bot.presence === 'both') {
    dispatch({ type: 'delete/expand', identityKey })
  }
}

function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null
  // Clicking the dimmed area outside the card is a cancel; while a save is in flight it is ignored,
  // exactly like the ✕ and 取消 buttons.
  if (target?.classList.contains('bs-modal')) {
    if (state.syncHeaders.open && !state.syncHeaders.saving) dispatch({ type: 'headers/close' })
    return
  }
  const element = target?.closest<HTMLElement>('[data-action]')
  if (!element) return
  const action = element.dataset.action ?? ''
  const id = element.dataset.id ?? ''
  switch (action) {
    case 'routes-refresh':
      void ask('routes.refresh').then(next => { routeState = next; render() }).catch(error => { routeState.message = describeError(error).message; render() })
      break
    case 'routes-enable':
      void ask('routes.enable', { confirmed: true, target: state.config }).then((next) => { routeState = next; render() }).catch((error) => { routeState.message = describeError(error).message; render() })
      break
    case 'routes-disable':
      void ask('routes.disable').then((next) => { routeState = next; render() }).catch((error) => { routeState.message = describeError(error).message; render() })
      break
    case 'routes-conflicts':
      routeConflictOpen = true; routeChoices = Object.create(null); routeResolveBusy = false; routeResolveError = ''; render()
      break
    case 'routes-back':
      if (!routeResolveBusy) { routeConflictOpen = false; routeResolveError = ''; render() }
      break
    case 'route-choice': {
      const profile = element.dataset.profile ?? ''
      routeChoices[profile] = (element.dataset.choice ?? 'skip') as 'local' | 'remote' | 'skip'
      render()
      break
    }
    case 'routes-apply':
    case 'routes-apply-retry':
      if (routeResolveBusy || !routeState.conflicts.length || routeState.conflicts.some(({ profile }) => !['local', 'remote'].includes(routeChoices[profile]))) break
      routeResolveBusy = true
      routeResolveError = ''
      render()
      void ask('routes.resolve', { choices: routeChoices }).then((next) => { routeState = next; routeConflictOpen = false; routeResolveBusy = false; routeResolveError = ''; routeChoices = Object.create(null); render() }).catch((error) => { routeResolveBusy = false; routeResolveError = describeError(error).message; render() })
      break
    case 'refresh':
      void refresh(true)
      break
    case 'settings':
      dispatch({ type: 'view/open', view: 'onboarding' })
      break
    case 'back-to-list':
      dispatch({ type: 'view/open', view: 'list' })
      break
    case 'filter':
      dispatch({ type: 'filter', filter: (element.dataset.filter ?? 'all') as PanelState['filter'] })
      break
    case 'view-diff':
      void openDiff(id)
      break
    case 'resolve-duplicate':
      void openDuplicate(id)
      break
    case 'duplicate-back':
      closeDuplicate()
      break
    case 'duplicate-reload':
      if (state.duplicate) void openDuplicate(state.duplicate.identityKey)
      break
    case 'duplicate-expand':
      toggleDuplicateExpand(id)
      break
    case 'duplicate-tab':
      dispatch({ type: 'duplicate/tab', tab: (element.dataset.tab ?? 'soul') as 'soul' | 'files' })
      break
    case 'duplicate-confirm':
      void submitDuplicate()
      break
    case 'back':
      closeDiff()
      break
    case 'tab':
      dispatch({ type: 'diff/tab', tab: (element.dataset.tab ?? 'soul') as DiffTab })
      break
    case 'direction':
      dispatch({
        type: 'diff/direction',
        scope: (element.dataset.scope ?? 'soul') as DirectionScope,
        id: element.dataset.id ?? '',
        direction: (element.dataset.direction ?? 'skip') as SyncDirection,
      })
      break
    case 'meta-direction':
      dispatch({
        type: 'diff/meta-direction',
        field: (element.dataset.id ?? 'agent') as MetaFieldDiff['field'],
        direction: (element.dataset.direction ?? 'skip') as SyncDirection,
      })
      break
    case 'avatar-direction':
      dispatch({
        type: 'diff/avatar-direction',
        direction: (element.dataset.direction ?? 'skip') as SyncDirection,
      })
      break
    case 'preset':
      dispatch({ type: 'diff/preset', preset: (element.dataset.preset ?? 'skip') as SyncDirection })
      break
    case 'soul-more':
      void loadMoreSoul()
      break
    case 'file-category':
      dispatch({ type: 'diff/file-filter', category: (element.dataset.category ?? 'all') as FileCategory })
      void loadFilePage(0, { category: (element.dataset.category ?? 'all') as FileCategory })
      break
    case 'file-page':
      void loadFilePage(Number(element.dataset.offset ?? '0'))
      break
    case 'preview-toggle':
      void togglePreview(element.dataset.path ?? '')
      break
    case 'scope-toggle':
      dispatch({ type: 'scope/toggle' })
      break
    case 'scope-include':
      applyScopeRule({ type: 'scope/include', path: state.diff?.scope.draft ?? '' })
      break
    case 'scope-exclude':
      applyScopeRule({ type: 'scope/exclude', path: element.dataset.path ?? '' })
      break
    case 'scope-reset':
      applyScopeRule({ type: 'scope/reset', path: element.dataset.path ?? '' })
      break
    case 'scope-direction':
      dispatch({
        type: 'scope/direction',
        direction: (element.dataset.direction ?? 'skip') as SyncDirection,
      })
      break
    case 'unsynced-toggle':
      dispatch({ type: 'unsynced/toggle' })
      break
    case 'unsynced-detail':
      toggleUnsyncedDetail(element.dataset.path ?? '')
      break
    case 'unsynced-detail-page':
      void loadUnsyncedPage(element.dataset.path ?? '', Number(element.dataset.offset ?? '0'))
      break
    case 'unsynced-include':
      applyScopeRule({ type: 'scope/include', path: element.dataset.path ?? '' })
      break
    case 'residue-include':
      void includeResiduePath(element.dataset.path ?? '')
      break
    case 'residue-clean':
      openResidueConfirm([element.dataset.path ?? ''])
      break
    case 'residue-clean-all':
      openResidueConfirm(state.diff?.residue.groups.map((group) => group.path) ?? [])
      break
    case 'residue-cancel':
      dispatch({ type: 'residue/confirm-close' })
      break
    case 'residue-confirm': {
      const gate = selectResidueCleanGate(state)
      if (!gate.ok) {
        notice('warning', gate.reason ?? '当前不能清理云端旧副本')
        break
      }
      submitResidueClean(state.diff?.residue.confirmPaths ?? [])
      break
    }
    case 'residue-retry': {
      const error = state.diff?.residue.error
      if (error && error.retryPaths.length > 0) submitResidueClean(error.retryPaths)
      break
    }
    case 'cleanup-clean-open':
      dispatch({ type: 'cleanup/confirm-open', path: element.dataset.path ?? '' })
      break
    case 'cleanup-cancel':
      dispatch({ type: 'cleanup/confirm-close', path: element.dataset.path ?? '' })
      break
    case 'cleanup-confirm':
      void cleanLocalOldCopy(element.dataset.path ?? '')
      break
    case 'cleanup-keep':
      void keepLocalOldCopy(element.dataset.path ?? '')
      break
    case 'submit':
      void submitSelection()
      break
    case 'restart-open':
      modalTrigger = element
      modalTriggerKey = element.dataset.focusKey ?? null
      dispatch({ type: 'restart/open' })
      break
    case 'headers-open':
      modalTrigger = element
      modalTriggerKey = element.dataset.focusKey ?? null
      openHeadersForDiff(id)
      break
    case 'headers-open-bot':
      modalTrigger = element
      modalTriggerKey = element.dataset.focusKey ?? null
      void openHeadersForBot(id)
      break
    case 'headers-close':
      dispatch({ type: 'headers/close' })
      break
    case 'headers-select':
      dispatch({ type: 'headers/select', serverName: id })
      break
    case 'headers-add':
      dispatch({ type: 'headers/add' })
      break
    case 'header-remove':
      dispatch({ type: 'headers/remove', index: Number(element.dataset.index ?? '-1') })
      break
    case 'header-reveal': {
      const index = Number(element.dataset.index ?? '-1')
      const row = state.syncHeaders.rows[index]
      if (row) dispatch({ type: 'headers/reveal', index, reveal: !row.reveal })
      break
    }
    case 'headers-save':
      void saveHeaders()
      break
    case 'restart-close':
      dispatch({ type: 'restart/close' })
      break
    case 'restart-confirm':
      void triggerSafeRestart()
      break
    case 'cancel-op':
      void cancelPendingOp(element.dataset.op ?? '')
      break
    case 'dismiss-result':
      void dismissResult()
      break
    case 'resolve-conflict':
      void resolveConflict()
      break
    case 'dismiss-conflict':
      dispatch({ type: 'conflict/dismiss' })
      break
    case 'delete-confirm':
      void setBotEnabled(id, false, true)
      break
    case 'delete-cancel':
      dispatch({ type: 'delete/expand', identityKey: null })
      break
    case 'remote-delete-open':
      dispatch({ type: 'remote-delete/expand', identityKey: id })
      break
    case 'remote-delete-confirm':
      void deleteRemoteBot(id)
      break
    case 'remote-delete-cancel':
      dispatch({ type: 'remote-delete/expand', identityKey: null })
      break
    case 'publish':
      void publishLocalBot(id)
      break
    case 'enable-pull':
      void setBotEnabled(id, true, false)
      break
    case 'test-connection':
      void testConnection()
      break
    case 'save-config':
      void saveConfig(false)
      break
    case 'clear-token':
      void saveConfig(true)
      break
    case 'error-retry':
      handleRetry(element.dataset.retry)
      break
    case 'reload':
      dispatch({ type: 'bootstrap/loading' })
      void loadBootstrap(true)
      break
    case 'notice-close':
      if (noticeTimer !== null) {
        window.clearTimeout(noticeTimer)
        noticeTimer = null
      }
      dispatch({ type: 'notice', notice: null })
      break
    default:
      break
  }
}

function onInput(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const action = target.dataset.action ?? ''
  if (action === 'field') {
    dispatch({ type: 'form/field', field: (target.dataset.field ?? 'owner') as keyof ConfigForm, value: target.value })
    return
  }
  if (action === 'search') {
    dispatch({ type: 'query', query: target.value })
    return
  }
  if (action === 'file-search') {
    dispatch({ type: 'diff/file-filter', query: target.value })
    scheduleFilePage()
    return
  }
  if (action === 'scope-draft') {
    dispatch({ type: 'scope/draft', value: target.value })
    return
  }
  if (action === 'manual-port') {
    dispatch({ type: 'diff/manual-port', value: target.value })
    return
  }
  if (action === 'header-key') {
    dispatch({ type: 'headers/key', index: Number(target.dataset.index ?? '-1'), value: target.value })
    return
  }
  if (action === 'header-value') {
    dispatch({ type: 'headers/value', index: Number(target.dataset.index ?? '-1'), value: target.value })
  }
}

function onChange(event: Event): void {
  const target = event.target
  if (target instanceof HTMLSelectElement) {
    const action = target.dataset.action ?? ''
    if (action === 'duplicate-select') {
      dispatch({
        type: 'duplicate/compare-select',
        side: target.dataset.side === 'left' ? 'left' : 'right',
        copyId: target.value,
      })
      void loadDuplicateCompare()
    }
    return
  }
  if (!(target instanceof HTMLInputElement)) return
  const action = target.dataset.action ?? ''
  if (action === 'toggle-bot') {
    onToggleBot(target)
    return
  }
  if (action === 'restart-confirmed') {
    dispatch({ type: 'restart/confirmed', confirmed: target.checked })
    return
  }
  if (action === 'duplicate-confirmed') {
    dispatch({ type: 'duplicate/confirmed', confirmed: target.checked })
    return
  }
  if (action === 'residue-confirmed') {
    dispatch({ type: 'residue/confirmed', confirmed: target.checked })
    return
  }
  if (action === 'cleanup-confirmed') {
    dispatch({
      type: 'cleanup/confirmed',
      path: target.dataset.path ?? '',
      confirmed: target.checked,
    })
    return
  }
  if (action === 'duplicate-keep') {
    dispatch({ type: 'duplicate/keep', copyId: target.dataset.id ?? '' })
    void loadDuplicateCompare()
  }
}

function applyTheme(scheme: 'light' | 'dark'): void {
  const html = document.documentElement
  html.classList.toggle('dark', scheme === 'dark')
  html.classList.toggle('light', scheme === 'light')
  html.dataset.theme = scheme
}

function wireEvents(): void {
  if (!frame) return
  const refreshRoutes = async (): Promise<void> => {
    try {
      routeState = await ask('routes.getState')
      routeChoices = Object.create(null)
      routeResolveError = ''
      render()
    } catch (error) {
      routeState.message = describeError(error).message
      render()
    }
  }
  void refreshRoutes()
  frame.plugin.on('routes.stateChanged', (payload) => { routeState = payload; if (payload.status !== 'conflict') routeResolveError = ''; render() })
  frame.on('theme', (payload) => applyTheme(payload.colorScheme))
  frame.plugin.on('sync.progress', (payload) => {
    dispatch({
      type: 'job/progress',
      jobId: payload.jobId,
      phase: payload.phase,
      ...(payload.percent !== undefined ? { percent: payload.percent } : {}),
      ...(payload.message ? { message: payload.message } : {}),
    })
  })
  frame.plugin.on('sync.jobCompleted', (payload) => {
    const job = payload
    if (!job || typeof job.jobId !== 'string') return
    if (activeJob && activeJob.jobId === job.jobId) {
      void settleJob(activeJob.kind, job)
      return
    }
    if (job.status !== 'running' && localJobsAwaiting === 0 && !finishedJobs.has(job.jobId)) {
      void loadBootstrap(false)
    }
  })
  frame.plugin.on('sync.stateChanged', (payload) => {
    dispatch({ type: 'state/changed', lastSyncAt: payload.lastSyncAt })
  })
}

function start(): void {
  if (!root) return
  if (!frame) {
    state = { ...createInitialState(), phase: 'failed', fatal: 'Orca 面板 API 不可用，请重新打开该面板。' }
    render()
    return
  }
  const scheme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  applyTheme(scheme)
  wireEvents()
  root.addEventListener('click', onClick)
  root.addEventListener('input', onInput)
  root.addEventListener('change', onChange)
  // Escape works wherever focus is, and Tab is trapped inside whichever dialog is open.
  document.addEventListener('keydown', (event) => {
    const modalOpen = state.restart.open || state.syncHeaders.open
    if (event.key === 'Escape' && modalOpen) {
      event.preventDefault()
      // A save in flight must not be cancelled by a stray key: the request would still land.
      if (state.syncHeaders.open) {
        if (!state.syncHeaders.saving) dispatch({ type: 'headers/close' })
      } else {
        dispatch({ type: 'restart/close' })
      }
      return
    }
    if (event.key !== 'Tab' || !modalOpen || !root) return
    const modal = root.querySelector<HTMLElement>('.bs-modal')
    if (!modal) return
    const focusables = modalFocusables(modal)
    if (focusables.length === 0) {
      event.preventDefault()
      modal.focus()
      return
    }
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || !modal.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !modal.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  })
  window.addEventListener('pagehide', () => {
    releaseDiffAvatarUrls()
    revokeListAvatarUrls()
    stopPolling()
  })
  render()
  void loadBootstrap(true)
}

start()
