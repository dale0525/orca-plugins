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
  /** The minimal GitHub Issue badge a card dispatched from an Issue carries (issueKey + URL only). */
  issueLink?: IssueLinkBadge
  /**
   * 逐目标收尾进度（v0.10.0）。`items` 为逐会话明细，快照里最多保留 20 条（见
   * {@link CLEANUP_PROGRESS_ITEMS_LIMIT}）；超出时只保留计数，绝不为明细撑破 200KiB。
   */
  cleanupProgress?: CleanupProgress
  /** 安全解耦归档时被隔离（quarantined）的底层窗口数。 */
  cleanupIsolatedCount?: number
  /** 安全解耦归档后的温和中文提示（如「任务已归档；有 N 个底层窗口被系统锁死，已自动隔离至底层遗留清单」）。 */
  cleanupArchivedNotice?: string
}

/** The only GitHub Issue fields that ride inside the 15s snapshot (kept tiny for the 200KiB cap). */
export type IssueLinkBadge = { issueKey: string; url: string }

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

/** One chat's answer from `orca bot chats close`. */
export type CloseChatStatus = 'closed' | 'already-closed' | 'refused'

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
   * Epoch ms when a directional delivery回传 from this downstream chat toward the orchestrator was
   * observed and recorded — persisted delivery evidence that survives inbox scrolling.
   */
  deliveredAt?: number
  /** The id of that delivery回传 message. */
  deliveredMessageId?: string
  /** Its normalised message type (e.g. `'reply'|'status'|'result'|'worker_done'|'merge_ready'|'handoff'`). */
  deliveredKind?: string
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
   * 兜底摘要，硬上限 1000 字符（沿用既有截断，不占用 15s 快照）。完整的 Markdown 解释按需走实时
   * `agentRead`，见 {@link NeedsYouContextResponse.explanation}，不在此持久化展开。
   */
  context?: string
  status: 'open' | 'resolved'
  answer?: string
  routedToChatId?: string
  createdAt: number
  updatedAt: number
  resolvedAt?: number
}

/** The persisted cleanup/archive state of one card. */
export type StoredCardState = {
  archivedAt?: number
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
    /** Set once the orchestrator root chat was closed (or already closed) after reclaim. */
    orchestratorRootClosed?: boolean
    /** Why Orca refused to close a downstream chat, carried for the board's hint and retry button. */
    closeIssues?: CleanupCloseIssue[]
    /** A light note when the orchestrator root chat could not be closed after reclaim. */
    orchestratorCloseNote?: string
    /* --- v0.10.0 per-target state machine (all optional, zero-migration) --- */
    /**
     * Per-target cleanup state, keyed by `chatId` (a Record, not an array: one target per chat is an
     * invariant and lookups by chatId are O(1)). Absent on legacy rows, which are recomputed on first
     * advance.
     */
    targets?: Record<string, CleanupTargetRecord>
    /** Epoch ms the card-level cleanup was isolated (stopped auto-retrying) after safety cleared. */
    isolatedAt?: number
    /** True when the card itself is locked by the host / legacy state and only quarantined windows remain. */
    legacyLocked?: boolean
    /** Chat ids the person chose to ignore in the「底层遗留窗口」list (persisted, never resurrected by polling). */
    ignoredLegacyChatIds?: string[]
    /** Gentle Chinese notice produced by safety-decoupled archiving. */
    archivedNotice?: string
    /** Count of quarantined windows carried on the card (mirrors BoardCard.cleanupIsolatedCount). */
    isolatedCount?: number
  }
}

/* --- GitHub Issues (view E) ------------------------------------------------------------- */

export type GhErrorKind =
  | 'not_installed'
  | 'not_logged_in'
  | 'rate_limited'
  | 'timeout'
  | 'network'
  | 'unknown'

export type GhError = {
  kind: GhErrorKind
  /** One Chinese sentence a person can act on. */
  message: string
  retryable: boolean
  detail?: string
}

/** Whether the Issue author is the currently logged-in `gh` user or an external reporter. */
export type AuthorRelation = 'owner' | 'external' | 'unknown'

export type GhIssueRow = {
  repo: string
  number: number
  title: string
  author: string
  labels: string[]
  updatedAt: string
  url: string
  issueKey: string
  authorRelation: AuthorRelation
  /** Present while the linked orchestrator chat is still open (dedup: 处理中 · 前往对话). */
  linked?: { chatId: string; bot: string }
}

/** One persisted Issue → orchestrator chat link (the dedup + badge source of truth). */
export type IssueLink = {
  issueKey: string
  url: string
  orchestratorChatId: string
  bot: string
  createdAt: number
}

export type ListIssuesInput = {
  repo?: string
  limit?: number
  refresh?: boolean
  /** Only discover the enabled repo list (no `gh` call) — used by the settings drawer. */
  discoveryOnly?: boolean
}

export type ListIssuesResult = {
  ok: boolean
  repos: string[]
  /** The discovered (pre-filter) GitHub repos, so settings can offer checkboxes. */
  discovered?: string[]
  issues: GhIssueRow[]
  error?: GhError
  errors?: { repo: string; error: GhError }[]
  fetchedAt: number
  fromCache?: boolean
}

