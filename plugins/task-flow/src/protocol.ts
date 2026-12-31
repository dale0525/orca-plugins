// The task-flow contract, declared once. Domain models, the RPC request/answer pairs the right
// panel and the full-width board share, and the raw shapes the read-only `orca` probes return.
// Nothing here is executed except the frozen constant tables.

/** The five board lanes, left to right, purified to the 2A order. */
export const LANES = ['unassigned', 'in_progress', 'needs_confirm', 'blocked', 'done'] as const
export type LaneId = (typeof LANES)[number]

export const LANE_TITLES: Record<LaneId, string> = {
  unassigned: '待办',
  in_progress: '推进中',
  needs_confirm: '待你确认',
  blocked: '异常阻塞',
  done: '已完成',
}

/**
 * An Item in one of these states is finished: it can neither keep a session alive nor make it busy.
 * Orca writes `canceled`, a bot may write `cancelled` — both spellings are the same terminal state.
 */
export const CLOSED_ITEM_STATUSES: ReadonlySet<string> = new Set(['done', 'canceled', 'cancelled'])

/** The four drift alerts the graph detects on every refresh. */
export type DriftAlertKind =
  | 'target_chat_closed_but_bound'
  | 'reply_arrived_unrelayed'
  | 'item_in_progress_without_worker'
  | 'downstream_needs_you_noise'

export type CleanupState = 'idle' | 'closing_out' | 'cleaning' | 'reclaimed' | 'blocked'

export type CleanupActionMode =
  | 'auto_clean'
  | 'delegate_closeout_then_clean'
  | 'keep_changes_close_sessions'

export type CloseoutTier = 'A' | 'B'

/** A worker's state, normalised from `bot work list` and `orchestration worker-list`. */
export type WorkerState = 'working' | 'waiting' | 'blocked' | 'failed' | 'done'

export type WorkerNode = {
  dispatchId: string
  taskId?: string
  agent: string
  model?: string
  state: WorkerState
  /** `working` covers a live worker still on its task. */
  active: boolean
  elapsedMs: number
  terminalId?: string
  workspacePath?: string
  chatId?: string
  /**
   * A failed attempt a later dispatch (or its closed item) already resolved. It stays on the session
   * for history, but it is never rendered as a live failed conversation nor counted as live work.
   */
  superseded?: boolean
  /**
   * A worker whose terminal already exited but which Orca keeps parked (`projection.stage.activity`
   * is `done`). Parked and finished, it is never a live worker: it must not count as active nor block
   * a closeout, but the cleanup still has to release it. Optional for backward compatibility.
   */
  finishedParked?: boolean
}

/**
 * One live worker summarised for a card/drawer, cross-checked against {@link WorkerNode}. The global
 * dedup key is `dispatchId`: the same worker must never be counted or rendered twice across nodes.
 */
export type WorkerSummary = {
  dispatchId: string
  title: string
  state: 'working' | 'waiting'
  elapsedMs: number
  agent: string
  model?: string
  ownerBotName?: string
  /** Where a click should jump: the worker terminal, or the owning chat. */
  focusTarget: {
    kind: 'worker' | 'chat'
    chatId?: string
    terminalId?: string
    botId?: string
    botName?: string
    workspaceId?: string
  }
}

export type ChangedFile = { code: string; path: string }

export type WorktreeNode = {
  path: string
  /** The session whose workers (or own home) this worktree belongs to. */
  chatId?: string
  repo: string | null
  branch: string | null
  pr: string | null
  isMainWorktree: boolean
  isDirty: boolean
  changedFiles: ChangedFile[]
  aheadCount: number
  hasUpstream: boolean
  /** False when the folder exists but is not a Git repository: no Git changes to protect. */
  isRepo?: boolean
  /** True when the closeout re-probe found the folder already gone from disk (a ghost). */
  missing?: boolean
  /** Set when the git probe could not run; the node then reports no evidence either way. */
  probeError?: string
}

/**
 * A worktree confirmed to be a non-Git folder: `isRepo === false` with **no** real probe error. A
 * folder that failed with EACCES / timeout keeps its `probeError`, so it is never mistaken for「非 Git」
 * and never dropped from the protected worktree set.
 */
export function isConfirmedNonGit(worktree: {
  isRepo?: boolean
  probeError?: string
  error?: string
}): boolean {
  return worktree.isRepo === false && !worktree.probeError && !worktree.error
}

/**
 * The one cross-platform path comparison key: trimmed, `\` folded to `/`, trailing slashes dropped
 * (POSIX root `/` and a Windows drive root `c:/` keep theirs), and a Windows drive path or UNC path
 * lowercased whole — macOS/Linux paths keep their case. Watchdog, runtime and graph-builder all
 * compare paths through this, so two spellings of the same folder can never read as two folders.
 */
export function normalizePathForCompare(raw: string): string {
  let value = raw.trim().replace(/\\/g, '/')
  if (value === '') return ''
  if (value === '/') return '/'
  // Windows drive root (`c:/` or `c:\\`) keeps one slash; anything else drops trailing slashes.
  if (/^[a-zA-Z]:\/+$/.test(value)) value = `${value.slice(0, 2)}/`
  else {
    const stripped = value.replace(/\/+$/, '')
    value = stripped === '' ? '/' : stripped
  }
  if (/^[a-zA-Z]:(?:\/|$)/.test(value) || /^\/\/[^/]/.test(value)) return value.toLowerCase()
  return value
}

export type DriftAlert = {
  kind: DriftAlertKind
  chatId: string | null
  /** The binding target the alert is about, so the panel can name it in a clear-binding action. */
  targetChatId?: string
  detail: string
}

export type ItemNode = {
  itemId: string
  number: number | null
  title: string
  status: string
  chatId: string | null
  workerCount: number
  activeWorkerCount: number
  /** The needs-you question card structure, when the Item carries one. */
  question?: RawItemQuestion | null
}

export type SessionNode = {
  chatId: string
  botId: string | null
  botName: string | null
  chatTitle: string
  closed: boolean
  home: boolean
  /** Distance from the orchestrator chat: 0 is the root. */
  depth: number
  lastActivityAt: number | null
  /** Structured last-turn state of this chat, when Orca reports it. */
  lastTurn?: RawChat['lastTurn']
  items: ItemNode[]
  /** Item 列表是否读取成功；读取失败时下游交付态判定须 fail-safe，绝不误判已交付。 */
  itemsKnown?: boolean
  workers: WorkerNode[]
  worktrees: WorktreeNode[]
  driftAlerts: DriftAlert[]
  children: SessionNode[]
}

/** One orchestrator session's local relation tree: root chat, downstream bots, items and workers. */
export type SessionRelationTree = {
  root: SessionNode
  /** Every node in the tree, root first, depth-first. */
  nodes: SessionNode[]
  /** Every conversation card (orchestrator root, downstream bot, worker) as a flat flow graph. */
  flowNodes: FlowCardNode[]
  driftAlerts: DriftAlert[]
  generatedAt: number
}

/**
 * A bot or worker's face, resolved once and carried on every card. The front end only renders it; the
 * worker decides which of the shapes it is. A bot's real image or mascot SVG is never inlined in the
 * snapshot (a several-hundred-KB base64 would blow past the 256 KiB panel-post cap): it travels as a
 * lightweight `botAvatar` reference, and the front end pulls the bytes on demand via
 * `taskflow.getAvatar`, caching by `botId + fingerprint`.
 */
export type AvatarInfo =
  | { kind: 'dataUrl'; value: string }
  | { kind: 'emoji'; value: string }
  | { kind: 'mascot'; value: string }
  | { kind: 'initials'; value: string; tone: string }
  | { kind: 'agent'; agent: string }
  | BotAvatarRef

/**
 * The lightweight bot-avatar reference carried in the 15s snapshot's {@link AvatarInfo}. It never
 * inlines image bytes: the front end pulls them on demand from `GET /api/avatar/:botId?v=<fingerprint>`
 * (desktop: `taskflow.getAvatar`), caching by `botId + fingerprint`.
 */
export type BotAvatarRef = {
  kind: 'botAvatar'
  botId: string
  fingerprint: string
  fallbackInitials: string
  fallbackTone: string
}

/** Where a flow card jumps when clicked: a bot chat, a worker terminal, or a workspace. */
export type FocusTarget = {
  kind: 'chat' | 'worker' | 'workspace'
  chatId?: string
  /** The chat's bot, so a jump opens `--bot <bot>` (a bare chatId is ambiguous across bots). */
  botId?: string
  botName?: string
  terminalId?: string
  workspaceId?: string
}

/** The status a flow card shows, normalised from Orca items, workers and chat state. */
export type FlowCardStatus =
  | 'working'
  | 'planned'
  | 'idle'
  | 'waiting'
  | 'blocked'
  | 'needs_you'
  | 'closed'
  | 'done'
  | 'failed'

/**
 * One conversation card (orchestrator root, downstream bot chat, or worker) with every field the
 * panel and the board need to draw it and jump to it, with no `Bots / ...` path labels.
 */
export type FlowCardNode = {
  nodeId: string
  kind: 'orchestrator' | 'bot' | 'worker'
  parentNodeId: string | null
  avatar: AvatarInfo
  botName: string
  title: string
  agent: string | null
  model: string | null
  startedAt: number | null
  lastActivityAt: number | null
  status: FlowCardStatus
  projectName: string | null
  branch: string | null
  worktreePath: string | null
  pr: string | null
  gitDirty: boolean
  primaryItem: { number: number | null; status: string } | null
  focusTarget: FocusTarget
  /** One human sentence: what this branch/bot is doing, waiting for, or stuck on. */
  activityText: string
  /** True for the branch the orchestrator currently focuses (bound `is_active_focus`). */
  isActiveFocus?: boolean
  /** True when this branch already delivered its stage this round (greyed「本轮已交付」). */
  isDelivered?: boolean
  /**
   * 子树去重活跃 Worker 数：本分支子树内（含本节点）按 `dispatchId` 去重后的活跃 Worker 数。
   * 全仓统一口径，节点级与卡片级不出现分裂。
   */
  activeWorkerCount?: number
  /** 与 `activeWorkerCount` 同口径的子树去重活跃 Worker 数（显式别名，向后兼容，供 #28 递归推导填入）。 */
  subtreeActiveWorkerCount?: number
  /** 该分支子树内去重后的活跃 Worker 明细（按需渲染；缺省时前端仅用计数）。 */
  activeWorkers?: WorkerSummary[]
  /** 仅本节点直接编排的活跃 Worker 数（不下钻 children；用于 Bot 行徽标与展开列表）。 */
  directActiveWorkerCount?: number
  /** 仅本节点直接编排的活跃 Worker 明细（不下钻 children；用于 Bot 行展开列表）。 */
  directActiveWorkers?: WorkerSummary[]
}

/**
 * A slim project row shipped to the board for the todo's「绑定项目」picker. `id` is the stable Orca
 * project id (`project.list` / `repo list`), never a display name, so a rename keeps the binding.
 */
export type ProjectOption = {
  id: string
  name: string
  path?: string
  kind?: 'git' | 'folder'
}

/** A todo's bound project: the same slim shape as a picker option. */
export type TodoProjectBinding = ProjectOption

/** A local, not-yet-started todo that fills the「待分配」lane. */
export type LocalTodo = {
  id: string
  title: string
  description: string
  createdAt: number
  updatedAt: number
  /** Optional first-round bot the secretary should hand this todo's first chat to. */
  targetBot?: string
  /** Optional project this todo belongs to; attached to the orchestrator handoff on start. */
  project?: TodoProjectBinding
  /** Set while a new orchestrator chat is being created, so a double click cannot create two. */
  starting?: boolean
  /** The orchestrator chat a started todo landed in, when the CLI reports it. */
  linkedChatId?: string
}

export type TargetBot = { botId: string; botName: string; chatId: string; closed: boolean }

/** One downstream branch of a 1:N orchestrator card, surfaced on the main card. */
export type CardParticipant = {
  botId: string | null
  botName: string
  chatId: string
  avatar: AvatarInfo
  status: FlowCardStatus
  isActiveFocus: boolean
  isDelivered: boolean
  activityText: string
  /**
   * 子树去重活跃 Worker 数：本参与者子树内（含自身）按 `dispatchId` 去重后的活跃 Worker 数。
   * 与 {@link FlowCardNode.activeWorkerCount} 同口径。
   */
  activeWorkerCount: number
  /** 与 `activeWorkerCount` 同口径的子树去重活跃 Worker 数（显式别名，向后兼容）。 */
  subtreeActiveWorkerCount?: number
  /** 该参与者子树内去重后的活跃 Worker 明细（按需渲染；缺省时前端仅用计数）。 */
  activeWorkers?: WorkerSummary[]
  /** 仅本 Bot 直接编排的活跃 Worker 数（不下钻下游 Bot；用于 Bot 行徽标）。 */
  directActiveWorkerCount?: number
  /** 仅本 Bot 直接编排的活跃 Worker 明细（不下钻下游 Bot；用于 Bot 行展开列表）。 */
  directActiveWorkers?: WorkerSummary[]
  /** 该参与者距编排根的层级深度（一级下游为 1）；旧快照缺省时按 1 渲染。 */
  depth?: number
}

export type BoardCard = {
  cardId: string
  orchestratorChatId: string
  orchestratorBotId: string | null
  /** The orchestrator bot's resolved face, so a top-level card can show its own avatar. */
  avatar: AvatarInfo
  title: string
  lane: LaneId
  subStatus: string
  /** The main card's first-glance human sentence: who is doing what / waiting for what / stuck where. */
  activityText: string
  targetBots: TargetBot[]
  /** The 1:N downstream branches: avatar, status, focus, delivered flag and a one-line dynamic each. */
  participants: CardParticipant[]
  projects: string[]
  branches: string[]
  activeWorkerCount: number
  /** Every still-open worker in the card's tree, active first, so a card can name its agent and runtime. */
  workers: WorkerNode[]
  confirmSummary: string
  cleanupState: CleanupState
  cleanupMessage: string | null
  /** Why Orca refused to close a downstream chat (looking / blocked / manual). */
  cleanupIssues?: CleanupCloseIssue[]
  /** A light note when the orchestrator root chat could not be closed after reclaim. */
  cleanupOrchestratorNote?: string
  driftAlerts: DriftAlert[]
  archived: boolean
  updatedAt: number
  /** Epoch ms the current stage/session started waiting, for「运行 14m」/「已等你 2h」. */
  waitingSince?: number | null
  /** Every downstream bot chat and worker in this orchestrator session, topologically ordered. */
  embeddedNodes: FlowCardNode[]
  /** Present when this「待分配」card is a local todo rather than an orchestrator session. */
  todo?: LocalTodo
  /**
   * 逐目标收尾进度（v0.10.0）。`items` 为逐会话明细，快照里最多保留 20 条（见
   * {@link CLEANUP_PROGRESS_ITEMS_LIMIT}）；超出时只保留计数，绝不为明细撑破 200KiB。
   */
  cleanupProgress?: CleanupProgress
}

