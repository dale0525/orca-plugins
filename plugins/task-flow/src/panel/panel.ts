// The right-docked panel: one orchestrator session's local relation tree drawn as a top-down
// three-layer DAG of avatar nodes — the orchestrator root row, its downstream bot cards, and the
// active unfinished workers — joined by a separate SVG connector layer that sits under the cards and
// draws no arrowheads. Every card carries its own avatar, status and agent/runtime, and jumps to the
// middle bar on click. Geometry mirrors docs/design/ac06f1a6ba5243988aa3e4511c84576c.html.
import { type DriftAlert, type FlowCardNode, type Snapshot } from '../protocol.ts'
import { avatarHtml } from '../ui/avatar.ts'
import { hydrateBotAvatars, type AvatarFetch } from '../ui/bot-avatars.ts'
import { mountSettingsDrawer } from '../ui/drawer.ts'
import { mountWatchdogDrawer } from '../ui/watchdog-drawer.ts'
import { escapeHtml, flowStatusMeta, formatDuration, relativeTime } from '../ui/format.ts'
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
  watchdogPill.innerHTML = `<span class="tf-watchdog-pill__dot"></span><span>巡检 ${total}</span>`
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

/* ------------------------------------------------------------------ DAG layout */

/** The three layers the design draws, derived from the flat flow-node graph alone. */
type DagLayout = {
  root: FlowCardNode | null
  /** Downstream bot rows, one per hop away from the root (a 3rd-hop bot gets its own row). */
  botRows: FlowCardNode[][]
  workers: FlowCardNode[]
}

function layoutOf(nodes: FlowCardNode[]): DagLayout {
  const root =
    nodes.find((node) => node.kind === 'orchestrator') ??
    nodes.find((node) => !node.parentNodeId) ??
    null
  const bots = nodes.filter((node) => node.kind === 'bot' && node.nodeId !== root?.nodeId)
  const workers = nodes.filter((node) => node.kind === 'worker' && node.nodeId !== root?.nodeId)

  const byParent = new Map<string, FlowCardNode[]>()
  for (const bot of bots) {
    const key = bot.parentNodeId ?? ''
    const list = byParent.get(key) ?? []
    list.push(bot)
    byParent.set(key, list)
  }

  const botRows: FlowCardNode[][] = []
  const placed = new Set<string>()
  let frontier = [root?.nodeId ?? '']
  while (frontier.length > 0) {
    const row: FlowCardNode[] = []
    const next: string[] = []
    for (const parentId of frontier) {
      for (const bot of byParent.get(parentId) ?? []) {
        if (placed.has(bot.nodeId)) continue
        placed.add(bot.nodeId)
        row.push(bot)
        next.push(bot.nodeId)
      }
    }
    if (row.length === 0) break
    botRows.push(row)
    frontier = next
  }
  // A bot whose parent is outside this tree (a sliced focus subtree) still gets a row of its own.
  const orphans = bots.filter((bot) => !placed.has(bot.nodeId))
  if (orphans.length > 0) botRows.push(orphans)

  return { root, botRows, workers }
}

function agentLine(node: FlowCardNode): string {
  if (node.agent && node.model) return `${node.agent} · ${node.model}`
  return node.agent ?? node.model ?? ''
}

function statusHtml(node: FlowCardNode, labelOverride?: string): string {
  // A delivered branch always says「本轮已交付」, even when its raw status already reads done.
  const meta = node.isDelivered
    ? ({ label: labelOverride ?? '本轮已交付', tone: 'planned', breathe: false } as const)
    : flowStatusMeta(node.status)
  return (
    `<span class="tf-flow-state tf-flow-state--${meta.tone}">` +
    `<span class="tf-flow-state__dot${meta.breathe ? ' tf-breathe' : ''}"></span>` +
    `<span>${escapeHtml(labelOverride ?? meta.label)}</span></span>`
  )
}

function avatarHtmlOf(node: FlowCardNode, glow = false): string {
  const tone = flowStatusMeta(node.status).tone
  return `<span class="tf-node__avatar tf-node__avatar--${tone}${glow ? ' tf-node__avatar--glow' : ''}">${avatarHtml(node.avatar, 'lg')}</span>`
}

