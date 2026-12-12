// The right-docked panel: one orchestrator session's local relation tree. No overview, no tabs —
// the root chat, its downstream bots, their workers and the code context underneath, plus the two
// jump actions the design offers (focus a node, open the full board).
import {
  LANE_TITLES,
  type DriftAlert,
  type LaneId,
  type SessionNode,
  type Snapshot,
  type WorkerNode,
  type WorktreeNode,
} from '../protocol.ts'
import { mountSettingsDrawer } from '../ui/drawer.ts'
import { mountWatchdogDrawer } from '../ui/watchdog-drawer.ts'
import {
  escapeHtml,
  formatDuration,
  itemStatusLabel,
  laneChipClass,
  laneDotClass,
  relativeTime,
} from '../ui/format.ts'
import { icon } from '../ui/icons.ts'

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Task Flow panel: #${id} is missing`)
  return element as T
}

const select = must<HTMLSelectElement>('session-select')
const chevron = must('session-chevron')
const settingsButton = must<HTMLButtonElement>('open-settings')
const openBoardButton = must<HTMLButtonElement>('open-board')
const driftBanner = must('drift-banner')
const errorBanner = must('error-banner')
const main = must('panel-main')
const syncStatus = must('sync-status')
const refreshButton = must<HTMLButtonElement>('manual-refresh')
const drawerRoot = must('drawer-root')
const watchdogRoot = must('watchdog-drawer-root')
const watchdogPill = must<HTMLButtonElement>('watchdog-pill')
const toastElement = must('toast')

chevron.innerHTML = icon('chevron-down', 16)
settingsButton.innerHTML = icon('settings', 16)
refreshButton.innerHTML = icon('refresh', 14)

let snapshot: Snapshot | null = null
let loading = true
let syncing = false
let error: string | null = null
let lastSyncAt = 0
let timer: ReturnType<typeof setTimeout> | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

const drawer = mountSettingsDrawer(drawerRoot, {
  snapshot: () => snapshot,
  background: document.querySelector<HTMLElement>('.tf-panel') ?? undefined,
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
  background: document.querySelector<HTMLElement>('.tf-panel') ?? undefined,
  onWatchdog: (watchdog) => {
    if (snapshot) snapshot = { ...snapshot, watchdog }
    renderWatchdogPill()
  },
  onJump: ({ chatId }) => {
    if (chatId) void openNode(chatId)
  },
})

/** The「巡检 N」pill stays out of the top bar entirely while the scan finds nothing. */
function renderWatchdogPill(): void {
  const watchdog = snapshot?.watchdog
  const total = watchdog?.enabled ? watchdog.counts.total : 0
  if (!watchdog || total === 0) {
    watchdogPill.classList.add('tf-hidden')
    watchdogPill.innerHTML = ''
    watchdogPill.removeAttribute('title')
    return
  }
  const critical = watchdog.counts.critical
  watchdogPill.className = `tf-watchdog-pill ${critical > 0 ? 'tf-watchdog-pill--danger' : 'tf-watchdog-pill--warning'}`
  watchdogPill.innerHTML = `${icon('warning', 12)}<span>巡检 ${total}</span>`
  const title = `健康巡检：${critical} 项红线 · ${total - critical} 项待处置（点击查看）`
  watchdogPill.title = title
  watchdogPill.setAttribute('aria-label', title)
}

function showToast(message: string, ms = 3000): void {
  if (toastTimer) clearTimeout(toastTimer)
  toastElement.textContent = message
  toastElement.classList.remove('tf-hidden')
  toastTimer = setTimeout(() => {
    toastElement.classList.add('tf-hidden')
  }, ms)
}

type SessionState = { label: string; dot: string; text: string }

/** The one state the design's dot column shows for a session: closed > working > blocked > planned > idle. */
function sessionState(node: SessionNode): SessionState {
  if (node.closed) return { label: 'Closed', dot: 'tf-dot--idle', text: 'tf-muted' }
  if (node.workers.some((worker) => worker.active)) {
    return { label: 'Working', dot: 'tf-dot--success tf-pulse', text: 'tf-success' }
  }
  if (
    node.workers.some((worker) => worker.state === 'blocked' || worker.state === 'failed') ||
    node.items.some((item) => item.status === 'blocked')
  ) {
    return { label: 'Blocked', dot: 'tf-dot--danger', text: 'tf-danger' }
  }
  if (node.items.some((item) => item.status === 'planned')) {
    return { label: 'Planned', dot: 'tf-dot--planned', text: 'tf-planned' }
  }
  return { label: 'Idle', dot: 'tf-dot--idle', text: 'tf-muted' }
}

