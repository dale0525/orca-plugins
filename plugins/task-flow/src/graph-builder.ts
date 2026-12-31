// The relation tree and the five-lane state machine, as pure functions over probe rows. Nothing
// here touches the file system, the network or a clock it was not handed, so every rule below is
// directly testable.
import { sanitizeReasonText } from './cleanup-policy.ts'
import {
  LANES,
  CLOSED_ITEM_STATUSES,
  isReturnHandoffMessage,
  isFinishedParkedWorker,
  workerModelOf,
  type AvatarInfo,
  type BindingRow,
  type BoardCard,
  type CardParticipant,
  type CleanupProgress,
  type CleanupProgressItem,
  type CleanupState,
  CLEANUP_PROGRESS_ITEMS_LIMIT,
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
  type RawItemLink,
  type RawWork,
  type RawWorker,
  type RawWorkerShow,
  type RawWorktree,
  type SessionNode,
  type SessionRelationTree,
  type StoredCardState,
  type StoredEdge,
  type TargetBot,
  type WorkerNode,
  type WorkerState,
  type WorkerSummary,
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
  /** `worktree ps` 本次结果被宿主截断：不得把缺失行当成「没有活跃任务」的完整答案。 */
  worktreePsTruncated?: boolean
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  /**
   * Per-dispatch creator fallback (`dispatchId -> creator chat id`), resolved by the runtime from
   * `orca orchestration dispatch-show` only for a live worker that has no item.links ownership. An
   * item.links owner always wins; this only fills a bare `worker-start` that would otherwise hang
   * off no node (`directActiveWorkerCount` staying 0 and the board dropping it).
   */
  creatorChatByDispatch?: Record<string, string>
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  /** Persisted downstream delegation edges observed in earlier inbox windows (multilevel). */
  discoveredEdges?: StoredEdge[]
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
  /** Bot id 列表：其 Item 列表读取失败，下游交付态判定须对其 fail-safe。 */
  itemsUnknownBots?: string[]
}

/** 下游分支已交付时的统一文案：主卡 subStatus 与成员芯片活动摘要共用。 */
export const DELIVERED_SUB_STATUS = '已交付·待收尾'

/**
 * 一个已结清下游静默这么久的客观交付证据之一。值必须与 `watchdog.ts` 的 `WATCHDOG_STALL_MS`
 * （15 分钟：live worker 无产出即视为 stalled）保持一致，复用既有「静默=停摆」口径。
 * 未能直接 `import { WATCHDOG_STALL_MS } from './watchdog.ts'`：watchdog.ts 反向 import 了本模块
 * （dispatchRefsOfLink / normalizeSessionId 等），直接 import 会形成循环依赖，故保留同值本地常量。
 */
const DELIVERED_SILENCE_MS = 15 * 60_000

/** 判定下游交付态所需的额外证据；由 buildGraph 调用处按节点计算并传入（纯输入，无副作用）。 */
export type DeliveredEvidence = {
  /** 当前探测该节点的 agents，与 `isDeliveredNode` 的 context 对齐。 */
  agents?: RawAgent[]
  /** 该下游节点自身的 1:N 绑定行（含 status / updatedAt）。 */
  binding?: BindingRow
  /** 快照时钟（epoch ms），用于静默阈值判定。 */
  now?: number
  /** 该下游已回传 / 编排根已收到回复的客观证据。 */
  replyArrived?: boolean
  /** 编排根对应的 Item 已完成。 */
  rootItemDone?: boolean
  /** 该会话是否已关闭（或不再存在）；由 buildGraph 闭包注入，供 0-Item 剔除判定。 */
  isChatClosed?: (chatId: string) => boolean
  /** Orca 返回的结构化最后一回合状态；存在时优先于 15 分钟静默回退。 */
  lastTurn?: RawChat['lastTurn']
  /**
   * 子树去重活跃 Worker 数（不含本节点自身，仅后代）。任何后代仍有 working/waiting Worker 时，
   * 本节点及其全部祖先都不得判为已交付——递归「推进中」的最后一道闸。
   */
  descendantActiveWorkerCount?: number
  /** 子树内是否仍有「未完成活跃下游」（与 waiting 判定共用同一口径）。 */
  hasUnfinishedActiveDownstream?: boolean
}

const isTerminalItemStatus = (status: string): boolean =>
  CLOSED_ITEM_STATUSES.has((status ?? '').trim().toLowerCase())

/** A worker still doing real work: `working` or parked `waiting`, never a superseded/resolved failure. */
function isLiveWorker(worker: WorkerNode): boolean {
  if (worker.superseded === true) return false
  const state = normalizeWorkerState(worker.state)
  if (state === 'blocked' || state === 'failed' || state === 'done') return false
  return worker.active === true || state === 'working' || state === 'waiting'
}

/**
 * The same liveness test for a raw `worker-list` row, used only to decide whether an unlinked worker
 * is worth a `dispatch-show` creator probe: a terminal/exited row needs no ownership fallback.
 */
function isLiveRawWorker(worker: RawWorker): boolean {
  if ((worker.liveness ?? 'live') !== 'live') return false
  const state = normalizeWorkerState(worker.state ?? '')
  return state === 'working' || state === 'waiting'
}

/** A worker that is truly running (`working` after normalization); drives「推进中」. */
function isRunningWorker(worker: WorkerNode): boolean {
  if (!isLiveWorker(worker)) return false
  return normalizeWorkerState(worker.state) === 'working'
}

/** A session agent that is truly working after the same normalization used for workers. */
function isAgentWorking(agent: RawAgent): boolean {
  return normalizeWorkerState(agent.state) === 'working'
}

/** One live worker with the owning session identity, for subtree aggregation/dedupe. */
export type SubtreeActiveWorker = {
  worker: WorkerNode
  ownerChatId: string
  ownerBotId: string | null
  ownerBotName: string | null
}

/**
 * Collect every live (working/waiting) worker in a session subtree, deduped globally by
 * `dispatchId` (the first occurrence in tree order wins). Pure: no maps are pre-deduped by the caller,
 * so a fixture with the same dispatch hanging off two nodes proves the real cross-node dedupe.
 */
export function collectSubtreeActiveWorkers(
  root: SessionNode,
  includeSelf = true,
): SubtreeActiveWorker[] {
  const seen = new Set<string>()
  const out: SubtreeActiveWorker[] = []
  const visit = (node: SessionNode): void => {
    for (const worker of node.workers) {
      if (!isLiveWorker(worker) || seen.has(worker.dispatchId)) continue
      seen.add(worker.dispatchId)
      out.push({
        worker,
        ownerChatId: node.chatId,
        ownerBotId: node.botId,
        ownerBotName: node.botName,
      })
    }
    for (const child of node.children) visit(child)
  }
  if (includeSelf) visit(root)
  else for (const child of root.children) visit(child)
  return out
}

/**
 * 下游分支本轮是否已交付（fail-safe 优先，绝不误判在途工作为已交付）。纯函数：同输入同输出。
 * 判定顺序：非下游 / Item 未知 / 零 Item / 有活跃工作 / 绑定在途或阻塞或待确认 → 一律 false；
 * 全部 Item 终结（主动关 Item）→ 在 active 绑定下用活动时间护栏防「旧对话刚重派单」误判；
 * 全部 Item 为 planned∪终结（planned 保活）→ 仅当存在客观交付证据（回传 / 根完成 / 过静默阈值）才 true。
 */
export function hasDeliveredEvidence(node: SessionNode, ctx: DeliveredEvidence): boolean {
  // 1. 只判下游。
  if (node.depth <= 0) return false
  // 2. Item 读取失败未知时绝不判已交付。
  if (node.itemsKnown !== true) return false
  // 3. 刚派单未建 Item / 纯聊天：防 every([])===true 误判。
  if (node.items.length === 0) return false
  // 4. 仍有活跃 Worker、下游 agent 处于 working，或子树内仍有未完成活跃下游：在途，绝不判已交付。
  const agents = ctx.agents ?? []
  if (node.workers.some((worker) => isLiveWorker(worker))) return false
  if ((ctx.descendantActiveWorkerCount ?? 0) > 0) return false
  if (ctx.hasUnfinishedActiveDownstream === true) return false
  if (agents.some((agent) => isAgentWorking(agent))) return false
  // 5. 绑定处于在途 / 阻塞 / 待确认态 → false。注意 `active` 不再一刀切拦截：结构化「已绑定未交付」
  //    的默认态应允许被交付证据覆盖。
  const bindingStatus = (ctx.binding?.status ?? '').trim().toLowerCase()
  if (
    bindingStatus === 'working' ||
    bindingStatus === 'waiting_bot' ||
    bindingStatus === 'pending_new_bot' ||
    BLOCKING_BINDING.has(bindingStatus) ||
    CONFIRM_BINDING.has(bindingStatus)
  ) {
    return false
  }
  // 6. 除 planned 外仍存在任意开放 / 未知态 Item（in_progress / waiting / needs_you / blocked 等）→ false。
  if (node.items.some((item) => isOpenItem(item.status) && (item.status ?? '').trim().toLowerCase() !== 'planned')) {
    return false
  }
  const allTerminal = node.items.every((item) => isTerminalItemStatus(item.status))
  const allPlannedOrTerminal = node.items.every(
    (item) => (item.status ?? '').trim().toLowerCase() === 'planned' || isTerminalItemStatus(item.status),
  )
  // 结构化 lastTurn 优先：open 判推进中，settled+failure/cancellation 判异常结束；
  // 缺失 lastTurn 时保留既有 15 分钟静默回退。
  const lastTurn = ctx.lastTurn
  const turnOpen = lastTurn?.state === 'open'
  const turnFailed =
    lastTurn?.state === 'settled' &&
    (lastTurn.outcome === 'failure' || lastTurn.outcome === 'cancellation')
  const turnSettled =
    lastTurn?.state === 'settled' && !turnFailed
  const persistedDelivered = persistedDeliveryOk(ctx.binding)
  // An open turn is active work right now: no rootItemDone / stale deliveredAt / silence evidence may
  // declare it delivered while the agent is still progressing.
  if (turnOpen) return false
  if (turnFailed && !persistedDelivered) return false
  // 7. 路径 4a（主动关 Item）：所有 Item 均终结。若绑定仍是 active（刚结构化的旧对话被重派单的高危态），
  //    用 lastActivityAt >= binding.updatedAt 的活动时间护栏防历史旧 Item 误判；护栏无法验证时 fail-safe。
  if (allTerminal) {
    // A persisted report delivery is objective evidence (and re-dispatch clears it), so it never needs the
    // activity guard that only protects activity-type evidence against a stale previous round.
    if (bindingStatus === 'active' && !persistedDelivered && !satisfiesActiveRebindGuard(node, ctx.binding)) return false
    return true
  }
  // 8. 路径 4b（planned 保活 / planned 混终结）：必须存在客观交付证据之一才判已交付。
  //    活动型证据（回信 / 静默）在 active 绑定刚重派单时必须新于 binding.updatedAt：
  //    否则是上一轮残留的旧回信/旧静默，不得据此误判（场景 3/4 fail-safe）。rootItemDone 是
  //    编排根自身的 Item 状态，不依赖本节点活动，保持独立证据。
  if (allPlannedOrTerminal) {
    const rebindActivityOk =
      bindingStatus === 'active' ? satisfiesActiveRebindGuard(node, ctx.binding) : true
    // A plugin-recorded report delivery is trusted directly; a plain activity-type reply still needs the guard.
    const replyArrived =
      persistedDelivered || (!turnOpen && !turnFailed && ctx.replyArrived === true && rebindActivityOk)
    const rootItemDone = ctx.rootItemDone === true
    const silenceOk = turnFailed
      ? false
      : turnSettled
        ? rebindActivityOk
        : rebindActivityOk &&
          ctx.now !== undefined &&
          node.lastActivityAt !== null &&
          Number.isFinite(node.lastActivityAt) &&
          ctx.now - node.lastActivityAt >= DELIVERED_SILENCE_MS
    return replyArrived || rootItemDone || silenceOk
  }
  return false
}

/**
 * active 绑定下的活动时间护栏：`lastActivityAt >= binding.updatedAt` 才允许判已交付。
 * `binding.updatedAt` 缺失或无法解析时视为「无护栏」放行；但一旦存在有效 `updatedAt` 而
 * `lastActivityAt` 不可读，则无法证明活动新于重派单，fail-safe 返回 false。
 */
function satisfiesActiveRebindGuard(node: SessionNode, binding?: BindingRow): boolean {
  const updatedRaw = binding?.updatedAt
  if (!updatedRaw) return true
  const updated = Date.parse(updatedRaw)
  if (!Number.isFinite(updated)) return true
  const activity = node.lastActivityAt
  if (activity === null || !Number.isFinite(activity)) return false
  return activity >= updated
}

/**
 * 持久化交付证据是否有效：`binding.deliveredAt` 为有限 number，且若 `binding.updatedAt` 可解析为
 * ms 则要求 `deliveredAt >= updatedAt`（重派单后旧证据失效）；`updatedAt` 缺失/不可解析视为无护栏
 * 放行（与活动时间护栏同口径）。历史行不带 `deliveredAt` → 永远 false。
 */