function cardAttributes(node: FlowCardNode, highlighted: boolean, extraClass: string): string {
  const label = `${node.botName || node.title} ${node.title} ${flowStatusMeta(node.status).label}`
  return (
    `class="tf-node ${extraClass}${highlighted ? ' is-current' : ''}" ` +
    `data-node-id="${escapeHtml(node.nodeId)}" ` +
    `data-parent-node-id="${escapeHtml(node.parentNodeId ?? '')}" ` +
    `data-kind="${escapeHtml(node.kind)}" ` +
    `data-status="${escapeHtml(node.status)}" ` +
    `role="button" tabindex="0" aria-label="${escapeHtml(label)}"`
  )
}

function currentBadge(): string {
  return '<span class="tf-node__current">当前对话</span>'
}

/** Layer 1 — the orchestrator's own row card: face left, clean title, status + duration below. */
function rootCardHtml(node: FlowCardNode, highlighted: boolean): string {
  const startedAt = node.startedAt ?? node.lastActivityAt ?? 0
  const elapsed = startedAt > 0 ? formatDuration(Date.now() - startedAt) : '—'
  return `
    <section class="tf-dag__layer tf-dag__layer--root">
      <div ${cardAttributes(node, highlighted, 'tf-node--root')}>
        <div class="tf-node__root-row">
          ${avatarHtmlOf(node)}
          <div class="tf-node__root-main">
            <div class="tf-node__root-top">
              <div class="tf-node__title--heading tf-clamp-2" title="${escapeHtml(node.title)}">${escapeHtml(node.title)}</div>
              <span class="tf-node__time" data-elapsed-from="${startedAt}">${escapeHtml(elapsed)}</span>
            </div>
            <div class="tf-node__root-meta">${statusHtml(node, node.status === 'needs_you' ? '待你确认' : undefined)}</div>
          </div>
        </div>
      </div>
    </section>
  `
}

/** Layer 2 — a downstream bot avatar node: face, name, 4-state badge, 1–2 line activity, duration. */
function botCardHtml(node: FlowCardNode, highlighted: boolean): string {
  const startedAt = node.startedAt ?? node.lastActivityAt ?? 0
  const elapsed = startedAt > 0 ? formatDuration(Date.now() - startedAt) : '—'
  const name = node.botName || node.title
  const delivered = node.isDelivered === true
  const activity = node.activityText || node.title
  // `agent · model` and the branch only survive as a tooltip; the face carries no machine noise.
  const detail = [agentLine(node), [node.projectName, node.branch].filter(Boolean).join(' · ')]
    .filter((part) => part.length > 0)
    .join(' ｜ ')
  return `
    <div ${cardAttributes(node, highlighted, `tf-node--bot${delivered ? ' tf-node--delivered' : ''}`)}>
      ${node.isActiveFocus === true && !delivered ? currentBadge() : ''}
      <div class="tf-node__bot">
        ${avatarHtmlOf(node, flowStatusMeta(node.status).tone === 'working' && !delivered)}
        <div class="tf-node__bot-name" title="${escapeHtml(detail ? `${name} ｜ ${detail}` : name)}">${escapeHtml(name)}</div>
        ${statusHtml(node)}
        <div class="tf-node__activity tf-clamp-2" title="${escapeHtml(activity)}">${escapeHtml(activity)}</div>
        <span class="tf-node__time" data-elapsed-from="${startedAt}">${escapeHtml(elapsed)}</span>
      </div>
    </div>
  `
}

