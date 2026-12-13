// The relation tree and the five-lane state machine, as pure functions over probe rows. Nothing
// here touches the file system, the network or a clock it was not handed, so every rule below is
// directly testable.
import {
  LANES,
  type AvatarInfo,
  type BindingRow,
  type BoardCard,
  type CleanupState,
  type DriftAlert,
  type FlowCardNode,
  type FlowCardStatus,
  type FocusResult,
  type FocusTarget,
  type FocusedWorkspace,
  type GitProbe,
  type ItemNode,
  type LaneId,
  type LocalTodo,
  type RawAgent,
  type RawBot,
  type RawChat,
  type RawInboxMessage,
  type RawItem,
  type RawWork,
  type RawWorker,
  type RawWorkerShow,
  type RawWorktree,
  type SessionNode,
  type SessionRelationTree,
  type StoredCardState,
  type TargetBot,
  type WorkerNode,
  type WorkerState,
  type WorktreeNode,
} from './protocol.ts'
import { initialsAvatar, workerAvatar } from './avatars.ts'
import type { ActiveTerminalIdentity } from './orca-cli.ts'

export type GraphInput = {
  now: number
  /** The configured orchestrator bot: a bot id or name, empty when unset. */
  orchestratorBot: string
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  workByBot: Record<string, RawWork[]>
  worktrees: RawWorktree[]
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  gitProbes: Record<string, GitProbe>
  cardStates: Record<string, StoredCardState>
  focusedWorkspace: FocusedWorkspace | null
  selectedChatId: string | null
  /** When true, an orchestrator's own `home` chat is shown as a normal lane session. */
  showHomeChat?: boolean
  /** The local「待分配」todos, rendered alongside the orchestrator cards. */
  todos?: LocalTodo[]
  /** Each bot's resolved face, keyed by bot id; a missing entry falls back to initials. */
  botAvatars?: Record<string, AvatarInfo>
  /** The middle bar's active terminal, so the panel can follow it (two-way linking). */
  activeTerminal?: ActiveTerminalIdentity | null
}

/** The orchestrator bot's own sessions and terminals: mail from or to them is never downstream. */
export type OrchestratorIdentity = {
  chatIds: string[]
  terminalIds: string[]
}

export type GraphResult = {
  trees: SessionRelationTree[]
  orchestrator: OrchestratorIdentity
  cards: BoardCard[]
  focus: FocusResult
  sessions: {
    chatId: string
    botId: string | null
    botName: string | null
    title: string
    lane: LaneId
    closed: boolean
  }[]
  statusBar: { needsConfirm: number; blocked: number }
  /** Every flow card in every tree, for two-way middle-bar matching. */
  flowNodes: FlowCardNode[]
  /** Each flow node's orchestrator-card id, so a matched node names its flow. */
  flowNodeCard: Record<string, string>
  /** False until an orchestrator bot is configured: the board then shows only local todos. */
  orchestratorConfigured: boolean
}

const MAX_ROOTS = 40
const MAX_CHILDREN_PER_NODE = 40

/** Chat handles arrive as `orca_session_id:<uuid>`, sometimes upper-cased; ids compare folded. */
export function normalizeSessionId(handle: string | null | undefined): string | null {
  if (!handle) return null
  const text = handle.trim().toLowerCase()
  if (text.length === 0) return null
  const prefixed = text.startsWith('orca_session_id:') ? text.slice('orca_session_id:'.length) : text
  const noSession = prefixed.startsWith('session:') ? prefixed.slice('session:'.length) : prefixed
  // Some handles spell the chat as `chat:<uuid>`; fold it so a `chat:` id matches its bare twin.
  const bare = noSession.startsWith('chat:') ? noSession.slice('chat:'.length) : noSession
  return bare.length === 0 ? null : bare
}

export function normalizeWorkerState(raw: string | null | undefined): WorkerState {
  switch ((raw ?? '').toLowerCase()) {
    case 'working':
    case 'ready':
    case 'running':
    case 'in_progress':
    case 'in-progress':
    case 'active':
    case 'started':
    case 'dispatched':
      return 'working'
    case 'waiting':
      return 'waiting'
    case 'blocked':
    case 'permission':
      return 'blocked'
    case 'failed':
    case 'error':
      return 'failed'
    default:
      return 'done'
  }
}

/** `id::/abs/path` is how `worktree ps` and `worker-list` name a workspace. */
export function workspacePathOf(value: string | null | undefined): string | null {
  if (!value) return null
  const at = value.indexOf('::')
  const path = at >= 0 ? value.slice(at + 2) : value
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) ? path : null
}

/** Mail types that travel bottom-up: a reply, a status update or a finished worker's report. */
const REPLY_MAIL_TYPES = new Set(['reply', 'status', 'worker_done', 'worker-done', 'result', 'merge_ready'])

/**
 * Whether one inbox row answers an earlier dispatch instead of being one. Only dispatch-direction
 * mail may become a parent → child edge; a reply would invert the chain and hide whole subtrees.
 */
export function isReplyMail(message: RawInboxMessage): boolean {
  const type = (message.type ?? '').trim().toLowerCase()
  if (REPLY_MAIL_TYPES.has(type)) return true
  return /^\s*(re|回复)\s*[:：]/i.test(message.subject ?? '')
}