export type DownstreamSession = {
  chatId: string
  botId: string | null
  botName: string | null
  title: string
  depth: number
  closed: boolean
  openItemCount: number
  /** The item the confirmation modal names for this session (`#104 · 进行中`). */
  primaryItem: { number: number | null; status: string } | null
}

export type CloseoutInspection = {
  cardId: string
  isClean: boolean
  /** Bottom-up: the deepest expert bots first, the first-level executor last. */
  downstreamSessions: DownstreamSession[]
  activeWorkers: WorkerNode[]
  settledWorkers: WorkerNode[]
  worktrees: WorktreeNode[]
  /**
   * Clean, Git-tracked, non-main child worktrees that could optionally be cleaned up alongside the
   * closeout (2A). A clean main worktree or a non-Git folder is never listed here.
   */
  cleanChildWorktrees?: WorktreeNode[]
  /** Human-readable reasons the card is not clean; empty when `isClean`. */
  reasons: string[]
}

export type CleanupRequest = {
  cardId: string
  mode: CleanupActionMode
  closeoutTier?: CloseoutTier
}

export type CleanupOutcome = {
  cardId: string
  cleanupState: CleanupState
  message: string
  /** Chat ids still expected to close before the card counts as reclaimed. */
  pendingChatIds: string[]
  closeoutChatId?: string
  closeIssues?: CleanupCloseIssue[]
  orchestratorCloseNote?: string
}

/** Why Orca refused to close a chat, normalised for the board. */
export type CleanupCloseIssue = {
  chatId: string
  /** `looking`: retryable after the person leaves the tab; `blocked`: settled work remains; `manual`: needs a human. */
  kind: 'looking' | 'blocked' | 'manual'
  /** The raw English reason Orca returns. */
  reason: string
  /** One Chinese line the board can show. */
  message: string
  retryable: boolean
  /** v0.10.0: finer-grained refusal category; absent on legacy persisted issues. */
  category?: CloseRefusalCategory
  /** v0.10.0: sanitised pure-Chinese reason line (no paths / raw English errors); absent on legacy rows. */
  reasonText?: string
}

/** One chat's answer from `orca bot chats close`. `gone` is a `refused` row whose reason says the chat
 *  no longer exists: the target is simply already gone, so it counts as closed (never a refusal). */
export type CloseChatStatus = 'closed' | 'already-closed' | 'refused' | 'gone'

export type CloseChatOutcome = {
  chatId: string
  title: string | null
  status: CloseChatStatus
  reason?: string | null
}

/** The whole answer of one or more `orca bot chats close` calls. */
export type CloseChatsResult = {
  ok: boolean
  /** False when the CLI does not support `bot chats close` (an older Orca). */
  supported: boolean
  chats: CloseChatOutcome[]
  error?: string
}

/** One persisted downstream delegation edge: `parent` dispatched `child` (downward direction only). */
export type StoredEdge = {
  parent: string
  child: string
  updatedAt: number
  source: 'inbox' | 'lastAsked'
}

/** One structured downstream binding, owned by this plugin's own storage. */
export type StoredBinding = {
  sessionId: string
  targetChatId: string
  targetBot: string
  /** `active` while the branch is live; `released` after its chat was closed. */
  status: 'active' | 'released'
  roleTopic?: string
  currentAction?: string
  /** Idempotency key of the dispatch that created this binding (duplicate dispatch returns it). */
  dispatchKey?: string
  /**
   * The most recent orchestration request id for this binding (dedupe / replay guard). Optional and
   * bounded to 128 chars; legacy rows without it stay fully usable.
   */
  lastRequestId?: string
  /**
   * Epoch ms when a directional delivery回传 from this downstream chat toward the orchestrator was
   * observed and recorded — persisted delivery evidence that survives inbox scrolling.
   */
  deliveredAt?: number
  /** The id of that delivery回传 message. */
  deliveredMessageId?: string
  /** Its normalised message type (e.g. `'reply'|'status'|'result'|'worker_done'|'merge_ready'|'handoff'`). */
  deliveredKind?: string
  /**
   * Internal recovery marker: an answer was delivered but its decision shard write failed, so the
   * pending delivery credentials ride the already-confirmed bindings shard until a retry commits.
   * Never exposed in the caller-facing binding projection.
   */
  pendingDecisionRoute?: PendingDecisionRoute & { decisionId: string }
  updatedAt: number
}

/** The three report intents a downstream bot may send back through `taskflow_report`. */
export type ReportKind = 'progress' | 'final' | 'blocked'

/** The first-line status semantics and the fallback subject each `taskflow_report` kind carries. */
export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  progress: '阶段进展·后台继续',
  final: '最终交付',
  blocked: '阻塞·需介入',
}

/**
 * Applies one `taskflow_report` to a binding in a single atomic step (the caller persists once).
 *
 * - `final` records delivery evidence (`deliveredAt`) monotonically via `Math.max`, always overwrites
 *   `deliveredMessageId` (clearing a stale id when the new message has none) and sets
 *   `deliveredKind: 'report'`, refreshing `currentAction` / `updatedAt`.
 * - `progress` / `blocked` refresh `currentAction` and never touch `deliveredAt`. Crucially they never
 *   advance `updatedAt` past a recorded `deliveredAt`: a late progress/blocked notice must not make
 *   `persistedDeliveryOk` (which requires `deliveredAt >= updatedAt`) consider an already-delivered
 *   branch stale. A fresh re-dispatch clears `deliveredAt`, so the next cycle again tracks `nowMs`.
 *
 * Pure: same input → same output, no clock.
 */
export function applyReportToBinding(
  binding: StoredBinding,
  input: { kind: ReportKind; summary: string; messageId?: string; nowMs: number },
): StoredBinding {
  const summary = input.summary.trim().slice(0, 300)
  if (input.kind !== 'final') {
    const updatedAt =
      binding.deliveredAt !== undefined ? Math.min(input.nowMs, binding.deliveredAt) : input.nowMs
    return {
      ...binding,
      ...(summary.length > 0 ? { currentAction: summary } : {}),
      updatedAt,
    }
  }
  return {
    ...binding,
    ...(summary.length > 0 ? { currentAction: summary } : {}),
    updatedAt: input.nowMs,
    deliveredAt: Math.max(binding.deliveredAt ?? 0, input.nowMs),
    deliveredMessageId: input.messageId ? input.messageId.slice(0, 128) : undefined,
    deliveredKind: 'report',
  }
}

/** One option of a structured decision. */
export type DecisionOption = {
  label: string
  detail?: string
}

/** Shared hard upper bound for decision context / answer text on desktop, mobile and MCP. */
export const DECISION_TEXT_MAX_LENGTH = 2000

/** Counts Unicode code points (so an emoji counts as one, matching JSON Schema maxLength). */
export function codePointLength(value: string): number {
  let count = 0
  for (const _codePoint of value) count += 1
  return count
}

/** Truncates by Unicode code points without ever splitting a surrogate pair. */
export function truncateByCodePoints(value: string, max: number): string {
  if (max <= 0) return ''
  if (value.length <= max) return value
  let out = ''
  let count = 0
  for (const codePoint of value) {
    if (count >= max) break
    out += codePoint
    count += 1
  }
  return out
}

/** Delivery credentials kept while a decision answer awaits a newly-created chat id confirmation. */
export type PendingDecisionRoute = {
  /** The already-redacted answer that was sent; retry resumes this, never a fresh send. */
  answer: string
  /** Host message id / request id used to recover the real chat id from the receipt. */
  messageId?: string
  requestId?: string
  /** Set when the delivery target was already known (existing live chat): retry needs no receipt lookup. */
  routedToChatId?: string
  /** True when this send created a new downstream chat, so recovery must also write the active binding. */
  wasNewChat?: boolean
  previousTargetChatId: string
  targetBot: string
  sentAt: number
}

/** One structured decision relayed from a downstream chat to the orchestrator. */
export type StoredDecision = {
  decisionId: string
  sessionId: string
  targetChatId: string
  targetBot: string
  ask: string
  options: DecisionOption[]
  recommended?: string
  multi?: boolean
  /**
   * 兜底摘要，硬上限 {@link DECISION_TEXT_MAX_LENGTH}（2000 字符，不占用 15s 快照）。完整的 Markdown 解释按需走实时
   * `agentRead`，见 {@link NeedsYouContextResponse.explanation}，不在此持久化展开。
   */
  context?: string
  status: 'open' | 'resolved' | 'dismissed'
  /** Stable sha256 of the original normalized request fields; distinguishes redacted-equal requests. */
  requestFingerprint?: string
  answer?: string
  routedToChatId?: string
  /** Present only while status stays `open` because the delivery receipt has no confirmed new chat id. */
  pendingRoute?: PendingDecisionRoute
  createdAt: number
  updatedAt: number
  resolvedAt?: number
  dismissedAt?: number
  dismissReason?: string
  dismissNotified?: boolean
}

/** One persisted unbind reservation/receipt record, keyed by operation key. */
export type UnbindHandoffRecord = {
  /** Stable card/session/scope operation key (`cardId` + session + whole/target scope). */
  operationKey: string
  /** Deterministic host request id persisted BEFORE the send so retries/crash recovery stay idempotent. */
  requestId: string
  /** Stable reservation cycle id, so an old unresolved pending row can never override a new cycle. */
  cycleId?: string
  /** `sending` is persisted before the host call; `sent` only after the host confirms delivery. */
  state: 'sending' | 'sent' | 'skipped'
  updatedAt: number
  /** Local send timestamp persisted with the receipt evidence for the self-triggered turn exemption. */
  sentAt?: number
  /** Host receipt message id persisted with the receipt evidence. */
  messageId?: string
}

/** The persisted cleanup/archive state of one card. */
export type StoredCardState = {
  archivedAt?: number
  /**
   * Card/session scoped operation marker for the finish-line `[task-flow:unbind]` handoff. It lives
   * outside `cleanup` so rebuilding the cleanup transition cannot forget a handoff that was already
   * reserved or delivered; dragging a card out of「已完成」clears it for a fresh binding cycle.
   */
  unbindHandoff?: UnbindHandoffRecord
  /** Per-operation unbind reservations/receipts; `unbindHandoff` mirrors the latest for compatibility. */
  unbindHandoffs?: Record<string, UnbindHandoffRecord>
  cleanup?: {
    state: CleanupState
    mode: CleanupActionMode
    startedAt: number
    updatedAt: number
    message?: string
    pendingChatIds: string[]
    closeoutChatId?: string
    /**
     * The reply the reused executor chat already had when the closeout was delegated there. Only a
     * *different* reply counts as the closeout reporting back, so a stale message from before the
     * request can never make the board think the closeout finished.
     */
    closeoutBaselineLastSaid?: string
    /** Which closeout tier was delegated; it decides how long the closeout may take. */
    closeoutTier?: CloseoutTier
    /** Set once the finish-line「[task-flow:unbind]」handoff went out, so it is never re-sent. */
    unboundSent?: boolean
    /** When the unbind handoff went out, so the root chat is never closed in the same millisecond. */
    unboundAt?: number
    /** Preserve archive intent across a blocked-card retry/cleaning convergence. */
    archiveOnReclaim?: boolean
    /** True when the last blocked state came from the safety redline (not closeout/dirty-worktree blocking). */
    blockedBySafety?: boolean
    /** Set once the orchestrator root chat was closed (or already closed) after reclaim. */
    orchestratorRootClosed?: boolean
    /** Why Orca refused to close a downstream chat, carried for the board's hint and retry button. */
    closeIssues?: CleanupCloseIssue[]
    /** A light note when the orchestrator root chat could not be closed after reclaim. */
    orchestratorCloseNote?: string
    /**
     * Orphan-cleanup sent markers for this card (root session), keyed by the target chat id.
     * The card key + target chat id forms the stable `(rootSessionId, targetChatId)` key. The
     * timestamp enforces the retry backoff and lets the map expire with the card cleanup record.
     */
    orphanCleanupSentAt?: Record<string, number>
    /* --- v0.10.0 per-target state machine (all optional, zero-migration) --- */
    /**
     * Per-target cleanup state, keyed by `chatId` (a Record, not an array: one target per chat is an
     * invariant and lookups by chatId are O(1)). Absent on legacy rows, which are recomputed on first
     * advance.
     */
    targets?: Record<string, CleanupTargetRecord>
  }
}

/* --- Agent CLI manager (view F) --------------------------------------------------------- */

export type PackageManagerId = 'npm' | 'pnpm' | 'yarn' | 'brew' | 'mise' | 'winget'

export type AgentCliSource = 'orca' | 'external'

/** One server-generated, immutable whitelist command the front end may only display & confirm. */
export type AgentCliCommand = {
  manager: PackageManagerId
  file: string
  args: string[]
  display: string
}

export type AgentCliItemView = {
  id: string
  name: string
  command: string
  source: AgentCliSource
  installed: boolean
  version: string | null
  orcaRecognized: boolean
  action: 'install' | 'update'
  manager: PackageManagerId | null
  commandPlan: AgentCliCommand | null
  manualCommand: string
}

export type AgentCliManagerView = {
  id: PackageManagerId
  available: boolean
  version?: string | null
}

/** The single in-flight install/update, exposed so a remounted panel can restore its live UI. */
export type AgentCliActiveRunView = {
  cliId: string
  runId: string
  commandDisplay: string
  tail: string[]
}

export type ListAgentClisResult = {
  ok: boolean
  items: AgentCliItemView[]
  managers: AgentCliManagerView[]
  checkedAt: number
  /** True for the instant first render from `agent installed` before version probes settle. */
  partial?: boolean
  activeRun?: AgentCliActiveRunView | null
  message?: string
}