/** Layer 3 — an active unfinished worker: task name, 推进中, duration. No agent/model noise. */
function workerCardHtml(node: FlowCardNode, highlighted: boolean): string {
  const tone = flowStatusMeta(node.status).tone
  const agent = agentLine(node)
  const startedAt = node.startedAt ?? 0
  const elapsed = startedAt > 0 ? formatDuration(Date.now() - startedAt) : '—'
  const title = node.title || node.branch || node.nodeId
  return `
    <div ${cardAttributes(node, highlighted, `tf-node--worker tf-node--worker-${tone}`)}>
      <div class="tf-node__worker-head">
        <span class="tf-node__worker-icon tf-flow-state--${tone}">${icon('terminal', 14)}</span>
        <span class="tf-node__worker-title" title="${escapeHtml(agent ? `${title} ｜ ${agent}` : title)}">${escapeHtml(title)}</span>
      </div>
      <div class="tf-node__worker-foot">
        ${statusHtml(node)}
        <span class="tf-node__time" data-elapsed-from="${startedAt}">${escapeHtml(elapsed)}</span>
      </div>
    </div>
  `
}

/* ------------------------------------------------------------------ connectors */

/** Redraw the orthogonal connectors once the browser has laid the cards out. */
function scheduleDrawConnectors(): void {
  if (drawFrame) cancelAnimationFrame(drawFrame)
  drawFrame = requestAnimationFrame(() => {
    drawFrame = requestAnimationFrame(() => drawConnectors())
  })
}

/** A single observer that follows whichever `.tf-dag` is currently mounted. */
let dagObserver: ResizeObserver | null = null
function observeDag(dag: HTMLElement | null): void {
  if (typeof ResizeObserver === 'undefined') return
  if (!dagObserver) dagObserver = new ResizeObserver(() => scheduleDrawConnectors())
  dagObserver.disconnect()
  if (dag) dagObserver.observe(dag)
}

type Anchor = {
  parent: string | null
  kind: string
  status: string
  left: number
  right: number
  top: number
  bottom: number
  centerX: number
}