export type DispatchIssueInput = { repo: string; number: number; targetBot?: string }

export type DispatchIssueResult = {
  ok: boolean
  message: string
  issueKey?: string
  newChatId?: string | null
  link?: IssueLink
  alreadyLinked?: boolean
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
  /** Comma/newline separated `owner/repo` entries manually added to the GitHub Issues drawer. */
  githubIssueExtraRepos: string
  /** Comma/newline separated `owner/repo` entries excluded from the GitHub Issues drawer. */
  githubIssueExcludedRepos: string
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
  bots: { id: string; name: string; agent: string | null }[]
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
  /** v0.10.0: low-noise「底层遗留窗口」projection; never counted in watchdog red-dot totals. */
  legacyWindows?: LegacyWindowItem[]
  /** v0.10.0: chat ids currently ignored in the legacy-window list. */
  legacyIgnoredChatIds?: string[]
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

/** The read-only projection `worker-list --full --json` carries on a worker row. */
export type RawWorkerProjection = {
  liveness?: { verdict?: string | null; reason?: string | null; observedAt?: string | null; source?: string | null } | null
  resource?: { state?: string | null; retainedReason?: string | null; autoReleaseAt?: string | null } | null
  evidence?: { durable?: unknown; liveStatus?: string | null; lastObservedAt?: string | null } | null
  attention?: { categories?: string[]; requiresAction?: boolean | null } | null
  nextAction?: { kind?: string | null } | null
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
    startOptions?: { repo?: string | null; resolvedWorktreeId?: string | null } | null
  }
  /**
   * Orca's read-only projection. A succeeded worker whose terminal a follow-up dispatch took over
   * reports `liveness.reason='handed_on'` and `resource.state='transferred'` here — the only place
   * the handoff is visible: `worker-list` carries neither field. `workspace.id` names the repo a
   * dispatch that left `worker-list` still runs in.
   */
  projection?: {
    workspace?: { id?: string | null } | null
    liveness?: { verdict?: string | null; reason?: string | null; observedAt?: string | number | null } | null
    resource?: { state?: string | null; terminalState?: string | null } | null
    /** The last observation behind the projection: real activity even when the chat stays quiet. */
    evidence?: { lastObservedAt?: string | number | null } | null
    stage?: { activity?: string | null; observedAt?: string | number | null } | null
  } | null
  /** The terminal resource, whose `worktreeId` names the worktree the worker runs in. */
  terminalResource?: { worktreeId?: string | null } | null
  /** The launch block carries the resolved agent and model the worker runs with. */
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

export type NeedsYouContextResponse = {
  chatId: string
  itemNumber?: number
  itemVersion?: number
  decisionId?: string
  items?: {
    itemNumber?: number
    itemVersion?: number
    decisionId?: string
    title: string
    ask: string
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
  clientRequestId?: string
  answers: { questionIndex: number; optionIndexes: number[]; text?: string }[]
}

export type AnswerNeedsYouResponse = {
  ok: boolean
  /** `item_changed`: the item advanced past `itemVersion`; `decision_closed`: already answered. */
  conflict?: 'item_changed' | 'decision_closed'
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
    'taskflow.listIssues': {
      input: ListIssuesInput | undefined
      output: ListIssuesResult
    }
    'taskflow.dispatchIssue': {
      input: DispatchIssueInput
      output: DispatchIssueResult
    }
    'taskflow.listAgentClis': {
      input: { refresh?: boolean } | undefined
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
    /** v0.10.0 legacy-window actions (frozen names; see LEGACY_CHAT_RPC_METHODS). */
    'taskflow.retryLegacyChat': {
      input: LegacyChatActionInput
      output: LegacyChatActionResult
    }
    'taskflow.ignoreLegacyChat': {
      input: LegacyChatActionInput
      output: LegacyChatActionResult
    }
    'taskflow.restoreLegacyChat': {
      input: LegacyChatActionInput
      output: LegacyChatActionResult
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
  | { kind: 'approval' | 'question'; text: string; pending?: boolean }

export type MobileDecisionOption = { label: string; detail?: string; recommended?: boolean }

export type MobileDecisionQuestion = {
  question: string
  options: MobileDecisionOption[]
  multi?: boolean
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
}

export type MobileStoredDecision = {
  decisionId: string
  ask: string
  options: MobileDecisionOption[]
  multi: boolean
  context?: string
  status: 'open' | 'resolved'
  answer?: string
}

/** The message marker that starts every deterministic owner-answer submission from the mobile board. */
export const OWNER_ANSWER_MARKER = '[task-flow:owner-answer]'
/** The idempotency marker of the protocol block appended to owner-answer messages. */
export const OWNER_ANSWER_PROTOCOL_MARKER = '[task-flow:owner-answer-protocol:v1]'
/** The plugin release version used for static asset version substitution. */
export const TASK_FLOW_VERSION = '0.8.0'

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
 * The block appended to a downstream handoff: it prefers the deterministic `taskflow_report` MCP tool,
 * and falls back to the exact targeted `orca orchestration send` command only when the tool is
 * unavailable. `reply` is never used here: the plugin sender has no inbox, so
 * `orca orchestration reply` fails with `terminal_not_found`.
 */
export function buildReturnCommandHint(sessionId: string): string {
  const target = bareChatId(sessionId) || '<编排会话chatId>'
  return [
    `（回传指引：优先调用 MCP 工具 taskflow_report(sessionId='${target}', chatId='<本会话 chatId>', body, subject?, kind?)，由插件以 plugin:task-flow 身份代你唤醒编排会话并原子更新看板；kind 取 progress / final / blocked，默认 final。）`,
    '仅当 MCP 工具不可用时，降级用下面这条定向命令送回原编排会话（发件方无收件箱，请勿对本来信调用 orca orchestration reply，否则会报 terminal_not_found）：',
    buildReturnCommand(sessionId),
    '（多行正文请改用 --body-file <文件>。）',
  ].join('\n')
}

/**
 * Appended to plugin mail whose orchestrator session is not known at send time (GitHub Issue
 * handoffs, watchdog mail, a todo start that is itself creating the orchestrator chat). It never
 * fabricates a session id and never tells the recipient to `reply` (that fails with
 * `terminal_not_found`); callers that know the orchestrator session append {@link buildReturnCommandHint}.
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
  /** Last refusal classification (CloseRefusalCategory or LegacyChatReasonKind, as persisted). */
  lastReasonKind?: string
  /** Sanitised pure-Chinese reason line; never contains local paths or raw English errors. */
  lastReasonText?: string
  /** Open item ids still blocking this chat (used for the minimal targeted cleanup). */
  openItemIds?: string[]
  /** Epoch ms the target was quarantined (stopped auto-retrying). */
  quarantinedAt?: number
}

/* --- Legacy windows (quarantined bottom-layer windows, top-level list) ------------------ */

export type LegacyChatReasonKind = 'platform_locked' | 'blocked' | 'manual' | 'unknown'

export type LegacyChatSource = 'cleanup' | 'watchdog'

/** Persisted record of one quarantined/legacy window (owned by storage; never a WatchdogAlert). */
export type LegacyChatRecord = {
  chatId: string
  botName: string
  /** Owning Bot id, when known at construction; absent on legacy records written before v0.10.1. */
  botId?: string
  sessionTitle?: string
  reasonKind: LegacyChatReasonKind
  reasonText: string
  rootCardId?: string
  source: LegacyChatSource
  attempts: number
  lastAttemptAt: number
  quarantinedAt: number
  ignoredAt?: number
}

/** Minimal display projection of a legacy window carried in `Snapshot.legacyWindows`. */
export type LegacyWindowItem = {
  chatId: string
  botName: string
  /** Owning Bot id, so a jump can target the exact Bot instead of falling back to the orchestrator. */
  botId?: string
  sessionTitle?: string
  reasonKind: LegacyChatReasonKind
  reasonText: string
  rootCardId?: string
  source?: LegacyChatSource
  detectedAt: number
  ignored?: boolean
}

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

/* --- Frozen dual-end legacy-window action contract -------------------------------------- */

/** Request body for every legacy-window action (desktop RPC and mobile HTTP). */
export type LegacyChatActionInput = { chatId: string }

/** Shared result type for every legacy-window action (desktop RPC and mobile HTTP). */
export type LegacyChatActionResult = {
  ok: boolean
  chatId: string
  /** True when the window was removed from the legacy list (manual retry closed it). */
  removed?: boolean
  message?: string
  /** Sanitised pure-Chinese reason line when the manual retry was refused. */
  reasonText?: string
}

/** The three legacy-window action names (shared by desktop RPC methods and mobile routes). */
export const LEGACY_CHAT_ACTIONS = ['retryLegacyChat', 'ignoreLegacyChat', 'restoreLegacyChat'] as const
export type LegacyChatAction = (typeof LEGACY_CHAT_ACTIONS)[number]

/** Frozen desktop plugin RPC method names for the legacy-window actions. */
export const LEGACY_CHAT_RPC_METHODS = {
  retry: 'taskflow.retryLegacyChat',
  ignore: 'taskflow.ignoreLegacyChat',
  restore: 'taskflow.restoreLegacyChat',
} as const

/** Frozen mobile HTTP endpoints for the legacy-window actions (all POST, JSON body `{chatId}`). */
export const LEGACY_CHAT_HTTP_ROUTES = {
  retry: 'POST /api/legacy/:chatId/retry',
  ignore: 'POST /api/legacy/:chatId/ignore',
  restore: 'POST /api/legacy/:chatId/restore',
} as const

/** Build the mobile HTTP path for one legacy-window action. */
export function legacyChatHttpPath(
  action: 'retry' | 'ignore' | 'restore',
  chatId: string,
): string {
  return `/api/legacy/${encodeURIComponent(chatId)}/${action}`
}