export type AgentCliRunResult = {
  ok: boolean
  cliId: string
  runId: string
  action: 'install' | 'update'
  cancelled?: boolean
  timedOut?: boolean
  exitCode: number | null
  command: AgentCliCommand | null
  tail: string[]
  installed: boolean
  version: string | null
  orcaRecognized: boolean
  message: string
  /** Closed refusal code for backend guards (e.g. Orca-managed entries). */
  error?: 'orca_managed'
  needsOrcaRestart?: boolean
}

export type AgentCliProgress = {
  cliId: string
  runId: string
  phase: 'start' | 'output' | 'done' | 'error' | 'cancelled'
  stream?: 'stdout' | 'stderr'
  line?: string
  tail: string[]
  exitCode?: number | null
  timedOut?: boolean
  message?: string
}

export type FocusMode = 'selected' | 'workspace' | 'bot_recent' | 'orchestrator_recent' | 'active' | 'none'

export type FocusResult = {
  mode: FocusMode
  chatId: string | null
  botId: string | null
  botName: string | null
  /** The bot's active chats, so the panel can offer a dropdown instead of a full overview. */
  botChatOptions: TargetBot[]
  note: string
  /** The exact flow card to highlight, when the middle bar's active session matches one. */
  highlightedNodeId: string | null
}

export type MobileWebAddress = { url: string; kind: 'lan' | 'tailscale'; label: string }

/** The lightweight mobile web board state carried in every snapshot (<1KB). */
export type MobileWebView = {
  enabled: boolean
  listening: boolean
  /** The actually listening port, or null when not listening. */
  port: number | null
  /** The configured port setting (defaults to 41744). */
  configuredPort: number
  /** Chinese error message, e.g. when all candidate ports are occupied. */
  error?: string
  addresses: MobileWebAddress[]
}

export type SettingsView = {
  orchestratorBot: string
  closeoutBot: string
  bindingFilePath: string
  refreshSeconds: number
  autoCollapseArchivedHours: number
  enablePromptProtocolHook: boolean
  showHomeChat: boolean
  showBoardProjectInSidebar: boolean
  closeOrchestratorOnReclaim: boolean
  orcaCli: string
  watchdogEnabled: boolean
  watchdogIntervalMinutes: number
  watchdogAutoDispatch: boolean
  watchdogAutoDelegate: boolean
  watchdogStaleHours: number
  /** Whether the passwordless LAN/Tailscale mobile web board listener is enabled. */
  enableMobileWeb: boolean
  /** The preferred listener port; falls back to 41744 when invalid. */
  mobileWebPort: number
}

/** The four families the health watchdog scans. */
export type WatchdogKind =
  | 'quota_resume_overdue'
  | 'worker_stalled_or_orphan'
  | 'orphan_chat_or_item'
  | 'orphan_worktree'

export type WatchdogSubKind =
  | 'quota_resume_overdue'
  | 'reclaimable_worker'
  | 'stalled_worker'
  | 'unverifiable_worker'
  | 'orphan_downstream_chat'
  | 'stale_binding'
  | 'downstream_needs_you'
  | 'reply_arrived_unrelayed'
  | 'ghost_in_progress'
  | 'orphan_worktree'

/**
 * How far the plugin may go on its own. Every `auto_orchestrator_*` mode only *mails* the
 * orchestrator bot a structured instruction; `escalate_only` is the red line that never acts.
 */
export type WatchdogRemediationMode =
  | 'auto_release_worker'
  | 'auto_close_chat'
  | 'auto_orchestrator_resume'
  | 'auto_orchestrator_cleanup'
  | 'auto_orchestrator_unbind'
  | 'auto_orchestrator_downgrade'
  | 'auto_orchestrator_relay'
  | 'escalate_only'
  /**
   * Drawer-only, low-noise finding (a 2B weak-evidence hint or an `orphan_worktree`): never auto-
   * nudges, never auto-delegates, never escalates, never trips the breaker and never shows a desktop
   * notification. It is shown in the drawer and nowhere else.
   */
  | 'drawer_only'

export type WatchdogSeverity = 'critical' | 'warning' | 'info'

export type WatchdogAlertStatus =
  | 'open'
  | 'auto_dispatched'
  | 'circuit_broken'
  | 'escalated'
  /** A person handed it to the orchestrator by hand: hidden until the suppression window ends. */
  | 'delegated'
  | 'ignored'

/** One health-scan finding, deduplicated by its stable `id`. */
export type WatchdogAlert = {
  id: string
  kind: WatchdogKind
  subKind: WatchdogSubKind
  severity: WatchdogSeverity
  title: string
  detail: string
  /** One plain-language line: what went wrong and what delegating it will do. */
  humanHint?: string
  remediationMode: WatchdogRemediationMode
  /** The chat or worktree the alert is about, so the drawer can jump to it. */
  targetChatId?: string
  targetBotName?: string
  /** The bot id owning `targetChatId`, when known, so auto-close can address it directly. */
  targetBotId?: string
  /** The orchestrator session root chat the finding hangs off, when known. */
  rootChatId?: string
  /** The needs-you Item behind a `downstream_needs_you` finding. */
  needsYouItemNumber?: number | null
  needsYouItemTitle?: string
  needsYouQuestion?: RawItemQuestion | null
  /** The chat a remediation handoff should be mailed to; absent means the orchestrator home. */
  routingChatId?: string
  /** The bot a remediation handoff should be mailed to; absent means the orchestrator bot. */
  routingBotName?: string
  /** The orchestrator root chat this alert belongs to: escalations always go back to it. */
  escalateChatId?: string
  /** The downstream chat that produced the reply, for `reply_arrived_unrelayed` relay steps. */
  sourceChatId?: string
  dispatchId?: string
  worktreePath?: string
  /**
   * The alert's stable semantic state signature: what「不再提醒」is bound to, and what tells the
   * watchdog that the underlying state really changed so a permanently ignored alert revives.
   */
  stateSignature?: string
  /** For a 2B weak-evidence hint: the later run / succeeded helper dispatch covering the same task tree. */
  coveringDispatchId?: string
  /** For 3A: why no valid executor bot chat could be routed to, in one human line. */
  routingFallbackReason?: string
  detectedAt: number
  attempts: number
  maxAttempts: number
  status: WatchdogAlertStatus
  lastActionAt?: number
  lastActionMessage?: string
  /** 该告警是否已由自动处置处理完毕。 */
  autoHandled?: boolean
}

/** What the panel and the board read for the health watchdog. */
export type WatchdogView = {
  enabled: boolean
  lastScanAt: number | null
  alerts: WatchdogAlert[]
  /**
   * `total` is strictly `critical + warning` and never includes `info` (the drawer-only tier).
   * `info` is optional only so Step 0 keeps every existing construction site valid; the watchdog
   * always fills it once the `info` tier lands.
   */
  counts: { total: number; critical: number; warning: number; info?: number }
  /**
   * How many currently active alerts are hidden by a permanent「不再提醒」. Never counts the 24h
   * temporary ignore entries — only the permanent ones, so the drawer's「全部恢复」names a real number.
   */
  permanentlyIgnoredCount?: number
}

/** The outcome of a CLI worker-release probe, one state per real answer Orca can give. */
export type WorkerReleaseState =
  | 'released'
  | 'already_released'
  | 'release_pending'
  | 'retained'
  | 'release_unknown'
  | 'error'

export type WorkerReleaseResult = {
  ok: boolean
  state: WorkerReleaseState
  reason?: string | null
  processAction?: string | null
  error?: string | null
}

/** Which read-only probes failed on this scan, so an empty result is never read as「nothing wrong」. */
export type WatchdogProbeFailures = {
  workerList?: boolean
  inbox?: boolean
  worktreePs?: boolean
  botList?: boolean
  botItemsBots?: string[]
}

/** Who owns a dispatch: the bot chat that started it and the root chat its alerts escalate to. */
export type WatchdogDispatchOwner = {
  dispatchId: string
  botId: string
  botName: string
  chatId: string | null
  chatOpen: boolean
  rootChatId: string | null
  itemClosed?: boolean
  itemUids?: string[]
  startedAt?: number | null
}

export type Snapshot = {
  generatedAt: number
  focus: FocusResult
  tree: SessionRelationTree | null
  cards: BoardCard[]
  /** Every orchestrator chat's title, for the panel's session switcher. */
  sessions: { chatId: string; botId: string | null; botName: string | null; title: string; lane: LaneId; closed: boolean }[]
  bots: { id: string; name: string; agent: string | null; choices?: RawBot['choices'] }[]
  /** The local「待分配」todos, so the board can render them without a full re-read. */
  todos: LocalTodo[]
  /** Selectable projects for the todo modal's「绑定项目」picker (hidden/board folders already filtered). */
  projects?: ProjectOption[]
  /** False until an orchestrator bot is configured: the board then shows only local todos. */
  orchestratorConfigured: boolean
  /**
   * Why the `orca` CLI could not be reached on the last poll (`null` when it answered). A board that
   * cannot read bots must say so —「没有 Bot」and「orca 跑不起来」are different problems.
   */
  cliError: string | null
  settings: SettingsView
  statusBar: { needsConfirm: number; blocked: number }
  watchdog: WatchdogView
  /** The mobile web board listener state, recomputed addresses included (<1KB). */
  mobileWeb: MobileWebView
  /**
   * 手机 `/api/snapshot` 追加的 Worker 路由健康摘要：严格三字段白名单（无路径 / profile / 模型 /
   * 探针原文）。见 {@link WorkerRouteHealth}。冷启动无配置时也恒有值（3 个 0 / `ok`）。
   */
  workerRouteHealth?: WorkerRouteHealth
  warnings: string[]
}

/**
 * The canonical content signature of a snapshot: volatile clocks (`generatedAt` on the snapshot and
 * inside its tree, the watchdog's `lastScanAt`, a live worker's `elapsedMs`, and an alert's
 * `detectedAt`) are dropped so two snapshots that differ only in「when」compare equal. Both the
 * worker (dedup a byte-identical push, answer a heartbeat) and the board (decide whether a heartbeat
 * means it is behind) must use this exact function, or a clock tick would look like new content.
 * Every watchdog business field — `counts.info`, `permanentlyIgnoredCount`, an alert's `severity`
 * and its `stateSignature` — is kept, so a tier/ignore/semantic-state change always moves the
 * signature and the board repaints.
 */
export function snapshotSignature(snapshot: Snapshot): string {
  return JSON.stringify(snapshot, (key, value) => {
    if (key === 'generatedAt' || key === 'lastScanAt' || key === 'elapsedMs' || key === 'detectedAt') {
      return undefined
    }
    return value as unknown
  })
}

// --- raw probe shapes -----------------------------------------------------------------------
// Only the fields this plugin reads are typed. Every one is optional: a probe row that lacks a
// field is still usable, and a missing row never throws.

export type RawBot = {
  id: string
  name: string
  agent?: string | null
  paused?: boolean
  specialty?: string | null
  /** Optional bot-level workflow choices (present on newer Orca CLIs). */
  choices?: { codeWork?: 'self' | 'workers'; questions?: 'chat' | 'needs-you' }
}

/** One row of `orca repo list --json` (a Git project registered in Orca). */
export type RawRepo = {
  id?: string | null
  displayName?: string | null
  kind?: string | null
  path?: string | null
  hiddenAt?: number | null
  /** `orca repo list --json` remote identity; `canonicalKey` is `github.com/owner/repo`. */
  gitRemoteIdentity?: {
    canonicalKey?: string | null
    remoteName?: string | null
    remoteUrl?: string | null
  } | null
}

/** One row of `orca agent installed --json` (an Agent CLI Orca already recognises). */
export type RawInstalledAgent = {
  id: string
  name?: string | null
  default?: boolean
}

export type RawChat = {
  id: string
  title: string
  lastActivityAt?: number | null
  createdAt?: number | null
  lastAsked?: string | null
  lastSaid?: string | null
  home?: boolean
  self?: boolean
  closed?: boolean
  /** Optional last-turn state/outcome reported by newer Orca CLIs. */
  lastTurn?: { state: 'open' | 'settled'; outcome?: 'success' | 'failure' | 'cancellation'; at?: number }
}

export type RawItemLink = {
  kind: string
  ref: string
  latest?: string | null
  title?: string | null
  state?: string | null
  agent?: string | null
  host?: string | null
  startedAt?: number | null
  settledAt?: number | null
}

/** The structured question card an Item carries while its status is `needs-you`. */
export type RawItemQuestionReply = {
  label?: string
  detail?: string
  recommended?: boolean
}

export type RawItemQuestionDecision = {
  question?: string
  prompt?: string
  replies?: RawItemQuestionReply[]
  options?: RawItemQuestionReply[]
  multi?: boolean
}

export type RawItemQuestion = {
  eventId?: string
  text?: string
  gist?: string
  decisions?: RawItemQuestionDecision[]
  images?: unknown[]
  partiallyAnswered?: boolean
}

export type RawItem = {
  uid: string
  number?: number
  title: string
  status: string
  /** The item's optimistic-concurrency version, when the CLI reports one. */
  version?: number
  description?: string | null
  doneMeans?: string | null
  chat?: { id: string; kind?: string; title?: string } | null
  links?: RawItemLink[] | null
  /** Present on `orca bot item list --json` when the item is in Needs you. */
  question?: RawItemQuestion | null
}

export type RawWork = {
  id: string
  title: string
  agent?: string | null
  state: string
  dispatchId?: string | null
  workspace?: string | null
  pr?: string | null
  startedAt?: number | null
}

export type RawWorktree = {
  worktreeId: string
  repo?: string | null
  path: string
  branch?: string | null
  isMainWorktree?: boolean
  isArchived?: boolean
  displayName?: string | null
  bot?: string | null
  botHome?: boolean
  linkedPR?: { number?: number; url?: string } | null
  agents?:
    | {
        orcaSessionId?: string | null
        paneKey?: string | null
        state?: string | null
        agentType?: string | null
        /** Last activity stamp; the watchdog reads it to tell a stalled worker from a quiet one. */
        updatedAt?: number | null
        /**
         * The agent's pane key. A structured agent session carries its chat as
         * `structured-agent-session-<chatId>:…`, which is how a follow-up worker is traced back.
         */
        parentPaneKey?: string | null
      }[]
    | null
}