/** `created_at` as epoch ms; an unparsable or missing stamp sorts first and keeps its order. */
export function mailCreatedAt(message: RawInboxMessage): number {
  const parsed = Date.parse(message.created_at ?? '')
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * The orchestrator's own terminals: a worker running in one of its chats or in its bot home folder,
 * plus every session terminal that lives in its bot home (the orchestrator's own chat panes are
 * never workers, so `worker-list` alone would miss them). The prompt hook uses these to stay out of
 * the orchestrator's own turns, including a `handoff` or `question` a downstream bot sends it.
 */
function orchestratorTerminalIdsOf(
  input: GraphInput,
  orchestrator: RawBot | null,
  orchestratorChatIds: Set<string>,
): string[] {
  if (!orchestrator) return []
  const botHomeWorktrees = (input.worktrees ?? []).filter(
    (worktree) => worktree.bot === orchestrator.name && Boolean(worktree.path),
  )
  const botHomePaths = new Set(botHomeWorktrees.map((worktree) => worktree.path))
  const botHomeIds = new Set(botHomeWorktrees.map((worktree) => worktree.worktreeId))
  const terminalIds = new Set<string>()
  const add = (handle: string | null | undefined): void => {
    const id = normalizeSessionId(handle)
    if (id) terminalIds.add(id)
  }
  for (const worker of input.workers ?? []) {
    const detail = input.workerDetails[worker.dispatchId]
    const sessionId = normalizeSessionId(
      detail?.worker?.effects?.find((effect) => effect.kind === 'terminal' && effect.sessionId)?.sessionId,
    )
    const ownChat = Boolean(sessionId && orchestratorChatIds.has(sessionId))
    const ownWorkspace = botHomePaths.has(workspacePathOf(worker.workspace) ?? '')
    if (!ownChat && !ownWorkspace) continue
    for (const handle of [worker.terminal, detail?.worker?.agentTerminalHandle]) add(handle)
  }
  // `worktree ps` names the sessions running in each bot home folder, workers or not.
  for (const worktree of botHomeWorktrees) {
    for (const agent of worktree.agents ?? []) {
      add(agent.orcaSessionId)
      add(agent.paneKey)
    }
  }
  // `agent list` names the same sessions by worktree; either the id or the home path may match.
  for (const agent of input.agents ?? []) {
    const ownWorktree = Boolean(agent.worktreeId && botHomeIds.has(agent.worktreeId))
    const ownWorkspace = Boolean(agent.workspace && botHomePaths.has(workspacePathOf(agent.workspace) ?? ''))
    if (!ownWorktree && !ownWorkspace) continue
    add(agent.orcaSessionId)
    add(agent.paneKey)
  }
  return [...terminalIds]
}

type ChatRef = { botId: string; botName: string; chat: RawChat }

type NodeStats = {
  activeWorkerCount: number
  workingAgentCount: number
  openItemCount: number
  statuses: string[]
  latestActivityAt: number
  descendants: SessionNode[]
}

type Built = { node: SessionNode; stats: NodeStats }

const OPEN_ITEM_STATUSES = new Set(['planned', 'in_progress', 'waiting', 'needs_you', 'blocked'])
/** An item in one of these states is finished: its failed attempts are history, not live failure. */
const CLOSED_ITEM_STATUSES = new Set(['done', 'canceled', 'cancelled'])
/** A dispatch in one of these states covers an earlier failed attempt on the same item / task id. */
const COVERING_ATTEMPT_STATES = new Set([
  'succeeded',
  'done',
  'completed',
  'working',
  'ready',
  'running',
  'active',
  'in_progress',
  'in-progress',
])

function isOpenItem(status: string): boolean {
  return OPEN_ITEM_STATUSES.has(status)
}

export function resolveBot(bots: RawBot[], selector: string): RawBot | null {
  const needle = selector.trim()
  if (needle.length === 0) return null
  return (
    bots.find((bot) => bot.id === needle) ??
    bots.find((bot) => bot.name === needle) ??
    bots.find((bot) => bot.name.toLowerCase() === needle.toLowerCase()) ??
    null
  )
}

/** A chat worth showing as an orchestrator card: a real title, not a brand-new empty session. */
export function isMeaningfulChat(chat: RawChat): boolean {
  const title = (chat.title ?? '').trim()
  if (title.length === 0) return false
  if (/^(untitled|new chat|new conversation|新会话|未命名(会话)?|未命名任务)$/i.test(title)) return false
  return true
}

const FLOW_ITEM_PRIORITY = ['blocked', 'needs_you', 'in_progress', 'waiting', 'planned']

/** The one item a flow card names, by the same priority the panel uses. */
export function primaryItemOfNode(node: SessionNode): { number: number | null; status: string } | null {
  const open = node.items.filter((item) => item.status !== 'done' && item.status !== 'cancelled')
  const pool = open.length > 0 ? open : node.items
  if (pool.length === 0) return null
  const ranked = [...pool].sort((left, right) => {
    const leftRank = FLOW_ITEM_PRIORITY.indexOf(left.status)
    const rightRank = FLOW_ITEM_PRIORITY.indexOf(right.status)
    return (leftRank < 0 ? 99 : leftRank) - (rightRank < 0 ? 99 : rightRank)
  })
  const item = ranked[0]!
  return { number: item.number, status: item.status }
}

/** A bot session's flow status: closed, working, then its own item states. */
export function flowStatusOfNode(node: SessionNode): FlowCardStatus {
  if (node.closed) return 'closed'
  if (node.workers.some((worker) => worker.active)) return 'working'
  const statuses = node.items.map((item) => item.status)
  if (statuses.includes('blocked')) return 'blocked'
  if (statuses.includes('needs_you')) return 'needs_you'
  if (statuses.includes('waiting')) return 'waiting'
  if (statuses.includes('planned')) return 'planned'
  return 'idle'
}

function flowStatusOfWorkState(state: WorkerState): FlowCardStatus {
  switch (state) {
    case 'working':
      return 'working'
    case 'waiting':
      return 'waiting'
    case 'blocked':
      return 'blocked'
    case 'failed':
      return 'failed'
    default:
      return 'done'
  }
}

/** A local todo as a「待分配」card; it carries the todo so the board can start it. */
export function buildTodoCard(todo: LocalTodo, now: number): BoardCard {
  const initials = initialsAvatar(todo.title)
  return {
    cardId: todo.id,
    orchestratorChatId: todo.id,
    orchestratorBotId: null,
    avatar: { kind: 'initials', value: initials.value, tone: initials.tone },
    title: todo.title,
    lane: 'unassigned',
    subStatus: todo.starting ? '创建编排会话中…' : '待分配',
    targetBots: [],
    projects: [],
    branches: [],
    activeWorkerCount: 0,
    workers: [],
    confirmSummary: '',
    cleanupState: 'idle',
    cleanupMessage: null,
    driftAlerts: [],
    archived: false,
    updatedAt: todo.updatedAt || now,
    embeddedNodes: [],
    todo,
  }
}

export type FlowMatch = { orchestratorChatId: string; highlightedNodeId: string }

/**
 * Which orchestrator flow (and which exact card) the middle bar's active terminal belongs to, if
 * any. Worker terminal handles are matched first, then bot chat ids; either id spelling is folded
 * (`orca_session_id:<id>`, bare `<id>`, `structworker_<id>`). Deterministic: first match wins.
 */
export function resolveActiveFlow(input: {
  flowNodes: FlowCardNode[]
  flowNodeCard: Record<string, string>
  active: { handles: string[]; sessionIds: string[] } | null
  /** `paneKey → orcaSessionId`, so a terminal that only names a bot's pane still maps to its chat. */
  agentSessions?: { paneKey: string; sessionId: string }[]
}): FlowMatch | null {
  if (!input.active) return null
  const wanted = new Set<string>()
  for (const raw of [...input.active.handles, ...input.active.sessionIds]) {
    const folded = normalizeSessionId(raw)
    if (folded) wanted.add(folded)
  }
  // The middle bar may report only a bot chat's pane key; fold it to the chat's session id so the
  // flow's chat node still matches.
  for (const link of input.agentSessions ?? []) {
    const pane = normalizeSessionId(link.paneKey)
    if (!pane || !wanted.has(pane)) continue
    const session = normalizeSessionId(link.sessionId)
    if (session) wanted.add(session)
  }
  if (wanted.size === 0) return null

  const match = (node: FlowCardNode): FlowMatch | null => {
    const card = input.flowNodeCard[node.nodeId]
    if (!card) return null
    return { orchestratorChatId: card, highlightedNodeId: node.nodeId }
  }
  // A worker terminal handle is the most specific identity.
  for (const node of input.flowNodes) {
    if (node.kind !== 'worker' || !node.focusTarget.terminalId) continue
    const folded = normalizeSessionId(node.focusTarget.terminalId)
    if (folded && wanted.has(folded)) return match(node)
  }
  // Then a bot chat id (or a terminal handle that is itself the session id).
  for (const node of input.flowNodes) {
    if (node.kind === 'worker') continue
    const folded = node.focusTarget.chatId ? normalizeSessionId(node.focusTarget.chatId) : null
    if (folded && wanted.has(folded)) return match(node)
  }
  return null
}

export type DriftDetectInput = {
  chatId: string
  depth: number
  closed: boolean
  items: { itemId: string; title: string; status: string; activeWorkerCount: number }[]
  /** Unread mail addressed to this chat, from a chat in its own subtree. */
  inboundUnread: { fromChatId: string; subject: string }[]
  bindings: BindingRow[]
  /** Whether a bound target chat is closed (or no longer exists). */
  isChatClosed: (chatId: string) => boolean
}

/** The four drift alerts for one node. Pure: same input, same alerts, same order. */
export function detectDrift(input: DriftDetectInput): DriftAlert[] {
  const alerts: DriftAlert[] = []

  for (const binding of input.bindings) {
    if (!binding.targetChatId) continue
    if (input.isChatClosed(binding.targetChatId)) {
      alerts.push({
        kind: 'target_chat_closed_but_bound',
        chatId: input.chatId,
        targetChatId: binding.targetChatId,
        detail: `绑定表仍指向已关闭会话 ${binding.targetChatId}${
          binding.subject ? `（${binding.subject}）` : ''
        }`,
      })
    }
  }

  for (const message of input.inboundUnread) {
    alerts.push({
      kind: 'reply_arrived_unrelayed',
      chatId: input.chatId,
      detail: `${message.fromChatId} 的回信未转达${message.subject ? `：${message.subject}` : ''}`,
    })
  }

  for (const item of input.items) {
    if (item.status === 'in_progress' && item.activeWorkerCount === 0) {
      alerts.push({
        kind: 'item_in_progress_without_worker',
        chatId: input.chatId,
        detail: `Item「${item.title}」处于 in_progress 但没有任何活跃 Worker`,
      })
    }
  }

  if (input.depth > 0) {
    for (const item of input.items) {
      if (item.status === 'needs_you') {
        alerts.push({
          kind: 'downstream_needs_you_noise',
          chatId: input.chatId,
          detail: `下游 Item「${item.title}」被设为 needs-you`,
        })
      }
    }
  }

  return alerts
}

export type LaneFacts = {
  archived: boolean
  cleanupState: CleanupState
  rootClosed: boolean
  hasActiveDownstream: boolean
  rootItemStatuses: string[]
  bindingStatuses: string[]
}

const LANE_SUB_STATUS: Record<LaneId, string> = {
  unassigned: '待分配',
  in_progress: '进行中',
  blocked: '阻塞',
  needs_confirm: '等待你确认',
  done: '已完成',
}

/**
 * The deterministic five-lane aggregation for an orchestrator session card, highest priority first:
 * done → needs_confirm → blocked → in_progress. Only the orchestrator bot's *own* signals decide
 * needs_confirm and blocked: a downstream bot or worker going `needs_you`/`waiting`/`blocked`/`failed`
 * is shown inside the card, but never moves the main card between lanes (that noise is the watchdog's
 * job to surface, not the card's). A session that is neither closed nor stuck is「进行中」.
 */
export function decideLane(facts: LaneFacts): { lane: LaneId; subStatus: string } {
  const closingOut =
    facts.cleanupState === 'closing_out' ||
    facts.cleanupState === 'cleaning' ||
    facts.cleanupState === 'reclaimed'

  if (facts.archived || closingOut || (facts.rootClosed && !facts.hasActiveDownstream)) {
    const subStatus =
      facts.cleanupState === 'closing_out'
        ? '收尾提交中'
        : facts.cleanupState === 'cleaning'
          ? '清理下游会话中'
          : facts.cleanupState === 'reclaimed'
            ? '已回收'
            : facts.archived
              ? '已归档'
              : '会话已关闭'
    return { lane: 'done', subStatus }
  }

  // 待确认: only the orchestrator itself — its own `needs_you` item, or its bound semantic state.
  const needsConfirm =
    facts.rootItemStatuses.includes('needs_you') ||
    facts.bindingStatuses.some(
      (status) => status === 'waiting_user' || status === 'needs_confirm' || status === 'needs_you',
    )
  if (needsConfirm) return { lane: 'needs_confirm', subStatus: LANE_SUB_STATUS.needs_confirm }

  // 等待 / 阻塞: the orchestrator's own waiting/blocked item, its own cleanup that stopped, or a
  // bound semantic state that says it is stuck. A downstream worker's failure stays inside the card.
  const blocked =
    facts.cleanupState === 'blocked' ||
    facts.rootItemStatuses.includes('waiting') ||
    facts.rootItemStatuses.includes('blocked') ||
    facts.bindingStatuses.some((status) => status === 'blocked' || status === 'error' || status === 'stalled')
  if (blocked) {
    return {
      lane: 'blocked',
      subStatus: facts.cleanupState === 'blocked' ? '清理异常' : LANE_SUB_STATUS.blocked,
    }
  }

  // Every other live orchestrator session is「进行中」— including a fresh todo just turned into a
  // chat that the orchestrator has not routed yet.「待分配」is reserved for local todos, never a chat.
  return { lane: 'in_progress', subStatus: LANE_SUB_STATUS.in_progress }
}

export type FocusInput = {
  selectedChatId: string | null
  focusedWorkspace: FocusedWorkspace | null
  roots: {
    chatId: string
    botId: string | null
    botName: string | null
    title: string
    lastActivityAt: number | null
    closed: boolean
    sessionChatIds: string[]
  }[]
  botChats: {
    botId: string
    botName: string
    chats: { chatId: string; title: string; lastActivityAt: number | null; closed: boolean }[]
  }[]
  /** Worktree paths and the sessions that ran there. */
  workspaceLinks: { path: string; chatIds: string[] }[]
  /** Bot home folders, so a bot workspace locks onto that bot's newest chat. */
  botWorkspaces: { botId: string; botName: string; path: string }[]
}

function activeOptions(
  botChats: FocusInput['botChats'],
  botId: string,
): { botId: string; botName: string; chatId: string; closed: boolean }[] {
  const entry = botChats.find((candidate) => candidate.botId === botId)
  if (!entry) return []
  return entry.chats
    .filter((chat) => !chat.closed)
    .slice()
    .sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))
    .slice(0, 20)
    .map((chat) => ({ botId: entry.botId, botName: entry.botName, chatId: chat.chatId, closed: chat.closed }))
}