function persistedDeliveryOk(binding?: BindingRow): boolean {
  const deliveredAt = binding?.deliveredAt
  if (typeof deliveredAt !== 'number' || !Number.isFinite(deliveredAt)) return false
  const updatedRaw = binding?.updatedAt
  if (updatedRaw) {
    const updated = Date.parse(updatedRaw)
    if (Number.isFinite(updated)) return deliveredAt >= updated
  }
  return true
}

/**
 * 0-Item 轻量协助会话是否可安全剔除（不阻塞主卡收尾）。仅当同时满足三重条件才返回 true：
 * 1) 0 Item 且无活跃 Worker、无 working agent、无未 superseded 的 blocked/failed Worker；
 * 2) 有客观结束证据（会话已关 / 已回传 / 过静默阈值）；
 * 3) 不在「新于派单 / binding.updatedAt」的在途，且绑定不处于 working/blocking/confirm 态。
 * 任一证据不足或存在在途迹象即 false（场景 4：0-Item 刚派单仍阻塞）。
 */
export function isNonBlockingHelper(node: SessionNode, ctx: DeliveredEvidence): boolean {
  // 与 hasDeliveredEvidence 同口径：Item 读取失败的未知态绝不判为可剔除。
  if (node.itemsKnown !== true) return false
  // 条件 1：0 Item 且无任何活跃 / 故障工作（live Worker 含停泊 waiting，均不得忽略）。
  if (node.items.length !== 0) return false
  if (node.workers.some((worker) => isLiveWorker(worker))) return false
  const agents = ctx.agents ?? []
  if (agents.some((agent) => isAgentWorking(agent))) return false
  if (
    node.workers.some(
      (worker) =>
        worker.superseded !== true &&
        (normalizeWorkerState(worker.state) === 'blocked' || normalizeWorkerState(worker.state) === 'failed'),
    )
  ) {
    return false
  }
  // 条件 2：客观结束证据之一。结构化 lastTurn 优先，缺失时回退 15 分钟静默规则。
  const lastTurn = ctx.lastTurn
  if (
    lastTurn?.state === 'settled' &&
    (lastTurn.outcome === 'failure' || lastTurn.outcome === 'cancellation')
  ) {
    return false
  }
  const turnOpen = lastTurn?.state === 'open'
  const turnSettled = lastTurn?.state === 'settled' && !turnOpen
  const closed = ctx.isChatClosed?.(node.chatId) === true
  const silenceOk = turnOpen
    ? false
    : turnSettled
      ? true
      : ctx.now !== undefined &&
        node.lastActivityAt !== null &&
        Number.isFinite(node.lastActivityAt) &&
        ctx.now - node.lastActivityAt >= DELIVERED_SILENCE_MS
  if (!closed && (turnOpen || ctx.replyArrived !== true) && !silenceOk) return false
  // 条件 3：非新于派单 / binding.updatedAt 的在途，且绑定非 working/blocking/confirm。
  const bindingStatus = (ctx.binding?.status ?? '').trim().toLowerCase()
  if (
    bindingStatus === 'working' ||
    bindingStatus === 'waiting_bot' ||
    bindingStatus === 'pending_new_bot' ||
    BLOCKING_BINDING.has(bindingStatus) ||
    CONFIRM_BINDING.has(bindingStatus)
  ) {
    return false
  }
  if (bindingStatus === 'active' && !satisfiesActiveRebindGuard(node, ctx.binding)) return false
  return true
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

/**
 * A path comparator for「is this exactly a repo's main checkout?」, shared by the graph, the watchdog
 * and the closeout inspection. It is built from the live `worktree ps` rows:
 * - every row whose `isMainWorktree === true` is a main checkout;
 * - when a host omits `isMainWorktree` on the main row, a repo that has several Git worktrees and a
 *   single path that strictly parents all the others promotes that parent as the main checkout.
 * It matches by **exact** normalised path, never by prefix, so a child worktree nested under
 * `<repo>/.worktrees/…` is never mistaken for the main worktree.
 */
export function buildMainWorktreePathMatcher(
  worktrees: readonly RawWorktree[],
): (path: string | null | undefined) => boolean {
  const normalize = (value: string): string => {
    const tail = value.replace(/\\/g, '/').replace(/\/+$/, '')
    return /^[a-zA-Z]:\//.test(tail) ? tail.charAt(0).toLowerCase() + tail.slice(1) : tail
  }
  const isBotHomeRow = (worktree: RawWorktree): boolean =>
    worktree.botHome === true || worktree.repo === 'Bots' || !String(worktree.worktreeId ?? '').includes('::')
  const mainPaths = new Set<string>()
  const byRepo = new Map<string, { path: string; flagged: boolean }[]>()
  for (const worktree of worktrees) {
    const path = (worktree.path ?? '').trim()
    if (path.length === 0 || isBotHomeRow(worktree)) continue
    const normalized = normalize(path)
    const key = (worktree.repo ?? '').trim().toLowerCase()
    const list = byRepo.get(key) ?? []
    list.push({ path: normalized, flagged: worktree.isMainWorktree === true })
    byRepo.set(key, list)
    if (worktree.isMainWorktree === true) mainPaths.add(normalized)
  }
  for (const list of byRepo.values()) {
    if (list.length < 2 || list.some((entry) => entry.flagged)) continue
    const root = [...list].map((entry) => entry.path).sort((left, right) => left.length - right.length)[0]!
    if (list.every((entry) => entry.path === root || entry.path.startsWith(`${root}/`))) {
      mainPaths.add(root)
    }
  }
  return (path) => {
    const normalized = normalize(String(path ?? ''))
    return normalized.length > 0 && mainPaths.has(normalized)
  }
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
 * Every dispatch an item link really names. Orca moves an item to a follow-up / retry dispatch by
 * rewriting `link.latest` instead of appending a new link, so reading `ref` alone keeps looking at
 * the finished predecessor while the live terminal is invisible. Both ids are returned, deduplicated.
 */
export function dispatchRefsOfLink(link: RawItemLink): string[] {
  const refs = [link.ref, link.latest]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value) => value.length > 0)
  return [...new Set(refs)]
}

/**
 * The bot chat a worker's terminal really lives in. A reused terminal (`action: "reused"`) carries no
 * `effects[].sessionId`, but the dispatch still names its session: `structured:<sessionId> …` in
 * `processIncarnation`, or `structured-agent-session-<sessionId>:…` in the assignee pane key. Any other
 * incarnation (a `pty:`/`pid:` process) is not a session name at all and must never be read as one.
 */
export function workerTerminalSessionId(detail: RawWorkerShow | undefined): string | null {
  const effect = detail?.worker?.effects?.find((row) => row.kind === 'terminal' && row.sessionId)?.sessionId
  const fromEffect = normalizeSessionId(effect)
  if (fromEffect) return fromEffect
  const incarnation = (detail?.dispatch?.processIncarnation ?? '').trim()
  const incarnationMatch = /^structured:\s*(\S+)$/i.exec(incarnation)
  const fromIncarnation = incarnationMatch ? normalizeSessionId(incarnationMatch[1]) : null
  if (fromIncarnation) return fromIncarnation
  const paneKey = (detail?.dispatch?.assigneePaneKey ?? '').trim()
  const fromPaneKey = /(?:^|:)structured-agent-session-([0-9A-Za-z_-]+)(?=:|$)/i.exec(paneKey)?.[1]
  return fromPaneKey ? normalizeSessionId(fromPaneKey) : null
}

/**
 * Attributes every dispatch that only names a predecessor (`followUpOf` / `retryOfDispatchId`, forward)
 * or whose predecessor names it (`handedOnTo`, backward) to that predecessor's chat, in place. Walks the
 * cached `workerDetails` keys too, so a multi-hop chain whose middle dispatch already left `worker-list`
 * still connects. Cycle-safe: a pass only assigns a still-unowned dispatch, so it must terminate.
 */