/**
 * The result of `orca worktree ps --json`. Kept as an array intersection so every existing caller
 * that iterates/maps the rows keeps working unchanged while `truncated` metadata stays readable.
 */
export type RawWorktreePsResult = RawWorktree[] & {
  /** True when Orca's page cap cut the result rows. */
  truncated?: boolean
}

/** The read-only projection `worker-list --full --json` carries on a worker row. */
export type RawWorkerProjection = {
  liveness?: { verdict?: string | null; reason?: string | null; observedAt?: string | null; source?: string | null } | null
  resource?: { state?: string | null; retainedReason?: string | null; autoReleaseAt?: string | null } | null
  evidence?: { durable?: unknown; liveStatus?: string | null; lastObservedAt?: string | null } | null
  attention?: { categories?: string[]; requiresAction?: boolean | null } | null
  nextAction?: { kind?: string | null } | null
  stage?: { activity?: string | null; observedAt?: string | number | null } | null
}

export type RawWorker = {
  dispatchId: string
  taskId?: string
  state: string
  outcome?: string | null
  liveness?: string | null
  agent?: string | null
  terminal?: string | null
  terminalState?: string | null
  workspace?: string | null
  host?: string | null
  startedAt?: number | null
  /** Present on `worker-list --full --json`; absent on older CLIs. */
  runId?: string | null
  workerState?: string | null
  dispatchStatus?: string | null
  retainedReason?: string | null
  autoReleaseAt?: string | null
  dispatchedAt?: string | null
  createdAt?: string | null
  projection?: RawWorkerProjection | null
  /** The session that created the dispatch, when a newer `worker-list` already carries it (forward-compat). */
  creatorOrcaSessionId?: string | null
  creator_orca_session_id?: string | null
}

/**
 * The authoritative activity Orca's daemon projects on a worker row, lower-cased. `done` is the only
 * value that pins a worker as an already-exited, parked terminal; `undefined` (an older CLI) and every
 * other value fall back to the legacy `liveness`+`state` reading, so a genuinely running worker is
 * never hidden.
 */
export function stageActivityOf(raw: RawWorker | null | undefined): string | null {
  const a = raw?.projection?.stage?.activity
  return typeof a === 'string' ? a.trim().toLowerCase() : null
}

/** True only when Orca explicitly projects `stage.activity === 'done'` (a finished, parked worker). */
export function isFinishedParkedWorker(raw: RawWorker | null | undefined): boolean {
  return stageActivityOf(raw) === 'done'
}

export type RawWorkerShow = {
  dispatch?: {
    id?: string
    taskId?: string
    status?: string | null
    progressNote?: string | null
    dispatchedAt?: string | null
    completedAt?: string | null
    /** The dispatch this one continues (a `--follow-up-of` run reuses the predecessor terminal). */
    followUpOf?: string | null
    /** The dispatch that follows this one (`--follow-up-of`), when a newer CLI reports it. */
    followedBy?: string | null
    /** The dispatch this one retries (`--retry-of`). */
    retryOfDispatchId?: string | null
    /** `structured-agent-session-<sessionId>:…`, present even when `effects` names the pane only. */
    assigneePaneKey?: string | null
    /** `structured:<sessionId>` for a structured agent session. */
    processIncarnation?: string | null
    /** The real heartbeat of a reused terminal, which `worker-list` does not report. */
    lastHeartbeatAt?: string | number | null
    progressUpdatedAt?: string | number | null
  }
  worker?: {
    dispatchId?: string
    state?: string | null
    worktreeId?: string | null
    agentTerminalHandle?: string | null
    effects?: { kind?: string; sessionId?: string | null; id?: string | null }[] | null
    /** The worker's own launch parameters, including the repo it was created against. */
    startOptions?: {
      repo?: string | null
      resolvedWorktreeId?: string | null
      /** Orca 1.4.326+ carries the resolved agent/model/effort here. */
      launch?: {
        effective?: { agent?: string | null; model?: string | null; effort?: string | null } | null
      } | null
      /** Orca's admitted runtime summary, another real carrier of the model/effort. */
      runtime?: { source?: string | null; model?: string | null; effort?: string | null } | null
    } | null
  }
  /**
   * Orca's read-only projection. A succeeded worker whose terminal a follow-up dispatch took over
   * reports `liveness.reason='handed_on'` and `resource.state='transferred'` here — the only place
   * the handoff is visible: `worker-list` carries neither field. `workspace.id` names the repo a
   * dispatch that left `worker-list` still runs in.
   */
  projection?: {
    /** The provider/model Orca projects for the dispatch; null for terminal-reusing dispatches. */
    provider?: { id?: string | null; model?: string | null } | null
    workspace?: { id?: string | null } | null
    liveness?: { verdict?: string | null; reason?: string | null; observedAt?: string | number | null } | null
    resource?: { state?: string | null; terminalState?: string | null } | null
    /** The last observation behind the projection: real activity even when the chat stays quiet. */
    evidence?: { lastObservedAt?: string | number | null } | null
    stage?: { activity?: string | null; observedAt?: string | number | null } | null
  } | null
  /** The terminal resource, whose `worktreeId` names the worktree the worker runs in. */
  terminalResource?: { worktreeId?: string | null } | null
  /** Legacy pre-1.4.326 shape: the launch block carried the resolved agent and model. */
  launch?: {
    effective?: { agent?: string | null; model?: string | null }
  } | null
  /** Non-null when a follow-up dispatch took over this worker's terminal. */
  handedOnTo?: string | null
  /** `worker-show --full`'s own addressability answer; absent on older CLIs. */
  observation?: {
    status?: string | null
    exactWorker?: boolean | null
    addressable?: boolean | null
    agentWait?: unknown
  } | null
}

/**
 * Resolve the model a `worker-show --full` detail reports. Orca 1.4.326 nests it at
 * `worker.startOptions.launch.effective.model`; older CLIs used the top-level
 * `launch.effective.model`, and terminal-reusing dispatches may only carry
 * `worker.startOptions.runtime.model` or `projection.provider.model`.
 */
export function workerModelOf(detail: RawWorkerShow | null | undefined): string | null {
  const candidates = [
    detail?.worker?.startOptions?.launch?.effective?.model,
    detail?.worker?.startOptions?.runtime?.model,
    detail?.projection?.provider?.model,
    detail?.launch?.effective?.model,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim()
  }
  return null
}

export type RawAgent = {
  orcaSessionId: string
  /** The agent's terminal pane, when Orca reports one; the prompt hook matches it as a terminal. */
  paneKey?: string | null
  kind?: string | null
  agent?: string | null
  state: string
  worktreeId?: string | null
  workspace?: string | null
  hostId?: string | null
  title?: string | null
  updatedAt?: number | null
}

export type RawInboxMessage = {
  id: string
  from_handle?: string | null
  to_handle?: string | null
  subject?: string | null
  body?: string | null
  type?: string | null
  thread_id?: string | null
  created_at?: string | null
  read?: number | null
  run_id?: string | null
  payload?: unknown
}

/** One row of an orchestrator bot's read-only `memory/session-bindings.md` table (legacy 1:1 or new 1:N). */
export type BindingRow = {
  sessionId: string
  status?: string
  targetAddress?: string
  targetChatId?: string
  subject?: string
  note?: string
  /** The 1:N branch's bot name, from the `target_bot` column. */
  targetBot?: string
  /** Whether this branch is the orchestrator's current focus (bound `is_active_focus`). */
  isActiveFocus?: boolean
  /** The branch's short role/topic, from the `role_topic` column. */
  roleTopic?: string
  /** The branch's one-line latest status/pending summary, from the `current_action` column. */
  currentAction?: string
  /** Persisted delivery evidence (epoch ms) carried down to the graph; absent on legacy rows. */
  deliveredAt?: number
  /** The id of the delivery回传 message, absent on legacy rows. */
  deliveredMessageId?: string
  /** Its normalised message type, absent on legacy rows. */
  deliveredKind?: string
  /** The branch's last update stamp, from the `updated_at` column. */
  updatedAt?: string
}

export type GitProbe = {
  path: string
  isRepo: boolean
  branch: string | null
  hasUpstream: boolean
  aheadCount: number
  isDirty: boolean
  changedFiles: ChangedFile[]
  /** True when the folder is gone from disk (ENOENT): a ghost reclaimed externally, not a Git error. */
  missing?: boolean
  error?: string
}

export type FocusedWorkspace = {
  workspaceId?: string
  path?: string | null
  branch?: string | null
  displayName?: string | null
}

// --- raw terminal topology shapes -----------------------------------------------------------
// `orca terminal list --include-visual-layouts --json` returns flat terminal rows plus a nested
// `visualLayouts` tree per worktree: groups of tabs, each tab a pane layout of leaves.

export type RawVisualPane =
  | {
      type: 'terminal'
      handle: string
      tabId?: string
      leafId?: string
      title?: string | null
      paneTitle?: string | null
      connected?: boolean
      active?: boolean
    }
  | { type: 'pane-split'; direction?: string; first: RawVisualPane; second: RawVisualPane }

export type RawVisualTab = {
  tabId: string
  title?: string | null
  activeLeafId?: string | null
  panes?: RawVisualPane | null
}

export type RawVisualGroupNode =
  | { type: 'group'; groupId?: string | null; activeTabId?: string | null; tabs: RawVisualTab[] }
  | { type: 'split'; direction?: string; first: RawVisualGroupNode; second: RawVisualGroupNode; ratio?: number }

export type RawVisualLayout = {
  worktreeId: string
  worktreePath?: string
  root: RawVisualGroupNode
}

export type RawTerminalRow = {
  handle: string
  tabId?: string
  leafId?: string
  worktreeId?: string
  title?: string | null
  orcaSessionId?: string | null
  sessionId?: string | null
  agentType?: string | null
}

export type RawTerminalTopology = {
  terminals: RawTerminalRow[]
  visualLayouts: RawVisualLayout[]
}

/* --- v0.9.0 Wave 1 shared contracts (T0, Refs #27) ---------------------------------------
 * Pure data / RPC / HTTP contracts locked here so the downstream backend (#28), desktop (#29) and
 * mobile (#30) tickets only ever edit their own mock files. Every new field is optional, so old
 * snapshots and persisted rows deserialize unchanged (zero-migration).
 */

/**
 * The on-demand needs-you context payload (question card + real-time Markdown explanation).
 *
 * This DTO is fetched only when the person opens the card — it is NEVER carried in the 15s wire
 * snapshot (that snapshot must stay under the 200KiB cap; a full Markdown transcript would blow it).
 *
 * Request contract:
 * - Desktop RPC: `taskflow.getNeedsYouContext({ chatId, decisionId?, itemNumber?, source?, limit? })`.
 * - Mobile HTTP: `GET /api/chat/:chatId/needs-you-context?source=orchestrator|downstream&limit=N&decisionId=...`
 *   (`source` and `limit` decide whose original words to pull — the orchestrator's own dialogue or the
 *   downstream bot that asked — and how many earlier entries to expand).
 */
export type NeedsYouContextRequest = {
  chatId: string
  decisionId?: string
  itemNumber?: number
  /** Whose original dialogue to explain: the orchestrator root, or the downstream bot that asked. */
  source?: 'orchestrator' | 'downstream'
  /** How many explanation entries to return (expand earlier dialogue); the server clamps it. */
  limit?: number
  /**
   * Ask for the structured orchestrator brief (latest reply burst + waiting state) in addition to the
   * flat explanation. Only honored when `source` is `orchestrator` (or omitted). Backward compatible.
   */
  includeOrchestratorBrief?: boolean
  /** Ask for the paginated earlier dialogue (`earlierEntries`). */
  includeEarlier?: boolean
  /** Positional cursor: only earlier entries whose raw `index` is strictly below this are paged in. */
  earlierBeforeIndex?: number
  /** Anchor cursor `<index>:<fingerprint>` for window-drift-safe pagination; preferred over `earlierBeforeIndex`. */
  earlierBeforeAnchor?: string
  /** Page size for `earlierEntries`; clamped to `1..50` server-side. */
  earlierLimit?: number
}

/** Who is speaking in the needs-you explanation: a bot, the owner, a plugin, a worker, a run, or unknown. */
export type NeedsYouSpeakerKind = 'bot' | 'owner' | 'plugin' | 'worker' | 'run' | 'unknown'

/** One hop in the needs-you source chain: who originated the message and who relayed it. */
export type NeedsYouSourceHop = {
  role: 'originator' | 'relay'
  kind: NeedsYouSpeakerKind
  botName?: string
  botId?: string
  chatId?: string
}

/** One cleaned explanation entry with optional speaker/order metadata. */
export type NeedsYouExplanationEntry = {
  role: 'assistant' | 'user'
  markdown: string
  timestamp?: string
  index?: number
  speakerKind?: NeedsYouSpeakerKind
  speakerName?: string
  speakerBotId?: string
  isLatest?: boolean
  isCore?: boolean
}

/**
 * The structured "orchestrator brief" extracted from one `agent read` window: the latest burst of
 * assistant replies that answers the owner, whether the orchestrator is still waiting on the owner,
 * and a paginated slice of the earlier dialogue. Every new field is optional/back-compatible, so old
 * callers that never request it see no change.
 */
export interface OrchestratorBrief {
  /** Display name of the orchestrator bot (the source chat's bot), when resolvable. */
  botName?: string
  /** The latest assistant reply burst (正序 — never only the last sentence). */
  latestBurst: NeedsYouExplanationEntry[]
  /** True when the last real-owner message has no assistant reply after it (still awaiting the bot). */
  waitingForReply: boolean
  /** The owner's latest message that is still awaiting a reply (only in `waitingForReply` state). */
  latestUserMarkdown?: string
  /** Whether more earlier entries exist beyond the returned `earlierEntries` (or the current pool). */
  hasMoreEarlier: boolean
  /** Paginated earlier dialogue, returned only when `includeEarlier`/`earlierBeforeIndex` is set. */
  earlierEntries?: NeedsYouExplanationEntry[]
  /** Opaque `<index>:<fingerprint>` anchor of the oldest `earlierEntries` item for the next page. */
  earlierCursor?: string
  /** True when the anchored history window drifted and the anchor could no longer be located. */
  windowShifted?: boolean
  /** True when the CLI reported the read window was truncated (`read.limited === true`). */
  windowLimited: boolean
  /** Whether the addressed chat is already closed (read-only history). */
  closed: boolean
  /** Set to `no_readable_messages` when the window had no readable owner/assistant exchange. */
  emptyReason?: 'no_readable_messages'
  /** When agentRead failed for a scene-A review with open forms, the brief degrades to this message. */
  loadError?: string
}

