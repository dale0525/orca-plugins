// The full-width five-lane board. It reads live state from the worker and never writes to the
// anchor `.taskflow` document: the file only gives this tab a place to live. Dragging a card to
// 「已完成」goes through the worker's inspection first, and only a dirty tree opens the modal.
import {
  LANES,
  LANE_TITLES,
  type BoardCard,
  type CloseoutInspection,
  type LaneId,
  type Snapshot,
  type WorkerNode,
  type WorktreeNode,
} from '../protocol.ts'
import { mountSettingsDrawer } from '../ui/drawer.ts'
import { mountWatchdogDrawer } from '../ui/watchdog-drawer.ts'
import { escapeHtml, itemStatusLabel, laneDotClass, relativeTime, workerLabel, workerLine } from '../ui/format.ts'
import { icon } from '../ui/icons.ts'

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Task Flow board: #${id} is missing`)
  return element as T
}

const board = must('board')
const columns = must('columns')
const searchInput = must<HTMLInputElement>('search')
const botFilter = must<HTMLSelectElement>('bot-filter')
const repoFilter = must<HTMLSelectElement>('repo-filter')
const driftToggle = must<HTMLButtonElement>('drift-toggle')
const refreshButton = must<HTMLButtonElement>('refresh')
const collapseToggle = must<HTMLInputElement>('collapse-toggle')
const settingsButton = must<HTMLButtonElement>('open-settings')
const orchestratorPill = must<HTMLButtonElement>('orchestrator-pill')
const orchestratorLabel = must('orchestrator-label')
const orchestratorDot = must('orchestrator-dot')
const errorBar = must('board-error')
const noteBar = must('board-note')
const toastElement = must('toast')
const modalRoot = must('modal-root')
const drawerRoot = must('drawer-root')
const watchdogRoot = must('watchdog-drawer-root')
const watchdogPill = must<HTMLButtonElement>('watchdog-pill')

must('brand-icon').innerHTML = icon('kanban', 18)
must('search-icon').innerHTML = icon('search', 15)
must('bot-filter-chevron').innerHTML = icon('chevron-down', 14)
must('repo-filter-chevron').innerHTML = icon('chevron-down', 14)
must('drift-icon').innerHTML = icon('warning', 14)
must('orchestrator-chevron').innerHTML = icon('chevron-down', 14)
refreshButton.innerHTML = icon('refresh', 17)
settingsButton.innerHTML = icon('settings', 17)

let snapshot: Snapshot | null = null
let loading = true
let syncing = false
let error: string | null = null
let query = ''
let botFilterValue = 'all'
let repoFilterValue = 'all'
let driftOnly = false
let collapseOld = true
let draggingCardId: string | null = null
let dragSourceLane: LaneId | null = null
let dropLane: LaneId | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null

type ModalState = { cardId: string; inspection: CloseoutInspection }
let modal: ModalState | null = null
let modalBusy = false
let modalError: string | null = null
let modalTierB = false
let modalLastFocus: HTMLElement | null = null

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
    if (chatId) void orca.plugin.request('taskflow.openNode', { chatId })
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

function primaryWorker(card: BoardCard): WorkerNode | undefined {
  const workers = card.workers ?? []
  return workers.find((worker) => worker.active) ?? workers.find((worker) => worker.state === 'blocked') ?? workers[0]
}