function toOptions(
  options: { botId: string; botName: string; chatId: string; closed: boolean }[],
): TargetBot[] {
  return options.map((option) => ({
    botId: option.botId,
    botName: option.botName,
    chatId: option.chatId,
    closed: option.closed,
  }))
}

function newestRoot(roots: FocusInput['roots']): FocusInput['roots'][number] | null {
  return (
    roots
      .slice()
      .sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))[0] ?? null
  )
}

function pathMatches(candidate: string, focusPath: string): boolean {
  const normalize = (value: string) => value.replace(/\/+$/, '')
  const left = normalize(candidate)
  const right = normalize(focusPath)
  return left === right || right.startsWith(`${left}/`)
}

/**
 * The right panel never shows an overview. It locks onto one orchestrator session: the one the
 * person picked, else the one tied to the focused workspace, else the bot's newest chat, else the
 * newest orchestrator chat overall.
 */
export function resolveFocus(input: FocusInput): FocusResult {
  const selectedId = normalizeSessionId(input.selectedChatId)
  if (selectedId) {
    const root = input.roots.find((candidate) => candidate.chatId === selectedId)
    if (root) {
      return {
        mode: 'selected',
        chatId: root.chatId,
        botId: root.botId,
        botName: root.botName,
        botChatOptions: root.botId ? toOptions(activeOptions(input.botChats, root.botId)) : [],
        note: '已锁定所选会话',
        highlightedNodeId: `session:${selectedId}`,
      }
    }
    // A downstream chat is not a task root, but it is still a session the person picked.
    return {
      mode: 'selected',
      chatId: selectedId,
      botId: null,
      botName: null,
      botChatOptions: [],
      note: '已锁定所选会话',
      highlightedNodeId: `session:${selectedId}`,
    }
  }

  const focus = input.focusedWorkspace
  if (focus?.path) {
    const botWorkspace = input.botWorkspaces.find((candidate) => pathMatches(candidate.path, focus.path as string))
    if (botWorkspace) {
      const options = activeOptions(input.botChats, botWorkspace.botId)
      const newest = options[0] ?? null
      if (newest) {
        return {
          mode: 'bot_recent',
          chatId: newest.chatId,
          botId: botWorkspace.botId,
          botName: botWorkspace.botName,
          botChatOptions: toOptions(options),
          note: `已锁定 ${botWorkspace.botName} 最近活跃会话`,
          highlightedNodeId: `session:${normalizeSessionId(newest.chatId)}`,
        }
      }
    }

    const linked = input.workspaceLinks
      .filter((link) => pathMatches(link.path, focus.path as string))
      .flatMap((link) => link.chatIds)
    if (linked.length > 0) {
      const root = input.roots.find((candidate) =>
        candidate.sessionChatIds.some((chatId) => linked.includes(chatId)),
      )
      if (root) {
        return {
          mode: 'workspace',
          chatId: root.chatId,
          botId: root.botId,
          botName: root.botName,
          botChatOptions: root.botId ? toOptions(activeOptions(input.botChats, root.botId)) : [],
          note: '已按当前工作区关联会话',
          highlightedNodeId: `session:${root.chatId}`,
        }
      }
    }
  }

  const root = newestRoot(input.roots)
  if (root) {
    return {
      mode: 'orchestrator_recent',
      chatId: root.chatId,
      botId: root.botId,
      botName: root.botName,
      botChatOptions: root.botId ? toOptions(activeOptions(input.botChats, root.botId)) : [],
      note: '已锁定编排 Bot 最近活跃会话',
      highlightedNodeId: `session:${root.chatId}`,
    }
  }

  return {
    mode: 'none',
    chatId: null,
    botId: null,
    botName: null,
    botChatOptions: [],
    note: '没有可展示的编排会话',
    highlightedNodeId: null,
  }
}