export type NeedsYouContextResponse = {
  chatId: string
  /** Whether the addressed chat is already closed (read-only history). */
  closed?: boolean
  itemNumber?: number
  itemVersion?: number
  decisionId?: string
  items?: {
    itemNumber?: number
    itemVersion?: number
    decisionId?: string
    /**
     * Every matched decision id in stable sub-question order (populated only when >= 1 hit). One hit
     * keeps `decisionId` and `decisionIds: [id]`; >= 2 hits set `decisionIds` and leave
     * `decisionId` undefined so old single-field callers fail closed instead of closing one decision.
     */
    decisionIds?: string[]
    title: string
    ask: string
    /** Live item status at fetch time (e.g. `needs_you` / `in_progress`). */
    status?: string
    /**
     * The matching item's full question (`decisions/options/multi/gist/text/imageCount`), built from the
     * in-memory `lastItemsByBot` snapshot so the card needs ZERO extra `agent read`.
     */
    question?: MobileDecisionItemQuestion
    /** Matched open-decision context, else the item question gist. */
    coreSummary?: string
    /** Downstream originator → relay chain this item's decision came from. */
    sourceChain?: NeedsYouSourceHop[]
    downstreamChatId?: string
    downstreamBotName?: string
  }[]
  question: {
    text: string
    gist?: string
    decisions: {
      question: string
      options: { label: string; detail?: string; recommended?: boolean }[]
      multi?: boolean
    }[]
    imageCount: number
  }
  explanation: {
    source: 'orchestrator' | 'downstream'
    sourceChatId: string
    sourceBotName?: string
    entries: NeedsYouExplanationEntry[]
    hasMore: boolean
    fallbackContext?: string
    coreSummary?: string
    sourceChain?: NeedsYouSourceHop[]
  }
  downstreamChatId?: string
  downstreamBotName?: string
  /** Structured orchestrator brief (only present when `includeOrchestratorBrief` was requested). */
  orchestratorBrief?: OrchestratorBrief
  /**
   * Open stored decisions that do NOT match any answerable Item in this chat, so the desktop card can
   * render every independent decision without missing any (mirrors mobile `mobileGetChatDecision`'s
   * `storedDecisions`). Matching is one-to-one: a decision attached to an Item's `decisionId` is omitted
   * here so it is never shown twice.
   */
  storedDecisions?: MobileStoredDecision[]
}

/**
 * The `needs-you` 拍板 submission contract. Reuses the existing CAS/idempotency semantics: the caller
 * passes `itemVersion` / `decisionId` as the compare-and-set guard and `clientRequestId` as the
 * idempotency key, so a retried submit is a no-op and a stale one is rejected with a `conflict`.
 *
 * Request contract: desktop RPC `taskflow.answerNeedsYou({...})`; mobile HTTP `POST` mirrors it.
 */
export type AnswerNeedsYouRequest = {
  chatId: string
  itemNumber?: number
  itemVersion?: number
  decisionId?: string
  /** All bound decision ids for a merged multi-decision item, submitted together. */
  decisionIds?: string[]
  clientRequestId?: string
  /** Optional immediate interrupt (`--now`); omitted/false keeps the default queue behavior. */
  now?: boolean
  answers: { questionIndex: number; optionIndexes: number[]; text?: string; decisionId?: string }[]
}

export type AnswerNeedsYouResponse = {
  ok: boolean
  /** `item_changed`: the item advanced past `itemVersion`; `decision_closed`: already answered. */
  conflict?: 'item_changed' | 'decision_closed'
  error?: string
}

/** One target inside a batch answer: an Item (`itemNumber`+`itemVersion`) or a stored decision (`decisionId`). */
export type NeedsYouBatchEntry = {
  itemNumber?: number
  itemVersion?: number
  decisionId?: string
  /** All bound decision ids for a merged multi-decision item, submitted together. */
  decisionIds?: string[]
  /** Per-question independent answers; `optionIndexes: []` + non-empty `text` is a valid free-text answer. */
  answers: { questionIndex: number; optionIndexes: number[]; text?: string; decisionId?: string }[]
}

/**
 * The batch 拍板 submission contract. Reuses the single-submit CAS/idempotency semantics but validates
 * every entry atomically: all entries pass → exactly one message/agentSend; any conflict → zero sends.
 *
 * Desktop RPC: `taskflow.answerNeedsYouBatch`; mobile HTTP `POST /api/chat/:chatId/decision` with
 * `{ entries: [...] }`. The old single-object body still routes to `answerNeedsYou`.
 */
export type AnswerNeedsYouBatchRequest = {
  chatId: string
  entries: NeedsYouBatchEntry[]
  clientRequestId?: string
  /** Optional immediate interrupt (`--now`); omitted/false keeps the default queue behavior. */
  now?: boolean
}

/** One per-entry conflict in a rejected batch; `index` is its position in `entries`. */
export type NeedsYouBatchConflict = {
  index: number
  itemNumber?: number
  decisionId?: string
  code: 'item_changed' | 'decision_closed' | 'invalid_entry' | 'not_found'
  message: string
  currentVersion?: number
}

export type AnswerNeedsYouBatchResponse = {
  ok: boolean
  /** Number of entries that were sent in the single owner-answer message, when `ok`. */
  sent?: number
  /** Always `batch_conflict` when `ok` is false because one or more entries failed validation. */
  conflict?: 'batch_conflict'
  conflicts?: NeedsYouBatchConflict[]
  error?: string
}

/**
 * The read-only mobile worker-progress endpoint.
 *
 * Contract: `GET /api/worker/:dispatchId/transcript?limit=N` → a {@link WorkerTranscriptResponse}.
 * It is read-only and served to LAN/Tailscale phone browsers (NOT loopback-only): it reuses the
 * mobile board's Host/Origin/Sec-Fetch-Site checks, protocol-noise redaction, and clamps `limit ≤ 100`
 * with the same rate limiting, so a phone can watch a worker's progress without any write surface.
 */
export type WorkerApprovalResponse = {
  ok: boolean
  dispatchId?: string
  approvalId?: string | null
  error?: string
  message?: string
}

/** Deny one explicit permission request with a reason; never stops the Worker or allows it. */
export type DenyWorkerApprovalRequest = {
  dispatchId?: string
  approvalId: string
  reason: string
}

export type DenyWorkerApprovalResponse = {
  ok: boolean
  dispatchId?: string
  approvalId?: string
  message?: string
  error?: string
}

export type WorkerTranscriptRequest = {
  dispatchId: string
  limit?: number
}

export type WorkerTranscriptResponse = {
  dispatchId: string
  title?: string
  ownerBotName?: string
  ownerChatId?: string
  status: { state: string; active: boolean; elapsedMs?: number; agent?: string; model?: string }
  entries: {
    kind: 'message' | 'tool'
    role?: 'assistant' | 'user' | 'system'
    text?: string
    label?: string
    timestamp?: string
    /** Approval prompt id when this entry belongs to a permission request. */
    approvalId?: string
    /** Tool-result entries carry the upstream error flag so the phone can style failures. */
    isError?: boolean
  }[]
  /** True when `limit` cut the transcript; the caller can raise `limit` (capped at 100) to expand. */
  truncated: boolean
}

/*
 * The raw bot-avatar byte endpoint.
 *
 * Contract: `GET /api/avatar/:botId?v=<fingerprint>` returns raw `image/*` bytes with
 * `ETag: "<fingerprint>"` and `Cache-Control: public, max-age=31536000, immutable`. The 15s snapshot
 * only ever carries the lightweight {@link BotAvatarRef} — image bytes (or base64) are NEVER inlined.
 * Desktop pulls the same bytes via `taskflow.getAvatar`.
 */

/*
 * 共享 Markdown 渲染器冻结约定（跨端唯一，Issue #27 item 8）
 *
 * `plugins/task-flow/src/mobile/markdown.js` 冻结为跨端唯一的安全 Markdown 渲染器：纯 JS、零依赖、
 * 先转义后组装（escape-then-assemble）、仅放行 http/https/mailto 协议、XSS fail-closed。
 * 桌面 `editor/` 必须通过 `import '../mobile/markdown.js'` 只读复用该文件，**不迁移、不复制**，
 * 以避免双端渲染逻辑分叉；明暗主题与双端样式各自独立维护，不进此模块。
 */

declare module 'orca' {
  interface PluginRequests {
    'taskflow.getSnapshot': {
      input: { selectedChatId?: string; refresh?: boolean } | undefined
      output: Snapshot
    }
    'taskflow.heartbeat': {
      input: Record<string, never> | undefined
      output: { ok: true; signature: string | null; generatedAt: string }
    }
    'taskflow.getAvatar': {
      input: { botId: string }
      output: { dataUrl: string | null; fingerprint: string | null }
    }
    'taskflow.selectChat': {
      input: { chatId: string | null }
      output: { ok: true; focus: FocusResult }
    }
    'taskflow.saveSettings': {
      input: Partial<SettingsView>
      output: { ok: true; settings: SettingsView; warnings: string[] }
    }
    'taskflow.moveCard': {
      input: { cardId: string; toLane: LaneId }
      output: {
        ok: true
        lane: LaneId
        requiresInspection: boolean
        inspection?: CloseoutInspection
      }
    }
    'taskflow.inspectCleanup': {
      input: { cardId: string }
      output: CloseoutInspection
    }
    'taskflow.executeCleanup': {
      input: CleanupRequest
      output: CleanupOutcome
    }
    'taskflow.retryCloseChats': {
      input: { cardId: string }
      output: { ok: boolean; message: string; cleanupState: CleanupState; cleanupMessage?: string }
    }
    'taskflow.openNode': {
      input: { chatId?: string; botId?: string }
      output: { ok: boolean; message: string }
    }
    'taskflow.openBoard': {
      input: Record<string, never> | undefined
      output: { ok: boolean; message: string }
    }
    'taskflow.archiveCard': {
      input: { cardId: string; archived: boolean }
      output: { ok: true }
    }
    'taskflow.clearStaleBinding': {
      input: { chatId: string; targetChatId?: string }
      output: { ok: boolean; message: string }
    }
    'taskflow.runWatchdogNow': {
      input: Record<string, never> | undefined
      output: { ok: boolean; message: string; scannedAt: number; watchdog: WatchdogView }
    }
    'taskflow.triggerWatchdogAction': {
      input: { alertId: string }
      output: { ok: boolean; message: string; watchdog: WatchdogView }
    }
    'taskflow.ignoreWatchdogAlert': {
      /** `hours` is the 24h temporary ignore; `permanent` hides it until its state signature changes. */
      input: { alertId: string; hours?: number; permanent?: boolean }
      output: { ok: boolean; message: string; watchdog: WatchdogView }
    }
    'taskflow.restoreWatchdogIgnored': {
      /** With `alertId`: undo one toast「撤销」; without it: restore every permanently ignored alert. */
      input: { alertId?: string } | undefined
      output: { ok: boolean; restoredCount: number; watchdog: WatchdogView; message?: string }
    }
    'taskflow.delegateWatchdogToOrchestrator': {
      input: { alertId: string }
      output: { ok: boolean; message: string; newChatId?: string | null; watchdog: WatchdogView }
    }
    'taskflow.focusNode': {
      input: { nodeId: string; focusTarget?: FocusTarget }
      output: { ok: boolean; message: string; highlightedNodeId: string | null }
    }
    'taskflow.createTodo': {
      input: { title: string; description?: string; targetBot?: string; project?: TodoProjectBinding | null }
      output: { ok: boolean; todo?: LocalTodo; message?: string }
    }
    'taskflow.updateTodo': {
      input: {
        id: string
        title?: string
        description?: string
        targetBot?: string
        /** `null` clears the binding; `undefined` keeps the existing one. */
        project?: TodoProjectBinding | null
      }
      output: { ok: boolean; todo?: LocalTodo; message?: string }
    }
    'taskflow.deleteTodo': {
      input: { id: string }
      output: { ok: boolean; message?: string }
    }
    'taskflow.startTodo': {
      input: { id: string }
      output: { ok: boolean; message: string; newChatId?: string | null }
    }
    'taskflow.listAgentClis': {
      input: { fast?: boolean; refresh?: boolean } | undefined
      output: ListAgentClisResult
    }
    'taskflow.runAgentCliAction': {
      input: { cliId: string; action?: 'install' | 'update' }
      output: AgentCliRunResult
    }
    'taskflow.cancelAgentCliAction': {
      input: { runId?: string; cliId?: string }
      output: { ok: boolean; message: string; runId?: string }
    }
    /** On-demand needs-you context (never part of the 15s snapshot). See NeedsYouContextRequest. */
    'taskflow.getNeedsYouContext': {
      input: NeedsYouContextRequest
      output: NeedsYouContextResponse
    }
    /** needs-you 拍板 submit, reusing CAS/idempotency. See AnswerNeedsYouRequest. */
    'taskflow.answerNeedsYou': {
      input: AnswerNeedsYouRequest
      output: AnswerNeedsYouResponse
    }
    /** needs-you 批量拍板 submit, atomically validating every entry. See AnswerNeedsYouBatchRequest. */
    'taskflow.answerNeedsYouBatch': {
      input: AnswerNeedsYouBatchRequest
      output: AnswerNeedsYouBatchResponse
    }
    /** On-demand per-Worker approval info lookup (in-memory / read-only, never in Snapshot). */
    'taskflow.getWorkerApproval': {
      input: { dispatchId: string }
      output: WorkerApprovalResponse
    }
    /** Reject one explicit permission request with a reason; never stops the Worker or allows it. */
    'taskflow.denyWorkerApproval': {
      input: DenyWorkerApprovalRequest
      output: DenyWorkerApprovalResponse
    }
    /** Worker 集中路由：读取当前正本与 revision（桌面回环专用）。 */
    'taskflow.getWorkerRoutes': {
      input: Record<string, never> | undefined
      output: GetWorkerRoutesResult
    }
    /** Worker 集中路由：查询本机已安装 Agent（含探测来源/新鲜度）。 */
    'taskflow.listRouteAgents': {
      input: { refresh?: boolean } | undefined
      output: ListRouteAgentsResult
    }
    /** Worker 集中路由：查询某 Agent 的模型与真实 efforts（按工作区可隔离）。 */
    'taskflow.listRouteModels': {
      input: ListRouteModelsInput
      output: ListRouteModelsResult
    }
    /** Worker 集中路由：逐条本机可用性列表（面板徽标用，只读；可选工作区作用域）。 */
    'taskflow.listWorkerRoutes': {
      input: { worktree?: string } | undefined
      output: WorkerRouteListResult
    }
    /** Worker 集中路由：导入/保存前 dry-run 预检（diff + 逐条本机校验，不写盘）。 */
    'taskflow.previewWorkerRoutes': {
      input: PreviewWorkerRoutesInput
      output: PreviewWorkerRoutesResult
    }
    /** Worker 集中路由：带 expectedRevision 的原子保存（冲突返回 409 语义并保留草稿）。 */
    'taskflow.saveWorkerRoutes': {
      input: SaveWorkerRoutesInput
      output: SaveWorkerRoutesResult
    }
  }