const ITEM_PRIORITY = ['blocked', 'needs_you', 'in_progress', 'waiting', 'planned']

function primaryItem(node: SessionNode): { number: number | null; status: string } | null {
  const open = node.items.filter((item) => item.status !== 'done' && item.status !== 'cancelled')
  const pool = open.length > 0 ? open : node.items
  if (pool.length === 0) return null
  const ranked = [...pool].sort((left, right) => {
    const leftRank = ITEM_PRIORITY.indexOf(left.status)
    const rightRank = ITEM_PRIORITY.indexOf(right.status)
    return (leftRank < 0 ? 99 : leftRank) - (rightRank < 0 ? 99 : rightRank)
  })
  const item = ranked[0]!
  return { number: item.number, status: item.status }
}

function workerLabel(worker: WorkerNode): string {
  const parts = [worker.agent && worker.agent !== 'unknown' ? worker.agent : 'agent']
  if (worker.model) parts.push(worker.model)
  const elapsed = formatDuration(worker.elapsedMs)
  if (elapsed !== '—') parts.push(elapsed)
  return parts.join(' · ')
}

function workerBadge(worker: WorkerNode): string {
  if (worker.state === 'blocked' || worker.state === 'failed') {
    return `<span class="tf-chip tf-chip--danger tf-label-sm">已阻塞</span>`
  }
  if (worker.state === 'waiting') return `<span class="tf-chip tf-label-sm">等待</span>`
  return ''
}

function workerRow(worker: WorkerNode, chatId: string): string {
  const target = worker.chatId ?? chatId
  const highlighted = snapshot?.focus.highlightedNodeId === `worker:${worker.dispatchId}`
  return `
    <div class="tf-tree__item">
      <span class="tf-tree__elbow tf-tree__elbow--worker"></span>
      <div class="tf-worker${highlighted ? ' is-highlighted' : ''}" role="treeitem" tabindex="0" data-chat-id="${escapeHtml(target)}" aria-label="Worker ${escapeHtml(workerLabel(worker))}">
        <div class="tf-worker__main">
          <span class="tf-dot ${worker.active ? 'tf-dot--success tf-pulse' : worker.state === 'blocked' || worker.state === 'failed' ? 'tf-dot--danger' : 'tf-dot--idle'}"></span>
          <span class="tf-worker__label${worker.active ? '' : ' tf-muted'}" title="${escapeHtml(workerLabel(worker))}">${escapeHtml(workerLabel(worker))}</span>
        </div>
        <div class="tf-bot__side">
          ${workerBadge(worker)}
          <button class="tf-icon-btn tf-jump" type="button" data-action="focus" data-chat-id="${escapeHtml(target)}" title="聚焦跳转" aria-label="聚焦跳转到该 Worker 会话">
            ${icon('arrow-right', 15)}
          </button>
        </div>
      </div>
    </div>
  `
}

function botNode(node: SessionNode, nested: boolean): string {
  const state = sessionState(node)
  const item = primaryItem(node)
  const chip = item
    ? `<span class="tf-item-chip">${item.number !== null ? `#${item.number} · ` : ''}${escapeHtml(itemStatusLabel(item.status))}</span>`
    : ''
  const name = node.botName ?? node.chatTitle
  const workers = node.workers.map((worker) => workerRow(worker, node.chatId)).join('')
  const children = node.children.map((child) => botNode(child, true)).join('')
  const highlighted = snapshot?.focus.highlightedNodeId === `session:${node.chatId}`
  const nestedContent =
    workers || children
      ? `<div class="tf-tree tf-tree--nested" role="group">${workers}${children}</div>`
      : ''
  return `
    <div class="tf-tree__item">
      <span class="tf-tree__elbow ${nested ? 'tf-tree__elbow--nested-bot' : 'tf-tree__elbow--bot'}"></span>
      <div class="tf-bot${highlighted ? ' is-highlighted' : ''}" role="treeitem" tabindex="0" data-chat-id="${escapeHtml(node.chatId)}" aria-label="${escapeHtml(`${name} ${state.label}`)}">
        <div class="tf-bot__main">
          <span class="tf-dot tf-dot--7 ${state.dot}"></span>
          <span class="tf-bot__name tf-title-sm" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
          <span class="tf-bot__state ${state.text}">${escapeHtml(state.label)}</span>
        </div>
        <div class="tf-bot__side">
          ${chip}
          <button class="tf-icon-btn tf-jump" type="button" data-action="focus" data-chat-id="${escapeHtml(node.chatId)}" title="聚焦跳转" aria-label="聚焦跳转到 ${escapeHtml(name)}">
            ${icon('arrow-right', 15)}
          </button>
        </div>
      </div>
      ${nestedContent}
    </div>
  `
}

