// The full-width five-lane board. It reads live state from the worker and never writes to the
// anchor `.taskflow` document: the file only gives this tab a place to live.「待分配」is the local
// todo list (create / edit / delete / start), while the other four lanes hold exactly one card per
// orchestrator session with its downstream bots and workers nested inside. Dragging a card to
// 「已完成」goes through the worker's inspection first, and only a dirty tree opens the modal.
import {
  LANES,
  LANE_TITLES,
  type BoardCard,
  type CloseoutInspection,
  type FlowCardNode,
  type FlowCardStatus,
  type LaneId,
  type Snapshot,
  type WorktreeNode,
} from '../protocol.ts'
import { avatarHtml } from '../ui/avatar.ts'
import { hydrateBotAvatars, type AvatarFetch } from '../ui/bot-avatars.ts'
import { mountSettingsDrawer } from '../ui/drawer.ts'
import { mountWatchdogDrawer } from '../ui/watchdog-drawer.ts'
import {
  escapeHtml,
  flowStatusMeta,
  itemStatusLabel,
  laneDotClass,
  relativeTime,
  todoClock,
  workerLabel,
  workerLine,
  type FlowStatusTone,
} from '../ui/format.ts'
import { icon } from '../ui/icons.ts'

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
const orchestratorBanner = must('orchestrator-banner')
const toastElement = must('toast')
const modalRoot = must('modal-root')
const todoModalRoot = must('todo-modal-root')
const drawerRoot = must('drawer-root')
const watchdogRoot = must('watchdog-drawer-root')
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
let query = ''
let repoFilterValue = 'all'
let collapseOld = true
let draggingCardId: string | null = null
let dragSourceLane: LaneId | null = null
let dropLane: LaneId | null = null
/** A poll that lands mid-drag defers the column rebuild until the drag ends. */
let pendingColumnsRender = false
let toastTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null

/** Todo ids a start request is already running for, so a double click cannot create two chats. */
const startingTodoIds = new Set<string>()
/** Embedded downstream items the person expanded; survives the 15s poll because it is module state. */
const expandedNodes = new Set<string>()

type ModalState = { cardId: string; inspection: CloseoutInspection }
let modal: ModalState | null = null
let modalBusy = false
let modalError: string | null = null
let modalTierB = false
let modalLastFocus: HTMLElement | null = null

type TodoModalState = { mode: 'create' | 'edit'; id?: string; title: string; description: string }
let todoModal: TodoModalState | null = null
/** Whether the todo modal's DOM is currently built, so a poll never rewrites it and steals input. */
let todoModalRendered = false
let todoBusy = false
let todoError: string | null = null
let todoLastFocus: HTMLElement | null = null

const drawer = mountSettingsDrawer(drawerRoot, {
  snapshot: () => snapshot,
  background: board,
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
  background: board,
  onWatchdog: (watchdog) => {
    if (snapshot) snapshot = { ...snapshot, watchdog }
    renderWatchdogPill()
  },
  onJump: ({ chatId }) => {
    if (chatId) void orca.plugin.request('taskflow.openNode', { chatId, ...(botIdForChat(chatId) ? { botId: botIdForChat(chatId) } : {}) })
  },
})

/** The「巡检 N」pill is absent until the scan actually finds something. */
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

function dotForTone(tone: FlowStatusTone): string {
  switch (tone) {
    case 'success':
      return 'tf-dot--success'
    case 'danger':
      return 'tf-dot--danger'
    case 'warning':
      return 'tf-dot--warning'
    case 'planned':
      return 'tf-dot--planned'
    case 'confirm':
      return 'tf-dot--confirm'
    case 'working':
      return 'tf-dot--working'
    case 'blocked':
      return 'tf-dot--blocked'
    default:
      return 'tf-dot--idle'
  }
}