  interface PluginPanelEvents {
    'taskflow.snapshot': Snapshot
    'taskflow.cleanupProgress': {
      cardId: string
      cleanupState: CleanupState
      message: string
    }
    'taskflow.agentCliProgress': AgentCliProgress
  }
}

/* --- Mobile web board (v0.8.0) ----------------------------------------------------------- */

export type MobileToolPill = { name: string; state: string }

/** One normalized chat entry for GET /api/chat/:chatId/messages. */
export type MobileChatEntry =
  | { kind: 'message'; role: 'assistant' | 'user' | 'system'; text: string }
  | { kind: 'tools'; count: number; tools: MobileToolPill[] }
  | { kind: 'approval' | 'question'; text: string; pending?: boolean; approvalId?: string }

export type MobileDecisionOption = { label: string; detail?: string; recommended?: boolean }

export type MobileDecisionQuestion = {
  question: string
  options: MobileDecisionOption[]
  multi?: boolean
  /** The decision id bound to this exact sub-question. */
  decisionId?: string
  /** This sub-question's own decision context summary, decoupled from the item's `coreSummary`. */
  context?: string
}

export type MobileDecisionItemQuestion = {
  text?: string
  gist?: string
  decisions: MobileDecisionQuestion[]
  imageCount?: number
}

export type MobileDecisionItem = {
  number: number
  title: string
  status: string
  version: number
  question: MobileDecisionItemQuestion | null
  /** Matched open decision id, so the card submits it as-is. */
  decisionId?: string
  /**
   * Every matched decision id in stable sub-question order (populated only when >= 1 hit). One hit
   * keeps `decisionId` and `decisionIds: [id]`; >= 2 hits set `decisionIds` and leave
   * `decisionId` undefined so old single-field callers fail closed instead of closing one decision.
   */
  decisionIds?: string[]
  /** Matched open-decision context, else the item question gist. */
  coreSummary?: string
  /** Downstream originator → relay chain this decision came from. */
  sourceChain?: NeedsYouSourceHop[]
  downstreamChatId?: string
  downstreamBotName?: string
}

export type MobileStoredDecision = {
  decisionId: string
  ask: string
  options: MobileDecisionOption[]
  multi: boolean
  context?: string
  status: 'open' | 'resolved' | 'dismissed'
  answer?: string
  /** Dismissal audit fields (present only while `status === 'dismissed'`). */
  dismissedAt?: number
  dismissReason?: string
  dismissNotified?: boolean
}

/** The message marker that starts every deterministic owner-answer submission from the mobile board. */
export const OWNER_ANSWER_MARKER = '[task-flow:owner-answer]'
/** The idempotency marker of the protocol block appended to owner-answer messages. */
export const OWNER_ANSWER_PROTOCOL_MARKER = '[task-flow:owner-answer-protocol:v1]'
/** The plugin release version used for static asset version substitution. */
export const TASK_FLOW_VERSION = '0.18.4'

export const PROTOCOL_MARKER = '[task-flow-protocol:v1]'
export const CLEANUP_MARKER = '[task-flow:cleanup]'
/** Every subject marker a cleanup dispatch may carry; prompt-hook recognises all of them. */
export const CLEANUP_SUBJECT_MARKERS = ['[上游清理]', '[小秘书清理]', '[task-flow:cleanup]', '[orchestrator:cleanup]'] as const
/** Marks the one-time finish-line handoff that asks the secretary to drop every binding row. */
export const UNBIND_MARKER = '[task-flow:unbind]'
/** Marks the single-command correction sent to a downstream bot that built a needs-you item itself. */
export const DOWNGRADE_MARKER = '[task-flow:downgrade]'
/** Marks a structured handoff carrying a decision payload. */
export const DECISION_MARKER = '[task-flow:decision]'
/** Marks a structured downstream → orchestrator report relayed by `taskflow_report`. */
export const REPORT_MARKER = '[task-flow:report]'
/** Marks the structured self-healing instruction the watchdog mails the orchestrator bot. */
export const WATCHDOG_MARKER = '[task-flow:watchdog]'
/** Marks the single escalation the watchdog mails once an alert trips its breaker or is a red line. */
export const WATCHDOG_ESCALATE_MARKER = '[task-flow:escalate]'
/** Marks the three-line state-reminder appended to a downstream reply the orchestrator bot receives. */
export const ORCHESTRATOR_STATE_MARKER = '[task-flow-orchestrator-state:v1]'
/** Marks the block this plugin injected into a cleanup dispatch (the marker above is the sender's). */
export const CLEANUP_PROTOCOL_MARKER = '[task-flow-protocol:v1:cleanup]'
/**
 * Strips any handle spelling (`orca_session_id:`, `session:`, `chat:`) down to the bare chat id, so
 * the targeted return command names exactly one chat.
 */
function bareChatId(handle: string): string {
  return String(handle ?? '')
    .trim()
    .toLowerCase()
    .replace(/^orca_session_id:/, '')
    .replace(/^session:/, '')
    .replace(/^chat:/, '')
}

/** Public alias of {@link bareChatId} for WP1/WP2 reuse; behaviour unchanged. */
export const normalizeChatHandle = bareChatId

/** Maximum persisted per-card orphan-cleanup sent markers kept by the shared normalizer/budget pass. */
export const MAX_ORPHAN_CLEANUP_MARKERS = 16
const ORPHAN_CLEANUP_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * The single shared normalizer for `cleanup.orphanCleanupSentAt` markers (load sanitizer, cleanup
 * orchestrator, and cards-shard budget trimming). It rejects dangerous keys / path-like or overlong
 * keys, folds chat handles to their canonical id, keeps the newest timestamp for duplicates, and
 * retains at most the newest {@link MAX_ORPHAN_CLEANUP_MARKERS} entries.
 */
export function normalizeOrphanCleanupSentAt(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const newest = new Map<string, number>()
  for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof rawKey !== 'string') continue
    const trimmed = rawKey.trim()
    const lower = trimmed.toLowerCase()
    if (
      trimmed.length === 0 ||
      trimmed.length > 256 ||
      ORPHAN_CLEANUP_FORBIDDEN_KEYS.has(lower) ||
      /[\\/\s]/.test(trimmed)
    ) {
      continue
    }
    const key = normalizeChatHandle(trimmed)
    if (
      key.length === 0 ||
      key.length > 256 ||
      ORPHAN_CLEANUP_FORBIDDEN_KEYS.has(key) ||
      /[\\/\s]/.test(key)
    ) {
      continue
    }
    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) continue
    const sentAt = Math.floor(rawValue)
    if (sentAt <= 0) continue
    const previous = newest.get(key)
    if (previous === undefined || sentAt > previous) newest.set(key, sentAt)
  }
  return Object.fromEntries(
    [...newest.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, MAX_ORPHAN_CLEANUP_MARKERS),
  )
}

/** The minimum shape a message must expose to be judged a directional return handoff. */
type ReturnHandoffLike = {
  type?: string | null
  from_handle?: string | null
  to_handle?: string | null
  reply_to?: string | null
}

/**
 * True only for a downstream-session → orchestrator direction `handoff`: normalised `type` is
 * `handoff`, both `from` and `to` are non-empty distinct resolvable chat ids, and `to` (bare id) is
 * in `orchestratorChatIds`. Dispatch/cleanup handoffs (orchestrator → downstream) return false.
 */
export function isReturnHandoffMessage(msg: ReturnHandoffLike, orchestratorChatIds: ReadonlySet<string>): boolean {
  if (String(msg.type ?? '').trim().toLowerCase() !== 'handoff') return false
  const from = bareChatId(msg.from_handle ?? '')
  const to = bareChatId(msg.to_handle ?? '')
  if (!from || !to || from === to) return false
  return orchestratorChatIds.has(to)
}

/**
 * The single canonical deterministic 定向回传 command a downstream bot runs to send its result back
 * to the original orchestrator session. `reply` is never used here: the plugin sender has no inbox,
 * so `orca orchestration reply` fails with `terminal_not_found`. `sessionId` is the orchestrator chat
 * id in whatever handle spelling the plugin received; its prefix is stripped so the target is exact.
 */
export function buildReturnCommand(sessionId: string): string {
  const target = bareChatId(sessionId) || '<编排会话chatId>'
  return `orca orchestration send --to orca_session_id:${target} --type handoff --subject '<结论>' --body '<正文>'`
}

/**
 * Hard total-body cap for dispatch/answerDecision MCP handoffs, measured in UTF-16 code units
 * (`String.length`), consistent with the Orca handoff payload contract and existing MCP field caps.
 */
export const MAX_HANDOFF_BODY_CHARS = 8000

/** Marker of the canonical dispatch-head return/no-reply guidance. */
const RETURN_HINT_MARKER = '【回传与勿回复（先读）】'

/**
 * The single canonical no-inbox rule shared by every return-guidance surface (dispatch head,
 * prompt-hook protocol/cleanup blocks, cleanup handoff bodies). A plugin sender has no inbox, so
 * `orca orchestration reply` fails with `terminal_not_found`.
 */
export const PLUGIN_NO_REPLY_RULE =
  '若来信方为 plugin:task-flow（无收件箱），请勿对本来信调用 orca orchestration reply，否则会报 terminal_not_found。'

/**
 * The single source of the return-path rules: `taskflow_report` first, the targeted `send --to`
 * command only when the tool is unavailable, and never `reply` to a plugin sender. `head` renders
 * the compact dispatch-head header (with chatId discovery); the default renders the protocol-block
 * clause.
 */
export function buildReturnGuidance(sessionId: string, options: { head?: boolean } = {}): string {
  const target = bareChatId(sessionId) || '<编排会话chatId>'
  if (options.head) {
    return [
      `${RETURN_HINT_MARKER}优先调用 MCP 工具 taskflow_report(sessionId='${target}', chatId='<本会话 chatId>', body, subject?, kind?, notify?)：由插件代发并原子更新看板；kind 取 progress/final/blocked，progress 默认不唤醒（notify=true 唤醒），final/blocked 恒唤醒。`,
      'chatId 优先读环境变量 ORCA_AGENT_SESSION_ID，取不到时运行 orca bot chats --json 核对。仅当 MCP 工具不可用时，才降级执行定向回传：',
      buildReturnCommand(sessionId),
      `（多行用 --body-file <文件>。）${PLUGIN_NO_REPLY_RULE}`,
    ].join('\n')
  }
  return `回传统一优先调用 MCP 工具 taskflow_report(sessionId, chatId, body, subject?, kind?)（kind 取 progress/final/blocked），由插件代发并原子更新看板；仅当工具不可用时降级定向回传：${buildReturnCommand(sessionId)}（多行用 --body-file <文件>）；${PLUGIN_NO_REPLY_RULE}`
}

/**
 * The compact header prepended to a downstream dispatch / decision-answer handoff. It stays at the
 * very head of the body so Orca's long-message tail truncation can never cut off the return path.
 * It prefers the deterministic `taskflow_report` MCP tool, explains how to obtain the current chat
 * id (`ORCA_AGENT_SESSION_ID` or `orca bot chats`), and keeps the exact targeted fallback command.
 * Its return/no-reply clauses come from {@link buildReturnGuidance} so the two surfaces cannot drift.
 */
export function buildReturnCommandHint(sessionId: string): string {
  return buildReturnGuidance(sessionId, { head: true })
}

/**
 * Appended to plugin mail whose orchestrator session is not known at send time (watchdog mail, a
 * todo start that is itself creating the orchestrator chat). It never fabricates a session id and
 * never tells the recipient to `reply` (that fails with `terminal_not_found`); callers that know
 * the orchestrator session append {@link buildReturnCommandHint}.
 */
export const NO_REPLY_HINT =
  '（提示：本消息由 task-flow 看板以插件身份代用户发出，发件方无收件箱；请勿对本来信调用 orca orchestration reply，否则会报 terminal_not_found。）'

/* --- v0.10.0 cleanup / legacy-window contracts (T0, Refs #40) ---------------------------
 * Every new field is optional so existing storage.json rows and 15s snapshots deserialize
 * unchanged (zero-migration). Names below are frozen: WP1..WP5 share these exact types and
 * action names instead of guessing each other's interfaces.
 */

/**
 * One downstream chat's cleanup progress shown on a card. `items` is capped at
 * {@link CLEANUP_PROGRESS_ITEMS_LIMIT} (20) inside the 15s snapshot; when there are more targets,
 * the snapshot keeps only the counts (`total`/`closed`/`pending`).
 */
export type CleanupProgress = {
  total: number
  closed: number
  pending: number
  /** Per-chat detail; at most {@link CLEANUP_PROGRESS_ITEMS_LIMIT} entries are sent. */
  items?: CleanupProgressItem[]
}

/** Hard cap on `CleanupProgress.items` inside a snapshot (guards the 200KiB snapshot budget). */
export const CLEANUP_PROGRESS_ITEMS_LIMIT = 20

export type CleanupProgressItem = {
  chatId: string
  botName?: string
  title?: string
  state: 'closed' | 'pending' | 'looking' | 'blocked' | 'manual' | 'quarantined'
  reasonText?: string
  retryable?: boolean
}