function worktreeBadges(worktree: WorktreeNode): string {
  const badges: string[] = []
  if (worktree.pr) {
    badges.push(
      `<span class="tf-chip tf-chip--md tf-chip--success tf-mono-sm"><span class="tf-dot tf-dot--success"></span>PR ${escapeHtml(worktree.pr)}</span>`,
    )
  }
  if (worktree.isDirty || worktree.aheadCount > 0) {
    const files = `${worktree.changedFiles.length} files modified`
    const ahead = worktree.aheadCount > 0 ? ` · ${worktree.aheadCount} unpushed` : ''
    badges.push(`<span class="tf-chip tf-chip--md tf-chip--warning tf-mono-sm">${escapeHtml(files + ahead)}</span>`)
  } else if (worktree.hasUpstream) {
    badges.push(`<span class="tf-chip tf-chip--md tf-mono-sm">工作区干净</span>`)
  }
  return badges.join('')
}

function projectSection(tree: Snapshot['tree']): string {
  if (!tree) return ''
  const byPath = new Map<string, WorktreeNode>()
  for (const node of tree.nodes) {
    for (const worktree of node.worktrees) {
      if (!byPath.has(worktree.path)) byPath.set(worktree.path, worktree)
    }
  }
  if (byPath.size === 0) return ''
  const rows = [...byPath.values()]
    .map((worktree) => {
      const repo = worktree.repo ?? worktree.path.split('/').filter(Boolean).pop() ?? '—'
      const branch = worktree.branch ?? '（无分支）'
      return `
        <div class="tf-projects__row">
          ${icon('tree', 15)}
          <span class="tf-projects__path" title="${escapeHtml(`${repo} / ${branch}`)}">${escapeHtml(repo)} <span class="tf-projects__sep">/</span> ${escapeHtml(branch)}</span>
        </div>
        <div class="tf-projects__badges">${worktreeBadges(worktree)}</div>
      `
    })
    .join('')
  return `<section class="tf-projects">${rows}</section>`
}

function laneTitleOf(chatId: string): string | null {
  const session = snapshot?.sessions.find((candidate) => candidate.chatId === chatId)
  return session ? LANE_TITLES[session.lane] : null
}

function renderMain(): void {
  if (loading) {
    main.innerHTML = `<div class="tf-skeleton"><div class="tf-skeleton__row"></div><div class="tf-skeleton__row"></div><div class="tf-skeleton__row"></div></div>`
    return
  }
  const tree = snapshot?.tree
  if (!tree) {
    // An error and an empty board are different answers; never show both at once.
    if (error) {
      main.innerHTML = `
      <div class="tf-empty tf-empty--error">
        <p class="tf-title-md tf-empty__title">${icon('warning', 16)} 无法读取会话快照</p>
        <p class="tf-empty__hint">${escapeHtml(error)}</p>
        <button class="tf-secondary-btn" type="button" data-action="retry">重试</button>
      </div>
    `
      return
    }
    main.innerHTML = `
      <div class="tf-empty">
        <p class="tf-title-md tf-empty__title">还没有锁定的编排会话</p>
        <p class="tf-empty__hint">在顶栏选择一个编排会话，或直接打开全宽看板查看全部 5 条泳道。</p>
        <button class="tf-primary-btn" type="button" data-action="open-board">打开看板</button>
      </div>
    `
    return
  }

  const root = tree.root
  const lane = laneTitleOf(root.chatId)
  const rootLane = snapshot?.sessions.find((session) => session.chatId === root.chatId)?.lane
  const rootWorkers = root.workers.map((worker) => workerRow(worker, root.chatId)).join('')
  const children = root.children.map((child) => botNode(child, false)).join('')
  const treeBody =
    rootWorkers || children ? `<div class="tf-tree" role="tree" aria-label="会话关联树">${rootWorkers}${children}</div>` : ''
  const emptyHint =
    rootWorkers || children
      ? ''
      : `<p class="tf-hint">${icon('robot', 14)}<span>暂无下游 Bot 或 Worker</span></p>`

  main.innerHTML = `
    <div class="tf-root-card">
      <h1 class="tf-title-md tf-root-card__title" title="${escapeHtml(root.chatTitle)}">${escapeHtml(root.chatTitle)}</h1>
      <div class="tf-root-card__meta">
        ${
          lane && rootLane
            ? `<span class="tf-chip tf-chip--md ${laneChipClass(rootLane)} tf-label-sm"><span class="tf-dot ${laneDotClass(rootLane)}"></span>${escapeHtml(lane)}</span>`
            : `<span class="tf-chip tf-chip--md tf-label-sm">未进入泳道</span>`
        }
        <span class="tf-mono-sm tf-muted">${escapeHtml(relativeTime(root.lastActivityAt, Date.now()))}</span>
      </div>
    </div>
    ${treeBody}
    ${emptyHint}
    ${projectSection(tree)}
  `
}