function drawConnectors(): void {
  const svg = main.querySelector<SVGSVGElement>('.tf-flow-connectors')
  const dag = main.querySelector<HTMLElement>('.tf-dag')
  if (!svg || !dag) return
  const mainRect = main.getBoundingClientRect()
  const scrollTop = main.scrollTop
  const anchors = new Map<string, Anchor>()
  for (const element of dag.querySelectorAll<HTMLElement>('.tf-node')) {
    const nodeId = element.dataset.nodeId ?? ''
    if (!nodeId) continue
    const rect = element.getBoundingClientRect()
    anchors.set(nodeId, {
      parent: element.dataset.parentNodeId || null,
      kind: element.dataset.kind ?? '',
      status: element.dataset.status ?? '',
      left: rect.left - mainRect.left,
      right: rect.right - mainRect.left,
      top: rect.top - mainRect.top + scrollTop,
      bottom: rect.bottom - mainRect.top + scrollTop,
      centerX: (rect.left + rect.right) / 2 - mainRect.left,
    })
  }
  // The connector canvas is as tall as the DAG's own content, never `main.scrollHeight` — otherwise
  // the absolutely-positioned svg feeds back into the scroll height and keeps growing.
  const width = main.clientWidth
  const height = dag.offsetTop + dag.offsetHeight
  svg.setAttribute('width', String(Math.max(width, 1)))
  svg.setAttribute('height', String(Math.max(height, 1)))

  const childrenOf = new Map<string, { anchor: Anchor }[]>()
  for (const anchor of anchors.values()) {
    if (!anchor.parent) continue
    if (!anchors.has(anchor.parent)) continue
    const list = childrenOf.get(anchor.parent) ?? []
    list.push({ anchor })
    childrenOf.set(anchor.parent, list)
  }

  const staticParts: string[] = []
  const activeParts: string[] = []
  const markers: string[] = []
  const addPath = (d: string, active: boolean, endX: number, endY: number): void => {
    if (active) {
      activeParts.push(`<path d="${d}" class="tf-flow-line tf-flow-line--active"></path>`)
      return
    }
    staticParts.push(`<path d="${d}" class="tf-flow-line tf-flow-line--static"></path>`)
    // The resting link ends in a 5×5 square, exactly as the design draws it.
    markers.push(
      `<rect x="${endX - 2.5}" y="${endY - 5}" width="5" height="5" class="tf-flow-marker-square"></rect>`,
    )
  }

  // Only the worker at the very top of Layer 3 can take a straight trunk: every other card in the
  // stack is full width, so a centre line from a lower parent would run across the cards above it.
  const workers = [...anchors.values()]
    .filter((anchor) => anchor.kind === 'worker')
    .sort((left, right) => left.top - right.top)
  const trunkParentId = workers[0]?.parent ?? null
  const workerTop = workers.length > 0 ? Math.min(...workers.map((worker) => worker.top)) : 0

  let gutterLane = 0
  /** Bot cards only: a corridor must be clear of every card in the span it crosses. */
  const clearCorridorFor = (fromY: number, toY: number): number | null => {
    const cards = [...anchors.values()]
    const xs: number[] = []
    const sorted = cards.slice().sort((left, right) => left.left - right.left)
    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1]!
      const next = sorted[index]!
      if (previous.right < next.left) xs.push((previous.right + next.left) / 2)
    }
    const left = Math.min(...cards.map((card) => card.left))
    const right = Math.max(...cards.map((card) => card.right))
    xs.push(Math.max(2, left - 6), Math.min(Math.max(width, 1) - 2, right + 6))
    for (const x of xs) {
      const clear = cards.every(
        (card) => x <= card.left || x >= card.right || toY <= card.top || fromY >= card.bottom,
      )
      if (clear) return x
    }
    return null
  }
  for (const [parentId, children] of childrenOf) {
    const parent = anchors.get(parentId)
    if (!parent) continue
    const botChildren = children.filter((child) => child.anchor.kind !== 'worker').map((child) => child.anchor)
    const workerChildren = children
      .filter((child) => child.anchor.kind === 'worker')
      .map((child) => child.anchor)
      .sort((left, right) => left.top - right.top)

    if (botChildren.length > 0) {
      // One shared horizontal bus per parent, half way down the empty gap to the next layer.
      const firstTop = Math.min(...botChildren.map((child) => child.top))
      const busY = parent.bottom + (firstTop - parent.bottom) / 2
      for (const child of botChildren) {
        // A bot in the first row drops straight down from the bus. Once 3+ bots wrap onto a second
        // row, that straight drop would run across the back of a first-row card, so those detour
        // through a clear column corridor (the gutter between the grid columns, else an edge).
        const straight = child.top <= firstTop + 0.5
        const corridor = straight ? null : clearCorridorFor(busY, child.top)
        const d =
          corridor === null
            ? `M ${parent.centerX} ${parent.bottom} V ${busY} H ${child.centerX} V ${child.top}`
            : `M ${parent.centerX} ${parent.bottom} V ${busY} H ${corridor} V ${child.top - 6} ` +
              `H ${child.centerX} V ${child.top}`
        addPath(d, child.status === 'working', child.centerX, child.top)
      }
    }

    if (workerChildren.length > 0) {
      const isTrunkParent = parentId === trunkParentId
      // The bus sits in the empty gap between the bot rows and the worker stack: below its own
      // parent, above every worker card, so the horizontal run never crosses a card's back.
      const busY = parent.bottom + Math.max(2, Math.min(12, (workerTop - parent.bottom) / 2))
      for (const [index, child] of workerChildren.entries()) {
        if (isTrunkParent && index === 0) {
          addPath(
            `M ${parent.centerX} ${parent.bottom} V ${child.top}`,
            child.status === 'working',
            parent.centerX,
            child.top,
          )
          continue
        }
        // Everything else detours through the clear 12px corridor left of the worker stack, so no
        // line ever crosses a card's back.
        const gutterX = Math.max(2, child.left - 6 - (gutterLane % 3) * 3)
        gutterLane += 1
        const entryY = child.top - 7
        const d =
          `M ${parent.centerX} ${parent.bottom} V ${busY} H ${gutterX} V ${entryY} ` +
          `H ${child.centerX} V ${child.top}`
        addPath(d, child.status === 'working', child.centerX, child.top)
      }
    }
  }

  // Resting lines first, live dashed lines second: where the two share a trunk the flowing glow wins.
  svg.innerHTML = [...staticParts, ...activeParts, ...markers].join('')
}

/* ------------------------------------------------------------------ rendering */