/** Per-target cleanup state machine states. */
export type CleanupTargetState =
  | 'pending'
  | 'scanning'
  | 'closing'
  | 'waiting_items'
  | 'retrying'
  | 'closed'
  | 'quarantined'
  | 'blocked_safety'

/** Slim per-target view fed into card-level convergence (shared by policy and runtime). */
export type CardConvergenceTarget = {
  chatId: string
  state: CleanupTargetState
  botName?: string
  title?: string
  lastReasonKind?: string
  lastReasonText?: string
}

/** Persisted per-chat cleanup state (stored under `StoredCardState.cleanup.targets[chatId]`). */
export type CleanupTargetRecord = {
  chatId: string
  botName?: string
  title?: string
  state: CleanupTargetState
  /** Number of bounded retries / cleanup attempts already performed for this target. */
  attempts?: number
  /** Epoch ms of the next allowed retry (backoff 30s / 90s / 180s). */
  nextRetryAt?: number
  /** Last refusal classification (CloseRefusalCategory or CloseReasonKind, as persisted). */
  lastReasonKind?: string
  /** Sanitised pure-Chinese reason line; never contains local paths or raw English errors. */
  lastReasonText?: string
  /** Open item ids still blocking this chat (used for the minimal targeted cleanup). */
  openItemIds?: string[]
  /** Sorted-unique fingerprint of the itemIds set last sent to this target. */
  cleanupItemFingerprint?: string
  /** Epoch ms of the last minimal-cleanup handoff actually sent to this target. */
  cleanupSentAt?: number
  /** Epoch ms the target was quarantined (stopped auto-retrying). */
  quarantinedAt?: number
  /** Discovered residual descendants require an explicit settled lastTurn before close/archive. */
  requiresSettledTurn?: boolean
}

/* --- Quarantined cleanup target reason kind -------------------------------------------- */

/** Refusal reason kind carried on a quarantined cleanup target (platform lock / open items / manual / unknown). */
export type CloseReasonKind = 'platform_locked' | 'blocked' | 'manual' | 'unknown'

/* --- Read-only close readiness (fail-safe unknown semantics) ---------------------------- */

/**
 * The read-only readiness probe result for one chat. `null` counts and `*Unknown` flags mean
 * **fail-safe unknown**: a probe failure is NEVER treated as `0`, so it can never make a chat look
 * clean enough to close or archive.
 */
export type ChatCloseReadiness = {
  chatId: string
  closed: boolean
  /** Open item count; `null` when the probe failed (see `itemsUnknown`). */
  openItemsCount: number | null
  /** True when the paged item probe failed or could not be parsed: never treated as 0. */
  itemsUnknown: boolean
  openItemIds?: string[]
  activeWorkerCount: number
  /** True when the chat has a running/waiting agent (from worktrees[].agents or agent list). */
  runningOrWaitingAgent: boolean
  /** Structured last-turn state; an open turn blocks even before the Agent snapshot catches up. */
  lastTurn?: RawChat['lastTurn']
  /** Open items in `needs-you` status: safety red line, never auto-closed. */
  pendingNeedsYouItemIds: string[]
  /** Inbound (`to_handle` only) unread count; `null` when the probe failed. */
  unreadCount: number | null
  /** True when the inbound inbox probe failed: never treated as 0. */
  unreadUnknown: boolean
}

/**
 * v0.10.0 refusal category. `looking` / `temporary` are recoverable (bounded retry); `open_items`
 * means precise item cleanup is needed; `hard_platform` / `manual` are quarantine candidates once
 * safety is clear; `safety` blocks archiving outright; `unknown` is an unclassified refusal.
 */
export type CloseRefusalCategory =
  | 'looking'
  | 'temporary'
  | 'open_items'
  | 'hard_platform'
  | 'safety'
  | 'manual'
  | 'unknown'

/* --- T0 Worker 集中路由共享契约（#51，Wave 1 前置票） -------------------------------------
 * 本段是 Worker 集中式动态模型路由的**唯一**正本契约。后续分片只引用这里的类型与纯函数，不得另起
 * 一套：
 * - A `plugins/task-flow/src/worker-routes-file.ts`     文件解析 / 文件锁 / revision / 原子写
 * - B `plugins/task-flow/src/worker-routes-probe.ts`    `orca agent installed` / `orca agent models` 探针
 * - C `plugins/task-flow/src/worker-routes-service.ts`  只读解析服务；两只只读工具接线进 `mcp.ts`
 * - D `runtime.ts`                                       五个桌面 RPC 与 `snapshot` 手机三字段接线
 * 各模块的函数签名作为内部接缝在 T0 报告中列明，避免把实现提前写进契约模块。
 */

/** worker-routes.json 的唯一 schema 版本；高于此版本视为未知版本，只读保护、禁止写入。 */
export const WORKER_ROUTES_SCHEMA_VERSION = 1

/** 本机正本文件名；固定放在 `<userData>/plugins-data/<pluginKey>/` 下，严格与 storage.json 隔离。 */
export const WORKER_ROUTES_FILE_NAME = 'worker-routes.json'
/** 同目录独占锁文件名（`worker-routes.json.lock`，以 `wx` 独占创建）。 */
export const WORKER_ROUTES_LOCK_FILE_NAME = 'worker-routes.json.lock'
/** 远端同步仓内的固定相对路径（只同步该文档本身，绝不含 storage.json / 看板会话）。 */
export const WORKER_ROUTES_SYNC_RELATIVE_PATH = 'task-flow/worker-routes.json'

/** 单条语义路由规则：`agent` 必填，`model` / `effort` 可选；`effort` 仅在 `model` 存在时合法。 */
export type WorkerRouteProfile = {
  agent: string
  /** 允许含斜杠的合法模型 ID（如 `provider/group/model`），原样保留。 */
  model?: string
  /** 严格依赖 `model`；`model` 留空时规范为省略。 */
  effort?: string
}

/** worker-routes.json 的 v1 文档；`profiles` 恰含一条 `default`，其余 profile 按键精确匹配。 */
export type WorkerRoutesDocument = {
  schemaVersion: typeof WORKER_ROUTES_SCHEMA_VERSION
  profiles: Record<string, WorkerRouteProfile>
}

/**
 * v1 合成样例（公开仓库唯一允许的示例值，全部为中性的假值，绝非真实私人代理 / 模型 / 业务
 * Profile）。规范字节即 {@link WORKER_ROUTES_V1_EXAMPLE_JSON}，其 SHA-256 见
 * {@link WORKER_ROUTES_V1_EXAMPLE_REVISION}，供 task-flow 与 bot-sync 做同一份兼容测试。
 */
export const WORKER_ROUTES_V1_EXAMPLE: WorkerRoutesDocument = {
  schemaVersion: 1,
  profiles: {
    default: { agent: 'example' },
    review: { agent: 'example', model: 'provider/model', effort: 'high' },
  },
}

/** 规范 JSON 文本（紧凑、键序稳定）；跨插件兼容测试与锁内比对都以它为准绳字节。 */
export const WORKER_ROUTES_V1_EXAMPLE_JSON = JSON.stringify(WORKER_ROUTES_V1_EXAMPLE)

/**
 * `read` 返回的 `revision` 是原文件**精确字节**的小写十六进制 SHA-256（64 位）。文件缺失时用
 * 独立标记 {@link WORKER_ROUTES_REVISION_ABSENT}，绝不与任何真实摘要混淆。
 */
export const WORKER_ROUTES_REVISION_ABSENT = 'absent'

/** {@link WORKER_ROUTES_V1_EXAMPLE_JSON} 的规范 SHA-256（冻结的跨插件兼容向量）。 */
export const WORKER_ROUTES_V1_EXAMPLE_REVISION =
  '51ed7fb39958423b7cee8067f582fc031f786d20a58e6ad6bc1a0250196fc25b'

export type WorkerRoutesRevision = string

/** 是否为本机「文件缺失」这一独立 revision 标记（区别于任意真实摘要）。 */
export function isAbsentWorkerRoutesRevision(revision: string): boolean {
  return revision === WORKER_ROUTES_REVISION_ABSENT
}

/** 锁的有限等待与轮询上限：超时即失败，绝不无限自旋。 */
export const WORKER_ROUTES_LOCK_WAIT_MS = 2000
export const WORKER_ROUTES_LOCK_RETRY_MS = 25

/**
 * `worker-routes.json.lock` 的锁记录（以 `wx` 独占创建时写入的 JSON）。`pid` + `host` 定位唯一
 * 持有者，`token` 防止 pid 复用误判；只有**同机**且记录的 pid 已确认退出时才允许回收陈锁。
 */
export type WorkerRoutesLockRecord = {
  pid: number
  host: string
  token: string
  acquiredAt: number
  /** 持有方用途，仅用于诊断，不参与安全判定。 */
  actor?: 'desktop' | 'import' | 'sync' | 'mcp'
}

/** 校验一个已解析的锁记录结构合法（字段齐全、类型正确）。 */
export function isWorkerRoutesLockRecord(value: unknown): value is WorkerRoutesLockRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.pid === 'number' &&
    Number.isInteger(record.pid) &&
    record.pid > 0 &&
    typeof record.host === 'string' &&
    record.host.length > 0 &&
    typeof record.token === 'string' &&
    record.token.length > 0 &&
    typeof record.acquiredAt === 'number' &&
    Number.isFinite(record.acquiredAt)
  )
}

/**
 * 陈锁能否安全回收：**只有**同机且记录的 pid 已确认退出时为 true。跨机锁、活着的 pid、结构非法
 * 的记录一律不可回收（宁可有限等待后失败，也不抢别人正在写的锁）。
 */
export function canReclaimWorkerRoutesLock(
  record: WorkerRoutesLockRecord | null | undefined,
  context: { host: string; isPidAlive: (pid: number) => boolean },
): boolean {
  if (!record || !isWorkerRoutesLockRecord(record)) return false
  if (record.host !== context.host) return false
  return context.isPidAlive(record.pid) === false
}

/** 并发 / 容错测试向量：task-flow 与 bot-sync 必须逐条通过同一组场景，保证跨机兼容。 */
export type WorkerRoutesConcurrencyOutcome =
  | 'one_writer_wins_other_conflict'
  | 'stale_lock_not_reclaimed_while_alive'
  | 'stale_lock_reclaimed_after_holder_dead'
  | 'same_mtime_replace_visible_next_read'
  | 'write_failure_cleans_temp_and_lock'
  | 'corrupt_preserved_fallback_warns'
  | 'unsupported_version_readonly'
  | 'old_draft_rejected'

export type WorkerRoutesConcurrencyVector = {
  id: string
  outcome: WorkerRoutesConcurrencyOutcome
  description: string
}

export const WORKER_ROUTES_CONCURRENCY_VECTORS: readonly WorkerRoutesConcurrencyVector[] = [
  {
    id: 'concurrent-save-same-revision',
    outcome: 'one_writer_wins_other_conflict',
    description: '两个写方基于同一 expectedRevision 保存，仅先拿锁者成功，后到者 revision_mismatch 并保留草稿。',
  },
  {
    id: 'lock-held-by-live-holder',
    outcome: 'stale_lock_not_reclaimed_while_alive',
    description: '同机 pid 仍存活时不得回收其锁，有限等待后失败。',
  },
  {
    id: 'lock-from-dead-holder',
    outcome: 'stale_lock_reclaimed_after_holder_dead',
    description: '同机记录的 pid 已确认退出后方可回收陈锁并继续写。',
  },
  {
    id: 'hot-reload-same-mtime',
    outcome: 'same_mtime_replace_visible_next_read',
    description: '外部在相同 mtime 下替换内容，下一次查询 / 摘要按内容版本立即感知。',
  },
  {
    id: 'write-failure-cleanup',
    outcome: 'write_failure_cleans_temp_and_lock',
    description: '临时文件写入 / rename 失败时清理自有临时文件与锁，不残留脏锁。',
  },
  {
    id: 'corrupt-file',
    outcome: 'corrupt_preserved_fallback_warns',
    description: '文件损坏时保留原件，用最近有效内存副本（无则本机默认）并带告警。',
  },
  {
    id: 'unsupported-version',
    outcome: 'unsupported_version_readonly',
    description: 'schemaVersion 高于支持版本时保留原件且禁止写入。',
  },
  {
    id: 'old-draft',
    outcome: 'old_draft_rejected',
    description: '陈旧的导入 / 保存草稿因 expectedRevision 不符被拒写，不静默覆盖新配置。',
  },
] as const

/** 一条模型思考强度：真实 `efforts[].value`。`effortsKnown:false` 时列表为空且不得臆造档位。 */
export type RouteEffortOption = { value: string; label?: string }

/** 一个模型能力视图（本机探针或缓存）。 */
export type RouteModelView = {
  id: string
  name?: string
  efforts: RouteEffortOption[]
  effortsKnown: boolean
  isDefault?: boolean
}

/** 一个已安装 Agent 的视图。 */
export type RouteAgentView = {
  id: string
  name?: string
  installed: boolean
  isDefault?: boolean
}

/** 探针来源与新鲜度：失败沿用缓存并标记未验证，绝不据此删规则。 */
export type WorkerRoutesProbeSource = 'live' | 'cache' | 'none'
export type WorkerRoutesProbeError =
  | 'timeout'
  | 'cli_missing'
  | 'parse_error'
  | 'unknown'
  | 'agent_does_not_accept_model'
  | 'agent_unconfigured'
export type WorkerRoutesProbeState = {
  source: WorkerRoutesProbeSource
  /** 上次实探失败 / 超时、当前为可能过期的缓存时为 true（前端标「未验证」）。 */
  stale: boolean
  /** Codex 等工作区敏感 Agent 为 true：缓存按工作区隔离，不因单工作区不可见就删全局规则。 */
  modelsDifferByWorkspace?: boolean
  /** 实际探测使用的工作区选择器；工作区未知时省略并标记范围局限。 */
  worktree?: string
  probedAt?: number
  error?: WorkerRoutesProbeError
}

/** 查询降级告警码：全部渲染为纯中文，不含路径 / 模型原文 / 原始探针错误。 */
export type WorkerRouteWarningCode =
  | 'profile_fallback_default'
  | 'default_fallback_local_agent'
  | 'agent_uninstalled'
  | 'model_unavailable'
  | 'model_unverified'
  | 'effort_omitted'
  | 'probe_stale'
  | 'no_trusted_agent'
  | 'corrupt_fallback'
  | 'unsupported_version'
  | 'invalid_profile'
  | 'agent_does_not_accept_model'
  | 'agent_unconfigured'
  | 'agent_chat_only'
  | 'agent_requires_worktree'
  | 'variant_effort_conflict'
  | 'invalid_worktree'