export function buildGraph(input: GraphInput): GraphResult {
  const bots = input.bots ?? []
  const botById = new Map(bots.map((bot) => [bot.id, bot]))
  const chatIndex = new Map<string, ChatRef>()
  for (const bot of bots) {
    for (const chat of input.chatsByBot[bot.id] ?? []) {
      const id = normalizeSessionId(chat.id)
      if (id) chatIndex.set(id, { botId: bot.id, botName: bot.name, chat })
    }
  }

  const itemsByChat = new Map<string, RawItem[]>()
  for (const bot of bots) {
    for (const item of input.itemsByBot[bot.id] ?? []) {
      const chatId = normalizeSessionId(item.chat?.id)
      if (!chatId) continue
      const rows = itemsByChat.get(chatId) ?? []
      rows.push(item)
      itemsByChat.set(chatId, rows)
    }
  }

  const workByDispatch = new Map<string, RawWork>()
  for (const bot of bots) {
    for (const work of input.workByBot[bot.id] ?? []) {
      if (work.dispatchId) workByDispatch.set(work.dispatchId, work)
    }
  }

  const workerByDispatch = new Map(input.workers.map((worker) => [worker.dispatchId, worker]))

  // Every dispatch attempt plus the items that link it. A retried worker leaves its earlier failures
  // in `worker-list` forever, so the tree has to know which failures a later attempt (or a closed
  // item) already resolved — otherwise a resolved retry keeps rendering as a live failure.
  type DispatchAttempt = { dispatchId: string; state: string; taskId: string | null; at: number; live: boolean }
  const attemptByDispatch = new Map<string, DispatchAttempt>()
  const itemUidsByDispatch = new Map<string, Set<string>>()
  const closedItemUids = new Set<string>()
  for (const items of itemsByChat.values()) {
    for (const item of items) {
      const closed = CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase())
      if (closed) closedItemUids.add(item.uid)
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch' || !link.ref) continue
        const uids = itemUidsByDispatch.get(link.ref) ?? new Set<string>()
        uids.add(item.uid)
        itemUidsByDispatch.set(link.ref, uids)
        const known = attemptByDispatch.get(link.ref)
        attemptByDispatch.set(link.ref, {
          dispatchId: link.ref,
          state: known?.state ?? '',
          taskId: known?.taskId ?? null,
          at: Math.max(known?.at ?? 0, link.startedAt ?? 0),
          live: known?.live ?? false,
        })
      }
    }
  }
  for (const worker of input.workers ?? []) {
    const known = attemptByDispatch.get(worker.dispatchId)
    attemptByDispatch.set(worker.dispatchId, {
      dispatchId: worker.dispatchId,
      state: (worker.state ?? '').trim().toLowerCase(),
      taskId: (worker.taskId ?? '').trim() || null,
      at: Math.max(known?.at ?? 0, worker.startedAt ?? 0),
      live: (worker.liveness ?? 'live') === 'live',
    })
  }
  // A dispatch released out of `worker-list` may still be known from a cached detail: its terminal
  // status is then the only evidence left, so merge it in — otherwise a resolved, released failure
  // would be read as pending (and a stale running one as live).
  for (const [dispatchId, detail] of Object.entries(input.workerDetails ?? {})) {
    const detailState = (detail?.dispatch?.status ?? detail?.worker?.state ?? '').trim().toLowerCase()
    const known = attemptByDispatch.get(dispatchId)
    if (!detailState && !known) continue
    const dispatchedAt = Date.parse(detail?.dispatch?.dispatchedAt ?? '')
    attemptByDispatch.set(dispatchId, {
      dispatchId,
      state: known?.state || detailState,
      taskId: known?.taskId ?? ((detail?.dispatch?.taskId ?? '').trim() || null),
      at: Math.max(known?.at ?? 0, Number.isFinite(dispatchedAt) ? dispatchedAt : 0),
      // A cached detail is only kept for a settled worker, so it is never live evidence.
      live: known?.live ?? false,
    })
  }

  const resolvedFailureCache = new Map<string, boolean>()
  /**
   * Whether a failed dispatch is history: it has exited, and either every item that dispatched it is
   * closed or a later attempt on the same item / task id already succeeded or is still working.
   * Such an attempt must never render as a failed node nor count as live work.
   */
  const isResolvedFailure = (dispatchId: string): boolean => {
    const cached = resolvedFailureCache.get(dispatchId)
    if (cached !== undefined) return cached
    const attempt = attemptByDispatch.get(dispatchId)
    let resolved = false
    if (attempt && !attempt.live && normalizeWorkerState(attempt.state) === 'failed') {
      const uids = itemUidsByDispatch.get(dispatchId) ?? new Set<string>()
      const everyItemClosed = uids.size > 0 && [...uids].every((uid) => closedItemUids.has(uid))
      resolved =
        everyItemClosed ||
        [...attemptByDispatch.values()].some((other) => {
          if (other.dispatchId === dispatchId) return false
          if (!COVERING_ATTEMPT_STATES.has(other.state)) return false
          if (other.at <= attempt.at) return false
          if (other.taskId !== null && other.taskId === attempt.taskId) return true
          const otherUids = itemUidsByDispatch.get(other.dispatchId)
          return otherUids !== undefined && [...otherUids].some((uid) => uids.has(uid))
        })
    }
    resolvedFailureCache.set(dispatchId, resolved)
    return resolved
  }

  const agentsBySession = new Map<string, RawAgent[]>()
  for (const agent of input.agents ?? []) {
    const id = normalizeSessionId(agent.orcaSessionId)
    if (!id) continue
    const rows = agentsBySession.get(id) ?? []
    rows.push(agent)
    agentsBySession.set(id, rows)
  }

  const worktreeByPath = new Map<string, RawWorktree>()
  const worktreeBySession = new Map<string, RawWorktree>()
  const botHomeIdByName = new Map<string, string>()
  for (const worktree of input.worktrees ?? []) {
    if (worktree.path) worktreeByPath.set(worktree.path, worktree)
    if (worktree.botHome === true && worktree.bot) botHomeIdByName.set(worktree.bot, worktree.worktreeId)
    for (const agent of worktree.agents ?? []) {
      const id = normalizeSessionId(agent.orcaSessionId)
      if (id) worktreeBySession.set(id, worktree)
    }
  }

  const orchestrator = resolveBot(bots, input.orchestratorBot)
  const orchestratorChatIds = new Set<string>()
  if (orchestrator) {
    for (const chat of input.chatsByBot[orchestrator.id] ?? []) {
      const id = normalizeSessionId(chat.id)
      if (id) orchestratorChatIds.add(id)
    }
  }

  const childrenOf = new Map<string, Set<string>>()
  const parentOf = new Map<string, string>()
  const ancestorsOf = (chatId: string): Set<string> => {
    const seen = new Set<string>()
    let cursor = parentOf.get(chatId)
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      cursor = parentOf.get(cursor)
    }
    return seen
  }
  const addEdge = (parent: string, child: string) => {
    if (parent === child) return
    if (!chatIndex.has(parent) || !chatIndex.has(child)) return
    // The orchestrator is always a root: a reply that points at it must never become its parent.
    if (orchestratorChatIds.has(child)) return
    if (parentOf.has(child) && parentOf.get(child) !== parent) return
    // A back edge would close a cycle and leave every chat in it parentless (so no root, no card,
    // and a dirty downstream worktree nobody ever inspects): the forward edge wins.
    if (ancestorsOf(parent).has(child)) return
    parentOf.set(child, parent)
    const set = childrenOf.get(parent) ?? new Set<string>()
    set.add(child)
    childrenOf.set(parent, set)
  }

  // A dispatch belongs to the session it runs in: the child bot chat its worker terminal names. A
  // dispatch whose worker detail is unavailable stays with the chat that sent it.
  const dispatchIdsBySession = new Map<string, Set<string>>()
  for (const [chatId, items] of itemsByChat) {
    for (const item of items) {
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch' || !link.ref) continue
        const detail = input.workerDetails[link.ref]
        // `effects` also names the worker's own internal conversation, which is not a bot chat. Only a
        // session that really is a chat in the tree may take the dispatch over; anything else would
        // hang the worker off a node that never exists and silently empty the parent's worker list.
        const sessionId = normalizeSessionId(
          detail?.worker?.effects?.find((effect) => effect.kind === 'terminal' && effect.sessionId)?.sessionId,
        )
        const childChat = sessionId && chatIndex.has(sessionId) ? sessionId : null
        if (childChat) addEdge(chatId, childChat)
        const owner = childChat ?? chatId
        const owners = dispatchIdsBySession.get(owner) ?? new Set<string>()
        owners.add(link.ref)
        dispatchIdsBySession.set(owner, owners)
      }
    }
  }

  for (const binding of input.bindings ?? []) {
    const parent = normalizeSessionId(binding.sessionId)
    const child = normalizeSessionId(binding.targetChatId)
    if (parent && child) addEdge(parent, child)
  }

  // Mail only fills the gaps the dispatch links and the binding table left. Reply-class mail
  // (`status` / `worker_done` / `reply`) travels bottom-up and would invert the chain, so it is
  // dropped before the oldest-first pass that keeps the tree deterministic.
  const inboxEdges = (input.inbox ?? [])
    .filter((message) => !isReplyMail(message))
    .slice()
    .sort((left, right) => mailCreatedAt(left) - mailCreatedAt(right))
  for (const message of inboxEdges) {
    const from = normalizeSessionId(message.from_handle)
    const to = normalizeSessionId(message.to_handle)
    if (from && to) addEdge(from, to)
  }

  // Top-level cards are orchestrator sessions. With no orchestrator configured the board still
  // falls back to the parentless chat roots so the panel/legacy surfaces keep working; the flag
  // `orchestratorConfigured` tells the board to show only「待分配」todos in that case.
  //
  // A non-home orchestrator chat is only real when it is one of the sessions currently open in the
  // bot home folder: `orca bot chats` keeps returning tabs the person already closed (Orca never
  // sets `closed:true` on a manual tab close), so the open set is the deterministic intersection
  // `worktree.botHome.agents` + `agent list` for that worktree. A closed chat is kept so the
  // watchdog can still see it (it never becomes a card without a local cleanup state); an open chat
  // that is not in the open set is history and is dropped. The intersection is fail-open only when
  // the probe answered nothing at all (no worktrees and no agents), so a transient CLI hiccup never
  // blanks the board; a bot home we did find with no open tab is a real answer — the person closed
  // every tab — and must show zero sessions instead of resurrecting the whole history.
  type RootRef = ChatRef & { isClosed: boolean }
  const showHomeChat = input.showHomeChat === true
  const probeValid = (input.worktrees?.length ?? 0) > 0 || (input.agents?.length ?? 0) > 0
  const openSessionIds = new Set<string>()
  const botHomes = orchestrator
    ? (input.worktrees ?? []).filter(
        (worktree) => worktree.botHome === true && worktree.bot === orchestrator.name,
      )
    : []
  if (orchestrator) {
    for (const home of botHomes) {
      for (const agent of home.agents ?? []) {
        const id = normalizeSessionId(agent.orcaSessionId)
        if (id) openSessionIds.add(id)
      }
      for (const agent of input.agents ?? []) {
        if (agent.worktreeId && agent.worktreeId === home.worktreeId) {
          const id = normalizeSessionId(agent.orcaSessionId)
          if (id) openSessionIds.add(id)
        }
      }
    }
  }
  // A probe that never named the orchestrator's own home folder tells us nothing (a CLI hiccup, or a
  // bot with no local home): fail open. A home it did name answers the question even when its
  // `agents` list is empty, and then every chat outside the open set is history.
  const filterOpen = probeValid && botHomes.length > 0

  const roots: RootRef[] = []
  if (orchestrator) {
    for (const chat of input.chatsByBot[orchestrator.id] ?? []) {
      const id = normalizeSessionId(chat.id)
      if (!id || chat.self) continue
      if (chat.home === true) {
        // The home chat is opt-in: only shown when the setting asks for it, and never while closed.
        if (!showHomeChat || chat.closed === true) continue
        roots.push({ botId: orchestrator.id, botName: orchestrator.name, chat, isClosed: false })
        continue
      }
      if (chat.closed === true) {
        // Kept for the watchdog orphan scan; the card loop only turns it into a card when it has a
        // local cleanup state or an archive stamp.
        roots.push({ botId: orchestrator.id, botName: orchestrator.name, chat, isClosed: true })
        continue
      }
      if (!isMeaningfulChat(chat)) continue
      if (filterOpen && !openSessionIds.has(id)) continue
      roots.push({ botId: orchestrator.id, botName: orchestrator.name, chat, isClosed: false })
    }
  } else {
    for (const [chatId, ref] of chatIndex.entries()) {
      if (ref.chat.home || ref.chat.self || parentOf.has(chatId)) continue
      roots.push({ ...ref, isClosed: ref.chat.closed === true })
    }
  }

  roots.sort(
    (left, right) => (right.chat.lastActivityAt ?? 0) - (left.chat.lastActivityAt ?? 0),
  )

  // The panel's top-bar dropdown lists exactly the orchestrator bot's currently visible, still-open
  // tab sessions: the same open-set the root filter used, minus closed history. The home chat is the
  // one exception — it is not a tab, so `showHomeChat` alone decides whether it is listed. A
  // downstream bot's chat is never a root, so it can never reach the dropdown.
  const visibleOrchestratorSessionIds = new Set<string>()
  if (orchestrator) {
    for (const root of roots) {
      const id = normalizeSessionId(root.chat.id)
      if (!id || root.isClosed) continue
      if (filterOpen && !openSessionIds.has(id) && root.chat.home !== true) continue
      visibleOrchestratorSessionIds.add(id)
    }
  }

  const inboxByRecipient = new Map<string, RawInboxMessage[]>()
  for (const message of input.inbox ?? []) {
    const to = normalizeSessionId(message.to_handle)
    if (!to) continue
    const rows = inboxByRecipient.get(to) ?? []
    rows.push(message)
    inboxByRecipient.set(to, rows)
  }

  const bindingsBySession = new Map<string, BindingRow[]>()
  for (const binding of input.bindings ?? []) {
    const session = normalizeSessionId(binding.sessionId)
    if (!session) continue
    const rows = bindingsBySession.get(session) ?? []
    rows.push(binding)
    bindingsBySession.set(session, rows)
  }

  const isChatClosed = (chatId: string): boolean => {
    const ref = chatIndex.get(normalizeSessionId(chatId) ?? '')
    if (!ref) return true
    return ref.chat.closed === true
  }

  const buildWorkerNode = (dispatchId: string): WorkerNode => {
    const raw = workerByDispatch.get(dispatchId)
    const detail = input.workerDetails[dispatchId]
    const work = workByDispatch.get(dispatchId)
    const state = normalizeWorkerState(raw?.state ?? detail?.dispatch?.status)
    const live = (raw?.liveness ?? 'live') === 'live'
    const startedAt =
      raw?.startedAt ??
      work?.startedAt ??
      (detail?.dispatch?.dispatchedAt ? Date.parse(detail.dispatch.dispatchedAt) : null)
    const terminalSessionId = normalizeSessionId(
      detail?.worker?.effects?.find((effect) => effect.kind === 'terminal' && effect.sessionId)?.sessionId,
    )
    return {
      dispatchId,
      ...(raw?.taskId ? { taskId: raw.taskId } : {}),
      agent: raw?.agent ?? detail?.worker?.state ?? 'unknown',
      state,
      active: state === 'working' && live,
      elapsedMs: startedAt ? Math.max(0, input.now - startedAt) : 0,
      ...(raw?.terminal ?? detail?.worker?.agentTerminalHandle
        ? { terminalId: (raw?.terminal ?? detail?.worker?.agentTerminalHandle) as string }
        : {}),
      ...(workspacePathOf(raw?.workspace ?? work?.workspace) ? { workspacePath: workspacePathOf(raw?.workspace ?? work?.workspace) as string } : {}),
      ...(terminalSessionId ? { chatId: terminalSessionId } : {}),
      ...(isResolvedFailure(dispatchId) ? { superseded: true } : {}),
    }
  }

  const buildWorktreeNodes = (chatId: string, workers: WorkerNode[]): WorktreeNode[] => {
    const byPath = new Map<string, RawWorktree | null>()
    for (const worker of workers) {
      if (worker.workspacePath && !byPath.has(worker.workspacePath)) {
        byPath.set(worker.workspacePath, worktreeByPath.get(worker.workspacePath) ?? null)
      }
    }
    const own = worktreeBySession.get(chatId)
    if (own?.path && !byPath.has(own.path)) byPath.set(own.path, own)

    const nodes: WorktreeNode[] = []
    for (const [path, worktree] of byPath) {
      const probe = input.gitProbes[path]
      const pr = worktree?.linkedPR?.url ?? (worktree?.linkedPR?.number ? `#${worktree.linkedPR.number}` : null)
      // A bot home folder (repo `Bots`) is not a project: never surface it as a project name.
      const isBotHome = worktree?.botHome === true || worktree?.repo === 'Bots'
      nodes.push({
        path,
        chatId,
        repo: isBotHome ? null : (worktree?.repo ?? null),
        branch: probe?.branch ?? worktree?.branch ?? null,
        pr,
        isMainWorktree: worktree?.isMainWorktree === true,
        isDirty: probe?.isDirty ?? false,
        changedFiles: probe?.changedFiles ?? [],
        aheadCount: probe?.aheadCount ?? 0,
        hasUpstream: probe?.hasUpstream ?? false,
        ...(probe?.error ? { probeError: probe.error } : {}),
      })
    }
    return nodes
  }

  const buildNode = (chatId: string, depth: number, visited: Set<string>): Built | null => {
    if (visited.has(chatId)) return null
    visited.add(chatId)
    const ref = chatIndex.get(chatId)
    const items = itemsByChat.get(chatId) ?? []
    const dispatchIds = dispatchIdsBySession.get(chatId) ?? new Set<string>()
    const workers = [...dispatchIds].map(buildWorkerNode)
    const worktrees = buildWorktreeNodes(chatId, workers)
    const sessionActiveWorkers = workers.filter((worker) => worker.active).length

    const itemNodes: ItemNode[] = items.map((item) => {
      const links = (item.links ?? []).filter((link) => link.kind === 'dispatch' && link.ref)
      const linkedWorkers = links.map((link) => buildWorkerNode(link.ref))
      // An item with no dispatch of its own still runs in this session, so the session's live
      // workers count: otherwise every in-progress item would look like a fake busy state.
      const active = linkedWorkers.length > 0
        ? linkedWorkers.filter((worker) => worker.active).length
        : sessionActiveWorkers
      return {
        itemId: item.uid,
        number: item.number ?? null,
        title: item.title,
        status: item.status,
        chatId,
        workerCount: linkedWorkers.length,
        activeWorkerCount: active,
      }
    })

    const children: Built[] = []
    for (const childId of [...(childrenOf.get(chatId) ?? [])].slice(0, MAX_CHILDREN_PER_NODE)) {
      const child = buildNode(childId, depth + 1, visited)
      if (child) children.push(child)
    }

    const agentStates = (agentsBySession.get(chatId) ?? []).map((agent) => agent.state)
    const node: SessionNode = {
      chatId,
      botId: ref?.botId ?? null,
      botName: ref?.botName ?? null,
      chatTitle: ref?.chat.title ?? chatId,
      closed: ref?.chat.closed === true,
      home: ref?.chat.home === true,
      depth,
      lastActivityAt: ref?.chat.lastActivityAt ?? null,
      items: itemNodes,
      workers,
      worktrees,
      driftAlerts: [],
      children: children.map((child) => child.node),
    }

    const descendantNodes = children.flatMap((child) => [child.node, ...child.stats.descendants])
    const stats: NodeStats = {
      activeWorkerCount:
        workers.filter((worker) => worker.active).length +
        children.reduce((total, child) => total + child.stats.activeWorkerCount, 0),
      workingAgentCount:
        agentStates.filter((state) => state === 'working').length +
        children.reduce((total, child) => total + child.stats.workingAgentCount, 0),
      openItemCount:
        itemNodes.filter((item) => isOpenItem(item.status)).length +
        children.reduce((total, child) => total + child.stats.openItemCount, 0),
      statuses: [...itemNodes.map((item) => item.status), ...children.flatMap((child) => child.stats.statuses)],
      latestActivityAt: Math.max(
        ref?.chat.lastActivityAt ?? 0,
        ...workers.map((worker) => (worker.elapsedMs > 0 ? input.now - worker.elapsedMs : 0)),
        ...children.map((child) => child.stats.latestActivityAt),
      ),
      descendants: descendantNodes,
    }

    const inboundUnread = (inboxByRecipient.get(chatId) ?? [])
      .filter((message) => message.read === 0)
      .filter((message) => {
        const from = normalizeSessionId(message.from_handle)
        if (!from) return false
        return from === chatId || descendantNodes.some((descendant) => descendant.chatId === from)
      })
      .map((message) => ({
        fromChatId: normalizeSessionId(message.from_handle) as string,
        subject: message.subject ?? '',
      }))

    node.driftAlerts = detectDrift({
      chatId,
      depth,
      closed: node.closed,
      items: itemNodes.map((item) => ({
        itemId: item.itemId,
        title: item.title,
        status: item.status,
        activeWorkerCount: item.activeWorkerCount,
      })),
      inboundUnread,
      bindings: bindingsBySession.get(chatId) ?? [],
      isChatClosed,
    })

    return { node, stats }
  }

  const botAvatarFor = (botId: string | null, botName: string | null): AvatarInfo => {
    const resolved = botId ? input.botAvatars?.[botId] : undefined
    if (resolved) return resolved
    const initials = initialsAvatar(botName ?? botId ?? '?')
    return { kind: 'initials', value: initials.value, tone: initials.tone }
  }

  /**
   * Flattens one orchestrator tree into flow cards, depth-first: each bot session is a `bot`/root
   * `orchestrator` node, each of its workers a `worker` node hung under it. This is what both the
   * panel's inline list and the board's `embeddedNodes` render, and what two-way linking matches.
   */
  const buildFlowNodesForTree = (root: SessionNode): FlowCardNode[] => {
    const out: FlowCardNode[] = []
    // A session still holds live work when it (or a descendant) is un-closed and carries a non-done
    // worker or an open item. A closed bot with no live subtree is history and is dropped entirely.
    const hasLiveSubtree = (node: SessionNode): boolean =>
      (node.closed !== true &&
        (node.workers.some((worker) => worker.state !== 'done' && worker.superseded !== true) ||
          node.items.some((item) => isOpenItem(item.status)))) ||
      node.children.some(hasLiveSubtree)
    const walkBot = (node: SessionNode, parentFlowId: string | null): void => {
      if (node.closed === true && !hasLiveSubtree(node)) return
      const nodeId = `session:${node.chatId}`
      const botAgent = node.botId ? (botById.get(node.botId)?.agent ?? null) : null
      const worktree = node.worktrees.find((candidate) => candidate.repo) ?? node.worktrees[0]
      const botHomeId = node.botName ? botHomeIdByName.get(node.botName) : undefined
      out.push({
        nodeId,
        kind: node.depth === 0 ? 'orchestrator' : 'bot',
        parentNodeId: parentFlowId,
        avatar: botAvatarFor(node.botId, node.botName),
        botName: node.botName ?? node.chatTitle,
        title: node.chatTitle,
        agent: botAgent,
        model: null,
        startedAt: node.lastActivityAt,
        lastActivityAt: node.lastActivityAt,
        status: flowStatusOfNode(node),
        projectName: worktree?.repo ?? null,
        branch: worktree?.branch ?? null,
        worktreePath: worktree?.path ?? null,
        pr: worktree?.pr ?? null,
        gitDirty: worktree?.isDirty ?? false,
        primaryItem: primaryItemOfNode(node),
        focusTarget: {
          kind: 'chat',
          chatId: node.chatId,
          // The fast path: `terminal.focus` on the exact session handle (bare id + prefix).
          terminalId: `orca_session_id:${node.chatId}`,
          ...(node.botId ? { botId: node.botId } : {}),
          ...(node.botName ? { botName: node.botName } : {}),
          // The bot home worktree id, so the final `workspace.open` fallback can resolve it.
          ...(botHomeId ? { workspaceId: botHomeId } : {}),
        },
      })
      for (const worker of node.workers) {
        // A done or already-resolved worker is history, not a live conversation: keep only the
        // running/waiting/blocked/failed attempts that are still open.
        if (worker.state === 'done' || worker.superseded === true) continue
        const work = workByDispatch.get(worker.dispatchId)
        const detail = input.workerDetails[worker.dispatchId]
        const workerPath = worker.workspacePath ?? worktree?.path ?? null
        const workerWorktreeId = workerPath ? worktreeByPath.get(workerPath)?.worktreeId : undefined
        const workerTitle = (work?.title && work.title.trim().length > 0 ? work.title : undefined) ?? worker.taskId ?? worker.dispatchId
        // A worker chat is a session id: focus it as `orca_session_id:<id>`, never the `structworker_`
        // handle (which `terminal.focus` rejects). A real non-chat handle is used as-is.
        const workerTerminalId = worker.chatId ? `orca_session_id:${worker.chatId}` : worker.terminalId
        out.push({
          nodeId: `worker:${worker.dispatchId}`,
          kind: 'worker',
          parentNodeId: nodeId,
          avatar: workerAvatar(worker.agent),
          botName: worker.agent,
          title: workerTitle,
          agent: worker.agent !== 'unknown' ? worker.agent : null,
          model: detail?.launch?.effective?.model ?? null,
          startedAt: worker.elapsedMs > 0 ? input.now - worker.elapsedMs : null,
          lastActivityAt: worker.elapsedMs > 0 ? input.now - worker.elapsedMs : null,
          status: flowStatusOfWorkState(worker.state),
          projectName: worktree?.repo ?? null,
          branch: worktree?.branch ?? null,
          worktreePath: workerPath,
          pr: null,
          gitDirty: workerPath ? (input.gitProbes[workerPath]?.isDirty ?? false) : (worktree?.isDirty ?? false),
          primaryItem: null,
          focusTarget: {
            kind: 'worker',
            ...(workerTerminalId ? { terminalId: workerTerminalId } : {}),
            // The real Orca worktreeId (never the local path), so `workspace.open` can resolve it.
            ...(workerWorktreeId ? { workspaceId: workerWorktreeId } : {}),
          },
        })
      }
      for (const child of node.children) walkBot(child, nodeId)
    }
    walkBot(root, null)
    return out
  }

  const trees: SessionRelationTree[] = []
  const cards: BoardCard[] = []
  const focusRoots: FocusInput['roots'] = []
  const flowNodes: FlowCardNode[] = []
  const flowNodeCard: Record<string, string> = {}

  for (const root of roots.slice(0, MAX_ROOTS)) {
    const rootId = normalizeSessionId(root.chat.id)
    if (!rootId) continue
    const built = buildNode(rootId, 0, new Set<string>())
    if (!built) continue
    const { node, stats } = built
    const nodes = [node, ...stats.descendants]
    const driftAlerts = nodes.flatMap((candidate) => candidate.driftAlerts)
    const treeFlowNodes = buildFlowNodesForTree(node)
    trees.push({ root: node, nodes, flowNodes: treeFlowNodes, driftAlerts, generatedAt: input.now })
    for (const flowNode of treeFlowNodes) {
      flowNodes.push(flowNode)
      flowNodeCard[flowNode.nodeId] = rootId
    }
    const embeddedNodes = treeFlowNodes.filter((flowNode) => flowNode.kind !== 'orchestrator')

    const stored = input.cardStates[rootId] ?? {}
    const cleanupState: CleanupState = stored.cleanup?.state ?? 'idle'
    // A closed history chat never becomes a card unless it is genuinely being cleaned up or archived.
    // This is what keeps the「已完成」lane from filling with old closed tabs, while the drag-to-done
    // cleanup flow (closing_out / cleaning) and archived cards still show.
    const cardWorthy = !root.isClosed || cleanupState !== 'idle' || stored.archivedAt !== undefined
    if (!cardWorthy) continue
    const activeDownstream = nodes.some(
      (candidate) =>
        candidate.depth > 0 &&
        !candidate.closed &&
        (candidate.workers.some((worker) => worker.active) ||
          candidate.workers.some((worker) => worker.state === 'working') ||
          (agentsBySession.get(candidate.chatId) ?? []).some((agent) => agent.state === 'working')),
    )

    const facts: LaneFacts = {
      archived: stored.archivedAt !== undefined,
      cleanupState,
      rootClosed: node.closed,
      hasActiveDownstream: activeDownstream,
      rootItemStatuses: node.items.map((item) => item.status),
      bindingStatuses: (bindingsBySession.get(rootId) ?? []).flatMap((binding) =>
        binding.status ? [binding.status] : [],
      ),
    }
    const { lane, subStatus } = decideLane(facts)

    const targetBots: TargetBot[] = []
    const seenBots = new Set<string>()
    for (const candidate of stats.descendants) {
      if (!candidate.botId || seenBots.has(`${candidate.botId}:${candidate.chatId}`)) continue
      seenBots.add(`${candidate.botId}:${candidate.chatId}`)
      targetBots.push({
        botId: candidate.botId,
        botName: candidate.botName ?? candidate.botId,
        chatId: candidate.chatId,
        closed: candidate.closed,
      })
    }

    const worktrees = nodes.flatMap((candidate) => candidate.worktrees)
    const projects = [...new Set(worktrees.map((worktree) => worktree.repo).filter((repo): repo is string => Boolean(repo)))]
    const cardWorkers: WorkerNode[] = []
    const seenDispatch = new Set<string>()
    for (const candidate of nodes) {
      for (const worker of candidate.workers) {
        if (seenDispatch.has(worker.dispatchId)) continue
        seenDispatch.add(worker.dispatchId)
        cardWorkers.push(worker)
      }
    }
    cardWorkers.sort((left, right) => Number(right.active) - Number(left.active))
    const branches = [...new Set(worktrees.map((worktree) => worktree.branch).filter((branch): branch is string => Boolean(branch)))]

    cards.push({
      cardId: rootId,
      orchestratorChatId: rootId,
      orchestratorBotId: node.botId,
      avatar: botAvatarFor(node.botId, node.botName),
      title: node.chatTitle,
      lane,
      subStatus,
      targetBots,
      projects,
      branches,
      activeWorkerCount: stats.activeWorkerCount,
      workers: cardWorkers,
      confirmSummary: confirmSummaryOf(node, stats.descendants, driftAlerts, bindingsBySession.get(rootId) ?? []),
      cleanupState,
      cleanupMessage: stored.cleanup?.message ?? null,
      driftAlerts,
      archived: stored.archivedAt !== undefined,
      updatedAt: stats.latestActivityAt || input.now,
      embeddedNodes,
    })

    focusRoots.push({
      chatId: rootId,
      botId: node.botId,
      botName: node.botName,
      title: node.chatTitle,
      lastActivityAt: node.lastActivityAt,
      closed: node.closed,
      sessionChatIds: nodes.map((candidate) => candidate.chatId),
    })
  }

  // 「待分配」is the local todo list, never a chat: append one card per stored todo.
  for (const todo of input.todos ?? []) cards.push(buildTodoCard(todo, input.now))

  const botChats: FocusInput['botChats'] = bots.map((bot) => {
    // The orchestrator's own candidates are exactly the sessions it shows as open: a tab Orca still
    // reports after the person closed it (`closed: false` but not in the open set) is history, and
    // picking it here is what built a phantom subtree and left the switcher blank.
    const isOrchestrator = orchestrator !== null && bot.id === orchestrator.id
    return {
      botId: bot.id,
      botName: bot.name,
      chats: (input.chatsByBot[bot.id] ?? [])
        .filter((chat) => !chat.home && !chat.self)
        .filter((chat) => {
          if (!isOrchestrator) return true
          const id = normalizeSessionId(chat.id)
          return Boolean(id) && visibleOrchestratorSessionIds.has(id as string)
        })
        .map((chat) => ({
          chatId: normalizeSessionId(chat.id) as string,
          title: chat.title,
          lastActivityAt: chat.lastActivityAt ?? null,
          closed: chat.closed === true,
        }))
        .filter((chat) => Boolean(chat.chatId)),
    }
  })

  const workspaceLinks: FocusInput['workspaceLinks'] = []
  for (const worktree of input.worktrees ?? []) {
    if (!worktree.path) continue
    const chatIds = (worktree.agents ?? [])
      .map((agent) => normalizeSessionId(agent.orcaSessionId))
      .filter((chatId): chatId is string => Boolean(chatId))
    if (chatIds.length > 0) workspaceLinks.push({ path: worktree.path, chatIds })
  }

  const botWorkspaces: FocusInput['botWorkspaces'] = (input.worktrees ?? [])
    .filter((worktree) => Boolean(worktree.bot) && Boolean(worktree.path))
    .map((worktree) => {
      const bot = bots.find((candidate) => candidate.name === worktree.bot)
      return bot ? { botId: bot.id, botName: bot.name, path: worktree.path } : null
    })
    .filter((entry): entry is { botId: string; botName: string; path: string } => entry !== null)

  const focus = resolveFocus({
    selectedChatId: input.selectedChatId,
    focusedWorkspace: input.focusedWorkspace,
    roots: focusRoots,
    botChats,
    workspaceLinks,
    botWorkspaces,
  })

  // The panel may also lock onto a chat that is not a top-level task (a downstream session, or the
  // newest chat of a bot workspace): show that chat's own local subtree.
  let effectiveFocus = focus
  const focusChatId = normalizeSessionId(focus.chatId)
  if (focusChatId && !trees.some((candidate) => candidate.root.chatId === focusChatId)) {
    // Reverse-lookup: the middle bar moved into a downstream bot's own workspace (or a worktree
    // that belongs to one). Prefer the FULL orchestrator flow tree that contains that session and
    // highlight the downstream node — never a sliced-off local subtree. An explicit `selected`
    // pick of an unconnected chat still gets its own small subtree below.
    const owningRootId = flowNodeCard[`session:${focusChatId}`]
    const owningTree = owningRootId ? trees.find((candidate) => candidate.root.chatId === owningRootId) : undefined
    if (focus.mode !== 'selected' && owningTree) {
      effectiveFocus = {
        ...focus,
        chatId: owningTree.root.chatId,
        botId: owningTree.root.botId,
        botName: owningTree.root.botName,
        highlightedNodeId: `session:${focusChatId}`,
        note: '已锁定所属编排会话并高亮下游节点',
      }
    } else {
      const built = buildNode(focusChatId, 0, new Set<string>())
      if (built) {
        const nodes = [built.node, ...built.stats.descendants]
        const focusFlowNodes = buildFlowNodesForTree(built.node)
        trees.unshift({
          root: built.node,
          nodes,
          flowNodes: focusFlowNodes,
          driftAlerts: nodes.flatMap((candidate) => candidate.driftAlerts),
          generatedAt: input.now,
        })
        // Register this focus-only subtree's cards too: clicking one of its downstream nodes must
        // resolve in `focusNode`, exactly like a node from a top-level tree.
        for (const flowNode of focusFlowNodes) {
          flowNodes.push(flowNode)
          flowNodeCard[flowNode.nodeId] = focusChatId
        }
        effectiveFocus = {
          ...focus,
          chatId: focusChatId,
          botId: built.node.botId ?? focus.botId,
          botName: built.node.botName ?? focus.botName,
        }
      }
    }
  }

  // A pane key alone does not name a chat; map every pane to its session id so the middle bar's
  // active terminal can still be traced back to a flow card even when it only reports a pane key.
  const agentSessions: { paneKey: string; sessionId: string }[] = []
  for (const agent of input.agents ?? []) {
    if (agent.paneKey && agent.orcaSessionId) {
      agentSessions.push({ paneKey: agent.paneKey, sessionId: agent.orcaSessionId })
    }
  }
  for (const worktree of input.worktrees ?? []) {
    for (const agent of worktree.agents ?? []) {
      if (agent.paneKey && agent.orcaSessionId) {
        agentSessions.push({ paneKey: agent.paneKey, sessionId: agent.orcaSessionId })
      }
    }
  }

  // The panel follows the middle bar: when nothing is manually selected and the active terminal
  // belongs to a known flow, jump the panel to that flow and highlight the exact card. A manual
  // selection (selectedChatId) always wins until the active session changes again (handled by the
  // runtime clearing its selection).
  const activeMatch = resolveActiveFlow({
    flowNodes,
    flowNodeCard,
    active: input.activeTerminal ?? null,
    agentSessions,
  })
  if (!normalizeSessionId(input.selectedChatId) && activeMatch) {
    const root = focusRoots.find((candidate) => candidate.chatId === activeMatch.orchestratorChatId)
    if (root) {
      effectiveFocus = {
        mode: 'active',
        chatId: root.chatId,
        botId: root.botId,
        botName: root.botName,
        botChatOptions: root.botId ? toOptions(activeOptions(botChats, root.botId)) : [],
        note: '已跟随中间栏激活会话',
        highlightedNodeId: activeMatch.highlightedNodeId,
      }
    }
  }

  const sessions = cards
    .filter((card) => !card.todo)
    .filter((card) => !orchestrator || visibleOrchestratorSessionIds.has(card.orchestratorChatId))
    .map((card) => ({
      chatId: card.orchestratorChatId,
      botId: card.orchestratorBotId,
      botName: focusRoots.find((root) => root.chatId === card.orchestratorChatId)?.botName ?? null,
      title: card.title,
      lane: card.lane,
      closed: focusRoots.find((root) => root.chatId === card.orchestratorChatId)?.closed ?? false,
    }))
    .sort((left, right) => LANES.indexOf(left.lane) - LANES.indexOf(right.lane))

  return {
    trees,
    orchestrator: {
      chatIds: [...orchestratorChatIds],
      terminalIds: orchestratorTerminalIdsOf(input, orchestrator, orchestratorChatIds),
    },
    cards,
    focus: effectiveFocus,
    sessions,
    statusBar: {
      needsConfirm: cards.filter((card) => card.lane === 'needs_confirm').length,
      blocked: cards.filter((card) => card.lane === 'blocked').length,
    },
    flowNodes,
    flowNodeCard,
    orchestratorConfigured: Boolean(orchestrator),
  }
}