/** The orchestrator card's own status, derived from its lane and cleanup progress. */
function orchStatus(card: BoardCard): FlowCardStatus {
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

function statusBadge(status: FlowCardStatus): string {
  const meta = flowStatusMeta(status)
  return `<span class="tf-flow-status tf-flow-status--${meta.tone}"><span class="tf-flow-status__dot${meta.breathe ? ' tf-breathe' : ''}"></span>${escapeHtml(meta.label)}</span>`
}

/* ------------------------------------------------------------------ card rendering */

function cleanupStrip(card: BoardCard): string {
  switch (card.cleanupState) {
    case 'closing_out':
      return `<div class="tf-card__cleanup tf-card__cleanup--running"><span class="tf-card__cleanup-text"><span class="tf-dot tf-dot--accent tf-pulse"></span> 收尾提交中…</span></div>`
    case 'cleaning':
      return `<div class="tf-card__cleanup tf-card__cleanup--running"><span class="tf-card__cleanup-text"><span class="tf-dot tf-dot--accent tf-pulse"></span> 清理中…</span></div>`
    case 'reclaimed':
      return `<div class="tf-card__cleanup"><span class="tf-card__cleanup-text"><span class="tf-success">${icon('check-circle', 13)}</span> 已回收</span></div>`
    case 'blocked': {
      const reason = card.cleanupMessage ? `清理异常：${card.cleanupMessage}` : '清理异常'
      return `<div class="tf-card__cleanup tf-card__cleanup--error">
        <span class="tf-card__cleanup-text" title="${escapeHtml(reason)}">${escapeHtml(reason)}</span>
        <button class="tf-card__cleanup-link" type="button" data-action="inspect" data-card-id="${escapeHtml(card.cardId)}">查看</button>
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
  const description = todo.description
    ? `<div class="tf-todo-card__desc tf-clamp-2" title="${escapeHtml(todo.description)}">${escapeHtml(todo.description)}</div>`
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
      <h3 class="tf-todo-card__title tf-title-sm tf-clamp-2" title="${escapeHtml(todo.title)}">${escapeHtml(todo.title)}</h3>
      <div class="tf-todo-card__actions">
        <button class="tf-icon-btn" type="button" data-action="edit-todo" data-todo-id="${escapeHtml(todo.id)}" title="编辑" aria-label="编辑待办">${icon('edit', 14)}</button>
        <button class="tf-icon-btn" type="button" data-action="delete-todo" data-todo-id="${escapeHtml(todo.id)}" title="删除" aria-label="删除待办">${icon('trash', 14)}</button>
      </div>
    </div>
    ${description}
    <div class="tf-todo-card__foot">
      <span class="tf-todo-card__time" title="${escapeHtml(todoClock(todo.createdAt, Date.now()))}">${escapeHtml(todoClock(todo.createdAt, Date.now()))}</span>
      <button class="tf-todo-card__start" type="button" data-action="start-todo" data-card-id="${escapeHtml(card.cardId)}"${starting ? ' disabled' : ''}>${starting ? '启动中…' : '开始'}</button>
    </div>
  </article>`
}

function embeddedBody(node: FlowCardNode, agentLabel: string, project: string, time: string): string {
  const projectLine = project
    ? `<div class="tf-embedded__project tf-mono-sm tf-truncate" title="${escapeHtml(project)}">${escapeHtml(project)}</div>`
    : ''
  return `<div class="tf-embedded__body">
    <div class="tf-embedded__full" title="${escapeHtml(node.title)}">${escapeHtml(node.title)}</div>
    <div class="tf-embedded__meta tf-mono-sm" title="${escapeHtml(agentLabel || '—')}">${escapeHtml(agentLabel || '—')}</div>
    <div class="tf-embedded__meta tf-mono-sm tf-muted">${escapeHtml(time)}</div>
    ${projectLine}
    <button class="tf-embedded__open" type="button" data-action="open-node" data-node-id="${escapeHtml(node.nodeId)}">${icon('arrow-right', 13)}打开对话</button>
  </div>`
}

function embeddedRow(node: FlowCardNode): string {
  const expanded = expandedNodes.has(node.nodeId)
  const meta = flowStatusMeta(node.status)
  const agentLabel = node.agent && node.model ? `${node.agent} · ${node.model}` : node.agent ?? node.model ?? ''
  const project = [node.projectName, node.branch].filter((part): part is string => Boolean(part)).join(' · ')
  const time = relativeTime(node.startedAt ?? node.lastActivityAt, Date.now())
  return `<div class="tf-embedded__item" data-node-id="${escapeHtml(node.nodeId)}">
    <button class="tf-embedded__row" type="button" data-action="toggle-node" data-node-id="${escapeHtml(node.nodeId)}" aria-expanded="${expanded ? 'true' : 'false'}" title="${escapeHtml(node.title)}">
      ${avatarHtml(node.avatar, 'sm')}
      <span class="tf-embedded__title tf-truncate">${escapeHtml(node.title)}</span>
      <span class="tf-dot tf-dot--7 ${dotForTone(meta.tone)}"></span>
      <span class="tf-embedded__caret">${icon(expanded ? 'chevron-down' : 'chevron-right', 14)}</span>
    </button>
    ${expanded ? embeddedBody(node, agentLabel, project, time) : ''}
  </div>`
}

function embeddedList(card: BoardCard): string {
  if (card.embeddedNodes.length === 0) return ''
  return `<div class="tf-embedded">${card.embeddedNodes.map(embeddedRow).join('')}</div>`
}

function orchidCardHtml(card: BoardCard): string {
  const selected = snapshot?.focus.chatId === card.orchestratorChatId
  const summaryText =
    card.lane === 'needs_confirm' || card.lane === 'blocked' ? card.confirmSummary || card.subStatus : ''
  const summaryTone = card.lane === 'blocked' ? 'danger' : 'confirm'
  const summary = summaryText
    ? `<div class="tf-orch-summary tf-orch-summary--${summaryTone} tf-clamp-2" title="${escapeHtml(summaryText)}">${escapeHtml(summaryText)}</div>`
    : ''
  const cleanup = card.lane === 'done' ? cleanupStrip(card) : ''
  return `<article class="tf-card tf-orch-card${selected ? ' is-selected' : ''}${draggingCardId === card.cardId ? ' is-dragging' : ''}"
      data-card-id="${escapeHtml(card.cardId)}"
      data-lane="${card.lane}"
      data-chat-id="${escapeHtml(card.orchestratorChatId)}"
      draggable="true"
      tabindex="0"
      role="button"
      aria-label="${escapeHtml(`${card.title}，${card.subStatus}`)}"
      aria-grabbed="${draggingCardId === card.cardId ? 'true' : 'false'}">
    <div class="tf-orch-card__head">
      ${avatarHtml(card.avatar, 'lg')}
      <h3 class="tf-title-sm tf-orch-card__title tf-clamp-2" title="${escapeHtml(card.title)}">${escapeHtml(card.title)}</h3>
      ${statusBadge(orchStatus(card))}
    </div>
    ${summary}
    ${cleanup}
    ${embeddedList(card)}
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
      return `<span class="tf-dot tf-dot--8 tf-dot--blocked"></span>`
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

function sessionColumn(lane: LaneId, visible: BoardCard[]): string {
  const showEmpty = snapshot?.orchestratorConfigured !== false
  const cards = visible.map(orchidCardHtml).join('')
  const empty =
    visible.length === 0 && showEmpty
      ? `<div class="tf-column__empty"><span>暂无${escapeHtml(LANE_TITLES[lane])}任务</span></div>`
      : ''
  return `<section class="tf-column" data-lane="${lane}">
    <div class="tf-column__head">
      <div class="tf-column__title">
        <span class="tf-dot tf-dot--8 ${laneDotClass(lane)}"></span>
        <h2 class="tf-title-md tf-column__name">${escapeHtml(LANE_TITLES[lane])}</h2>
        <span class="tf-column__count">${visible.length}</span>
      </div>
      ${columnIndicator(lane)}
    </div>
    <div class="tf-column__body tf-scroll" data-lane-body="${lane}">
      ${loading && !snapshot ? '<div class="tf-skeleton-card"></div><div class="tf-skeleton-card"></div>' : `${cards}${empty}`}
    </div>
  </section>`
}

function columnHtml(lane: LaneId): string {
  const all = (snapshot?.cards ?? []).filter((card) => card.lane === lane)
  // With no orchestrator, the other four lanes must stay empty: machine-wide unparented chats are
  // not「任务流」. Only「待分配」(local todos) is meaningful, and the banner explains why.
  const visible =
    snapshot?.orchestratorConfigured === false && lane !== 'unassigned' ? [] : all.filter(matches)
  return lane === 'unassigned' ? unassignedColumn(visible) : sessionColumn(lane, visible)
}

function renderColumns(): void {
  dropLane = null
  columns.innerHTML = LANES.map(columnHtml).join('')
  hydrateBotAvatars(columns, fetchAvatar)
}

function renderFilters(): void {
  const cards = snapshot?.cards ?? []
  const repos = [...new Set(cards.flatMap((card) => card.projects))].sort()
  const previous = repoFilterValue
  repoFilter.innerHTML = ['<option value="all">全部项目</option>']
    .concat(repos.map((repo) => `<option value="${escapeHtml(repo)}">${escapeHtml(repo)}</option>`))
    .join('')
  repoFilterValue = repos.includes(previous) ? previous : 'all'
  repoFilter.value = repoFilterValue
}

function renderTopbar(): void {
  const settings = snapshot?.settings
  const name = settings?.orchestratorBot?.trim()
  orchestratorLabel.textContent = name && name.length > 0 ? name : '未配置编排 Bot'
  orchestratorPill.title = name && name.length > 0 ? `编排 Bot：${name}（点击配置）` : '未配置编排 Bot（点击配置）'
  orchestratorDot.className = `tf-dot ${name && name.length > 0 ? 'tf-dot--success' : 'tf-dot--idle'}`
  collapseToggle.checked = collapseOld
}

/** When no orchestrator is configured, a calm banner replaces four cluttered bot lanes. */
function renderOrchestratorBanner(): void {
  if (snapshot?.orchestratorConfigured === false) {
    orchestratorBanner.classList.remove('tf-hidden')
    orchestratorBanner.innerHTML = `<span class="tf-orch-banner__text">${icon('robot', 16)} 请先在配置中选择编排 Bot，以按编排会话组织任务流</span>
      <button class="tf-primary-btn" type="button" data-action="config-orchestrator">立即配置</button>`
  } else {
    orchestratorBanner.classList.add('tf-hidden')
    orchestratorBanner.innerHTML = ''
  }
}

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

/** One banner for a filter that matches nothing, instead of five identical buttons in five lanes. */
function renderNote(): void {
  const cards = snapshot?.cards ?? []
  const empty = anyFilterActive() && cards.length > 0 && cards.filter(matches).length === 0
  if (!empty) {
    noteBar.classList.add('tf-hidden')
    noteBar.innerHTML = ''
    return
  }
  noteBar.classList.remove('tf-hidden')
  noteBar.innerHTML = `<span class="tf-truncate">当前筛选无命中</span>
    <button class="tf-board-note__action" type="button" data-action="clear-filters">清空筛选</button>`
}

function renderRefresh(): void {
  refreshButton.innerHTML = icon('refresh', 17, syncing ? 'tf-spin' : '')
  refreshButton.disabled = syncing
}

function render(): void {
  renderTopbar()
  renderFilters()
  renderOrchestratorBanner()
  // A poll landing mid-drag must never tear down the source card or its drop slot; the rebuild is
  // deferred until `dragend` finishes the gesture.
  if (draggingCardId !== null) pendingColumnsRender = true
  else renderColumns()
  renderError()
  renderNote()
  renderRefresh()
  renderWatchdogPill()
  renderModal()
  renderTodoModal()
  drawer.refresh()
  watchdogDrawer.refresh()
}

/* ------------------------------------------------------------------ toast */

function showToast(message: string, ms = 3000): void {
  if (toastTimer) clearTimeout(toastTimer)
  toastElement.textContent = message
  toastElement.classList.remove('tf-hidden')
  toastTimer = setTimeout(() => {
    toastElement.classList.add('tf-hidden')
  }, ms)
}

/* ------------------------------------------------------------------ board lock */

function refreshBoardLock(): void {
  const locked = Boolean(modal || todoModal)
  if (locked) {
    board.setAttribute('aria-hidden', 'true')
    board.classList.add('tf-locked')
  } else {
    board.removeAttribute('aria-hidden')
    board.classList.remove('tf-locked')
  }
}

/* ------------------------------------------------------------------ modal (view C) */

function gitCodeClass(code: string): string {
  switch (code) {
    case 'M':
      return 'tf-git-file__code--modified'
    case 'A':
      return 'tf-git-file__code--added'
    case 'D':
      return 'tf-git-file__code--deleted'
    default:
      return 'tf-git-file__code--untracked'
  }
}

function dirtyWorktrees(inspection: CloseoutInspection): WorktreeNode[] {
  return inspection.worktrees.filter(
    (worktree) =>
      worktree.isDirty ||
      worktree.aheadCount > 0 ||
      !worktree.hasUpstream ||
      Boolean(worktree.probeError),
  )
}

function gitSection(inspection: CloseoutInspection): string {
  const dirty = dirtyWorktrees(inspection)
  if (dirty.length === 0) return ''
  const groups = dirty
    .map((worktree) => {
      const repo = worktree.repo ?? worktree.path.split('/').filter(Boolean).pop() ?? '—'
      const counts: string[] = []
      // The design orders the group badge as `1 unpushed commit · 4 files`.
      if (worktree.aheadCount > 0) {
        counts.push(`${worktree.aheadCount} unpushed commit${worktree.aheadCount === 1 ? '' : 's'}`)
      }
      if (worktree.changedFiles.length > 0) {
        counts.push(`${worktree.changedFiles.length} file${worktree.changedFiles.length === 1 ? '' : 's'}`)
      }
      if (!worktree.hasUpstream) counts.push('无上游分支')
      if (worktree.probeError) counts.push('Git 探测失败')
      const files = worktree.changedFiles
        .map(
          (file) => `<div class="tf-git-file">
            <span class="tf-git-file__code ${gitCodeClass(file.code)}">${escapeHtml(file.code)}</span>
            <span class="tf-git-file__path" title="${escapeHtml(file.path)}">${escapeHtml(file.path)}</span>
          </div>`,
        )
        .join('')
      return `<div class="tf-git-group">
        <div class="tf-git-group__head">
          <div class="tf-git-group__repo">
            ${icon('folder', 14)}
            <span>${escapeHtml(repo)}</span>
            <span class="tf-muted">·</span>
            <span class="tf-git-group__branch" title="${escapeHtml(worktree.branch ?? '（无分支）')}">${escapeHtml(worktree.branch ?? '（无分支）')}</span>
          </div>
          <span class="tf-modal__row-tag${worktree.aheadCount > 0 || !worktree.hasUpstream ? ' tf-modal__row-tag--warning' : ''}">${escapeHtml(counts.join(' · ') || '有改动')}</span>
        </div>
        ${files ? `<div class="tf-git-group__files">${files}</div>` : ''}
      </div>`
    })
    .join('')
  return `<section class="tf-modal__section">
    <h3 class="tf-modal__section-title">Git 脏状态明细</h3>
    <div class="tf-modal__group tf-modal__group--scroll tf-scroll">${groups}</div>
  </section>`
}

function sessionTag(status: string | null): string {
  return status === 'planned' ? '将解除保活' : '将关闭'
}

function sessionsSection(inspection: CloseoutInspection): string {
  const rows = inspection.downstreamSessions
    .filter((session) => !session.closed)
    .map((session) => {
      const item = session.primaryItem
      const statusText = item?.status === 'planned' ? 'Planned' : item ? itemStatusLabel(item.status) : ''
      const itemLabel = item ? `${item.number !== null ? `#${item.number} · ` : ''}${statusText}` : ''
      return `<div class="tf-modal__row">
        <div class="tf-modal__row-main">
          ${icon('robot', 16)}
          <span class="tf-modal__row-name tf-title-sm" title="${escapeHtml(session.title)}">${escapeHtml(session.botName ?? session.title)}</span>
          ${itemLabel ? `<span class="tf-mono-sm tf-nowrap">${escapeHtml(itemLabel)}</span>` : ''}
        </div>
        <span class="tf-modal__row-tag">${sessionTag(item?.status ?? null)}</span>
      </div>`
    })
    .join('')
  const workerRows = inspection.activeWorkers
    .map(
      (worker) => `<div class="tf-modal__row">
        <div class="tf-modal__row-main">
          <span class="tf-dot tf-dot--working tf-pulse"></span>
          <span class="tf-mono-md tf-truncate" title="${escapeHtml(workerLabel(worker))}">${escapeHtml(`${workerLabel(worker)} · ${workerLine(worker).text}`)}</span>
        </div>
        <span class="tf-modal__row-tag tf-modal__row-tag--danger">将停止</span>
      </div>`,
    )
    .join('')
  if (!rows && !workerRows) return ''
  return `<section class="tf-modal__section">
    <h3 class="tf-modal__section-title">受影响会话与 Worker</h3>
    <div class="tf-modal__group">${rows}${workerRows}</div>
  </section>`
}

function renderModal(): void {
  if (!modal) {
    modalRoot.innerHTML = ''
    refreshBoardLock()
    return
  }
  // A re-render (a poll, a failed cleanup) must not drop keyboard focus out of the dialog.
  const focusedRole = (document.activeElement as HTMLElement | null)?.dataset?.role ?? null
  const card = snapshot?.cards.find((candidate) => candidate.cardId === modal?.cardId)
  const inspection = modal.inspection
  const title = card?.title ?? inspection.cardId
  const itemNumber = inspection.downstreamSessions[0]?.primaryItem?.number
  const target = `即将移入「已完成」：${title}${itemNumber !== null && itemNumber !== undefined ? ` · #${itemNumber}` : ''}`
  // The lede names what is actually in the way, never a fixed "0 个活跃 Worker".
  const dirty = dirtyWorktrees(inspection)
  const blockers: string[] = []
  if (inspection.activeWorkers.length > 0) blockers.push(`${inspection.activeWorkers.length} 个活跃 Worker`)
  if (dirty.length > 0) blockers.push(`${dirty.length} 个脏 / 未推送 / 无上游分支的 Worktree`)
  const lede = blockers.length > 0
    ? `检测到 ${blockers.join('、')}，直接移入「已完成」可能导致未保存工作丢失。`
    : '直接移入「已完成」会级联关闭下游会话，请确认收尾方式。'
  const busyAttr = modalBusy ? ' disabled' : ''
  modalRoot.innerHTML = `
    <div class="tf-modal-backdrop" data-role="modal-backdrop">
      <div class="tf-modal" role="dialog" aria-modal="true" aria-labelledby="tf-modal-title" aria-describedby="tf-modal-lede">
        <div class="tf-modal__head">
          <div class="tf-modal__title-row">
            <h2 class="tf-headline-sm tf-modal__title" id="tf-modal-title"><span class="tf-warning">${icon('warning', 20)}</span>收尾保护确认</h2>
            <button class="tf-icon-btn" type="button" data-role="modal-close" aria-label="关闭" title="关闭"${busyAttr}>${icon('close', 18)}</button>
          </div>
          <div class="tf-modal__target" title="${escapeHtml(target)}">${escapeHtml(target)}</div>
          <p class="tf-modal__lede" id="tf-modal-lede">${escapeHtml(lede)}</p>
        </div>
        <div class="tf-modal__body tf-scroll">
          ${sessionsSection(inspection)}
          ${gitSection(inspection)}
          <section class="tf-modal__section">
            <label class="tf-modal__tier">
              <input class="tf-modal__checkbox" type="checkbox" data-role="modal-tier-b"${modalTierB ? ' checked' : ''}${busyAttr} />
              <span class="tf-modal__tier-text">
                <span class="tf-modal__tier-title">顺便合并 PR 并清理已合并分支与 Worktree（档位 B）</span>
                <span class="tf-modal__tier-hint">默认仅执行档位 A 精准提交推送，保留分支与工作区。</span>
              </span>
            </label>
          </section>
          ${modalError ? `<div class="tf-modal__error" role="alert">${icon('warning', 14)}<span>${escapeHtml(modalError)}</span></div>` : ''}
        </div>
        <div class="tf-modal__foot">
          <button class="tf-ghost-btn" type="button" data-role="modal-jump"${busyAttr}>取消并跳转工作区</button>
          <div class="tf-modal__actions">
            <button class="tf-secondary-btn" type="button" data-role="modal-keep"${busyAttr}>保留改动，仅关闭会话</button>
            <button class="tf-primary-btn" type="button" data-role="modal-delegate"${busyAttr}>${modalBusy ? '正在派单…' : '委派收尾 Bot 精准提交并关闭会话'}</button>
          </div>
        </div>
      </div>
    </div>
  `
  refreshBoardLock()
  if (focusedRole) modalRoot.querySelector<HTMLElement>(`[data-role="${focusedRole}"]`)?.focus()
}

function openModal(cardId: string, inspection: CloseoutInspection): void {
  modal = { cardId, inspection }
  modalBusy = false
  modalError = null
  modalTierB = false
  modalLastFocus = document.activeElement as HTMLElement | null
  renderModal()
  modalRoot.querySelector<HTMLElement>('[data-role="modal-delegate"]')?.focus()
}

function closeModal(): void {
  modal = null
  modalBusy = false
  modalError = null
  renderModal()
  modalLastFocus?.focus()
  modalLastFocus = null
}

async function runCleanup(mode: 'delegate_closeout_then_clean' | 'keep_changes_close_sessions'): Promise<void> {
  if (!modal || modalBusy) return
  modalBusy = true
  modalError = null
  renderModal()
  try {
    const answer = await orca.plugin.request(
      'taskflow.executeCleanup',
      {
        cardId: modal.cardId,
        mode,
        ...(mode === 'delegate_closeout_then_clean' ? { closeoutTier: modalTierB ? ('B' as const) : ('A' as const) } : {}),
      },
      { timeoutMs: 120_000 },
    )
    closeModal()
    showToast(answer.message)
    await load(true)
  } catch (failure) {
    modalBusy = false
    modalError = `清理失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderModal()
  }
}

/* ------------------------------------------------------------------ modal (view D: todo) */

function updateTodoSubmitState(): void {
  const submit = todoModalRoot.querySelector<HTMLButtonElement>('[data-role="todo-submit"]')
  const titleInput = todoModalRoot.querySelector<HTMLInputElement>('[data-role="todo-title-input"]')
  if (!submit || !titleInput) return
  submit.disabled = todoBusy || titleInput.value.trim().length === 0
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
          <p class="tf-todo-hint">创建后将加入「待分配」列，点击「开始」或拖入「进行中」列即可自动创建编排会话。</p>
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
  todoModal = {
    mode,
    ...(mode === 'edit' && card?.todo ? { id: card.todo.id, title: card.todo.title, description: card.todo.description } : { title: '', description: '' }),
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
  todoLastFocus?.focus()
  todoLastFocus = null
}

async function submitTodo(): Promise<void> {
  if (!todoModal || todoBusy) return
  const titleInput = todoModalRoot.querySelector<HTMLInputElement>('[data-role="todo-title-input"]')
  const descInput = todoModalRoot.querySelector<HTMLTextAreaElement>('[data-role="todo-desc-input"]')
  const title = titleInput?.value.trim() ?? ''
  const description = descInput?.value ?? ''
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
    const answer =
      todoModal.mode === 'edit' && todoModal.id
        ? await orca.plugin.request('taskflow.updateTodo', { id: todoModal.id, title, description })
        : await orca.plugin.request('taskflow.createTodo', { title, description })
    if (!answer.ok) {
      todoBusy = false
      todoError = answer.message ?? '保存失败'
      todoModal.title = title
      todoModal.description = description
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
    renderTodoModal(true)
  }
}

/* ------------------------------------------------------------------ data flow */

async function load(force = false): Promise<void> {
  try {
    snapshot = await orca.plugin.request('taskflow.getSnapshot', force ? { refresh: true } : {})
    error = null
  } catch (failure) {
    error = `读取快照失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    loading = false
    render()
    schedule()
  }
}

function schedule(): void {
  if (pollTimer) clearTimeout(pollTimer)
  const seconds = snapshot?.settings.refreshSeconds ?? 15
  pollTimer = setTimeout(() => {
    void load()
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

async function selectCard(card: BoardCard): Promise<void> {
  try {
    await orca.plugin.request('taskflow.selectChat', { chatId: card.orchestratorChatId })
    await load()
  } catch (failure) {
    error = `选中会话失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
  }
}

async function inspectCard(cardId: string): Promise<void> {
  try {
    const inspection = await orca.plugin.request('taskflow.inspectCleanup', { cardId }, { timeoutMs: 60_000 })
    openModal(cardId, inspection)
  } catch (failure) {
    error = `预检失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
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
    showToast(answer.ok ? answer.message || '已创建编排会话' : answer.message)
    await load(true)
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

async function focusFlowNode(nodeId: string): Promise<void> {
  try {
    const node = snapshot?.cards.flatMap((card) => card.embeddedNodes).find((entry) => entry.nodeId === nodeId)
    const answer = await orca.plugin.request('taskflow.focusNode', {
      nodeId,
      ...(node ? { focusTarget: node.focusTarget } : {}),
    })
    if (answer.ok && answer.highlightedNodeId) {
      if (snapshot) snapshot = { ...snapshot, focus: { ...snapshot.focus, highlightedNodeId: answer.highlightedNodeId } }
      showToast('已打开对话')
    } else if (!answer.ok) {
      showToast(answer.message || '打开对话失败')
    }
  } catch (failure) {
    error = `打开对话失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
  }
}

function toggleNode(nodeId: string): void {
  if (expandedNodes.has(nodeId)) expandedNodes.delete(nodeId)
  else expandedNodes.add(nodeId)
  // Replace just this item, so expanding never resets the column's scroll position.
  const item = columns.querySelector<HTMLElement>(`.tf-embedded__item[data-node-id="${CSS.escape(nodeId)}"]`)
  if (!item) return
  const node = snapshot?.cards.flatMap((card) => card.embeddedNodes).find((entry) => entry.nodeId === nodeId)
  if (!node) return
  const holder = document.createElement('div')
  holder.innerHTML = embeddedRow(node)
  const replacement = holder.firstElementChild
  if (replacement) item.replaceWith(replacement)
}

async function moveToDone(cardId: string): Promise<void> {
  try {
    const answer = await orca.plugin.request('taskflow.moveCard', { cardId, toLane: 'done' }, { timeoutMs: 120_000 })
    if (answer.requiresInspection && answer.inspection) {
      openModal(cardId, answer.inspection)
    } else {
      showToast('已移入「已完成」，收尾与清理已开始')
    }
    await load(true)
  } catch (failure) {
    error = `移入「已完成」失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
    await load(true)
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
  if (pendingColumnsRender) {
    pendingColumnsRender = false
    renderColumns()
  }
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
  const focusable = [...container.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')].filter(
    (element) => element.offsetParent !== null,
  )
  if (focusable.length === 0) return
  const first = focusable[0]!
  const last = focusable[focusable.length - 1]!
  const active = document.activeElement as HTMLElement | null
  if (event.shiftKey && (active === first || !container.contains(active))) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.closest('#todo-modal-root')) return // handled by the todo modal's own listeners

  const actionElement = target?.closest<HTMLElement>('[data-action]')
  const action = actionElement?.dataset.action
  if (action) {
    if (action === 'clear-filters') {
      query = ''
      searchInput.value = ''
      repoFilterValue = 'all'
      repoFilter.value = 'all'
      render()
      return
    }
    if (action === 'retry') {
      error = null
      renderError()
      void load(true)
      return
    }
    if (action === 'inspect') {
      const cardId = actionElement?.dataset.cardId
      if (cardId) void inspectCard(cardId)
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
    if (action === 'toggle-node') {
      const nodeId = actionElement?.dataset.nodeId
      if (nodeId) toggleNode(nodeId)
      return
    }
    if (action === 'open-node') {
      const nodeId = actionElement?.dataset.nodeId
      if (nodeId) void focusFlowNode(nodeId)
      return
    }
    if (action === 'config-orchestrator') {
      drawer.open()
      return
    }
  }

  const modalRole = target?.closest<HTMLElement>('[data-role]')?.dataset.role
  if (modalRole) {
    if (modalRole === 'modal-close') {
      if (!modalBusy) closeModal()
      return
    }
    if (modalRole === 'modal-backdrop') {
      const backdrop = target?.closest<HTMLElement>('[data-role="modal-backdrop"]')
      if (!modalBusy && backdrop && event.target === backdrop) closeModal()
      return
    }
    if (modalRole === 'modal-delegate') {
      void runCleanup('delegate_closeout_then_clean')
      return
    }
    if (modalRole === 'modal-keep') {
      void runCleanup('keep_changes_close_sessions')
      return
    }
    if (modalRole === 'modal-jump') {
      const dirty = modal ? dirtyWorktrees(modal.inspection)[0] : undefined
      const chatId = dirty?.chatId ?? snapshot?.cards.find((card) => card.cardId === modal?.cardId)?.orchestratorChatId
      closeModal()
      if (chatId) void orca.plugin.request('taskflow.openNode', { chatId, ...(botIdForChat(chatId) ? { botId: botIdForChat(chatId) } : {}) })
      return
    }
  }
  const card = target?.closest<HTMLElement>('.tf-card')
  if (card && !target?.closest('button')) {
    const cardId = card.dataset.cardId
    const found = snapshot?.cards.find((candidate) => candidate.cardId === cardId)
    if (found && !found.todo) void selectCard(found)
  }
})

document.addEventListener('keydown', (event) => {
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
  if (modal) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!modalBusy) closeModal()
      return
    }
    if (event.key === 'Tab') {
      trapFocus(modalRoot, event)
      return
    }
    return
  }
  if (event.key !== 'Enter' && event.key !== ' ') return
  const card = (event.target as HTMLElement | null)?.closest<HTMLElement>('.tf-card')
  if (!card) return
  event.preventDefault()
  const found = snapshot?.cards.find((candidate) => candidate.cardId === card.dataset.cardId)
  if (found && !found.todo) void selectCard(found)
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
  if (role === 'todo-backdrop') {
    const backdrop = target?.closest<HTMLElement>('[data-role="todo-backdrop"]')
    if (!todoBusy && backdrop && event.target === backdrop) closeTodoModal()
  }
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

modalRoot.addEventListener('change', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.dataset.role === 'modal-tier-b') {
    modalTierB = (target as HTMLInputElement).checked
  }
})

searchInput.addEventListener('input', () => {
  query = searchInput.value
  renderColumns()
  renderNote()
})

repoFilter.addEventListener('change', () => {
  repoFilterValue = repoFilter.value
  renderColumns()
  renderNote()
})

collapseToggle.addEventListener('change', () => {
  collapseOld = collapseToggle.checked
  renderColumns()
  renderNote()
})

refreshButton.addEventListener('click', () => void refreshNow())
settingsButton.addEventListener('click', () => drawer.open())
watchdogPill.addEventListener('click', () => watchdogDrawer.open(watchdogPill))
orchestratorPill.addEventListener('click', () => drawer.open())
orchestratorBanner.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  if (target?.closest('[data-action="config-orchestrator"]')) drawer.open()
})

orca.plugin.on('taskflow.snapshot', (next) => {
  snapshot = next
  loading = false
  render()
})

orca.plugin.on('taskflow.cleanupProgress', () => {
  void load()
})

// Keep the anchor document's session alive so Orca keeps sending theme and document updates; the
// board itself never edits the file.
void orca.document?.session<string>({}).catch(() => null)

void load()