export function propagateDispatchOwners(
  ownerByDispatch: Map<string, string>,
  workers: readonly RawWorker[],
  workerDetails: Record<string, RawWorkerShow>,
): void {
  const candidates = new Set<string>()
  for (const worker of workers) candidates.add(worker.dispatchId)
  for (const dispatchId of Object.keys(workerDetails)) candidates.add(dispatchId)
  const predecessorsOf = (dispatchId: string): string[] => {
    const dispatch = workerDetails[dispatchId]?.dispatch
    return [dispatch?.followUpOf, dispatch?.retryOfDispatchId]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter((value) => value.length > 0)
  }
  // `successor -> its predecessors`, so「who handed its terminal over」is an O(1) lookup.
  // `followedBy` is a forward chain edge (`this -> next`), equivalent to the successor naming
  // `followUpOf` back; it is only used for ownership/lineage attribution.
  const handedOnFrom = new Map<string, string[]>()
  const addPredecessorOf = (successor: string, predecessor: string): void => {
    if (!successor || !predecessor || successor === predecessor) return
    const rows = handedOnFrom.get(successor) ?? []
    if (!rows.includes(predecessor)) rows.push(predecessor)
    handedOnFrom.set(successor, rows)
  }
  for (const [dispatchId, detail] of Object.entries(workerDetails)) {
    const handedOn = (detail?.handedOnTo ?? '').trim()
    if (handedOn.length > 0) addPredecessorOf(handedOn, dispatchId)
    const followedBy = (detail?.dispatch?.followedBy ?? '').trim()
    if (followedBy.length > 0) addPredecessorOf(followedBy, dispatchId)
  }
  for (let pass = 0; pass <= 64; pass += 1) {
    let assigned = false
    for (const dispatchId of candidates) {
      if (ownerByDispatch.has(dispatchId)) continue
      let owner: string | undefined
      for (const predecessor of [...predecessorsOf(dispatchId), ...(handedOnFrom.get(dispatchId) ?? [])]) {
        owner = ownerByDispatch.get(predecessor)
        if (owner) break
      }
      if (!owner) continue
      ownerByDispatch.set(dispatchId, owner)
      assigned = true
    }
    if (!assigned) break
  }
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
    const sessionId = workerTerminalSessionId(detail)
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

/** A binding status that means a real fault (only true faults block; ordinary waiting never does). */
const BLOCKING_BINDING = new Set(['blocked', 'error', 'stalled', 'failed'])
const CONFIRM_BINDING = new Set(['waiting_user', 'needs_confirm', 'needs_you'])
/**
 * Statuses that keep a bound downstream branch alive as「推进中」. `active` is the structured
 * binding's「已绑定未交付」state: the branch exists and has not delivered yet, so it behaves like
 * an in-flight working branch (never treated as delivered, never dropped as background history).
 */
const WORKING_BINDING = new Set(['working', 'waiting_bot', 'pending_new_bot', 'active'])
const RELEASED_BINDING_STATUS = 'released'

/** A bot session's flow status: closed, working, then real faults, confirmations, waiting and its items. */
export type NodeStatusContext = {
  /** The 1:N binding row that owns this downstream chat, when one exists. */
  binding?: BindingRow
  /** The agents Orca reports for this exact session, for independent-session workers. */
  agents?: RawAgent[]
  /**
   * 子树去重活跃 Worker 数（不含本节点自身，仅后代）。任何后代仍有 working/waiting Worker 时，
   * 本节点及其全部祖先都不得判为已交付——递归「推进中」的最后一道闸。
   */
  descendantActiveWorkerCount?: number
  /** 子树内是否仍有「未完成活跃下游」（由 buildFlowNodesForTree 后序预计算；缺省时按同一口径递归推导）。 */
  hasUnfinishedActiveDownstream?: boolean
  /** 快照时钟（epoch ms），用于交付态静默阈值判定。 */
  now?: number
  /** 该下游已回传 / 编排根已收到回复的客观证据（由调用处派生）。 */
  replyArrived?: boolean
  /** 编排根对应的 Item 已完成（由调用处派生）。 */
  rootItemDone?: boolean
  /** 该会话是否已关闭（或不再存在）；由 buildGraph 闭包注入。 */
  isChatClosed?: (chatId: string) => boolean
  /** Orca 返回的结构化最后一回合状态；存在时优先于 15 分钟静默回退。 */
  lastTurn?: RawChat['lastTurn']
}

export type NodeProgress = {
  status: FlowCardStatus
  delivered: boolean
  helperNonBlocking: boolean
  ignoredAsDownstream: boolean
  hasUnfinishedActiveDescendant: boolean
  descendantActiveWorkerCount: number
  /** Deduped live workers in this node's whole subtree, in tree order (self first). */
  activeWorkers: SubtreeActiveWorker[]
}

/** Downstream delivered rule shared by flowStatusOfNode and buildGraph: blocked/failed never delivered. */
function nodeDelivered(node: SessionNode, context: NodeStatusContext): boolean {
  if (node.depth <= 0) return false
  if (
    node.workers.some(
      (worker) =>
        worker.superseded !== true &&
        (normalizeWorkerState(worker.state) === 'blocked' || normalizeWorkerState(worker.state) === 'failed'),
    )
  ) {
    return false
  }
  return hasDeliveredEvidence(node, {
    agents: context.agents,
    binding: context.binding,
    now: context.now,
    replyArrived: context.replyArrived,
    rootItemDone: context.rootItemDone,
    lastTurn: context.lastTurn,
    descendantActiveWorkerCount: context.descendantActiveWorkerCount,
    hasUnfinishedActiveDownstream: context.hasUnfinishedActiveDownstream,
  })
}

function agentsForNode(node: SessionNode, context: NodeStatusContext): RawAgent[] {
  const all = context.agents ?? []
  const nodeId = normalizeSessionId(node.chatId) ?? node.chatId
  return all.filter(
    (agent) => (normalizeSessionId(agent.orcaSessionId) ?? agent.orcaSessionId) === nodeId,
  )
}

/**
 * Single post-order status/progress pass shared by buildGraph and direct flowStatusOfNode calls.
 * The「未完成活跃下游」口径 is computed exactly once here and fed to delivered/helper/closed-idle/status,
 * so direct callers and the graph builder can never drift apart.
 */
export function evaluateSubtreeProgress(
  root: SessionNode,
  context: NodeStatusContext = {},
  resolveNodeContext?: (node: SessionNode) => NodeStatusContext,
): Map<string, NodeProgress> {
  type ActiveList = {
    entries: SubtreeActiveWorker[]
    next: ActiveList | null
    size: number
    cached?: SubtreeActiveWorker[]
  }
  const progressByChat = new Map<string, NodeProgress>()
  const activeIdsByChat = new Map<string, Set<string>>()
  const activeListsByChat = new Map<string, ActiveList>()
  const visiting = new Set<SessionNode>()
  const emptyActiveIds = new Set<string>()
  const emptyActiveList: ActiveList = { entries: [], next: null, size: 0, cached: [] }
  const materializeActiveList = (list: ActiveList): SubtreeActiveWorker[] => {
    if (list.cached) return list.cached
    const out: SubtreeActiveWorker[] = []
    let current: ActiveList | null = list
    while (current) {
      for (const entry of current.entries) out.push(entry)
      current = current.next
    }
    list.cached = out
    return out
  }
  const listFromEntries = (entries: SubtreeActiveWorker[]): ActiveList => ({
    entries,
    next: null,
    size: entries.length,
    cached: entries,
  })
  const cycleProgress = (): NodeProgress => ({
    status: 'working',
    delivered: false,
    helperNonBlocking: false,
    ignoredAsDownstream: false,
    hasUnfinishedActiveDescendant: true,
    descendantActiveWorkerCount: 0,
    activeWorkers: [],
  })
  const progressOf = (node: SessionNode, isRootCall: boolean): NodeProgress => {
    const cached = progressByChat.get(node.chatId)
    if (cached) return cached
    if (visiting.has(node)) return cycleProgress()
    visiting.add(node)
    try {
      const childProgress = node.children.map((child) => progressOf(child, false))
      const childIds = node.children.map(
        (child, index) =>
          activeIdsByChat.get(child.chatId) ??
          new Set(childProgress[index]!.activeWorkers.map((entry) => entry.worker.dispatchId)),
      )
      const childLists = node.children.map(
        (child) => activeListsByChat.get(child.chatId) ?? emptyActiveList,
      )
      const hasUnfinishedActiveDescendant = childProgress.some(
        (child) => !child.ignoredAsDownstream || child.hasUnfinishedActiveDescendant,
      )
      const ownLiveEntries: SubtreeActiveWorker[] = []
      const ownSeen = new Set<string>()
      for (const worker of node.workers) {
        if (!isLiveWorker(worker) || ownSeen.has(worker.dispatchId)) continue
        ownSeen.add(worker.dispatchId)
        ownLiveEntries.push({
          worker,
          ownerChatId: node.chatId,
          ownerBotId: node.botId,
          ownerBotName: node.botName,
        })
      }
      const nonEmptyChildren = childProgress
        .map((progress, index) => ({
          progress,
          ids: childIds[index]!,
          list: childLists[index]!,
        }))
        .filter((entry) => entry.list.size > 0)
      let descendantIds: Set<string>
      let activeIds: Set<string>
      let activeList: ActiveList
      let descendantActiveWorkerCount = 0
      if (nonEmptyChildren.length === 0) {
        descendantIds = emptyActiveIds
        if (ownLiveEntries.length === 0) {
          activeIds = emptyActiveIds
          activeList = emptyActiveList
        } else {
          activeIds = new Set(ownLiveEntries.map((entry) => entry.worker.dispatchId))
          activeList = listFromEntries(ownLiveEntries)
        }
      } else if (nonEmptyChildren.length === 1 && ownLiveEntries.length === 0) {
        // Single-child chain with no own workers shares the child's immutable list/set (no O(n²) copies).
        const only = nonEmptyChildren[0]!
        descendantIds = only.ids
        descendantActiveWorkerCount = only.ids.size
        activeIds = only.ids
        activeList = only.list
      } else if (nonEmptyChildren.length === 1 && ownLiveEntries.length > 0) {
        const only = nonEmptyChildren[0]!
        descendantIds = only.ids
        descendantActiveWorkerCount = only.ids.size
        const duplicateOwn = ownLiveEntries.some((entry) => only.ids.has(entry.worker.dispatchId))
        if (duplicateOwn) {
          const seen = new Set<string>()
          const merged: SubtreeActiveWorker[] = []
          for (const entry of ownLiveEntries) {
            if (seen.has(entry.worker.dispatchId)) continue
            seen.add(entry.worker.dispatchId)
            merged.push(entry)
          }
          for (const entry of materializeActiveList(only.list)) {
            if (seen.has(entry.worker.dispatchId)) continue
            seen.add(entry.worker.dispatchId)
            merged.push(entry)
          }
          activeList = listFromEntries(merged)
        } else {
          // Prepend own workers to the shared child list: O(1) along a chain where every node has one Worker.
          activeList = {
            entries: ownLiveEntries,
            next: only.list,
            size: ownLiveEntries.length + only.list.size,
          }
        }
        activeIds = new Set(only.ids)
        for (const entry of ownLiveEntries) activeIds.add(entry.worker.dispatchId)
      } else {
        let largestChildIds = nonEmptyChildren[0]!.ids
        for (const entry of nonEmptyChildren) {
          if (entry.ids.size > largestChildIds.size) largestChildIds = entry.ids
        }
        descendantIds = new Set(largestChildIds)
        for (const entry of nonEmptyChildren) {
          for (const id of entry.ids) descendantIds.add(id)
        }
        descendantActiveWorkerCount = descendantIds.size
        if (ownLiveEntries.length === 0) {
          const seen = new Set<string>()
          const merged: SubtreeActiveWorker[] = []
          for (const child of nonEmptyChildren) {
            for (const entry of materializeActiveList(child.list)) {
              if (seen.has(entry.worker.dispatchId)) continue
              seen.add(entry.worker.dispatchId)
              merged.push(entry)
            }
          }
          activeList = listFromEntries(merged)
          activeIds = descendantIds
        } else {
          const seen = new Set<string>()
          const merged: SubtreeActiveWorker[] = []
          for (const entry of ownLiveEntries) {
            if (seen.has(entry.worker.dispatchId)) continue
            seen.add(entry.worker.dispatchId)
            merged.push(entry)
          }
          for (const child of nonEmptyChildren) {
            for (const entry of materializeActiveList(child.list)) {
              if (seen.has(entry.worker.dispatchId)) continue
              seen.add(entry.worker.dispatchId)
              merged.push(entry)
            }
          }
          activeList = listFromEntries(merged)
          activeIds = descendantIds
          for (const entry of ownLiveEntries) activeIds.add(entry.worker.dispatchId)
        }
      }
      const nodeContext: NodeStatusContext = resolveNodeContext
        ? resolveNodeContext(node)
        : {
            ...context,
            agents: agentsForNode(node, context),
            binding: isRootCall ? context.binding : undefined,
            replyArrived: isRootCall ? context.replyArrived : undefined,
            rootItemDone: context.rootItemDone,
          }
      const statusContext: NodeStatusContext = {
        ...nodeContext,
        descendantActiveWorkerCount,
        hasUnfinishedActiveDownstream: hasUnfinishedActiveDescendant,
      }
      const delivered = node.depth > 0 && nodeDelivered(node, statusContext)
      const helperNonBlocking = isNonBlockingHelper(node, statusContext)
      const agents = statusContext.agents ?? []
      const agentsWorking = agents.some((agent) => isAgentWorking(agent))
      const ownLiveWorker = node.workers.some((worker) => isLiveWorker(worker))
      const closedIdle = node.closed === true && !ownLiveWorker && !agentsWorking
      const ignoredAsDownstream = !ownLiveWorker && (delivered || helperNonBlocking || closedIdle)
      const progress: NodeProgress = {
        status: flowStatusOfNodeCore(node, statusContext),
        delivered,
        helperNonBlocking,
        ignoredAsDownstream,
        hasUnfinishedActiveDescendant,
        descendantActiveWorkerCount,
        get activeWorkers(): SubtreeActiveWorker[] {
          return materializeActiveList(activeList)
        },
      }
      progressByChat.set(node.chatId, progress)
      activeIdsByChat.set(node.chatId, activeIds)
      activeListsByChat.set(node.chatId, activeList)
      return progress
    } finally {
      visiting.delete(node)
    }
  }
  progressOf(root, true)
  return progressByChat
}

function flowStatusOfNodeCore(node: SessionNode, context: NodeStatusContext): FlowCardStatus {
  const agents = context.agents ?? []
  const agentWorking = agents.some((agent) => isAgentWorking(agent))
  const bindingStatus = (context.binding?.status ?? '').trim().toLowerCase()
  const directLiveWorkers = node.workers.filter((worker) => isLiveWorker(worker))
  const directRunning = directLiveWorkers.some((worker) => isRunningWorker(worker))
  const hasUnfinishedActiveDownstream = context.hasUnfinishedActiveDownstream === true
  // 交付证据优先：active 绑定且已交付时不再计作 waiting。
  const delivered = nodeDelivered(node, context)
  // 1. closed：若自身有直属活跃 Worker 或 working agent，不提前返回 closed，透传至 2/3/4 完整计算，
  //    确保「已关闭但仍带 live Worker」的下游 Bot 仍在活跃列表可见；node.closed 字段本身不变。
  if (node.closed && directLiveWorkers.length === 0 && !agentWorking) return 'closed'
  // 2. 推进中（真实运行态优先）：自身 working agent，或直属 Worker 真正 running（不含停泊 waiting）。
  if (agentWorking || directRunning) return 'working'
  // 结构化最后一回合失败/取消：尽快暴露异常结束，不再按 15 分钟静默回退拖成 waiting/idle。
  if (
    context.lastTurn?.state === 'settled' &&
    (context.lastTurn.outcome === 'failure' || context.lastTurn.outcome === 'cancellation')
  ) {
    return 'failed'
  }
  // 3. 自身异常 / 待确认：只读本节点自身信号，不继承下游异常。
  const statuses = node.items.map((item) => (item.status ?? '').trim().toLowerCase())
  const blockedWorker = node.workers.some(
    (worker) => worker.superseded !== true && normalizeWorkerState(worker.state) === 'blocked',
  )
  if (statuses.includes('blocked') || blockedWorker || BLOCKING_BINDING.has(bindingStatus)) return 'blocked'
  const failedWorker = node.workers.some(
    (worker) => worker.superseded !== true && normalizeWorkerState(worker.state) === 'failed',
  )
  if (failedWorker || statuses.includes('failed')) return 'failed'
  if (statuses.includes('needs_you') || CONFIRM_BINDING.has(bindingStatus)) return 'needs_you'
  // 结构化 lastTurn=open：回合仍在推进，应在 waiting / planned 等兜底之前明确显示 working。
  if (context.lastTurn?.state === 'open') return 'working'
  // 4. 等待中：存在未完成活跃下游（即使自身 Item 仍为 in_progress，只要自身无运行态就优先 waiting），
  //    或存在停泊 waiting 的直属 Worker，或自身 Item waiting / 非 delivered 的在途结构化绑定。
  const waitingWorker = directLiveWorkers.some((worker) => !isRunningWorker(worker))
  const waitingBinding = WORKING_BINDING.has(bindingStatus) && !delivered
  if (
    hasUnfinishedActiveDownstream ||
    waitingWorker ||
    statuses.includes('waiting') ||
    waitingBinding
  ) {
    return 'waiting'
  }
  // 5. 无未完成活跃下游时的本地执行兜底。
  if (statuses.includes('in_progress')) return 'working'
  // 6. 已交付 / 空闲 / 计划：沿用 isNonBlockingHelper → idle 与 delivered/depth 规则。
  // planned/idle 只在已交付时才是「本轮已交付」；未交付的下游保活/空态仍是推进中，
  // 否则前端会把在途任务误标成「本轮已交付」。根节点无活跃时保持原有 planned/idle。
  if (statuses.includes('planned')) return delivered || node.depth <= 0 ? 'planned' : 'working'
  if (
    node.depth > 0 &&
    node.items.length === 0 &&
    isNonBlockingHelper(node, {
      agents: context.agents,
      binding: context.binding,
      now: context.now,
      replyArrived: context.replyArrived,
      rootItemDone: context.rootItemDone,
      isChatClosed: context.isChatClosed,
      lastTurn: context.lastTurn,
      descendantActiveWorkerCount: context.descendantActiveWorkerCount,
      hasUnfinishedActiveDownstream,
    })
  ) {
    return 'idle'
  }
  return delivered || node.depth <= 0 ? 'idle' : 'working'
}

export function flowStatusOfNode(node: SessionNode, context: NodeStatusContext = {}): FlowCardStatus {
  return evaluateSubtreeProgress(node, context).get(node.chatId)?.status ?? 'idle'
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

/** System prefixes the secretary leaves on a forwarded title; they are noise, never content. */
const SYSTEM_TITLE_PREFIXES: RegExp[] = [
  /^\s*\[小秘书转\]\s*/u,
  /^\s*\[小秘书转发\]\s*/u,
  /^\s*Re:\s*/i,
  /^\s*续（新对话）[:：]\s*/u,
  /^\s*续[:：]\s*/u,
  /^\s*回复[:：]\s*/u,
  // `orca orchestration send --chat new --from plugin:task-flow` prefixes the chat title with the
  // sender's plugin key; it is transport noise, never part of the task's own name.
  /^\s*plugin:task-flow\s*[:：]\s*/i,
]

/** A Bot home folder: Orca keeps each bot's own workspace under `<userData>/.orca/bots/<bot>`… */
const BOT_HOME_SEGMENT = /[\\/]\.orca[\\/]bots[\\/]/i

/**
 * Whether a path is a Bot home rather than a project worktree. A bot home is never committed, merged
 * or cleaned, so it must never reach the closeout inspection or the closeout request. A real Git
 * worktree that merely lives under the bots folder (listed by `worktree ps`, or a repo on disk) is
 * kept.
 */
export function isBotHomeWorktree(
  path: string,
  worktree: RawWorktree | null,
  probe: GitProbe | undefined,
): boolean {
  if (worktree?.botHome === true || worktree?.repo === 'Bots') return true
  if (!BOT_HOME_SEGMENT.test(path)) return false
  return !(worktree !== null || probe?.isRepo === true)
}

/** Strip `[小秘书转]` / `Re:` / `续（新对话）：` / `续：` and similar system prefixes from a title. */
export function cleanDisplayTitle(raw: string): string {
  let text = (raw ?? '').trim()
  let changed = true
  while (changed) {
    changed = false
    for (const prefix of SYSTEM_TITLE_PREFIXES) {
      if (prefix.test(text)) {
        text = text.replace(prefix, '').trim()
        changed = true
      }
    }
  }
  return text.length > 0 ? text : (raw ?? '').trim()
}

/** Strip a `来自「XX」的回复：` wrapper and Markdown markers from a secretary `lastSaid`, keeping the core sentence. */
export function cleanReplyText(raw: string | null | undefined): string {
  let text = (raw ?? '').trim()
  text = text.replace(/^\s*来自\s*[“"「『]?[^”"」』\n]{1,40}[”"」』]?\s*的回复\s*[:：]\s*/u, '')
  text = text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/^[*\-+]\s+/gm, '')
  return text.replace(/\s+/g, ' ').trim()
}

/** A local todo as a「待办」card; it carries the todo so the board can start it. */
export function buildTodoCard(todo: LocalTodo, now: number): BoardCard {
  const initials = initialsAvatar(todo.title)
  const activityText = todo.starting ? '创建编排会话中…' : todo.targetBot ? `待开始 · 首轮交给 ${todo.targetBot}` : '待开始'
  return {
    cardId: todo.id,
    orchestratorChatId: todo.id,
    orchestratorBotId: null,
    avatar: { kind: 'initials', value: initials.value, tone: initials.tone },
    title: cleanDisplayTitle(todo.title),
    lane: 'unassigned',
    subStatus: todo.starting ? '创建编排会话中…' : '待办',
    activityText,
    targetBots: [],
    participants: [],
    projects: todo.project?.name ? [todo.project.name] : [],
    branches: [],
    activeWorkerCount: 0,
    workers: [],
    confirmSummary: '',
    cleanupState: 'idle',
    cleanupMessage: null,
    driftAlerts: [],
    archived: false,
    updatedAt: todo.updatedAt || now,
    waitingSince: todo.createdAt || null,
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
    if ((binding.status ?? '').trim().toLowerCase() === RELEASED_BINDING_STATUS) continue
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
  /** The downward 1:N binding statuses under this orchestrator session. */
  bindingStatuses: string[]
  /** A watchdog breaker or a severe fault blocks the root or a downstream branch. */
  hasBlockingFault?: boolean
  /** Some downstream branch still has live work (active worker / working agent / unrelayed reply). */
  hasActiveWork?: boolean
  /** There are downstream branches and every one already delivered its stage this round. */
  allDownstreamDone?: boolean
}

const LANE_SUB_STATUS: Record<LaneId, string> = {
  unassigned: '待办',
  in_progress: '推进中',
  blocked: '异常阻塞',
  needs_confirm: '待你确认',
  done: '已完成',
}

/**
 * The deterministic five-lane aggregation for a 1:N orchestrator session card, highest priority
 * first: done → blocked → needs_confirm → in_progress → 全部已交付待收尾(待你确认). A downstream
 * branch's real fault (blocked binding / failed worker) or the root's own severe fault now lifts the
 * whole card, but ordinary `waiting` is folded into「推进中」so only real faults ever reach「异常阻塞」.
 */
export function decideLane(facts: LaneFacts): { lane: LaneId; subStatus: string } {
  const closingOut =
    facts.cleanupState === 'closing_out' ||
    facts.cleanupState === 'cleaning' ||
    facts.cleanupState === 'reclaimed'

  if (facts.archived || closingOut || (facts.rootClosed && !facts.hasActiveDownstream)) {
    const subStatus =
      facts.archived && facts.cleanupState === 'blocked'
        ? '已归档'
        : facts.cleanupState === 'closing_out'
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

  // 异常阻塞: only a real fault — the root's own cleanup stop or blocked item, a broken binding, or a
  // downstream failed/blocked worker. Ordinary waiting is「推进中」.
  const blocked =
    facts.cleanupState === 'blocked' ||
    facts.hasBlockingFault === true ||
    facts.rootItemStatuses.includes('blocked') ||
    facts.bindingStatuses.some((status) => BLOCKING_BINDING.has(status))
  if (blocked) {
    return {
      lane: 'blocked',
      subStatus: facts.cleanupState === 'blocked' ? '清理异常' : LANE_SUB_STATUS.blocked,
    }
  }

  // 待你确认: the root itself needs a decision, or a downstream branch is waiting on the owner.
  const needsConfirm =
    facts.rootItemStatuses.includes('needs_you') ||
    facts.bindingStatuses.some((status) => CONFIRM_BINDING.has(status))
  if (needsConfirm) return { lane: 'needs_confirm', subStatus: LANE_SUB_STATUS.needs_confirm }

  // 推进中: a downstream branch is actively working, or a bound branch is in a working state.
  // An `active` binding no longer forces「推进中」once every downstream branch has delivered: the
  // delivery evidence overrides the structured「已绑定未交付」default. Any other working-binding
  // status still means live work and keeps the card moving.
  const allDone = facts.allDownstreamDone === true
  const hasWorkingBinding = facts.bindingStatuses.some(
    (status) => WORKING_BINDING.has(status) && status !== 'active',
  )
  const hasActiveBinding = facts.bindingStatuses.includes('active')
  const active = facts.hasActiveWork === true || hasWorkingBinding || (hasActiveBinding && !allDone)
  if (active) return { lane: 'in_progress', subStatus: LANE_SUB_STATUS.in_progress }

  // Every downstream branch already delivered this round: hold the card for the owner's finish-line
  // acceptance, naming the delivered-but-awaiting-closeout state rather than a generic「待你确认」.
  // A session with no downstream is still「推进中」.
  if (allDone) {
    return { lane: 'needs_confirm', subStatus: DELIVERED_SUB_STATUS }
  }
  return { lane: 'in_progress', subStatus: LANE_SUB_STATUS.in_progress }
}

function cleanupProgressOf(
  cleanup: NonNullable<StoredCardState['cleanup']> | undefined,
): CleanupProgress | undefined {
  if (!cleanup?.targets) return undefined
  const records = Object.values(cleanup.targets)
  if (records.length === 0) return undefined
  const closed = records.filter((record) => record.state === 'closed').length
  const quarantined = records.filter((record) => record.state === 'quarantined').length
  const items: CleanupProgressItem[] = records.slice(0, CLEANUP_PROGRESS_ITEMS_LIMIT).map((record) => {
    const state: CleanupProgressItem['state'] =
      record.state === 'closed'
        ? 'closed'
        : record.state === 'quarantined'
          ? 'quarantined'
          : record.state === 'blocked_safety'
            ? 'blocked'
            : record.lastReasonKind === 'manual'
              ? 'manual'
              : record.lastReasonKind === 'looking'
                ? 'looking'
                : 'pending'
    return {
      chatId: record.chatId,
      ...(record.botName ? { botName: record.botName } : {}),
      ...(record.title ? { title: record.title } : {}),
      state,
      ...(record.lastReasonText
        ? { reasonText: sanitizeReasonText(record.lastReasonText, record.chatId) }
        : {}),
      retryable: record.state !== 'closed' && record.state !== 'quarantined',
    }
  })
  return {
    total: records.length,
    closed,
    pending: records.length - closed - quarantined,
    items,
  }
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
  const itemsUnknownBots = input.itemsUnknownBots ?? []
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
        if (link.kind !== 'dispatch') continue
        for (const ref of dispatchRefsOfLink(link)) {
          const uids = itemUidsByDispatch.get(ref) ?? new Set<string>()
          uids.add(item.uid)
          itemUidsByDispatch.set(ref, uids)
          const known = attemptByDispatch.get(ref)
          attemptByDispatch.set(ref, {
            dispatchId: ref,
            state: known?.state ?? '',
            taskId: known?.taskId ?? null,
            at: Math.max(known?.at ?? 0, link.startedAt ?? 0),
            live: known?.live ?? false,
          })
        }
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
  // A main checkout whose host row omitted `isMainWorktree` is still recognised by its exact path.
  const isMainWorktreePath = buildMainWorktreePathMatcher(input.worktrees ?? [])
  for (const worktree of input.worktrees ?? []) {
    if (worktree.path) worktreeByPath.set(worktree.path, worktree)
    if (worktree.botHome === true && worktree.bot) botHomeIdByName.set(worktree.bot, worktree.worktreeId)
    for (const agent of worktree.agents ?? []) {
      const id = normalizeSessionId(agent.orcaSessionId)
      if (id) worktreeBySession.set(id, worktree)
    }
  }

  // Deterministic workspace→repo indexes, built once per graph. They let a dispatch whose live
  // `worktree ps` row is gone (its sub-worktree was deleted) or that fell out of `worker-list`
  // still name the repo it runs in — otherwise the card's project filter silently drops the task.
  const isBotHomeLike = (worktree: RawWorktree | null | undefined): boolean => {
    if (!worktree) return false
    return (
      worktree.botHome === true ||
      worktree.repo === 'Bots' ||
      isBotHomeWorktree(worktree.path, worktree, input.gitProbes?.[worktree.path])
    )
  }

  const normalizePathTail = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '')
  // Windows drive letters are case-insensitive: fold the drive so `c:/x` and `C:/x` compare equal.
  const normalizePathForCompare = (value: string): string => {
    const normalized = normalizePathTail(value)
    return /^[a-zA-Z]:\//.test(normalized) ? normalized.charAt(0).toLowerCase() + normalized.slice(1) : normalized
  }

  const repoByWorktreePrefix = new Map<string, string>()
  const mainWorktreePaths: { path: string; repo: string }[] = []
  const nameToWorktrees = new Map<string, RawWorktree[]>()
  const knownRepoByLower = new Map<string, string>()
  for (const worktree of input.worktrees ?? []) {
    if (!worktree || isBotHomeLike(worktree)) continue
    const repo = worktree.repo ?? null
    if (repo) knownRepoByLower.set(repo.toLowerCase(), repo)
    const at = worktree.worktreeId.indexOf('::')
    const prefix = at >= 0 ? worktree.worktreeId.slice(0, at) : null
    if (repo && prefix && !repoByWorktreePrefix.has(prefix)) repoByWorktreePrefix.set(prefix, repo)
    if (repo && worktree.isMainWorktree === true && worktree.path) {
      const normalized = normalizePathForCompare(worktree.path)
      if (normalized.length > 0) mainWorktreePaths.push({ path: normalized, repo })
    }
    if (worktree.path) {
      const name = normalizePathTail(worktree.path).split('/').filter(Boolean).pop() ?? ''
      if (name && name.toLowerCase() !== 'main') {
        const list = nameToWorktrees.get(name) ?? []
        list.push(worktree)
        nameToWorktrees.set(name, list)
      }
    }
  }
  // Longest path first so a nested main worktree wins over a shorter ancestor by the boundary check.
  mainWorktreePaths.sort((left, right) => right.path.length - left.path.length)
  const uniqueWorktreeByName = new Map<string, RawWorktree>()
  for (const [name, list] of nameToWorktrees) {
    if (list.length === 1) uniqueWorktreeByName.set(name, list[0]!)
  }

  const normalizeRepoName = (repo: string): string => knownRepoByLower.get(repo.toLowerCase()) ?? repo

  const repoByMainPath = (path: string): string | null => {
    const normalized = normalizePathForCompare(path)
    for (const entry of mainWorktreePaths) {
      if (normalized === entry.path) return entry.repo
      if (normalized.startsWith(entry.path)) {
        // Paths are separator-normalised above, so only `/` can follow a real prefix.
        if (normalized.charAt(entry.path.length) === '/') return entry.repo
      }
    }
    return null
  }

  type WorkspaceIdentity = { rawWorkspaceId: string | null; workspacePath: string | null; startOptionsRepo: string | null }
  /**
   * The raw workspace identity of a dispatch, in priority order: the live `worker-list` row, then the
   * cached `worker-show` fields, then `bot work list`. Empty / whitespace-only candidates are dropped
   * so an empty raw workspace can never short-circuit the detail fields behind it. The full `id::path`
   * (or bare id) is kept so its UUID prefix can still name the repo when the path no longer exists.
   */
  const workspaceIdentityOf = (dispatchId: string): WorkspaceIdentity => {
    const raw = workerByDispatch.get(dispatchId)
    const detail = input.workerDetails[dispatchId]
    const work = workByDispatch.get(dispatchId)
    const effectWorktreeId =
      detail?.worker?.effects?.find(
        (effect) => effect.kind === 'worktree' && typeof effect.id === 'string' && effect.id.trim().length > 0,
      )?.id ?? null
    const candidates = [
      raw?.workspace,
      detail?.projection?.workspace?.id,
      detail?.terminalResource?.worktreeId,
      detail?.worker?.worktreeId,
      detail?.worker?.startOptions?.resolvedWorktreeId,
      effectWorktreeId,
      work?.workspace,
    ]
      .map((candidate) => (typeof candidate === 'string' ? candidate.trim() : ''))
      .filter((candidate) => candidate.length > 0)
    let rawWorkspaceId = candidates.find((candidate) => candidate.includes('::')) ?? candidates[0] ?? null
    let workspacePath = candidates.map((candidate) => workspacePathOf(candidate)).find((path) => path !== null) ?? null
    // `bot work list` may spell the workspace as a short sub-worktree name only.
    if (!workspacePath && work?.workspace) {
      const byName = uniqueWorktreeByName.get(work.workspace.trim())
      if (byName?.path) {
        workspacePath = byName.path
        // A short name carries no repo UUID prefix; borrow the matched worktree's full id instead.
        if (!rawWorkspaceId || !rawWorkspaceId.includes('::')) rawWorkspaceId = byName.worktreeId
      }
    }
    return { rawWorkspaceId, workspacePath, startOptionsRepo: detail?.worker?.startOptions?.repo ?? null }
  }

  const resolveRepoForDispatch = (dispatchId: string): string | null => {
    const { rawWorkspaceId, workspacePath, startOptionsRepo } = workspaceIdentityOf(dispatchId)
    const exact = workspacePath ? (worktreeByPath.get(workspacePath) ?? null) : null
    // A bot home is never a project. Block all four fallback tiers before any of them can leak `Bots`.
    if (
      workspacePath &&
      (isBotHomeWorktree(workspacePath, exact, input.gitProbes?.[workspacePath]) || isBotHomeLike(exact))
    ) {
      return null
    }
    // Tier 1: an exact live worktree path.
    if (!isBotHomeLike(exact) && exact?.repo) return exact.repo
    // Tier 2: the repo UUID prefix of the raw workspace id, even when its sub-worktree was deleted.
    if (rawWorkspaceId) {
      const at = rawWorkspaceId.indexOf('::')
      const prefix = at >= 0 ? rawWorkspaceId.slice(0, at) : rawWorkspaceId
      const byPrefix = repoByWorktreePrefix.get(prefix)
      if (byPrefix) return byPrefix
    }
    // Tier 3: the main-repo path prefix (boundary-checked so `RepoAlpha2` never matches `RepoAlpha`).
    if (workspacePath) {
      const byMain = repoByMainPath(workspacePath)
      if (byMain) return byMain
    }
    // Tier 4: the launch repo name, normalised to the known worktree's spelling and never `Bots`.
    const repoOption = startOptionsRepo?.trim() ?? ''
    if (repoOption && repoOption.toLowerCase() !== 'bots') return normalizeRepoName(repoOption)
    return null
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

  // 方向化回传证据：一条 inbox 行对发送方计为「回传」当且仅当方向朝上（下游→祖先）。
  // - `handoff` 必须 `to` 在 `ancestorsOf(from)` 中（派单/清理方向 to=子会话 → false，与主题无关）；
  // - reply 类（reply/status/worker_done/result/merge_ready）也必须 `to` 是 `from` 的祖先，
  //   下游→下游的 reply/status 不得被当作给本枝的回传；
  // - `Re:` / `回复` 主题仅当 `to` 是 `from` 的严格祖先时计入；否则不计。
  const isDirectionalReturnMessage = (message: RawInboxMessage): boolean => {
    const from = normalizeSessionId(message.from_handle)
    if (!from) return false
    const type = (message.type ?? '').trim().toLowerCase()
    const ancestors = ancestorsOf(from)
    const to = normalizeSessionId(message.to_handle)
    const toAncestor = Boolean(to && ancestors.has(to))
    if (type === 'handoff') return isReturnHandoffMessage(message, ancestors)
    if (REPLY_MAIL_TYPES.has(type)) return toAncestor
    return Boolean(toAncestor && /^\s*(re|回复)\s*[:：]/i.test(message.subject ?? ''))
  }

  // A dispatch belongs to the session it runs in: the child bot chat its worker terminal names. A
  // dispatch whose worker detail is unavailable stays with the chat that sent it.
  const dispatchIdsBySession = new Map<string, Set<string>>()
  const ownerOfDispatch = new Map<string, string>()
  const workerDispatchIds = new Set((input.workers ?? []).map((worker) => worker.dispatchId))
  const linkedDispatchIds = new Set<string>()
  for (const [chatId, items] of itemsByChat) {
    for (const item of items) {
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch') continue
        for (const ref of dispatchRefsOfLink(link)) {
          linkedDispatchIds.add(ref)
          // `effects` also names the worker's own internal conversation, which is not a bot chat. Only a
          // session that really is a chat in the tree may take the dispatch over; anything else would
          // hang the worker off a node that never exists and silently empty the parent's worker list.
          const sessionId = workerTerminalSessionId(input.workerDetails[ref])
          const childChat = sessionId && chatIndex.has(sessionId) ? sessionId : null
          if (childChat) addEdge(chatId, childChat)
          ownerOfDispatch.set(ref, childChat ?? chatId)
        }
      }
    }
  }

  // A follow-up / retry dispatch reuses its predecessor's terminal, so Orca writes no link entry for
  // it and `effects` carries no session: only `dispatch.followUpOf` / `retryOfDispatchId` (forward) or
  // the predecessor's `handedOnTo` (backward) still name the chain. Attribute those dispatches to the
  // session their predecessor runs in — otherwise the board reads zero active workers while one runs.
  propagateDispatchOwners(ownerOfDispatch, input.workers ?? [], input.workerDetails ?? {})
  // A bare `worker-start` (no `--item`) writes no item.links, so `ownerOfDispatch` never names it and
  // its live Worker would hang off no node (`directActiveWorkerCount` stays 0, the board drops it).
  // The dispatch itself carries the authoritative creator session; the runtime resolves it from
  // `dispatch-show` and passes it in. Only fill dispatches still unowned: an item.links owner (or its
  // propagated follow-up owner) always wins, and the creator must be a real chat in the tree.
  const creatorByDispatch = input.creatorChatByDispatch ?? {}
  for (const worker of input.workers ?? []) {
    const dispatchId = worker.dispatchId
    if (!dispatchId || ownerOfDispatch.has(dispatchId) || !isLiveRawWorker(worker)) continue
    // First trimmed non-empty candidate wins: a blank/whitespace field must neither mask the fallback
    // map nor be treated as an owner (normalizeSessionId('') is null).
    const creatorRaw = [
      worker.creatorOrcaSessionId,
      worker.creator_orca_session_id,
      creatorByDispatch[dispatchId],
    ]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .find((value) => value.length > 0)
    const creator = normalizeSessionId(creatorRaw)
    if (creator && chatIndex.has(creator)) ownerOfDispatch.set(dispatchId, creator)
  }
  for (const [dispatchId, owner] of ownerOfDispatch) {
    // Node workers stay exactly the links plus the live `worker-list` rows: a cached detail that only
    // bridged a multi-hop chain is ownership evidence, not a new conversation on the board.
    if (!linkedDispatchIds.has(dispatchId) && !workerDispatchIds.has(dispatchId)) continue
    const owners = dispatchIdsBySession.get(owner) ?? new Set<string>()
    owners.add(dispatchId)
    dispatchIdsBySession.set(owner, owners)
  }

  // `predecessor -> its successors`: the dispatch lineage an Item owns. A follow-up / retry / handed-on
  // dispatch continues its predecessor's work on the same Item, so an Item's real activity is the
  // activity of its own lineage — never another Item's Worker that happens to run in the same session.
  const successorsByDispatch = new Map<string, Set<string>>()
  const noteSuccessor = (predecessor: string, successor: string): void => {
    const set = successorsByDispatch.get(predecessor) ?? new Set<string>()
    set.add(successor)
    successorsByDispatch.set(predecessor, set)
  }
  for (const [dispatchId, detail] of Object.entries(input.workerDetails ?? {})) {
    const dispatch = detail?.dispatch
    for (const predecessor of [dispatch?.followUpOf, dispatch?.retryOfDispatchId]) {
      const id = typeof predecessor === 'string' ? predecessor.trim() : ''
      if (id.length > 0) noteSuccessor(id, dispatchId)
    }
    const successor = (detail?.handedOnTo ?? '').trim()
    if (successor.length > 0) noteSuccessor(dispatchId, successor)
    const followedBy = (dispatch?.followedBy ?? '').trim()
    if (followedBy.length > 0) noteSuccessor(dispatchId, followedBy)
  }
  const lineageOf = (seedIds: string[]): string[] => {
    const seen = new Set<string>()
    const queue = [...seedIds]
    while (queue.length > 0) {
      const dispatchId = queue.shift() as string
      if (seen.has(dispatchId)) continue
      seen.add(dispatchId)
      for (const successor of successorsByDispatch.get(dispatchId) ?? []) {
        if (!seen.has(successor)) queue.push(successor)
      }
    }
    return [...seen]
  }

  for (const binding of input.bindings ?? []) {
    if ((binding.status ?? '').trim().toLowerCase() === RELEASED_BINDING_STATUS) continue
    const parent = normalizeSessionId(binding.sessionId)
    const child = normalizeSessionId(binding.targetChatId)
    if (parent && child) addEdge(parent, child)
  }

  // Persisted multilevel downstream delegation edges, recorded by earlier inbox windows before the
  // dispatch message could scroll out of the 60-row view. They run through the same `addEdge` guards
  // as every other source (chatIndex membership, single-parent, orchestrator-never-a-child, acyclic).
  // Applied OLDEST-FIRST (matching the live inbox pass below): the earliest forward dispatch claims
  // the parent slot first, so a later reverse edge (e.g. a newer `question`/return) is dropped by
  // `addEdge`'s single-parent/acyclic guards instead of displacing the real forward edge.
  for (const edge of [...(input.discoveredEdges ?? [])]
    .filter((entry) => entry.source !== 'lastAsked')
    .sort((left, right) => left.updatedAt - right.updatedAt)) {
    addEdge(edge.parent, edge.child)
  }

  // Mail only fills the gaps the dispatch links and the binding table left. Reply-class mail
  // (`status` / `worker_done` / `reply`) travels bottom-up and would invert the chain, so it is
  // dropped before the oldest-first pass that keeps the tree deterministic. A `handoff` is judged by
  // direction instead: a return handoff (downstream → ancestor) is dropped so it can never build a
  // reverse edge, while a dispatch/cleanup handoff (even with a `Re:` subject) is kept.
  // NOTE: here `ancestorsOf` is built only from the stable binding/dispatch edges above, so it is
  // a reliable direction signal; for a pure-inbox graph with no bindings the extreme newest-first
  // ordering is still caught by `addEdge`'s cycle guard, not this filter.
  const inboxEdges = (input.inbox ?? [])
    .filter((message) => {
      const type = (message.type ?? '').trim().toLowerCase()
      if (type === 'handoff') return !isDirectionalReturnMessage(message)
      return !isReplyMail(message)
    })
    .slice()
    .sort((left, right) => mailCreatedAt(left) - mailCreatedAt(right))
  for (const message of inboxEdges) {
    const from = normalizeSessionId(message.from_handle)
    const to = normalizeSessionId(message.to_handle)
    if (from && to) addEdge(from, to)
  }

  // `lastAsked`-derived edges come last, after every binding / dispatch / inbox edge. `addEdge`'s
  // single-parent guard means they can only fill a chat that still has no parent; the acyclic and
  // orchestrator-never-a-child guards keep a speculative From header from ever inverting the chain.
  for (const edge of input.discoveredEdges ?? []) {
    if (edge.source !== 'lastAsked') continue
    addEdge(edge.parent, edge.child)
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
  const probeValid =
    input.worktreePsTruncated !== true &&
    ((input.worktrees?.length ?? 0) > 0 || (input.agents?.length ?? 0) > 0)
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
    // `agent list --state working` supplement rows may have no `worktreeId` at all; a working agent
    // still proves its chat is an open active root and must not be dropped by the botHome filter.
    for (const agent of input.agents ?? []) {
      if (agent.worktreeId) continue
      const id = normalizeSessionId(agent.orcaSessionId)
      if (id && normalizeWorkerState(agent.state) === 'working') openSessionIds.add(id)
    }
  }
  // A probe that never named the orchestrator's own home folder tells us nothing (a CLI hiccup, or a
  // bot with no local home): fail open. A home it did name answers the question even when its
  // `agents` list is empty, and then every chat outside the open set is history.
  const filterOpen = probeValid && botHomes.length > 0

  // A background tab (a chat Orca reports but is no longer in the open set) must still reach the
  // board when the secretary has an active binding on it, or when a live Worker still runs anywhere
  // in its downstream subtree — otherwise an active task silently vanishes when its tab is hidden.
  const ACTIVE_BINDING_STATUSES = new Set([
    'active',
    'working',
    'waiting_bot',
    'waiting_user',
    'blocked',
    'pending_new_bot',
  ])
  const activeBoundSessions = new Set<string>()
  for (const binding of input.bindings ?? []) {
    const session = normalizeSessionId(binding.sessionId)
    const status = (binding.status ?? '').trim().toLowerCase()
    if (session && ACTIVE_BINDING_STATUSES.has(status)) activeBoundSessions.add(session)
  }
  const activeWorkerSessions = new Set<string>()
  // Reuse the ownership map already built from dispatch links: a dispatch belongs to the session it
  // runs in, so a worker in its own chat keeps that chat — and its card — alive after the tab hides.
  const liveWorkingDispatches = new Set<string>()
  for (const worker of input.workers ?? []) {
    // A finished, parked worker (stage.activity === 'done') must not keep a root card visible: it is
    // not live work, so it never makes its owning session an activeWorkerSession.
    if (isFinishedParkedWorker(worker)) continue
    if (normalizeWorkerState(worker.state) !== 'working') continue
    if ((worker.liveness ?? 'live') !== 'live') continue
    liveWorkingDispatches.add(worker.dispatchId)
  }
  for (const [owner, dispatchIds] of dispatchIdsBySession) {
    if ([...dispatchIds].some((dispatchId) => liveWorkingDispatches.has(dispatchId))) {
      activeWorkerSessions.add(owner)
    }
  }
  const subtreeHasActiveWorker = (rootId: string): boolean => {
    const stack = [rootId]
    const seen = new Set<string>()
    while (stack.length > 0) {
      const current = stack.pop() as string
      if (seen.has(current)) continue
      seen.add(current)
      if (activeWorkerSessions.has(current)) return true
      for (const child of childrenOf.get(current) ?? []) stack.push(child)
    }
    return false
  }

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
      if (filterOpen && !openSessionIds.has(id) && !activeBoundSessions.has(id) && !subtreeHasActiveWorker(id)) {
        continue
      }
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

  // 已回传的客观证据：凡从某下游会话发出的方向化回传邮件（下游→编排/祖先的 handoff、reply 类、
  // 方向化 Re: 主题），即视为该下游已回传。用已有 inbox 派生，不新增 schema。
  // reply_arrived_unrelayed 只覆盖未读，已读回传靠这里识别。绝不让「派单/清理方向」的 handoff
  // （orchestrator→子会话，或下游→下游的派单）被误判为回传。
  const replySenderIds = new Set<string>()
  for (const message of input.inbox ?? []) {
    if (!isDirectionalReturnMessage(message)) continue
    const from = normalizeSessionId(message.from_handle)
    if (from) replySenderIds.add(from)
  }

  const bindingsBySession = new Map<string, BindingRow[]>()
  for (const binding of input.bindings ?? []) {
    if ((binding.status ?? '').trim().toLowerCase() === RELEASED_BINDING_STATUS) continue
    const session = normalizeSessionId(binding.sessionId)
    if (!session) continue
    const rows = bindingsBySession.get(session) ?? []
    rows.push(binding)
    bindingsBySession.set(session, rows)
  }

  // The 1:N branch a downstream chat belongs to, keyed by (binding session, target chat). A bare
  // target key collides when two orchestrator roots bind the same downstream chat; the scoped key
  // always wins, and the unscoped map is only the fallback for a sliced focus subtree.
  const bindingKey = (sessionId: string, targetChatId: string): string => `${sessionId}\u0000${targetChatId}`
  const bindingByTarget = new Map<string, BindingRow>()
  const bindingByTargetAny = new Map<string, BindingRow>()
  for (const binding of input.bindings ?? []) {
    if ((binding.status ?? '').trim().toLowerCase() === RELEASED_BINDING_STATUS) continue
    const session = normalizeSessionId(binding.sessionId)
    const target = normalizeSessionId(binding.targetChatId)
    if (!target) continue
    if (session) {
      const key = bindingKey(session, target)
      if (!bindingByTarget.has(key)) bindingByTarget.set(key, binding)
    }
    if (!bindingByTargetAny.has(target)) bindingByTargetAny.set(target, binding)
  }
  const bindingFor = (sessionId: string, chatId: string): BindingRow | undefined =>
    bindingByTarget.get(bindingKey(sessionId, chatId)) ?? bindingByTargetAny.get(chatId)

  /** The most urgent open item of a session, by the same priority the panel uses. */
  const activeItemOfNode = (node: SessionNode): ItemNode | null => {
    const open = node.items.filter((item) => item.status !== 'done' && item.status !== 'cancelled')
    const pool = open.length > 0 ? open : node.items
    if (pool.length === 0) return null
    const ranked = [...pool].sort((left, right) => {
      const leftRank = FLOW_ITEM_PRIORITY.indexOf(left.status)
      const rightRank = FLOW_ITEM_PRIORITY.indexOf(right.status)
      return (leftRank < 0 ? 99 : leftRank) - (rightRank < 0 ? 99 : rightRank)
    })
    return ranked[0] ?? null
  }

  /** A downstream branch's one-line dynamic: current_action → active item → role_topic → clean title.
   *  已交付的成员一律覆写为「已交付·待收尾」，不再拼接陈旧的「正在 <初始派单摘要>」。 */
  const downstreamActivityText = (node: SessionNode, binding?: BindingRow, delivered = false): string => {
    if (delivered) return DELIVERED_SUB_STATUS
    const action = binding?.currentAction?.trim()
    if (action) return action
    const item = activeItemOfNode(node)
    if (item && item.title.trim().length > 0) return item.title.trim()
    const topic = binding?.roleTopic?.trim()
    if (topic) return topic
    return cleanDisplayTitle(node.chatTitle)
  }

  /** The resolved model a bot node runs with, when a dispatched worker's launch block names one. */
  const botModelOf = (node: SessionNode): string | null => {
    for (const worker of node.workers) {
      const model = workerModelOf(input.workerDetails[worker.dispatchId])
      if (model) return model
    }
    return null
  }

  /** 编排根自身的 Item 是否已全部终结（作为下游交付的客观证据之一）。 */
  const rootItemDoneOf = (root: SessionNode): boolean =>
    root.items.length > 0 && root.items.every((item) => isTerminalItemStatus(item.status))

  /** 为某下游节点拼装交付态判定所需上下文（agents / 绑定 / 时钟 / 回传 / 根完成）。 */
  const deliveryContextOf = (
    node: SessionNode,
    context: NodeStatusContext,
    rootItemDone: boolean,
  ): NodeStatusContext => ({
    ...context,
    now: input.now,
    replyArrived: replySenderIds.has(node.chatId) || persistedDeliveryOk(context.binding),
    rootItemDone,
    isChatClosed,
    lastTurn: chatIndex.get(normalizeSessionId(node.chatId) ?? node.chatId)?.chat.lastTurn,
  })

  const isChatClosed = (chatId: string): boolean => {
    const ref = chatIndex.get(normalizeSessionId(chatId) ?? '')
    if (!ref) return true
    return ref.chat.closed === true
  }

  const buildWorkerNode = (dispatchId: string): WorkerNode => {
    const raw = workerByDispatch.get(dispatchId)
    const detail = input.workerDetails[dispatchId]
    const work = workByDispatch.get(dispatchId)
    // Orca projects `stage.activity === 'done'` on a terminal it already exited but still parks. Such
    // a worker is finished, never live — treating it as `working` both polluted the board count and
    // blocked closeout. Only the explicit `done` value counts; anything else falls back to liveness.
    const finishedParked = isFinishedParkedWorker(raw)
    const rawState = normalizeWorkerState(raw?.state ?? detail?.dispatch?.status)
    const live = (raw?.liveness ?? 'live') === 'live'
    // A stale `working`/`waiting` row whose liveness already exited is history, never live work that
    // permanently blocks an ancestor subtree from settling back to delivered.
    const state: WorkerState = finishedParked
      ? 'done'
      : (rawState === 'working' || rawState === 'waiting') && !live
        ? 'done'
        : rawState
    const startedAt =
      raw?.startedAt ??
      work?.startedAt ??
      (detail?.dispatch?.dispatchedAt ? Date.parse(detail.dispatch.dispatchedAt) : null)
    const terminalSessionId = workerTerminalSessionId(detail)
    const workspacePath = workspaceIdentityOf(dispatchId).workspacePath
    return {
      dispatchId,
      ...(raw?.taskId ? { taskId: raw.taskId } : {}),
      // Never fall back to `detail.worker.state` (a status string) as the agent name: that filled
      // cards with「working」/「waiting」as if they were agent CLIs. Prefer the launch block's real agent.
      agent: raw?.agent ?? detail?.launch?.effective?.agent ?? 'unknown',
      state,
      active: state === 'working' && live,
      elapsedMs: startedAt ? Math.max(0, input.now - startedAt) : 0,
      ...(raw?.terminal ?? detail?.worker?.agentTerminalHandle
        ? { terminalId: (raw?.terminal ?? detail?.worker?.agentTerminalHandle) as string }
        : {}),
      ...(workspacePath ? { workspacePath } : {}),
      ...(terminalSessionId ? { chatId: terminalSessionId } : {}),
      ...(isResolvedFailure(dispatchId) ? { superseded: true } : {}),
      ...(finishedParked ? { finishedParked: true } : {}),
    }
  }

  /** The active worker summary for one worker, naming its owning Bot and where a click should jump. */
  const workerSummaryOf = (
    worker: WorkerNode,
    ownerChatId: string,
    ownerNode?: { botId?: string | null; botName?: string | null },
  ): WorkerSummary => {
    const owner = chatIndex.get(normalizeSessionId(ownerChatId) ?? ownerChatId)
    const work = workByDispatch.get(worker.dispatchId)
    const detail = input.workerDetails[worker.dispatchId]
    const title =
      (work?.title && work.title.trim().length > 0 ? work.title.trim() : undefined) ??
      (detail?.dispatch?.progressNote?.trim() || undefined) ??
      worker.taskId ??
      worker.dispatchId
    const terminalId = worker.chatId ? `orca_session_id:${worker.chatId}` : worker.terminalId
    const focusBotId = owner?.botId ?? ownerNode?.botId ?? undefined
    const focusBotName = owner?.botName ?? ownerNode?.botName ?? undefined
    const model = workerModelOf(detail)
    return {
      dispatchId: worker.dispatchId,
      title,
      state: worker.state === 'waiting' ? 'waiting' : 'working',
      elapsedMs: worker.elapsedMs,
      agent: worker.agent,
      ...(model ? { model } : {}),
      ...(focusBotName ? { ownerBotName: focusBotName } : {}),
      focusTarget: {
        kind: 'worker',
        ...(worker.chatId ? { chatId: worker.chatId } : {}),
        ...(terminalId ? { terminalId } : {}),
        ...(focusBotId ? { botId: focusBotId } : {}),
        ...(focusBotName ? { botName: focusBotName } : {}),
      },
    }
  }

  /** Only the live workers a node itself dispatched (never descends into child bots), deduped by id. */
  const directActiveSummaries = (node: SessionNode): WorkerSummary[] => {
    const seen = new Set<string>()
    const out: WorkerSummary[] = []
    for (const worker of node.workers) {
      if (!isLiveWorker(worker) || seen.has(worker.dispatchId)) continue
      seen.add(worker.dispatchId)
      out.push(workerSummaryOf(worker, node.chatId, { botId: node.botId, botName: node.botName }))
    }
    return out
  }

  const buildWorktreeNodes = (chatId: string, workers: WorkerNode[]): WorktreeNode[] => {
    const byPath = new Map<string, { worktree: RawWorktree | null; dispatchId: string | null }>()
    for (const worker of workers) {
      if (worker.workspacePath && !byPath.has(worker.workspacePath)) {
        byPath.set(worker.workspacePath, {
          worktree: worktreeByPath.get(worker.workspacePath) ?? null,
          dispatchId: worker.dispatchId,
        })
      }
    }
    const own = worktreeBySession.get(chatId)
    if (own?.path && !byPath.has(own.path)) byPath.set(own.path, { worktree: own, dispatchId: null })

    const nodes: WorktreeNode[] = []
    for (const [path, entry] of byPath) {
      const probe = input.gitProbes[path]
      const worktree = entry.worktree
      // A bot home is not a project: its folder is never committed, merged or cleaned, so surfacing
      // it would make every closeout look dirty and hand the closeout bot a path it must not touch.
      if (isBotHomeWorktree(path, worktree, probe)) continue
      const repo = worktree?.repo ?? (entry.dispatchId ? resolveRepoForDispatch(entry.dispatchId) : null)
      const pr = worktree?.linkedPR?.url ?? (worktree?.linkedPR?.number ? `#${worktree.linkedPR.number}` : null)
      nodes.push({
        path,
        chatId,
        repo,
        branch: probe?.branch ?? worktree?.branch ?? null,
        pr,
        isMainWorktree: worktree?.isMainWorktree === true || isMainWorktreePath(path),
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
    const sessionActiveWorkers = workers.filter((worker) => isLiveWorker(worker)).length

    const itemNodes: ItemNode[] = items.map((item) => {
      const seedIds = [
        ...new Set((item.links ?? []).filter((link) => link.kind === 'dispatch').flatMap(dispatchRefsOfLink)),
      ]
      // An Item's activity is its own dispatch lineage: the live Worker behind a follow-up must count,
      // while a settled Item of the same session must never borrow another Item's running Worker.
      const linkedDispatchIds = lineageOf(seedIds)
      const linkedWorkers = linkedDispatchIds.map(buildWorkerNode)
      // Only an Item with no dispatch of its own falls back to the session: it still ran here, and
      // otherwise every such in-progress Item would look like a fake busy state.
      const linkedActive = linkedWorkers.filter((worker) => isLiveWorker(worker)).length
      const active = seedIds.length > 0 ? linkedActive : sessionActiveWorkers
      return {
        itemId: item.uid,
        number: item.number ?? null,
        title: item.title,
        status: item.status,
        chatId,
        workerCount: linkedWorkers.length,
        activeWorkerCount: active,
        ...(item.question ? { question: item.question } : {}),
      }
    })

    const children: Built[] = []
    for (const childId of [...(childrenOf.get(chatId) ?? [])].slice(0, MAX_CHILDREN_PER_NODE)) {
      const child = buildNode(childId, depth + 1, visited)
      if (child) children.push(child)
    }

    const agentStates = (agentsBySession.get(chatId) ?? []).map((agent) => normalizeWorkerState(agent.state))
    const node: SessionNode = {
      chatId,
      botId: ref?.botId ?? null,
      botName: ref?.botName ?? null,
      chatTitle: ref?.chat.title ?? chatId,
      closed: ref?.chat.closed === true,
      home: ref?.chat.home === true,
      depth,
      lastActivityAt: ref?.chat.lastActivityAt ?? null,
      ...(ref?.chat.lastTurn ? { lastTurn: ref.chat.lastTurn } : {}),
      items: itemNodes,
      workers,
      worktrees,
      driftAlerts: [],
      children: children.map((child) => child.node),
    }
    // 仅供下游交付态判定：该节点所属 Bot 的 Item 列表是否读取成功（null botId 时为 false）。
    node.itemsKnown = Boolean(node.botId) && !itemsUnknownBots.includes(node.botId as string)

    const descendantNodes = children.flatMap((child) => [child.node, ...child.stats.descendants])
    const stats: NodeStats = {
      activeWorkerCount:
        workers.filter((worker) => isLiveWorker(worker)).length +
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
    const summaryCache = new Map<string, WorkerSummary>()
    const summaryOfEntry = (entry: SubtreeActiveWorker): WorkerSummary => {
      const key = `${entry.ownerChatId}\u0000${entry.worker.dispatchId}`
      let summary = summaryCache.get(key)
      if (!summary) {
        summary = workerSummaryOf(entry.worker, entry.ownerChatId, {
          botId: entry.ownerBotId,
          botName: entry.ownerBotName,
        })
        summaryCache.set(key, summary)
      }
      return summary
    }
    const summariesOf = (entries: SubtreeActiveWorker[]): WorkerSummary[] =>
      entries.map((entry) => summaryOfEntry(entry))

  const buildFlowNodesForTree = (
    root: SessionNode,
  ): { nodes: FlowCardNode[]; progress: Map<string, NodeProgress> } => {
    const out: FlowCardNode[] = []
    const rootChatId = normalizeSessionId(root.chatId) ?? root.chatId
    const rootItemDone = rootItemDoneOf(root)
    // Single shared post-order pass: status/delivered/helper/active-worker summaries are all computed
    // once and reused by flow nodes and participants, avoiding per-node subtree rescans.
    const progressByChat = evaluateSubtreeProgress(
      root,
      { now: input.now, rootItemDone, isChatClosed },
      (node) => {
        const binding = node.depth > 0 ? bindingFor(rootChatId, node.chatId) : undefined
        const agents = agentsBySession.get(node.chatId)
        return deliveryContextOf(node, { binding, agents }, rootItemDone)
      },
    )

    // A session still holds live work when it (or a descendant) is un-closed and carries a non-done
    // worker or an open item, OR when it is closed yet still owns a live Worker / working agent
    // (closed+live must stay visible so its Worker never disappears from the board).
    const hasLiveSubtree = (node: SessionNode): boolean => {
      const ownLive =
        node.workers.some((worker) => isLiveWorker(worker)) ||
        (agentsBySession.get(node.chatId) ?? []).some((agent) => isAgentWorking(agent))
      const openWork =
        node.closed !== true &&
        (node.workers.some((worker) => normalizeWorkerState(worker.state) !== 'done' && worker.superseded !== true) ||
          node.items.some((item) => isOpenItem(item.status)))
      return ownLive || openWork || node.children.some(hasLiveSubtree)
    }
    const walkBot = (node: SessionNode, parentFlowId: string | null): void => {
      if (node.closed === true && !hasLiveSubtree(node)) return
      const nodeId = `session:${node.chatId}`
      const botAgent = node.botId ? (botById.get(node.botId)?.agent ?? null) : null
      const worktree = node.worktrees.find((candidate) => candidate.repo) ?? node.worktrees[0]
      const botHomeId = node.botName ? botHomeIdByName.get(node.botName) : undefined
      const binding = node.depth > 0 ? bindingFor(rootChatId, node.chatId) : undefined
      const progress = progressByChat.get(node.chatId)!
      const delivered = progress.delivered
      const activeWorkers = summariesOf(progress.activeWorkers)
      const directWorkers = directActiveSummaries(node)
      const branchActivity =
        node.depth === 0
          ? (activeItemOfNode(node)?.title ?? cleanDisplayTitle(node.chatTitle))
          : downstreamActivityText(node, binding, delivered)
      out.push({
        nodeId,
        kind: node.depth === 0 ? 'orchestrator' : 'bot',
        parentNodeId: parentFlowId,
        avatar: botAvatarFor(node.botId, node.botName),
        botName: node.botName ?? node.chatTitle,
        title: cleanDisplayTitle(node.chatTitle),
        agent: botAgent,
        model: botModelOf(node),
        startedAt: node.lastActivityAt,
        lastActivityAt: node.lastActivityAt,
        status: progress.status,
        projectName: worktree?.repo ?? null,
        branch: worktree?.branch ?? null,
        worktreePath: worktree?.path ?? null,
        pr: worktree?.pr ?? null,
        gitDirty: worktree?.isDirty ?? false,
        primaryItem: primaryItemOfNode(node),
        activityText: branchActivity,
        ...(node.depth > 0 ? { isActiveFocus: binding?.isActiveFocus === true } : {}),
        ...(node.depth > 0 ? { isDelivered: delivered } : {}),
        activeWorkerCount: activeWorkers.length,
        subtreeActiveWorkerCount: activeWorkers.length,
        activeWorkers,
        directActiveWorkerCount: directWorkers.length,
        directActiveWorkers: directWorkers,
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
        if (normalizeWorkerState(worker.state) === 'done' || worker.superseded === true) continue
        const work = workByDispatch.get(worker.dispatchId)
        const detail = input.workerDetails[worker.dispatchId]
        const workerPath = worker.workspacePath ?? worktree?.path ?? null
        const workerWorktreeId = workerPath ? worktreeByPath.get(workerPath)?.worktreeId : undefined
        const progressNote = detail?.dispatch?.progressNote?.trim()
        const projectBranch = [worktree?.repo, worktree?.branch].filter((part): part is string => Boolean(part)).join(' · ')
        const workerTitle =
          (work?.title && work.title.trim().length > 0 ? work.title.trim() : undefined) ??
          (progressNote && progressNote.length > 0 ? progressNote : undefined) ??
          (projectBranch.length > 0 ? `${projectBranch} 任务` : undefined) ??
          worker.taskId ??
          worker.dispatchId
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
          model: workerModelOf(detail),
          startedAt: worker.elapsedMs > 0 ? input.now - worker.elapsedMs : null,
          lastActivityAt: worker.elapsedMs > 0 ? input.now - worker.elapsedMs : null,
          status: flowStatusOfWorkState(worker.state),
          projectName: resolveRepoForDispatch(worker.dispatchId) ?? worktree?.repo ?? null,
          branch: worktree?.branch ?? null,
          worktreePath: workerPath,
          pr: null,
          gitDirty: workerPath ? (input.gitProbes[workerPath]?.isDirty ?? false) : (worktree?.isDirty ?? false),
          primaryItem: null,
          activityText: workerTitle,
          activeWorkerCount: isLiveWorker(worker) ? 1 : 0,
          subtreeActiveWorkerCount: isLiveWorker(worker) ? 1 : 0,
          activeWorkers: isLiveWorker(worker) ? [workerSummaryOf(worker, node.chatId)] : [],
          focusTarget: {
            kind: 'worker',
            // A worker chat is a session id: carry it (and its owning bot) so the runtime opens it with
            // the high-priority `openChat` instead of a doomed `terminal.focus` on a session handle.
            ...(worker.chatId ? { chatId: worker.chatId } : {}),
            ...(workerTerminalId ? { terminalId: workerTerminalId } : {}),
            ...(node.botId ? { botId: node.botId } : {}),
            ...(node.botName ? { botName: node.botName } : {}),
            // The real Orca worktreeId (never the local path), so `workspace.open` can resolve it.
            ...(workerWorktreeId ? { workspaceId: workerWorktreeId } : {}),
          },
        })
      }
      for (const child of node.children) walkBot(child, nodeId)
    }
    walkBot(root, null)
    return { nodes: out, progress: progressByChat }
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
    const builtFlow = buildFlowNodesForTree(node)
    const treeFlowNodes = builtFlow.nodes
    const treeProgress = builtFlow.progress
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
        (candidate.workers.some((worker) => isLiveWorker(worker)) ||
          (agentsBySession.get(candidate.chatId) ?? []).some((agent) => isAgentWorking(agent))),
    )

    // The 1:N participants: every downstream branch as the main card shows it (avatar, status,
    // focus, delivered flag and a one-line dynamic). Deduplicated by chat id, tree order kept.
    const participants: CardParticipant[] = []
    const seenParticipant = new Set<string>()
    // 供 allDownstreamDone 收敛用：真实交付 + 0-Item 轻量协助可剔除标记。
    // 公共 participants[].isDelivered 语义保持为「真实交付」不变。
    const participantDelivery: { chatId: string; delivered: boolean; helperNonBlocking: boolean }[] = []
    const rootItemDone = rootItemDoneOf(node)
    for (const candidate of stats.descendants) {
      if (candidate.depth <= 0 || seenParticipant.has(candidate.chatId)) continue
      seenParticipant.add(candidate.chatId)
      if (!candidate.botId && !candidate.botName) continue
      const binding = bindingFor(rootId, candidate.chatId)
      const progress = treeProgress.get(candidate.chatId)
      const agents = agentsBySession.get(candidate.chatId)
      const fallbackContext: NodeStatusContext = {
        ...deliveryContextOf(candidate, { binding, agents }, rootItemDone),
        descendantActiveWorkerCount: progress?.descendantActiveWorkerCount ?? 0,
        ...(progress ? { hasUnfinishedActiveDownstream: progress.hasUnfinishedActiveDescendant } : {}),
      }
      const delivered = progress ? progress.delivered : nodeDelivered(candidate, fallbackContext)
      const helperNonBlocking = progress
        ? progress.helperNonBlocking
        : isNonBlockingHelper(candidate, fallbackContext)
      const activeWorkers = summariesOf(progress ? progress.activeWorkers : [])
      const directWorkers = directActiveSummaries(candidate)
      participantDelivery.push({ chatId: candidate.chatId, delivered, helperNonBlocking })
      participants.push({
        botId: candidate.botId,
        botName: candidate.botName ?? candidate.botId ?? candidate.chatTitle,
        chatId: candidate.chatId,
        avatar: botAvatarFor(candidate.botId, candidate.botName),
        status: progress ? progress.status : flowStatusOfNode(candidate, fallbackContext),
        isActiveFocus: binding?.isActiveFocus === true,
        isDelivered: delivered,
        activityText: downstreamActivityText(candidate, binding, delivered),
        activeWorkerCount: activeWorkers.length,
        subtreeActiveWorkerCount: activeWorkers.length,
        activeWorkers,
        directActiveWorkerCount: directWorkers.length,
        directActiveWorkers: directWorkers,
        depth: candidate.depth,
      })
    }

    const bindingRows = bindingsBySession.get(rootId) ?? []
    const bindingStatusList = bindingRows.flatMap((binding) =>
      binding.status ? [binding.status.trim().toLowerCase()] : [],
    )
    const hasBlockingFault = stats.descendants.some(
      (candidate) =>
        candidate.items.some((item) => item.status === 'blocked') ||
        candidate.workers.some(
          (worker) =>
            !worker.superseded &&
            (normalizeWorkerState(worker.state) === 'blocked' || normalizeWorkerState(worker.state) === 'failed'),
        ),
    )
    const hasActiveWork =
      activeDownstream || driftAlerts.some((alert) => alert.kind === 'reply_arrived_unrelayed')
    // ⑤ 收敛到「直接 1:N 绑定枝」：只有当前根 bindingRows 里的 targetChatId 才计入收敛范围。
    // 无结构化绑定的历史图（directBindingChatIds 为空）→ 回退为全量 participants，保持旧语义。
    const directBindingChatIds = new Set<string>()
    for (const binding of bindingRows) {
      const target = normalizeSessionId(binding.targetChatId)
      if (target) directBindingChatIds.add(target)
    }
    const deliveryScope =
      directBindingChatIds.size > 0
        ? participantDelivery.filter((entry) => directBindingChatIds.has(entry.chatId))
        : participantDelivery
    // ⑤ 直接绑定枝：允许「真实交付 or 0-Item 轻量协助可剔除」二者收养收敛。
    // P2-4：无结构化绑定的 legacy 回退完全保持旧语义（只看真实 isDelivered，不含 helperNonBlocking）。
    const allDownstreamDone =
      directBindingChatIds.size > 0
        ? deliveryScope.length > 0 && deliveryScope.every((entry) => entry.delivered || entry.helperNonBlocking)
        : participants.length > 0 && participants.every((entry) => entry.isDelivered)

    const facts: LaneFacts = {
      archived: stored.archivedAt !== undefined,
      cleanupState,
      rootClosed: node.closed,
      hasActiveDownstream: activeDownstream,
      rootItemStatuses: node.items.map((item) => item.status),
      bindingStatuses: bindingStatusList,
      hasBlockingFault,
      hasActiveWork,
      allDownstreamDone,
    }
    const { lane, subStatus } = decideLane(facts)

    // P1-1: the root flow node carries the same aggregate business status the lane decided, so the
    // panel's Layer 1 never claims「本轮已交付」for a card that is really推进中/待你确认/异常阻塞.
    const laneStatusOf: Record<LaneId, FlowCardStatus> = {
      unassigned: 'idle',
      in_progress: 'working',
      needs_confirm: 'needs_you',
      blocked: 'blocked',
      done: 'done',
    }
    const rootFlowNode = treeFlowNodes.find((flowNode) => flowNode.nodeId === `session:${rootId}`)
    if (rootFlowNode) rootFlowNode.status = laneStatusOf[lane]

    // The main card's first-glance human sentence, by the same deterministic priority as the lane.
    const rootChat = chatIndex.get(rootId)?.chat
    const blockedBinding = bindingRows.find((binding) => BLOCKING_BINDING.has((binding.status ?? '').trim().toLowerCase()))
    const confirmBinding = bindingRows.find((binding) => CONFIRM_BINDING.has((binding.status ?? '').trim().toLowerCase()))
    const rootNeedsYou = node.items.find((item) => item.status === 'needs_you')
    const rootBlocked = node.items.find((item) => item.status === 'blocked')
    let activityText: string
    if (lane === 'blocked') {
      activityText =
        (cleanupState === 'blocked' ? stored.cleanup?.message?.trim() || '清理异常' : '') ||
        blockedBinding?.currentAction?.trim() ||
        blockedBinding?.note?.trim() ||
        rootBlocked?.title ||
        participants.find((entry) => entry.status === 'blocked' || entry.status === 'failed')?.activityText ||
        '任务异常阻塞，需人工介入'
    } else if (lane === 'needs_confirm') {
      activityText =
        confirmBinding?.currentAction?.trim() ||
        confirmBinding?.note?.trim() ||
        (rootNeedsYou ? rootNeedsYou.title : '') ||
        (allDownstreamDone ? DELIVERED_SUB_STATUS : '') ||
        (rootChat?.lastSaid ? cleanReplyText(rootChat.lastSaid) : '') ||
        cleanDisplayTitle(node.chatTitle)
    } else if (lane === 'done') {
      activityText = subStatus || cleanDisplayTitle(node.chatTitle)
    } else {
      const working = participants.filter((entry) => entry.status === 'working')
      const seenWorkerIds = new Set<string>()
      let fallbackWorkerCount = 0
      for (const entry of working) {
        const workers = Array.isArray(entry.activeWorkers) ? entry.activeWorkers : []
        if (workers.length > 0) {
          for (const worker of workers) {
            if (worker?.dispatchId) seenWorkerIds.add(worker.dispatchId)
          }
        } else {
          fallbackWorkerCount += Number(entry.activeWorkerCount ?? 0)
        }
      }
      const workingWorkerCount = seenWorkerIds.size + fallbackWorkerCount
      if (working.length === 1) {
        const only = working[0]!
        activityText =
          workingWorkerCount > 0
            ? `${only.botName} 正在 ${only.activityText}（${workingWorkerCount} 个 Worker 运行中）`
            : `${only.botName} 正在 ${only.activityText}`
      } else if (working.length > 1) {
        const names = working.map((entry) => entry.botName).join('、')
        activityText =
          workingWorkerCount > 0
            ? `${names} 正在协同推进（${workingWorkerCount} 个 Worker 运行中）`
            : `${names} 正在协同推进`
      } else if (participants.length > 0) {
        activityText = participants[0]!.activityText
      } else {
        activityText = cleanDisplayTitle(node.chatTitle)
      }
    }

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
    // A worker with no resolvable path (e.g. only `worker.startOptions.repo` names its repo) still
    // contributes its project, so the card is never dropped from the filter.
    const workerRepos = cardWorkers
      .map((worker) => resolveRepoForDispatch(worker.dispatchId))
      .filter((repo): repo is string => Boolean(repo))
    const projects = [
      ...new Set([...worktrees.map((worktree) => worktree.repo), ...workerRepos].filter((repo): repo is string => Boolean(repo))),
    ]
    const branches = [...new Set(worktrees.map((worktree) => worktree.branch).filter((branch): branch is string => Boolean(branch)))]

    cards.push({
      cardId: rootId,
      orchestratorChatId: rootId,
      orchestratorBotId: node.botId,
      avatar: botAvatarFor(node.botId, node.botName),
      title: cleanDisplayTitle(node.chatTitle),
      lane,
      subStatus,
      activityText,
      targetBots,
      participants,
      projects,
      branches,
      activeWorkerCount: stats.activeWorkerCount,
      workers: cardWorkers,
      confirmSummary: confirmSummaryOf(node, stats.descendants, driftAlerts, bindingRows),
      cleanupState,
      cleanupMessage: stored.cleanup?.message ?? null,
      ...(stored.cleanup?.closeIssues && stored.cleanup.closeIssues.length > 0
        ? { cleanupIssues: stored.cleanup.closeIssues }
        : {}),
      ...(stored.cleanup?.orchestratorCloseNote
        ? { cleanupOrchestratorNote: stored.cleanup.orchestratorCloseNote }
        : {}),
      ...(cleanupProgressOf(stored.cleanup)
        ? { cleanupProgress: cleanupProgressOf(stored.cleanup) }
        : {}),
      driftAlerts,
      archived: stored.archivedAt !== undefined,
      updatedAt: stats.latestActivityAt || input.now,
      waitingSince: node.lastActivityAt || stats.latestActivityAt || input.now,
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
        const focusFlowNodes = buildFlowNodesForTree(built.node).nodes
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

  // The bottom status bar speaks only for the configured orchestrator's own sessions: another bot's
  // 「待你确认」 conversation, a downstream branch or a local todo is never a task the person owes the
  // secretary an answer on, and with no orchestrator configured there is nothing to count.
  const countsForStatusBar = (card: BoardCard): boolean =>
    orchestrator !== null && !card.todo && card.orchestratorBotId === orchestrator.id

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
      needsConfirm: cards.filter((card) => countsForStatusBar(card) && card.lane === 'needs_confirm').length,
      blocked: cards.filter((card) => countsForStatusBar(card) && card.lane === 'blocked').length,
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
  const rootBlocked = root.items.find((item) => item.status === 'blocked')
  if (rootBlocked) return `阻塞：${rootBlocked.title}`
  const needsConfirmBinding = bindings.find((binding) =>
    CONFIRM_BINDING.has((binding.status ?? '').trim().toLowerCase()),
  )
  if (needsConfirmBinding) {
    const detail = needsConfirmBinding.currentAction || needsConfirmBinding.note || needsConfirmBinding.subject
    return `待确认：${detail || cleanDisplayTitle(root.chatTitle)}`
  }
  const blockedBinding = bindings.find((binding) =>
    BLOCKING_BINDING.has((binding.status ?? '').trim().toLowerCase()),
  )
  if (blockedBinding) {
    return `阻塞：${blockedBinding.currentAction || blockedBinding.note || blockedBinding.subject || '绑定阻塞'}`
  }
  const unrelayed = driftAlerts.find((alert) => alert.kind === 'reply_arrived_unrelayed')
  if (unrelayed) return unrelayed.detail
  const noise = descendants.flatMap((node) => node.items).filter((item) => item.status === 'needs_you')
  if (noise.length > 0) return `下游误设待你确认：${noise.length} 条`
  const waiting = descendants.flatMap((node) => node.items).filter((item) => item.status === 'waiting')
  if (waiting.length > 0) return `下游等待中：${waiting.length} 条`
  return ''
}

/** Strips the deep `nodes` history a resident snapshot never re-sends; keeps what the UI reads. */
function slimSessionNode(node: SessionNode, keepOwn: boolean): SessionNode {
  return {
    chatId: node.chatId,
    botId: node.botId,
    botName: node.botName,
    chatTitle: node.chatTitle,
    closed: node.closed,
    home: node.home,
    depth: node.depth,
    lastActivityAt: node.lastActivityAt,
    // The structured needs-you question can carry long prose/images; the wire snapshot never needs
    // it (watchdog keeps its own copy in worker memory for the relay), so strip it from the tree.
    items: keepOwn
      ? node.items.map((item) => {
          const { question: _question, ...rest } = item
          return rest
        })
      : [],
    workers: keepOwn ? node.workers : [],
    worktrees: (keepOwn ? node.worktrees : []).map((worktree) => ({ ...worktree, changedFiles: [] })),
    driftAlerts: keepOwn ? node.driftAlerts : [],
    children: [],
  }
}

/**
 * The resident snapshot's relation tree, slimmed for the wire: the front end only reads `flowNodes`
 * and `driftAlerts`, so the deep recursive `nodes` history and every `changedFiles` list are dropped
 * (Git is re-probed on demand in `inspectCleanup`). The root keeps its own workers/items so a click
 * can still read them; `children` is always emptied to break the recursion.
 */
export function slimTreeForSnapshot(tree: SessionRelationTree): SessionRelationTree {
  return {
    root: slimSessionNode(tree.root, true),
    nodes: tree.nodes.map((node) => slimSessionNode(node, false)),
    flowNodes: tree.flowNodes,
    driftAlerts: tree.driftAlerts,
    generatedAt: tree.generatedAt,
  }
}