function confirmSummaryOf(
  root: SessionNode,
  descendants: SessionNode[],
  driftAlerts: DriftAlert[],
  bindings: BindingRow[],
): string {
  const rootNeedsYou = root.items.find((item) => item.status === 'needs_you')
  if (rootNeedsYou) return `待你确认：${rootNeedsYou.title}`
  // The root's own blocked/waiting item is the truest reason the card sits in「阻塞」; prefer it over
  // any downstream noise that only happens to share the status.
  const rootBlocked = root.items.find((item) => item.status === 'blocked')
  if (rootBlocked) return `阻塞：${rootBlocked.title}`
  const rootWaiting = root.items.find((item) => item.status === 'waiting')
  if (rootWaiting) return `等待：${rootWaiting.title}`
  const needsConfirmBinding = bindings.find(
    (binding) => binding.status === 'needs_confirm' || binding.status === 'needs_you',
  )
  if (needsConfirmBinding) {
    const detail = needsConfirmBinding.note || needsConfirmBinding.subject
    return `待确认：${detail || `绑定表语义态 ${needsConfirmBinding.status}`}`
  }
  const waitingUser = bindings.find((binding) => binding.status === 'waiting_user')
  if (waitingUser) return `绑定表语义态 waiting_user${waitingUser.subject ? `：${waitingUser.subject}` : ''}`
  // A blocked/error/stalled binding is the truest reason the card sits in「阻塞」: name its note.
  const blockedBinding = bindings.find(
    (binding) => binding.status === 'blocked' || binding.status === 'error' || binding.status === 'stalled',
  )
  if (blockedBinding) {
    return `阻塞：${blockedBinding.note || blockedBinding.subject || '绑定表语义态 blocked'}`
  }
  const unrelayed = driftAlerts.find((alert) => alert.kind === 'reply_arrived_unrelayed')
  if (unrelayed) return unrelayed.detail
  const noise = descendants.flatMap((node) => node.items).filter((item) => item.status === 'needs_you')
  if (noise.length > 0) return `下游误设待你确认：${noise.length} 条`
  const waiting = descendants.flatMap((node) => node.items).filter((item) => item.status === 'waiting')
  if (waiting.length > 0) return `下游等待中：${waiting.length} 条`
  return ''
}