function matches(card: BoardCard): boolean {
  if (driftOnly && card.driftAlerts.length === 0) return false
  if (botFilterValue !== 'all' && !card.targetBots.some((bot) => bot.botName === botFilterValue)) return false
  if (repoFilterValue !== 'all' && !card.projects.includes(repoFilterValue)) return false
  const needle = query.trim().toLowerCase()
  if (needle.length > 0) {
    const haystack = [
      card.title,
      card.subStatus,
      ...card.projects,
      ...card.branches,
      ...card.targetBots.map((bot) => bot.botName),
      ...(card.workers ?? []).flatMap((worker) => [worker.agent, worker.model ?? '']),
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
  return query.trim().length > 0 || botFilterValue !== 'all' || repoFilterValue !== 'all' || driftOnly
}

/* ------------------------------------------------------------------ card rendering */

function repoBranchOf(card: BoardCard): string {
  const repo = card.projects[0] ?? '（无仓库）'
  const branch = card.branches[0] ?? '（无分支）'
  return `${repo} · ${branch}`
}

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

function workerBlock(card: BoardCard): string {
  const worker = primaryWorker(card)
  const time = `<span class="tf-card__time">${escapeHtml(relativeTime(card.updatedAt, Date.now()))}</span>`
  // A single quiet row when nothing is running: `idle · --` (or `idle · 等待确认`) plus the clock.
  const singleRow = (label: string, tone: string, dot: string): string =>
    `<div class="tf-card__worker">
      <div class="tf-card__meta-row">
        <div class="tf-card__worker-row">
          <span class="tf-dot ${dot}"></span>
          <span class="tf-card__worker-label tf-nowrap ${tone}">${escapeHtml(label)}</span>
        </div>
        ${time}
      </div>
    </div>`
  if (!worker) {
    return card.lane === 'needs_confirm'
      ? singleRow('idle · 等待确认', 'tf-confirm', 'tf-dot--confirm')
      : singleRow('idle · --', '', 'tf-dot--idle')
  }
  const line = workerLine(worker)
  if (line.state === 'idle') return singleRow(workerLabel(worker), '', 'tf-dot--idle')
  const stateClass =
    line.state === 'running'
      ? 'tf-success'
      : line.state === 'blocked'
        ? 'tf-danger'
        : line.state === 'waiting'
          ? 'tf-warning'
          : 'tf-muted'
  const dotClass =
    line.state === 'running'
      ? 'tf-dot--success tf-pulse'
      : line.state === 'blocked'
        ? 'tf-dot--danger'
        : line.state === 'waiting'
          ? 'tf-dot--warning'
          : 'tf-dot--idle'
  return `<div class="tf-card__worker">
    <div class="tf-card__worker-row">
      <span class="tf-dot ${dotClass}"></span>
      <span class="tf-card__worker-label" title="${escapeHtml(workerLabel(worker))}">${escapeHtml(workerLabel(worker))}</span>
    </div>
    <div class="tf-card__meta-row">
      <span class="tf-card__state ${stateClass}">${escapeHtml(line.text)}</span>
      ${time}
    </div>
  </div>`
}

function cardHtml(card: BoardCard): string {
  const selected = snapshot?.focus.chatId === card.orchestratorChatId
  const drift = card.driftAlerts[0]
  const driftIcon = drift
    ? `<span class="tf-card__warning" title="${escapeHtml(drift.detail)}">${icon('warning', 14)}</span>`
    : ''
  const bot = card.targetBots[0]
  const botPill = bot
    ? `<span class="tf-card__bot" title="${escapeHtml(card.targetBots.map((target) => target.botName).join('、'))}">${escapeHtml(bot.botName)}</span>`
    : ''
  const summary =
    card.lane === 'needs_confirm' && card.confirmSummary
      ? `<div class="tf-card__summary" title="${escapeHtml(card.confirmSummary)}">${escapeHtml(card.confirmSummary)}</div>`
      : ''
  // A local todo「待分配」card carries a one-click start that creates an orchestrator chat.
  const todo = card.todo
  const todoBlock = todo
    ? `<div class="tf-card__todo">
        ${todo.description ? `<div class="tf-card__summary" title="${escapeHtml(todo.description)}">${escapeHtml(todo.description)}</div>` : ''}
        <button class="tf-primary-btn" type="button" data-action="start-todo" data-card-id="${escapeHtml(card.cardId)}"${todo.starting ? ' disabled' : ''}>${todo.starting ? '创建会话中…' : icon('arrow-right', 14) + ' 开始'}</button>
      </div>`
    : ''
  return `<article class="tf-card${selected ? ' is-selected' : ''}${draggingCardId === card.cardId ? ' is-dragging' : ''}${todo ? ' tf-card--todo' : ''}"
      data-card-id="${escapeHtml(card.cardId)}"
      data-lane="${card.lane}"
      data-chat-id="${escapeHtml(card.orchestratorChatId)}"
      draggable="true"
      tabindex="0"
      role="button"
      aria-label="${escapeHtml(`${card.title}，${card.subStatus}`)}"
      aria-grabbed="${draggingCardId === card.cardId ? 'true' : 'false'}">
    <div class="tf-card__head">
      <div class="tf-card__title-row">
        <span class="tf-dot ${laneDotClass(card.lane)}"></span>
        <h3 class="tf-title-sm tf-card__title tf-clamp-2" title="${escapeHtml(card.title)}">${escapeHtml(card.title)}</h3>
        ${driftIcon}
      </div>
      ${botPill}
    </div>
    ${todo ? '' : `<div class="tf-card__repo" title="${escapeHtml(repoBranchOf(card))}">${escapeHtml(repoBranchOf(card))}</div>`}
    ${summary}
    ${todoBlock}
    ${todo ? '' : workerBlock(card)}
    ${cleanupStrip(card)}
  </article>`
}

function dropzoneHtml(lane: LaneId): string {
  const restoring = dragSourceLane === 'done' && lane !== 'done'
  const label = restoring ? `释放以恢复为${LANE_TITLES[lane]}` : `释放以移入${LANE_TITLES[lane]}`
  return `<div class="tf-dropzone" data-dropzone="${lane}">${icon('move-in', 16)}<span>${escapeHtml(label)}</span></div>`
}

function columnHtml(lane: LaneId): string {
  const all = (snapshot?.cards ?? []).filter((card) => card.lane === lane)
  const visible = all.filter(matches)
  const cards = visible.map(cardHtml).join('')
  const empty = visible.length === 0
    ? `<div class="tf-column__empty"><span>${all.length === 0 ? `暂无${LANE_TITLES[lane]}任务` : '没有匹配的任务'}</span></div>`
    : ''
  return `<section class="tf-column" data-lane="${lane}">
    <div class="tf-column__head">
      <div class="tf-column__title">
        <span class="tf-dot tf-dot--8 ${laneDotClass(lane)}"></span>
        <h2 class="tf-title-md tf-column__name">${escapeHtml(LANE_TITLES[lane])}</h2>
        <span class="tf-column__count">${visible.length}</span>
      </div>
    </div>
    <div class="tf-column__body tf-scroll" data-lane-body="${lane}">
      ${loading && !snapshot ? '<div class="tf-skeleton-card"></div><div class="tf-skeleton-card"></div>' : `${cards}${empty}`}
    </div>
  </section>`
}

function renderColumns(): void {
  dropLane = null
  columns.innerHTML = LANES.map(columnHtml).join('')
}

function renderFilters(): void {
  const cards = snapshot?.cards ?? []
  const botNames = [...new Set(cards.flatMap((card) => card.targetBots.map((bot) => bot.botName)))].sort()
  const repos = [...new Set(cards.flatMap((card) => card.projects))].sort()
  const previousBot = botFilterValue
  const previousRepo = repoFilterValue
  botFilter.innerHTML = ['<option value="all">全部 Bot</option>']
    .concat(botNames.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`))
    .join('')
  repoFilter.innerHTML = ['<option value="all">全部仓库</option>']
    .concat(repos.map((repo) => `<option value="${escapeHtml(repo)}">${escapeHtml(repo)}</option>`))
    .join('')
  botFilterValue = botNames.includes(previousBot) ? previousBot : 'all'
  repoFilterValue = repos.includes(previousRepo) ? previousRepo : 'all'
  botFilter.value = botFilterValue
  repoFilter.value = repoFilterValue
  driftToggle.setAttribute('aria-pressed', driftOnly ? 'true' : 'false')
}

function renderTopbar(): void {
  const settings = snapshot?.settings
  const name = settings?.orchestratorBot?.trim()
  orchestratorLabel.textContent = name && name.length > 0 ? name : '未配置编排 Bot'
  orchestratorPill.title = name && name.length > 0 ? `编排 Bot：${name}（点击配置）` : '未配置编排 Bot（点击配置）'
  orchestratorDot.className = `tf-dot ${name && name.length > 0 ? 'tf-dot--success' : 'tf-dot--idle'}`
  collapseToggle.checked = collapseOld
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
  renderColumns()
  renderError()
  renderNote()
  renderRefresh()
  renderWatchdogPill()
  renderModal()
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
          <span class="tf-dot tf-dot--success tf-pulse"></span>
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
    board.removeAttribute('aria-hidden')
    board.classList.remove('tf-locked')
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
  board.setAttribute('aria-hidden', 'true')
  board.classList.add('tf-locked')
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
  if (!todo) return
  try {
    const answer = await orca.plugin.request(
      'taskflow.startTodo',
      { id: todo.id },
      { timeoutMs: 120_000 },
    )
    showToast(answer.ok ? answer.message || '已创建编排会话' : answer.message)
    await load(true)
  } catch (failure) {
    error = `创建编排会话失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
    await load(true)
  }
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
  if (dragSourceLane === 'done') return target !== 'done'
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
  body.appendChild(node)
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
})

columns.addEventListener('dragover', (event) => {
  const body = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-lane-body]')
  if (!body || !draggingCardId) return
  const lane = body.dataset.laneBody as LaneId | undefined
  if (!lane) return
  // The drop must be accepted even for a derived lane, so the person gets the gentle explanation.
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

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  const actionElement = target?.closest<HTMLElement>('[data-action]')
  const action = actionElement?.dataset.action
  if (action === 'clear-filters') {
    query = ''
    searchInput.value = ''
    botFilterValue = 'all'
    repoFilterValue = 'all'
    driftOnly = false
    botFilter.value = 'all'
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
      if (chatId) void orca.plugin.request('taskflow.openNode', { chatId })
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
  if (modal) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!modalBusy) closeModal()
      return
    }
    if (event.key === 'Tab') {
      const focusable = [...modalRoot.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
      if (focusable.length === 0) return
      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      const active = document.activeElement as HTMLElement | null
      if (event.shiftKey && (active === first || !modalRoot.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    return
  }
  if (event.key !== 'Enter' && event.key !== ' ') return
  const card = (event.target as HTMLElement | null)?.closest<HTMLElement>('.tf-card')
  if (!card) return
  event.preventDefault()
  const found = snapshot?.cards.find((candidate) => candidate.cardId === card.dataset.cardId)
  if (found) void selectCard(found)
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
})

botFilter.addEventListener('change', () => {
  botFilterValue = botFilter.value
  renderColumns()
})

repoFilter.addEventListener('change', () => {
  repoFilterValue = repoFilter.value
  renderColumns()
})

driftToggle.addEventListener('click', () => {
  driftOnly = !driftOnly
  driftToggle.setAttribute('aria-pressed', driftOnly ? 'true' : 'false')
  renderColumns()
})

collapseToggle.addEventListener('change', () => {
  collapseOld = collapseToggle.checked
  renderColumns()
})

refreshButton.addEventListener('click', () => void refreshNow())
settingsButton.addEventListener('click', () => drawer.open())
watchdogPill.addEventListener('click', () => watchdogDrawer.open(watchdogPill))
orchestratorPill.addEventListener('click', () => drawer.open())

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