function renderDrift(): void {
  const alerts: DriftAlert[] = snapshot?.tree?.driftAlerts ?? []
  if (alerts.length === 0) {
    driftBanner.classList.add('tf-hidden')
    driftBanner.innerHTML = ''
    return
  }
  const first = alerts[0]!
  const more = alerts.length > 1 ? `（另有 ${alerts.length - 1} 条）` : ''
  const detail = `${first.detail}${more}`
  const target = first.chatId
  // `target_chat_closed_but_bound` is the one drift the panel can actually act on.
  const clearable = first.kind === 'target_chat_closed_but_bound' && Boolean(first.chatId)
  const action = clearable
    ? `<button class="tf-driftbar__action" type="button" data-action="clear-binding" data-chat-id="${escapeHtml(first.chatId ?? '')}" data-target-chat-id="${escapeHtml(first.targetChatId ?? '')}" title="向该编排会话发送解绑提示">清理绑定</button>`
    : target
      ? `<button class="tf-driftbar__action" type="button" data-action="focus" data-chat-id="${escapeHtml(target)}" title="跳转到告警会话">跳转定位</button>`
      : ''
  driftBanner.classList.remove('tf-hidden')
  driftBanner.innerHTML = `
    <div class="tf-driftbar__text">
      ${icon('warning', 14)}
      <span class="tf-truncate" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span>
    </div>
    ${action}
  `
}

function renderError(): void {
  if (!error) {
    errorBanner.classList.add('tf-hidden')
    errorBanner.innerHTML = ''
    return
  }
  errorBanner.classList.remove('tf-hidden')
  errorBanner.innerHTML = `
    <div class="tf-errorbar__text">
      ${icon('warning', 14)}
      <span class="tf-truncate" title="${escapeHtml(error)}">${escapeHtml(error)}</span>
    </div>
    <button class="tf-errorbar__retry" type="button" data-action="retry">重试</button>
  `
}

function renderSwitcher(): void {
  const sessions = snapshot?.sessions ?? []
  const focus = snapshot?.focus
  const current = focus?.chatId ?? ''
  const options: string[] = ['<option value="">自动跟随当前工作区</option>']
  const seen = new Set<string>()
  for (const session of sessions) {
    if (seen.has(session.chatId)) continue
    seen.add(session.chatId)
    const label = session.title || session.botName || session.chatId.slice(0, 8)
    options.push(
      `<option value="${escapeHtml(session.chatId)}"${session.chatId === current ? ' selected' : ''}>${escapeHtml(label)}</option>`,
    )
  }
  // The focused bot's other chats are reachable from the same dropdown, not only via the board.
  for (const option of focus?.botChatOptions ?? []) {
    if (seen.has(option.chatId)) continue
    seen.add(option.chatId)
    const label = option.botName || option.chatId.slice(0, 8)
    options.push(
      `<option value="${escapeHtml(option.chatId)}"${option.chatId === current ? ' selected' : ''}>${escapeHtml(label)}</option>`,
    )
  }
  select.innerHTML = options.join('')
  // `selected` above is ignored when the value is missing; setting it here covers that case too.
  select.value = current
  const selectedLabel =
    sessions.find((session) => session.chatId === current)?.title ??
    focus?.botChatOptions.find((option) => option.chatId === current)?.botName ??
    (focus?.mode === 'selected' ? current.slice(0, 8) : '自动跟随当前工作区')
  select.title = selectedLabel
}

function renderFooter(): void {
  if (syncing) {
    syncStatus.textContent = '同步中…'
    refreshButton.innerHTML = icon('refresh', 14, 'tf-spin')
    refreshButton.disabled = true
    return
  }
  refreshButton.disabled = false
  refreshButton.innerHTML = icon('refresh', 14)
  syncStatus.textContent = lastSyncAt > 0 ? `已同步 · ${relativeTime(lastSyncAt, Date.now())}` : '尚未同步'
}