export type WorkerRouteWarning = { code: WorkerRouteWarningCode; message: string }

/** 第三级兜底：无有效 default 时用「已确认本机默认 Agent」构造的虚拟结果，绝不落盘。 */
export const WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT = '__local_default_agent__'

/**
 * `taskflow_resolve_worker_route(profile)` 的返回：扁平 `cliArgs`（白名单，防 shell 注入），
 * 只读、不触发任何派发动作。
 */
export const WORKER_ROUTE_CLI_ARGS_USAGE_NOTE =
  'cliArgs 仅用于新建 Worker，不可与 --terminal 复用参数同传（--agent/--model/--effort 与 --terminal 互斥）。'

export type WorkerRouteResolveResult = {
  ok: boolean
  /** 调用方请求的 profile 名（原样回显）。 */
  profile: string
  /** 精确 profile 名、`'default'`、或 {@link WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT}。 */
  resolvedFrom: string
  agent?: string
  model?: string
  effort?: string
  /** 固定白名单扁平数组，例如 `['--agent=example','--model=provider/model','--effort=high']`。 */
  cliArgs: string[]
  /**
   * 仅在确认当前文件时给出：成功读取到文件内容时为该内容的 SHA-256；仅确认文件不存在时为 `absent`。
   * 未读取文件（非法入参早退）或读取异常无法确认当前文件时省略；调用方仅在存在且匹配时才可复用缓存，
   * 缺省时不得视为已确认缺失或缓存命中。
   */
  revision?: WorkerRoutesRevision
  /** 使用提醒：cliArgs 仅用于新建 Worker，不可与 --terminal 复用参数同传。 */
  usageNote?: string
  warnings: WorkerRouteWarning[]
}

/** 一只只读 MCP 工具的输入；`worktree` 为可选工作区选择器（如 current / path:...）。 */
export type WorkerRouteResolveInput = { profile: string; worktree?: string }
/** `taskflow_list_worker_routes` 的可选工作区作用域输入。 */
export type WorkerRouteListInput = { worktree?: string }

/** 由已解析路由生成扁平 `cliArgs`：`effort` 仅在 `model` 存在时出现；每项都是不可再拆的单一 token。 */
export function buildWorkerRouteCliArgs(route: { agent: string; model?: string; effort?: string }): string[] {
  const args = [`--agent=${route.agent}`]
  if (route.model) {
    args.push(`--model=${route.model}`)
    if (route.effort) args.push(`--effort=${route.effort}`)
  }
  return args
}

/** `taskflow_list_worker_routes` 的单条规则（含本机有效性与逐条问题）。 */
export type WorkerRouteListItem = {
  profile: string
  agent: string
  model?: string
  effort?: string
  /** 该规则在本机能否解析为可用 Agent / 模型（导入预检与 list 共用）。 */
  valid: boolean
  /**
   * 本次核对是否由**新鲜**探测背书：过期缓存或探测失败时为 false（前端标「未验证」）。
   * 保存必须拒绝任何 `valid:false` 或 `verified:false` 的规则，避免把未核实内容落盘。
   */
  verified?: boolean
  /** 规则级降级 / 工具约束告警码；保存可放行仅含非阻断码（如 model_unverified）的未验证规则。 */
  warnings?: WorkerRouteWarningCode[]
  issues?: WorkerRoutesValidationIssue[]
}

/** `taskflow_list_worker_routes` 的返回：全部规则、有效性及当前 revision。 */
export type WorkerRouteListResult = {
  ok: boolean
  routes: WorkerRouteListItem[]
  revision: WorkerRoutesRevision
  warnings: WorkerRouteWarning[]
}

/** 导入预检与保存共用的逐条校验问题码（服务端唯一真源）。 */
export type WorkerRoutesIssueCode =
  | 'duplicate_key'
  | 'empty_name'
  | 'unknown_field'
  | 'wrong_type'
  | 'control_char'
  | 'option_disguise'
  | 'path'
  | 'credential'
  | 'effort_without_model'
  | 'variant_effort_conflict'
  | 'missing_default'
  | 'multiple_default'
  | 'unknown_version'

export type WorkerRoutesValidationIssue = {
  /** 相对定位，如 `profiles.review.effort`；不含本机路径。 */
  path: string
  code: WorkerRoutesIssueCode
  message: string
}

export type WorkerRoutesValidationResult = {
  ok: boolean
  document?: WorkerRoutesDocument
  issues: WorkerRoutesValidationIssue[]
}

/**
 * profile 名上限：与 MCP `profile` 入参完全一致（含文档键），保证「精确命中」比较的就是同一个键。
 * 超过此上限的键既不可能被查询命中，也会超出 MCP 入参限制，因此两侧统一拒绝。
 */
export const WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH = 128

/** profile 名的封闭问题码（查询侧与预检共用，不携带任何值原文）。 */
export type WorkerRouteProfileNameProblem =
  | 'empty'
  | 'edge_whitespace'
  | 'too_long'
  | 'control_char'
  | 'option_disguise'
  | 'path'
  | 'credential'

/** 只拦明确凭据前缀：不再用长度 / 熵启发式，避免把合法长模型 ID 误判为凭据。 */
const WORKER_ROUTE_CREDENTIAL_PREFIXES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
]

/**
 * profile 名的唯一规则（同步纯函数）：首尾空白一律拒绝（否则永远无法与查询精确命中）、长度上限 128、
 * 控制字符、选项伪装（`-` 开头或内部空白）、路径与明确凭据特征；合法模型式的字母数字与 `-_.:` 保留。
 * 返回 `null` 表示合法。
 */
export function validateWorkerRouteProfileName(value: unknown): WorkerRouteProfileNameProblem | null {
  if (typeof value !== 'string' || value.length === 0) return 'empty'
  if (value !== value.trim()) return 'edge_whitespace'
  if (value.length > WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH) return 'too_long'
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return 'control_char'
  if (/\s/.test(value) || value.startsWith('-')) return 'option_disguise'
  if (
    value === '.' ||
    value === '..' ||
    value === '~' ||
    value.startsWith('~/') ||
    value.startsWith('~\\') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    /[\\/]/.test(value) ||
    /(^|[\\/])\.\.([\\/]|$)/.test(value)
  ) {
    return 'path'
  }
  if (WORKER_ROUTE_CREDENTIAL_PREFIXES.some((pattern) => pattern.test(value))) return 'credential'
  return null
}

/** 自定义模型标识上限：允许合法 selector / 变体，但拒绝超长垃圾输入。 */
export const WORKER_ROUTE_MODEL_MAX_LENGTH = 256

/** 工作区选择器上限：与 MCP / 桌面 RPC / CLI 参数统一。 */
export const WORKER_ROUTE_WORKTREE_MAX_LENGTH = 512

/** 可选 worktree 作用域参数的问题码（封闭，不携带原文）。 */
export type WorkerRouteWorktreeProblem = 'not_string' | 'empty' | 'edge_whitespace' | 'too_long' | 'control_char' | 'option_disguise'

/**
 * worktree 作用域参数校验：只允许非空字符串、无首尾空白、无控制字符、不以 - 开头、长度受限（按
 * Unicode 码点计数）。合法值原样交给 CLI；返回 null 表示合法。
 */
export function validateWorkerRouteWorktree(value: unknown): WorkerRouteWorktreeProblem | null {
  if (typeof value !== 'string') return 'not_string'
  if (value.length === 0 || value.trim().length === 0) return 'empty'
  if (value !== value.trim()) return 'edge_whitespace'
  if (Array.from(value).length > WORKER_ROUTE_WORKTREE_MAX_LENGTH) return 'too_long'
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return 'control_char'
  if (value.startsWith('-')) return 'option_disguise'
  return null
}

/** OpenCode 模型自带 `#variant` 时不能同时传 `--effort`；返回 true 表示冲突。 */
export function isWorkerRouteVariantEffortConflict(route: {
  agent: string
  model?: string
  effort?: string
}): boolean {
  const agent = typeof route.agent === 'string' ? route.agent.trim().toLowerCase() : ''
  return (
    (agent === 'opencode' || agent === 'opencode2') &&
    typeof route.model === 'string' &&
    route.model.includes('#') &&
    typeof route.effort === 'string' &&
    route.effort.length > 0
  )
}

export const WORKER_ROUTE_VARIANT_EFFORT_MESSAGE =
  'OpenCode 模型已包含 #variant，不能再同时设置思考强度（--effort）。'

/** 两只只读 MCP 工具名（冻结字面量，供 tools/list 与测试逐字断言）。 */
export const WORKER_ROUTES_MCP_TOOL_NAMES = [
  'taskflow_resolve_worker_route',
  'taskflow_list_worker_routes',
] as const

/** 五个桌面回环专用 RPC 名（冻结字面量，供 runtime 接线与测试逐字断言）。 */
export const WORKER_ROUTES_DESKTOP_RPCS = [
  'taskflow.getWorkerRoutes',
  'taskflow.listRouteAgents',
  'taskflow.listRouteModels',
  'taskflow.previewWorkerRoutes',
  'taskflow.saveWorkerRoutes',
] as const

/** 预检差异：按 profile 名给出的新增 / 修改 / 删除。 */
export type WorkerRoutesDiff = {
  added: string[]
  modified: string[]
  removed: string[]
}

export type GetWorkerRoutesResult = {
  ok: boolean
  document?: WorkerRoutesDocument
  revision: WorkerRoutesRevision
  /** `file`: 读自正本；`virtual-default`: 冷启动无文件，按本机默认构造的未落盘视图。 */
  source: 'file' | 'virtual-default'
  warnings: WorkerRouteWarning[]
}

export type ListRouteAgentsResult = {
  ok: boolean
  agents: RouteAgentView[]
  probe: WorkerRoutesProbeState
}

export type ListRouteModelsInput = { agent: string; worktree?: string; refresh?: boolean }

export type ListRouteModelsResult = {
  ok: boolean
  agent: string
  models: RouteModelView[]
  probe: WorkerRoutesProbeState
}

export type PreviewWorkerRoutesInput = { document: unknown; expectedRevision?: WorkerRoutesRevision; worktree?: string }

export type PreviewWorkerRoutesResult = {
  ok: boolean
  /** 基准 revision；提交时的 `expectedRevision` / `previewRevision` 须与之一致。 */
  revision: WorkerRoutesRevision
  /**
   * 预检绑定摘要（SHA-256）：摘要同时绑定**预检时的基准 revision** 与**完整规范内容**（按 profile 键排序的
   * 条目数组，含 `__proto__` 之类的自有特殊键）。保存时必须原样回传为 `previewDigest` 并同时回传
   * `previewRevision`，使得旧草稿不能靠改写版本字段或同步替换版本覆盖外部新版本。
   */
  digest?: string
  diff: WorkerRoutesDiff
  /** 逐条本机可用性核对（不写盘）。 */
  checks: WorkerRouteListItem[]
  issues: WorkerRoutesValidationIssue[]
  /** 当前正本未通过完整校验（损坏 / 结构非法 / 未知高版本）时为 true：只读保护，禁止覆盖。 */
  readOnly?: boolean
  /** 逐条核对与原件降级的告警（封闭中文码，无值原文），前端直接展示。 */
  warnings?: WorkerRouteWarning[]
  /** 预检基准已过期（传入的 expectedRevision 与当前 revision 不符）等冲突原因。 */
  conflict?: WorkerRoutesRevisionConflict
}

export type SaveWorkerRoutesInput = {
  document: unknown
  expectedRevision?: WorkerRoutesRevision
  /** 预览绑定的 revision；提交须与 `expectedRevision` 一致，且参与摘要绑定（必填）。 */
  previewRevision?: WorkerRoutesRevision
  /** 预检返回的绑定摘要；提交须与预检内容及 `previewRevision` 完全一致（必填）。 */
  previewDigest?: string
  /** 可选工作区作用域（仅影响本机可用性核对，不写入正本或摘要）。 */
  worktree?: string
}

export type WorkerRoutesRevisionConflict = 'revision_mismatch' | 'unsupported_version' | 'corrupt_current'

/** 保存被拒的封闭原因码：前端据此保留草稿并提示，不携带任何原始错误或路径。 */
export type WorkerRoutesSaveRefusalCode =
  | 'missing_revision'
  | 'missing_preview'
  | 'digest_mismatch'
  | 'preview_stale'
  | 'invalid_route'
  | 'unverified_route'
  | 'write_failed'

export type SaveWorkerRoutesResult = {
  ok: boolean
  revision?: WorkerRoutesRevision
  conflict?: WorkerRoutesRevisionConflict
  /** 被拒的封闭原因码（与 conflict 互斥：先版本冲突，再内容 / 可用性拒绝）。 */
  refusal?: WorkerRoutesSaveRefusalCode
  issues?: WorkerRoutesValidationIssue[]
  /** 导致拒绝的降级告警（封闭码 + 中文文案，无值原文）。 */
  warnings?: WorkerRouteWarning[]
  message?: string
}

/** 手机 `/api/snapshot` 仅允许的健康状态有限枚举。 */
export const WORKER_ROUTE_HEALTH_STATUSES = ['ok', 'warning', 'error'] as const
export type WorkerRouteHealthStatus = (typeof WORKER_ROUTE_HEALTH_STATUSES)[number]

/** 手机唯一允许的三个字段：绝不含路径 / profile / 模型 ID / 原始探针错误。 */
export type WorkerRouteHealth = {
  ruleCount: number
  status: WorkerRouteHealthStatus
  warningCount: number
}

/** 由计数构造手机三字段摘要（白名单：只此三键，杜绝泄露）。 */
export function buildWorkerRouteHealth(input: {
  ruleCount: number
  warningCount: number
  ok: boolean
}): WorkerRouteHealth {
  const count = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0)
  const warningCount = count(input.warningCount)
  const status: WorkerRouteHealthStatus = !input.ok ? 'error' : warningCount > 0 ? 'warning' : 'ok'
  return { ruleCount: count(input.ruleCount), status, warningCount }
}

