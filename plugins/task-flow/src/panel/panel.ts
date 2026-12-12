// The right-docked panel: one orchestrator session's local relation tree drawn as a vertical flow.
// Every bot chat and every worker conversation is its own card, laid out by `parentNodeId` depth and
// joined by real SVG orthogonal connectors. No overview, no tabs, no `Bots / ...` path label — each
// card carries its own avatar, status and agent/runtime, and jumps to the middle bar on click.
import {
  type DriftAlert,
  type FlowCardNode,
  type Snapshot,
} from '../protocol.ts'
import { avatarHtml } from '../ui/avatar.ts'
import { hydrateBotAvatars, type AvatarFetch } from '../ui/bot-avatars.ts'
import { mountSettingsDrawer } from '../ui/drawer.ts'
import { mountWatchdogDrawer } from '../ui/watchdog-drawer.ts'
import { escapeHtml, flowStatusMeta, relativeTime } from '../ui/format.ts'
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
let drawFrame = 0

/** Pull a bot's avatar bytes on demand (the snapshot only carries a reference). */
const fetchAvatar: AvatarFetch = (botId) => orca.plugin.request('taskflow.getAvatar', { botId })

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

/* ------------------------------------------------------------------ flow tree */

/** The depth of a flow node, walked up its `parentNodeId` chain. */
function depthOf(node: FlowCardNode, byId: Map<string, FlowCardNode>): number {
  let depth = 0
  let current: FlowCardNode | undefined = node
  const seen = new Set<string>()
  while (current?.parentNodeId && byId.has(current.parentNodeId) && !seen.has(current.nodeId)) {
    seen.add(current.nodeId)
    depth += 1
    current = byId.get(current.parentNodeId)
  }
  return depth
}

function flowCardHtml(node: FlowCardNode, depth: number, highlighted: boolean): string {
  const status = flowStatusMeta(node.status)
  const agentLabel =
    node.agent && node.model ? `${node.agent} · ${node.model}` : node.agent ? node.agent : node.model ?? ''
  const timeTs = node.startedAt ?? node.lastActivityAt ?? 0
  const time = relativeTime(timeTs, Date.now())
  const projectBranch = [node.projectName, node.branch].filter((part): part is string => Boolean(part)).join(' · ')
  const name = node.botName || node.title
  const badge = `<span class="tf-flow-status tf-flow-status--${status.tone}"><span class="tf-flow-status__dot${status.breathe ? ' tf-breathe' : ''}"></span>${escapeHtml(status.label)}</span>`
  const currentBadge = highlighted ? `<span class="tf-flow-card__current">当前</span>` : ''
  const projectLine = projectBranch
    ? `<div class="tf-flow-card__project tf-mono-sm tf-truncate" title="${escapeHtml(projectBranch)}">${escapeHtml(projectBranch)}</div>`
    : ''
  return `
    <div class="tf-flow-node" data-node-id="${escapeHtml(node.nodeId)}" data-parent-node-id="${escapeHtml(node.parentNodeId ?? '')}" style="padding-left:${depth * 20}px">
      <div class="tf-flow-card${highlighted ? ' is-current' : ''}" role="button" tabindex="0" data-node-id="${escapeHtml(node.nodeId)}" data-status="${escapeHtml(node.status)}" aria-label="${escapeHtml(`${name} ${node.title} ${status.label}`)}">
        ${currentBadge}
        <div class="tf-flow-card__row">
          ${avatarHtml(node.avatar, 'lg')}
          <div class="tf-flow-card__main">
            <div class="tf-flow-card__name-row">
              <span class="tf-flow-card__name tf-title-sm tf-truncate" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
              ${badge}
            </div>
            <div class="tf-flow-card__title tf-clamp-2" title="${escapeHtml(node.title)}">${escapeHtml(node.title)}</div>
            <div class="tf-flow-card__meta">
              <span class="tf-flow-card__agent tf-mono-sm tf-truncate" title="${escapeHtml(agentLabel)}">${escapeHtml(agentLabel)}</span>
              <span class="tf-flow-card__time tf-mono-sm" data-time-ts="${timeTs}">${escapeHtml(time)}</span>
            </div>
            ${projectLine}
          </div>
        </div>
      </div>
    </div>
  `
}