function renderMain(): void {
  if (loading) {
    main.innerHTML = `<div class="tf-dag"><div class="tf-skeleton"><div class="tf-skeleton__row"></div><div class="tf-skeleton__row"></div><div class="tf-skeleton__row"></div></div></div>`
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

  const layout = layoutOf(tree.flowNodes)
  if (!layout.root && layout.botRows.length === 0 && layout.workers.length === 0) {
    main.innerHTML = `
      <div class="tf-empty">
        <p class="tf-title-md tf-empty__title">这条编排会话还没有下游节点</p>
        <p class="tf-empty__hint">一旦它派出下游 Bot 或 Worker，这里会按自顶向下的三层拓扑展开。</p>
        <button class="tf-primary-btn" type="button" data-action="open-board">打开看板</button>
      </div>
    `
    return
  }

  const highlightedId = snapshot?.focus.highlightedNodeId ?? null
  const sections: string[] = []
  if (layout.root) sections.push(rootCardHtml(layout.root, layout.root.nodeId === highlightedId))
  for (const row of layout.botRows) {
    const cards = row.map((node) => botCardHtml(node, node.nodeId === highlightedId)).join('')
    sections.push(
      `<section class="tf-dag__layer tf-dag__layer--bots" data-count="${row.length}">${cards}</section>`,
    )
  }
  if (layout.workers.length > 0) {
    const cards = layout.workers.map((node) => workerCardHtml(node, node.nodeId === highlightedId)).join('')
    sections.push(`<section class="tf-dag__layer tf-dag__layer--workers">${cards}</section>`)
  }

  main.innerHTML = `<svg class="tf-flow-connectors" aria-hidden="true" focusable="false"></svg><div class="tf-dag" id="dag-root">${sections.join('')}</div>`
  observeDag(main.querySelector<HTMLElement>('.tf-dag'))
  hydrateBotAvatars(main, fetchAvatar)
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

/** The dropdown lists exactly the orchestrator bot's currently visible, still-open tab sessions. */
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
  select.innerHTML = options.join('')
  // A focused chat the list does not hold (a downstream session, or one the open-set filter just
  // dropped) must never leave the <select> blank: fall back to the auto-follow entry.
  const known = current.length > 0 && sessions.some((session) => session.chatId === current)
  select.value = known ? current : ''
  const selectedLabel = known
    ? (sessions.find((session) => session.chatId === current)?.title ?? current.slice(0, 8))
    : '自动跟随当前工作区'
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
  const card = target?.closest<HTMLElement>('.tf-node')
  if (card && !target?.closest('button')) {
    const nodeId = card.dataset.nodeId
    if (nodeId) void focusFlowNode(nodeId)
  }
})

document.addEventListener('keydown', (event) => {
  const active = document.activeElement as HTMLElement | null
  // Only the focused DAG card answers Enter / Space, so a button keeps its own activation.
  if (event.key !== 'Enter' && event.key !== ' ') return
  if (!active || !active.classList.contains('tf-node')) return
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
// The `.tf-dag` observer (set up per render) covers card-height changes without the scroll listener
// that used to redraw on every scroll for no reason (content coords do not move on scroll).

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

// The relative clocks ("2m ago") and worker elapsed timers tick without rebuilding the DAG: only the
// `[data-time-ts]` / `[data-elapsed-from]` text nodes are rewritten, so keyboard focus and scroll
// stay put.
setInterval(() => {
  if (loading) return
  const now = Date.now()
  for (const element of main.querySelectorAll<HTMLElement>('[data-time-ts]')) {
    const ts = Number(element.dataset.timeTs)
    if (Number.isFinite(ts) && ts > 0) element.textContent = relativeTime(ts, now)
  }
  for (const element of main.querySelectorAll<HTMLElement>('[data-elapsed-from]')) {
    const ts = Number(element.dataset.elapsedFrom)
    if (Number.isFinite(ts) && ts > 0) element.textContent = formatDuration(now - ts)
  }
  if (!syncing && lastSyncAt > 0) syncStatus.textContent = `已同步 · ${relativeTime(lastSyncAt, now)}`
}, 30_000)

void load()
