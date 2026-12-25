// Small, pure presentation helpers shared by the full-width board's surfaces. Every string here is
// derived from the snapshot alone, so every card words the same state the same way.
import type {
  FlowCardStatus,
  FocusTarget,
  LaneId,
  ProjectOption,
  TodoProjectBinding,
  WorkerNode,
  WorkerSummary,
} from '../protocol.ts'

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** `2m ago` / `1h ago` / `3d ago`, matching the design's relative clock. */
export function relativeTime(timestamp: number | null, now: number): string {
  if (!timestamp || timestamp <= 0) return '—'
  const diff = Math.max(0, now - timestamp)
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** `3m` / `1h 5m` / `—` when the start time is unknown. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

const ITEM_STATUS_LABELS: Record<string, string> = {
  planned: '保活待命',
  in_progress: '进行中',
  waiting: '等待',
  needs_you: '待确认',
  blocked: '阻塞',
  done: '已完成',
  cancelled: '已取消',
}

/** Orca item states, worded the way the design words them. */
export function itemStatusLabel(status: string): string {
  return ITEM_STATUS_LABELS[status] ?? status
}

/** The lane's leading dot colour: 进行中 yellow · 已完成 green · 阻塞 deep-orange · 待确认 green. */
export function laneDotClass(lane: LaneId): string {
  switch (lane) {
    case 'in_progress':
      return 'tf-dot--working'
    case 'done':
      return 'tf-dot--success'
    case 'blocked':
      return 'tf-dot--danger'
    case 'needs_confirm':
      return 'tf-dot--confirm'
    default:
      return 'tf-dot--idle'
  }
}

/** The lane's chip tone, so the root card's badge says what the lane says. */
export function laneChipClass(lane: LaneId): string {
  switch (lane) {
    case 'in_progress':
      return 'tf-chip--working'
    case 'done':
      return 'tf-chip--success'
    case 'blocked':
      return 'tf-chip--blocked'
    case 'needs_confirm':
      return 'tf-chip--confirm'
    default:
      return ''
  }
}

export type WorkerLine = { state: 'running' | 'blocked' | 'waiting' | 'idle'; text: string }

/**
 * The board card's compact second line: `运行 3m` while a worker is live, `已阻塞 14m` when it is
 * blocked, `空闲 · --` when nothing is running. Never truncated by the layout.
 */
export function workerLine(worker: WorkerNode | undefined): WorkerLine {
  if (!worker) return { state: 'idle', text: '空闲 · --' }
  const elapsed = formatDuration(worker.elapsedMs)
  if (worker.active || worker.state === 'working') return { state: 'running', text: `运行 ${elapsed}` }
  if (worker.state === 'blocked' || worker.state === 'failed') return { state: 'blocked', text: `已阻塞 ${elapsed}` }
  if (worker.state === 'waiting') return { state: 'waiting', text: `等待 ${elapsed}` }
  return { state: 'idle', text: '空闲 · --' }
}

/** `agent · model`, or just the agent when the model is unknown. */
export function workerLabel(worker: WorkerNode | undefined): string {
  if (!worker) return '—'
  const agent = worker.agent && worker.agent !== 'unknown' ? worker.agent : 'agent'
  return worker.model ? `${agent} · ${worker.model}` : agent
}

export type FlowStatusTone = 'success' | 'warning' | 'danger' | 'planned' | 'confirm' | 'working' | 'blocked' | 'idle'

export type FlowStatusMeta = { label: string; tone: FlowStatusTone; breathe: boolean }

/** The label, tone and breathing flag for a flow card's status, all worded in pure Chinese. */
export function flowStatusMeta(status: FlowCardStatus): FlowStatusMeta {
  switch (status) {
    case 'working':
      return { label: '推进中', tone: 'working', breathe: true }
    case 'waiting':
      // Waiting on downstream / parked workers / external events: a soft static badge, no pulse.
      return { label: '等待中', tone: 'idle', breathe: false }
    case 'planned':
    case 'idle':
      // A planned/idle branch has not delivered anything this round; calling it「已交付」was the
      // misleading 4A label.「待命」says the truth and keeps the delivered fold gone entirely.
      return { label: '待命', tone: 'planned', breathe: false }
    case 'needs_you':
      return { label: '等你拍板', tone: 'confirm', breathe: false }
    case 'blocked':
    case 'failed':
      return { label: '异常阻塞', tone: 'danger', breathe: false }
    case 'closed':
      return { label: '已完成', tone: 'idle', breathe: false }
    case 'done':
      return { label: '已完成', tone: 'success', breathe: false }
    default:
      return { label: '待命', tone: 'planned', breathe: false }
  }
}

/** How many downstream faces the main card's secondary row lays flat before collapsing into「+N」. */
export const PARTICIPANT_FACE_LIMIT = 3

/** The statuses that count as a live, unresolved branch on a main card. */
const ACTIVE_FLOW_STATUSES = new Set<FlowCardStatus>(['working', 'waiting', 'blocked', 'failed', 'needs_you'])

/** True only for the three active states the clean main card keeps (推进中 / 异常阻塞 / 等你拍板). */
export function isActiveFlowStatus(status: FlowCardStatus): boolean {
  return ACTIVE_FLOW_STATUSES.has(status)
}

/**
 * The participants a clean main card still shows: unresolved active branches only. A delivered
 * branch (or a planned/idle one) is never rendered — no grey face, no「已交付」fold, no empty row.
 */
export function activeParticipants<T extends { status: FlowCardStatus; isDelivered?: boolean }>(
  participants: readonly T[],
): T[] {
  return participants.filter((participant) => !participant.isDelivered && isActiveFlowStatus(participant.status))
}

/**
 * The de-duplicated active-worker list for a bot subtree. The same dispatchId may reach the board
 * through more than one branch level; it must count and render exactly once.
 */
export function dedupeActiveWorkers(workers: readonly WorkerSummary[] | null | undefined): WorkerSummary[] {
  const seen = new Set<string>()
  const result: WorkerSummary[] = []
  for (const worker of workers ?? []) {
    const dispatchId = worker?.dispatchId?.trim()
    if (!dispatchId || seen.has(dispatchId)) continue
    seen.add(dispatchId)
    result.push(worker)
  }
  return result
}

/** The focus fields a worker row carries, all directly from `WorkerSummary.focusTarget`. */
export type WorkerFocusInput = {
  kind: 'worker' | 'chat'
  chatId?: string
  botId?: string
  botName?: string
  workspaceId?: string
  terminalId?: string
  /** The flow node id (`worker:<dispatchId>`) when known. */
  nodeId?: string
  dispatchId?: string
}

export type WorkerFocusPlan =
  | { method: 'focusNode'; nodeId: string; focusTarget: FocusTarget }
  | { method: 'openNode'; chatId: string; botId?: string }

/**
 * The exact jump a「直达 ↗」must make. A worker target is a terminal, never its owning bot chat: when
 * `kind === 'worker'` (or a terminal id exists) the plan focuses the worker node/terminal; only a
 * pure chat target falls back to `openNode(chatId)`. Returning null means there is nothing to open.
 */
export function workerFocusPlan(target: WorkerFocusInput): WorkerFocusPlan | null {
  if (target.terminalId || target.kind === 'worker') {
    const nodeId = target.nodeId || (target.dispatchId ? `worker:${target.dispatchId}` : '')
    // Without a node/terminal/chat there is nothing to focus: fall through to the chat fallback.
    if (nodeId || target.terminalId || target.chatId) {
      const focusTarget: FocusTarget = {
        kind: 'worker',
        ...(target.chatId ? { chatId: target.chatId } : {}),
        ...(target.botId ? { botId: target.botId } : {}),
        ...(target.botName ? { botName: target.botName } : {}),
        ...(target.terminalId ? { terminalId: target.terminalId } : {}),
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
      }
      return { method: 'focusNode', nodeId, focusTarget }
    }
  }
  if (target.chatId) return { method: 'openNode', chatId: target.chatId, ...(target.botId ? { botId: target.botId } : {}) }
  return null
}

/**
 * Every element that can hold Tab focus inside a modal/drawer. Markdown links and contenteditable
 * nodes are included so Tab can reach the rendered explanation and continue to the options/submit.
 */
export const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

/**
 * Where a Tab/Shift+Tab must land inside a modal/drawer. `activeIndex < 0` covers a focus that sits
 * on the container shell itself or anywhere outside it: such a focus is pulled to first/last by
 * direction. Returns null when the browser should perform its normal move (or there is nothing to
 * focus). Pure so the focus-trap edge cases are unit-testable without a DOM.
 */
export function focusTrapTarget(activeIndex: number, count: number, shift: boolean): number | null {
  if (!Number.isInteger(count) || count <= 0) return null
  if (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= count) {
    return shift ? count - 1 : 0
  }
  if (shift && activeIndex === 0) return count - 1
  if (!shift && activeIndex === count - 1) return 0
  return null
}

/**
 * The element a Tab/Shift+Tab keydown must move focus to inside a dialog container, or null when the
 * browser should perform its normal focus move. Links and contenteditable nodes are part of the
 * focusable set, and a focus on the dialog shell/outside is pulled to last/first by direction.
 */
export function trapFocusTargetElement(
  container: ParentNode & { contains(node: Node | null): boolean },
  active: HTMLElement | null,
  selector: string,
  shift: boolean,
): HTMLElement | null {
  const focusable = [...container.querySelectorAll<HTMLElement>(selector)].filter(
    (element) => element.offsetParent !== null,
  )
  if (focusable.length === 0) return null
  const activeInside = active ? container.contains(active) : false
  const activeIndex = active ? focusable.indexOf(active) : -1
  const activeIsShell = Boolean(
    active && (active === container || (activeInside && active.getAttribute('tabindex') === '-1')),
  )
  let targetIndex: number | null
  if (activeIsShell || !activeInside) {
    targetIndex = focusTrapTarget(-1, focusable.length, shift)
  } else if (activeIndex >= 0) {
    targetIndex = focusTrapTarget(activeIndex, focusable.length, shift)
  } else {
    // Focus is on an interactive node this trap does not enumerate: let the browser move naturally.
    targetIndex = null
  }
  return targetIndex === null ? null : focusable[targetIndex] ?? null
}

/** The only fields the face ordering needs, so a full `CardParticipant` fits as-is. */
type FaceCandidate = { status: FlowCardStatus; isActiveFocus?: boolean }

/**
 * The 1:N face order for the main card's secondary row: the focused branch first, then the ones that
 * need a person (`needs_you`) or are stuck, then live work, then everything else. Only the first
 * `limit` faces stay flat — three 18px faces plus the「+N」chip keep the row inside the card — and the
 * remainder collapses into that chip. Tree order is kept inside one tier.
 */
export function participantFaceSplit<T extends FaceCandidate>(
  participants: readonly T[],
  limit = PARTICIPANT_FACE_LIMIT,
): { shown: T[]; hidden: T[] } {
  const tier = (participant: T): number => {
    if (participant.isActiveFocus) return 0
    if (participant.status === 'needs_you' || participant.status === 'blocked' || participant.status === 'failed') return 1
    if (participant.status === 'working' || participant.status === 'waiting') return 2
    return 3
  }
  const ordered = participants
    .map((participant, index) => ({ participant, index, rank: tier(participant) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.participant)
  return { shown: ordered.slice(0, Math.max(0, limit)), hidden: ordered.slice(Math.max(0, limit)) }
}

/** The compact `今天 21:15` clock the「待分配」todo cards show in their footer. */
export function todoClock(timestamp: number, now: number): string {
  if (!timestamp || timestamp <= 0) return '—'
  const date = new Date(timestamp)
  const today = new Date(now)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const startOf = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.round((startOf(today) - startOf(date)) / 86_400_000)
  if (dayDiff === 0) return `今天 ${hh}:${mm}`
  if (dayDiff === 1) return `昨天 ${hh}:${mm}`
  const mo = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${mo}-${dd} ${hh}:${mm}`
}

/**
 * The `<option>` list for a Bot picker, shared by the settings drawer and the first-run card.
 *
 * A saved value that is not in the current Bot list is kept and shown as「已保存，暂未识别」: when
 * `orca` cannot be reached the list is empty, and silently rewriting the person's configuration to
 *「未配置」would lose it for good.
 */
export function botOptionsHtml(
  bots: readonly { id: string; name: string }[],
  selected: string,
  emptyLabel: string,
): string {
  const options = [`<option value="">${escapeHtml(emptyLabel)}</option>`]
  let known = false
  for (const bot of bots) {
    const value = bot.name || bot.id
    const isSelected = value === selected || bot.id === selected
    if (isSelected) known = true
    options.push(
      `<option value="${escapeHtml(value)}"${isSelected ? ' selected' : ''}>${escapeHtml(bot.name || bot.id)}</option>`,
    )
  }
  const saved = selected.trim()
  if (saved.length > 0 && !known) {
    options.push(
      `<option value="${escapeHtml(saved)}" selected>${escapeHtml(saved)}（已保存，暂未识别）</option>`,
    )
  }
  return options.join('')
}

/** The short tail of a project path (`父目录/末段`), used to tell same-named projects apart. */
function projectPathTail(path: string | undefined): string {
  if (!path) return ''
  const parts = path.replace(/\\/g, '/').split('/').filter((part) => part.length > 0)
  return parts.slice(-2).join('/')
}

/**
 * The `<option>` list for a todo's「绑定项目」picker. Values are the stable project ids (never the
 * name), so renaming a project never breaks an existing binding. Same-named projects get a short
 * path tail (or id prefix) to tell them apart, and a saved binding the current list cannot resolve
 * is kept as「已保存，暂未识别」instead of silently clearing what the person already chose.
 */
export function projectOptionsHtml(
  projects: readonly ProjectOption[],
  selected?: TodoProjectBinding | null,
): string {
  const nameCounts = new Map<string, number>()
  const tailCounts = new Map<string, number>()
  for (const project of projects) {
    const name = project.name.trim()
    if (name.length === 0) continue
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
    const tail = projectPathTail(project.path)
    if (tail.length > 0) {
      const key = `${name}\u0000${tail}`
      tailCounts.set(key, (tailCounts.get(key) ?? 0) + 1)
    }
  }
  const options = ['<option value="">不绑定项目</option>']
  const selectedId = (selected?.id ?? '').trim()
  let known = false
  for (const project of projects) {
    const name = project.name.trim() || project.id
    const duplicate = (nameCounts.get(name) ?? 0) > 1
    const tail = projectPathTail(project.path)
    // A same-named pair gets its path tail to tell them apart; if even that tail collides, the id
    // prefix is appended so two options never render identical labels.
    const suffix =
      tail.length > 0 && (tailCounts.get(`${name}\u0000${tail}`) ?? 0) === 1
        ? tail
        : project.id.slice(0, 8)
    const label = duplicate ? `${name} (${suffix})` : name
    const isSelected = selectedId.length > 0 && project.id === selectedId
    if (isSelected) known = true
    options.push(
      `<option value="${escapeHtml(project.id)}"${isSelected ? ' selected' : ''}>${escapeHtml(label)}</option>`,
    )
  }
  if (selected && selectedId.length > 0 && !known) {
    const savedName = selected.name.trim() || selectedId
    options.push(
      `<option value="${escapeHtml(selectedId)}" selected>${escapeHtml(savedName)}（已保存，暂未识别）</option>`,
    )
  }
  return options.join('')
}

/**
 * Resolve the project picker's value back to a full binding. The lookup order keeps a saved project
 * that is missing from the current list alive: the options rendered when the modal opened and the
 * binding the todo already had still resolve it after switching away/back, or after a poll ships an
 * empty `projects` list while the modal stays open.
 */
export function resolveTodoProject(
  value: string,
  sources: {
    snapshotProjects?: readonly ProjectOption[]
    modalProjectOptions?: readonly ProjectOption[]
    modalCurrentProject?: TodoProjectBinding | null
    modalInitialProject?: TodoProjectBinding | null
  },
): TodoProjectBinding | null {
  const id = value.trim()
  if (id.length === 0) return null
  for (const list of [sources.snapshotProjects, sources.modalProjectOptions]) {
    const found = list?.find((project) => project.id === id)
    if (found) return found
  }
  if (sources.modalCurrentProject && sources.modalCurrentProject.id === id) return sources.modalCurrentProject
  if (sources.modalInitialProject && sources.modalInitialProject.id === id) return sources.modalInitialProject
  return null
}