/** Redraw the orthogonal connectors once the browser has laid the cards out. */
function scheduleDrawConnectors(): void {
  if (drawFrame) cancelAnimationFrame(drawFrame)
  drawFrame = requestAnimationFrame(() => {
    drawFrame = requestAnimationFrame(() => drawConnectors())
  })
}

/** A single observer that follows whichever `.tf-flow-list` is currently mounted. */
let flowListObserver: ResizeObserver | null = null
function observeFlowList(list: HTMLElement | null): void {
  if (typeof ResizeObserver === 'undefined') return
  if (!flowListObserver) flowListObserver = new ResizeObserver(() => scheduleDrawConnectors())
  flowListObserver.disconnect()
  if (list) flowListObserver.observe(list)
}

function drawConnectors(): void {
  const svg = main.querySelector<SVGSVGElement>('.tf-flow-connectors')
  const list = main.querySelector<HTMLElement>('.tf-flow-list')
  if (!svg || !list) return
  const mainRect = main.getBoundingClientRect()
  const scrollTop = main.scrollTop
  const nodeEls = Array.from(list.querySelectorAll<HTMLElement>('.tf-flow-node'))
  const geometry = new Map<
    string,
    { parent: string | null; left: number; bottom: number; midY: number }
  >()
  for (const nodeEl of nodeEls) {
    const card = nodeEl.querySelector<HTMLElement>('.tf-flow-card')
    if (!card) continue
    const nodeId = nodeEl.dataset.nodeId ?? ''
    const rect = card.getBoundingClientRect()
    geometry.set(nodeId, {
      parent: nodeEl.dataset.parentNodeId || null,
      left: rect.left - mainRect.left,
      bottom: rect.bottom - mainRect.top + scrollTop,
      midY: (rect.top + rect.bottom) / 2 - mainRect.top + scrollTop,
    })
  }
  svg.setAttribute('width', String(main.scrollWidth))
  // The connector canvas is as tall as the flow list's own content, never `main.scrollHeight` —
  // otherwise the absolutely-positioned svg feeds back into the scroll height and keeps growing.
  const listHeight = list.offsetTop + list.offsetHeight
  svg.setAttribute('height', String(listHeight))
  svg.setAttribute('viewBox', `0 0 ${Math.max(main.scrollWidth, 1)} ${Math.max(listHeight, 1)}`)
  const parts: string[] = []
  for (const nodeEl of nodeEls) {
    const node = geometry.get(nodeEl.dataset.nodeId ?? '')
    if (!node || !node.parent) continue
    const parent = geometry.get(node.parent)
    if (!parent) continue
    const startX = parent.left + 10
    const startY = parent.bottom
    const endX = node.left
    const endY = node.midY
    const active = (nodeEl.querySelector<HTMLElement>('.tf-flow-card')?.dataset.status ?? '') === 'working'
    const d = `M ${startX} ${startY} V ${endY} H ${endX}`
    parts.push(`<path d="${d}" class="tf-flow-line ${active ? 'tf-flow-line--active' : 'tf-flow-line--static'}"></path>`)
  }
  svg.innerHTML = parts.join('')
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
  main.innerHTML = `<svg class="tf-flow-connectors" id="flow-connectors" aria-hidden="true" focusable="false"></svg><div class="tf-flow-tree" id="flow-tree"></div>`
  // `main` was replaced; rebind the two nodes we draw into.
  const freshTree = main.querySelector<HTMLElement>('#flow-tree')
  if (!freshTree) return
  const byId = new Map<string, FlowCardNode>()
  for (const node of tree.flowNodes) byId.set(node.nodeId, node)
  const highlightedId = snapshot?.focus.highlightedNodeId ?? null
  const cards = tree.flowNodes
    .map((node) => flowCardHtml(node, depthOf(node, byId), node.nodeId === highlightedId))
    .join('')
  freshTree.innerHTML = `<div class="tf-flow-list">${cards}</div>`
  observeFlowList(freshTree.querySelector<HTMLElement>('.tf-flow-list'))
  hydrateBotAvatars(freshTree, fetchAvatar)
  scheduleDrawConnectors()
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
  // With no tree the main area already shows the full error state and its single retry button; a
  // second retry in the top banner would be the double-重试 contradiction the design forbids.
  if (!error || !snapshot?.tree) {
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

/* ------------------------------------------------------------------ data flow */

async function load(force = false): Promise<void> {
  // A routine poll never re-sends the old `selectedChatId`: a manual pick is set once through
  // `taskflow.selectChat`, and re-sending it here raced the poll and fought a newer selection.
  try {
    snapshot = await orca.plugin.request('taskflow.getSnapshot', force ? { refresh: true } : {})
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
    // A hidden panel does not poll: keeping the 2s active-probe alive while nobody can see the panel
    // only renews `probeActive` for nothing. Reschedule and wait until it is visible again.
    if (typeof document !== 'undefined' && document.hidden) {
      schedule()
      return
    }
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

async function focusFlowNode(nodeId: string): Promise<void> {
  const node = snapshot?.tree?.flowNodes.find((candidate) => candidate.nodeId === nodeId)
  try {
    const answer = await orca.plugin.request('taskflow.focusNode', {
      nodeId,
      ...(node ? { focusTarget: node.focusTarget } : {}),
    })
    if (snapshot && answer.highlightedNodeId !== null) {
      snapshot = { ...snapshot, focus: { ...snapshot.focus, highlightedNodeId: answer.highlightedNodeId } }
      renderMain()
    }
    if (!answer.ok) showToast(answer.message || '切换失败')
  } catch (failure) {
    error = `聚焦会话失败：${failure instanceof Error ? failure.message : String(failure)}`
    renderError()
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

/** The bot that owns a chat, so `openNode` can name it as `--bot <bot>` instead of a bare chatId. */
function botIdForChat(chatId: string): string | undefined {
  const node = (snapshot?.tree?.flowNodes ?? []).find((candidate) => candidate.focusTarget.chatId === chatId)
  if (node?.focusTarget.botId) return node.focusTarget.botId
  return snapshot?.sessions.find((session) => session.chatId === chatId)?.botId ?? undefined
}

async function openNode(chatId: string): Promise<void> {
  try {
    const botId = botIdForChat(chatId)
    const answer = await orca.plugin.request('taskflow.openNode', { chatId, ...(botId ? { botId } : {}) })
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
  const card = target?.closest<HTMLElement>('.tf-flow-card')
  if (card && !target?.closest('button')) {
    const nodeId = card.dataset.nodeId
    if (nodeId) void focusFlowNode(nodeId)
  }
})

document.addEventListener('keydown', (event) => {
  const active = document.activeElement as HTMLElement | null
  // Only the focused flow card answers Enter / Space, so a button keeps its own activation.
  if (event.key !== 'Enter' && event.key !== ' ') return
  if (!active || !active.classList.contains('tf-flow-card')) return
  event.preventDefault()
  const nodeId = active.dataset.nodeId
  if (nodeId) void focusFlowNode(nodeId)
})

select.addEventListener('change', () => {
  void selectSession(select.value)
})

settingsButton.addEventListener('click', () => drawer.open())
watchdogPill.addEventListener('click', () => watchdogDrawer.open(watchdogPill))
openBoardButton.addEventListener('click', () => void openBoard())
refreshButton.addEventListener('click', () => void refreshNow())

window.addEventListener('resize', () => scheduleDrawConnectors())
// The `.tf-flow-list` observer (set up per render) covers card-height changes without the scroll
// listener that used to redraw on every scroll for no reason (content coords do not move on scroll).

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

// The relative clocks ("2m ago") tick without rebuilding the tree: only the `[data-time-ts]` text
// nodes are rewritten, so keyboard focus and scroll stay put.
setInterval(() => {
  if (loading) return
  const now = Date.now()
  for (const element of main.querySelectorAll<HTMLElement>('[data-time-ts]')) {
    const ts = Number(element.dataset.timeTs)
    if (Number.isFinite(ts) && ts > 0) element.textContent = relativeTime(ts, now)
  }
  if (!syncing && lastSyncAt > 0) syncStatus.textContent = `已同步 · ${relativeTime(lastSyncAt, now)}`
}, 30_000)

void load()