function render(): void {
  renderSwitcher()
  renderDrift()
  renderError()
  renderMain()
  renderWatchdogPill()
  renderFooter()
  drawer.refresh()
  watchdogDrawer.refresh()
}

async function load(force = false): Promise<void> {
  const input: { selectedChatId?: string; refresh?: boolean } = {}
  // Only a chat the person picked themselves is sent back: echoing an auto-focused chat would lock
  // the panel and stop it following the Orca workspace.
  const selected = snapshot?.focus.mode === 'selected' ? snapshot.focus.chatId : null
  if (selected) input.selectedChatId = selected
  if (force) input.refresh = true
  try {
    snapshot = await orca.plugin.request('taskflow.getSnapshot', input)
    error = null
    lastSyncAt = Date.now()
  } catch (failure) {
    error = `读取快照失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    loading = false
    render()
    schedule()
  }
}

function schedule(): void {
  if (timer) clearTimeout(timer)
  const seconds = snapshot?.settings.refreshSeconds ?? 15
  timer = setTimeout(() => {
    void load()
  }, Math.max(5, seconds) * 1000)
}

async function refreshNow(): Promise<void> {
  if (syncing) return
  syncing = true
  renderFooter()
  await load(true)
  syncing = false
  renderFooter()
}

async function selectSession(chatId: string): Promise<void> {
  loading = true
  renderMain()
  try {
    await orca.plugin.request('taskflow.selectChat', { chatId: chatId || null })
    snapshot = await orca.plugin.request('taskflow.getSnapshot', {})
    error = null
    lastSyncAt = Date.now()
  } catch (failure) {
    error = `切换会话失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    loading = false
    render()
  }
}

async function clearStaleBinding(chatId: string, targetChatId: string): Promise<void> {
  try {
    const answer = await orca.plugin.request(
      'taskflow.clearStaleBinding',
      { chatId, ...(targetChatId ? { targetChatId } : {}) },
      { timeoutMs: 60_000 },
    )
    if (answer.ok) showToast(answer.message || '已发送解绑提示')
    else {
      error = answer.message
      renderError()
    }
    await load(true)
  } catch (failure) {
    error = `清理绑定失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
  }
}

async function openNode(chatId: string): Promise<void> {
  try {
    const answer = await orca.plugin.request('taskflow.openNode', { chatId })
    if (!answer.ok) {
      error = answer.message
      renderError()
    }
  } catch (failure) {
    error = `打开会话失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
  }
}

async function openBoard(): Promise<void> {
  try {
    const answer = await orca.plugin.request('taskflow.openBoard', {})
    if (!answer.ok) {
      error = answer.message
      renderError()
    }
  } catch (failure) {
    error = `打开看板失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
  }
}

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  const actionElement = target?.closest<HTMLElement>('[data-action]')
  const action = actionElement?.dataset.action
  if (action === 'focus') {
    const chatId = actionElement?.dataset.chatId
    if (chatId) void openNode(chatId)
    return
  }
  if (action === 'clear-binding') {
    const chatId = actionElement?.dataset.chatId
    if (chatId) void clearStaleBinding(chatId, actionElement?.dataset.targetChatId ?? '')
    return
  }
  if (action === 'open-board') {
    void openBoard()
    return
  }
  if (action === 'retry') {
    error = null
    loading = true
    render()
    void load(true)
    return
  }
  // A tree node's body is itself the jump target.
  const node = target?.closest<HTMLElement>('.tf-bot, .tf-worker')
  if (node && !target?.closest('button')) {
    const chatId = node.dataset.chatId
    if (chatId) void openNode(chatId)
  }
})

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  const node = (event.target as HTMLElement | null)?.closest<HTMLElement>('.tf-bot, .tf-worker')
  if (!node || (event.target as HTMLElement).closest('button')) return
  event.preventDefault()
  const chatId = node.dataset.chatId
  if (chatId) void openNode(chatId)
})

select.addEventListener('change', () => {
  void selectSession(select.value)
})

settingsButton.addEventListener('click', () => drawer.open())
watchdogPill.addEventListener('click', () => watchdogDrawer.open(watchdogPill))
openBoardButton.addEventListener('click', () => void openBoard())
refreshButton.addEventListener('click', () => void refreshNow())

orca.plugin.on('taskflow.snapshot', (next) => {
  snapshot = next
  loading = false
  error = null
  lastSyncAt = Date.now()
  render()
})

orca.plugin.on('taskflow.cleanupProgress', () => {
  void load()
})

// The relative clocks ("2m ago") are recomputed on the same cadence as the snapshot.
setInterval(() => {
  if (!loading) render()
}, 30_000)

void load()
