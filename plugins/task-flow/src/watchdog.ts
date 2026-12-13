// The health watchdog: four deterministic read-only probes plus the tiered-autonomy state machine
// that decides what the plugin may do about what they found. Everything in `scanWatchdog`,
// `collectWatchdogInput`, `planWatchdogActions` and `applyWatchdogState` is pure — same input, same
// output, no clock it was not handed — so every rule below is directly testable. The only side
// effects live in the runtime, which executes the actions this module plans.
import {
  WATCHDOG_ESCALATE_MARKER,
  WATCHDOG_MARKER,
  type BindingRow,
  type BoardCard,
  type GitProbe,
  type RawAgent,
  type RawBot,
  type RawChat,
  type RawInboxMessage,
  type RawWorker,
  type RawWorkerShow,
  type RawWorktree,
  type SessionNode,
  type SessionRelationTree,
  type WatchdogAlert,
  type WatchdogAlertStatus,
  type WatchdogRemediationMode,
  type WatchdogSubKind,
  type WatchdogView,
} from './protocol.ts'
import { normalizeSessionId, resolveBot, workspacePathOf } from './graph-builder.ts'

export { WATCHDOG_ESCALATE_MARKER, WATCHDOG_MARKER }

/** One session row the probes read, flattened from the relation tree. */
export type WatchdogSession = {
  chatId: string
  botId: string | null
  botName: string | null
  title: string
  depth: number
  closed: boolean
  home: boolean
  lastActivityAt: number | null
  /** The orchestrator chat this session hangs off. */
  rootChatId: string
  rootClosed: boolean
  /** The root card was reclaimed or archived. */
  rootReclaimed: boolean
  activeWorkerCount: number
  itemStatuses: string[]
  itemTitles: string[]
}

/** One automatic attempt per alert, then the second trips the breaker. */
export const WATCHDOG_MAX_ATTEMPTS = 2
/** A quota interruption is only late once three minutes have passed since the reset. */
export const WATCHDOG_RESUME_BUFFER_MS = 3 * 60_000
/** A live worker that has produced nothing for this long is stalled. */
export const WATCHDOG_STALL_MS = 15 * 60_000
/** A downstream reply unread on the orchestrator for this long is treated as un-relayed. */
export const REPLY_UNRELAYED_SILENT_MS = 3 * 60_000
/** The same alert is never re-mailed inside this window. */
export const WATCHDOG_COOLDOWN_MS = 15 * 60_000
/** The default ignore window the drawer's「忽略 24h」button sets. */
export const WATCHDOG_IGNORE_MS = 24 * 3_600_000
/** An orphan worktree is never younger than a day, whatever the stale setting says. */
const WORKTREE_MIN_STALE_HOURS = 24

const STOPPED_WORKER_STATES = new Set(['failed', 'stopped', 'exited', 'cancelled', 'canceled', 'error', 'dead'])
const LIVE_WORKER_STATES = new Set(['working', 'ready', 'active', 'running', 'started', 'in_progress', 'in-progress'])
/** A terminal state only counts as settled when it is on this explicit list. */
const SETTLED_WORKER_STATES = new Set(['succeeded', 'failed', 'stopped', 'canceled', 'cancelled', 'abandoned'])
/** An item in one of these states is finished: it can neither keep a session alive nor make it busy. */
const CLOSED_ITEM_STATUSES = new Set(['done', 'canceled'])
/** A binding whose status says the orchestrator is done with that chat, so it cannot keep it alive. */
const INACTIVE_BINDING_STATUSES = new Set([
  'released',
  'done',
  'closed',
  'canceled',
  'cancelled',
  'failed',
  'error',
  'stale',
])
/** An agent row in one of these states no longer holds its worktree open. */
const CLOSED_AGENT_STATES = new Set(['failed', 'stopped', 'exited', 'cancelled', 'canceled', 'error', 'dead', 'closed', 'terminated'])
const ISO_STAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/

export type WatchdogScanInput = {
  orchestratorBot: string
  bots: RawBot[]
  /** Every chat row Orca reported, flattened across bots. */
  chats: RawChat[]
  /** The orchestrator bot's own chats, so a handoff is only addressed to one of them. */
  orchestratorChatIds: string[]
  /** One row per session in every relation tree. */
  sessions: WatchdogSession[]
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  /** `agents.list` rows: a worker's real last activity, even while its chat stays quiet. */
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  worktrees: RawWorktree[]
  gitProbes: Record<string, GitProbe>
}

export type WatchdogScanOptions = {
  now: number
  /** The silent-hours threshold for a downstream session that only keeps a planned item alive. */
  staleHours: number
}

export type WatchdogCollectSource = {
  orchestratorBot: string
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  worktrees: RawWorktree[]
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  gitProbes: Record<string, GitProbe>
  trees: SessionRelationTree[]
  cards: BoardCard[]
}

export type WatchdogAlertState = {
  /** The alert shape this history belongs to; a changed shape starts a fresh history. */
  signature: string
  attempts?: number
  lastDispatchedAt?: number
  escalatedAt?: number
  ignoredUntil?: number
}

export type WatchdogState = Record<string, WatchdogAlertState>

export type WatchdogAction =
  | { kind: 'release_worker'; alertId: string; dispatchId: string }
  | {
      kind: 'send_handoff'
      alertId: string
      bot: string
      chat?: string
      subject: string
      body: string
      type: 'handoff'
    }
  | { kind: 'notify'; alertId: string; title: string; body: string }

export type WatchdogPlanInput = {
  now: number
  alerts: WatchdogAlert[]
  state: WatchdogState
  autoDispatch: boolean
  /** The configured orchestrator bot, or null when none is set. */
  orchestrator: { botName: string; chatId: string | null } | null
}

export type WatchdogPlan = {
  alerts: WatchdogAlert[]
  actions: WatchdogAction[]
  state: WatchdogState
}

/* ------------------------------------------------------------------ small readers */

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** An inbox body is either JSON (the worker's own escalation payload) or prose. */
function payloadOf(body: string | null | undefined): Record<string, unknown> | null {
  const text = (body ?? '').trim()
  if (!text.startsWith('{')) return null
  try {
    return recordOf(JSON.parse(text))
  } catch {
    return null
  }
}

function stampOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const text = textOf(value)
  if (text.length === 0) return null
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) ? parsed : null
}

function mailTime(message: RawInboxMessage): number {
  return stampOf(message.created_at) ?? 0
}

function workerStateOf(worker: RawWorker): string {
  return (worker.state ?? '').trim().toLowerCase()
}

function workerSessionOf(input: WatchdogScanInput, worker: RawWorker): string | null {
  const detail = input.workerDetails[worker.dispatchId]
  const handle = detail?.worker?.effects?.find((effect) => effect.kind === 'terminal' && effect.sessionId)?.sessionId
  return normalizeSessionId(handle)
}

function chatIndex(input: WatchdogScanInput): Map<string, RawChat> {
  const byId = new Map<string, RawChat>()
  for (const chat of input.chats) {
    const id = normalizeSessionId(chat.id)
    if (id) byId.set(id, chat)
  }
  return byId
}

/** The alert shape: stable across scans while the finding itself stays the same. */
export function watchdogSignature(alert: WatchdogAlert): string {
  return [
    alert.kind,
    alert.subKind,
    alert.severity,
    alert.targetChatId ?? '',
    alert.dispatchId ?? '',
    alert.worktreePath ?? '',
  ].join('|')
}

function activeWorkerCount(node: SessionNode): number {
  const own = node.workers.filter((worker) => worker.active).length
  return own + node.children.reduce((total, child) => total + activeWorkerCount(child), 0)
}

/* ------------------------------------------------------------------ input folding */

/** Folds the graph the snapshot already built into the flat rows the probes read. */
export function collectWatchdogInput(source: WatchdogCollectSource): WatchdogScanInput {
  const chats: RawChat[] = []
  const seenChats = new Set<string>()
  for (const rows of Object.values(source.chatsByBot)) {
    for (const chat of rows) {
      const id = normalizeSessionId(chat.id)
      if (!id || seenChats.has(id)) continue
      seenChats.add(id)
      chats.push(chat)
    }
  }

  const selector = source.orchestratorBot.trim()
  const needle = selector.toLowerCase()
  const orchestrator = needle
    ? (source.bots.find(
        (bot) => bot.id.toLowerCase() === needle || bot.name.toLowerCase() === needle,
      ) ?? null)
    : null
  const orchestratorChatIds = orchestrator
    ? (source.chatsByBot[orchestrator.id] ?? [])
        .map((chat) => normalizeSessionId(chat.id))
        .filter((id): id is string => Boolean(id))
    : []

  const cards = new Map(source.cards.map((card) => [card.cardId, card]))
  const sessions: WatchdogSession[] = []
  const seenSessions = new Set<string>()
  for (const tree of source.trees) {
    const rootId = tree.root.chatId
    const card = cards.get(rootId)
    const rootClosed = tree.root.closed
    const rootReclaimed = card ? card.cleanupState === 'reclaimed' || card.archived : false
    for (const node of tree.nodes) {
      if (seenSessions.has(node.chatId)) continue
      seenSessions.add(node.chatId)
      const openItems = node.items.filter(
        (item) => !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()),
      )
      sessions.push({
        chatId: node.chatId,
        botId: node.botId,
        botName: node.botName,
        title: node.chatTitle,
        depth: node.depth,
        closed: node.closed,
        home: node.home,
        lastActivityAt: node.lastActivityAt,
        rootChatId: rootId,
        rootClosed,
        rootReclaimed,
        activeWorkerCount: activeWorkerCount(node),
        itemStatuses: openItems.map((item) => item.status),
        itemTitles: openItems.map((item) => item.title),
      })
    }
  }

  return {
    orchestratorBot: source.orchestratorBot,
    bots: source.bots,
    chats,
    orchestratorChatIds,
    sessions,
    workers: source.workers,
    workerDetails: source.workerDetails,
    agents: source.agents,
    inbox: source.inbox,
    bindings: source.bindings,
    worktrees: source.worktrees,
    gitProbes: source.gitProbes,
  }
}

/* ------------------------------------------------------------------ probe 1: quota resume */

type QuotaFacts = {
  message: RawInboxMessage
  resumeAt: number
  dispatchId: string | null
  taskId: string | null
  coordinator: string | null
  worker: RawWorker | null
}

function looksLikeUsageLimit(payload: Record<string, unknown> | null, text: string): boolean {
  const failureKind = textOf(payload?.failureKind ?? payload?.failure_kind).toLowerCase()
  if (failureKind.includes('usagelimit') || failureKind.includes('usage_limit')) return true
  if (/usage\s*limit/i.test(text)) return true
  if (/\bresetsAt\b|\bcontinuesAt\b/i.test(text)) return true
  return false
}

function resumeTimeOf(payload: Record<string, unknown> | null, text: string): number | null {
  for (const key of ['continuesAt', 'continues_at', 'resetsAt', 'resets_at', 'resumeAt', 'resume_at']) {
    const stamp = stampOf(payload?.[key])
    if (stamp !== null) return stamp
  }
  // Prose often carries more than one stamp ("startedAt … resetsAt …"): the reset time is the one
  // a `resetsAt` / `continuesAt` label introduces, and otherwise the latest one wins.
  const labelled = text.match(
    new RegExp(`(?:resetsAt|resets_at|continuesAt|continues_at)[^\\n]{0,40}?(${ISO_STAMP.source})`, 'i'),
  )
  if (labelled) {
    const stamp = stampOf(labelled[1])
    if (stamp !== null) return stamp
  }
  const stamps = [...text.matchAll(new RegExp(ISO_STAMP.source, 'g'))]
    .map((match) => stampOf(match[0]))
    .filter((stamp): stamp is number => stamp !== null)
  return stamps.length > 0 ? Math.max(...stamps) : null
}

/** The watchdog's own nudges and escalations: never evidence that anyone resumed a task. */
function isWatchdogMail(message: RawInboxMessage): boolean {
  const text = `${message.subject ?? ''}\n${message.body ?? ''}`
  return text.includes(WATCHDOG_MARKER) || text.includes(WATCHDOG_ESCALATE_MARKER)
}

/** The interrupted task's own chain, so an unrelated downstream reply is not read as a resume. */
function chainChatIds(input: WatchdogScanInput, rootChatId: string): Set<string> {
  const ids = new Set<string>([rootChatId])
  for (const row of input.sessions) {
    if (row.rootChatId === rootChatId) ids.add(row.chatId)
  }
  return ids
}

/** The orchestrator root a chat belongs to, when the session rows know it. */
function rootChatIdOf(input: WatchdogScanInput, chatId: string | null): string | null {
  if (!chatId) return null
  return input.sessions.find((row) => row.chatId === chatId)?.rootChatId ?? null
}

/**
 * Whether anything moved after the reset: a follow-up dispatch, a reply, or the interrupted
 * session speaking again. Only deterministic evidence counts — never a fuzzy timestamp.
 */
function resumedSince(input: WatchdogScanInput, facts: QuotaFacts): boolean {
  const interruptedChat = facts.worker ? workerSessionOf(input, facts.worker) : null
  for (const worker of input.workers) {
    if (worker.dispatchId === facts.dispatchId) continue
    const startedAt = worker.startedAt ?? 0
    if (startedAt <= facts.resumeAt) continue
    if (facts.taskId && worker.taskId === facts.taskId) return true
    if (facts.dispatchId && worker.dispatchId.startsWith(`${facts.dispatchId}_`)) return true
    if (interruptedChat && workerSessionOf(input, worker) === interruptedChat) return true
  }
  const chain = facts.coordinator ? chainChatIds(input, facts.coordinator) : new Set<string>()
  for (const message of input.inbox) {
    if (message.id === facts.message.id) continue
    if (mailTime(message) <= facts.resumeAt) continue
    // The watchdog mailing the coordinator is not the coordinator resuming anything.
    if (isWatchdogMail(message)) continue
    const from = normalizeSessionId(message.from_handle)
    const to = normalizeSessionId(message.to_handle)
    const sameThread =
      Boolean(facts.message.thread_id) && message.thread_id === facts.message.thread_id
    const fromChain = from !== null && chain.has(from)
    const toChain = to !== null && chain.has(to)
    // Only a real reply inside this task's own chain counts: the coordinator answering it, or a
    // downstream session reporting back to the coordinator.
    const coordinatorReply =
      facts.coordinator !== null &&
      ((from === facts.coordinator && (toChain || sameThread)) ||
        (to === facts.coordinator && (fromChain || sameThread)))
    if (coordinatorReply) return true
    if (interruptedChat && (from === interruptedChat || to === interruptedChat)) return true
    const text = `${message.subject ?? ''}\n${message.body ?? ''}`
    if (facts.taskId && text.includes(facts.taskId)) return true
    if (facts.dispatchId && text.includes(facts.dispatchId)) return true
  }
  if (interruptedChat) {
    const chat = chatIndex(input).get(interruptedChat)
    if (chat?.lastActivityAt && chat.lastActivityAt > facts.resumeAt) return true
  }
  return false
}

function quotaAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const orchestratorChats = new Set(input.orchestratorChatIds.map((id) => id.toLowerCase()))
  for (const message of input.inbox) {
    if ((message.type ?? '').trim().toLowerCase() !== 'escalation') continue
    const payload = payloadOf(message.body)
    const text = `${message.subject ?? ''}\n${message.body ?? ''}`
    if (!looksLikeUsageLimit(payload, text)) continue
    const resumeAt = resumeTimeOf(payload, text)
    if (resumeAt === null) continue
    if (options.now < resumeAt + WATCHDOG_RESUME_BUFFER_MS) continue

    const dispatchId =
      textOf(payload?.dispatchId ?? payload?.dispatch_id) || (text.match(/ctx_[A-Za-z0-9_-]+/)?.[0] ?? '')
    const taskId = textOf(payload?.taskId ?? payload?.task_id) || (text.match(/task_[A-Za-z0-9_-]+/)?.[0] ?? '')
    const worker = dispatchId ? (input.workers.find((row) => row.dispatchId === dispatchId) ?? null) : null
    if (worker && !STOPPED_WORKER_STATES.has(workerStateOf(worker))) continue

    const coordinator = normalizeSessionId(message.to_handle) ?? normalizeSessionId(message.from_handle)
    const facts: QuotaFacts = {
      message,
      resumeAt,
      dispatchId: dispatchId || null,
      taskId: taskId || null,
      coordinator,
      worker,
    }
    if (resumedSince(input, facts)) continue

    const unverifiable = (worker?.liveness ?? '').trim().toLowerCase() === 'unverifiable'
    const remediationMode: WatchdogRemediationMode = unverifiable
      ? 'escalate_only'
      : 'auto_orchestrator_resume'
    const stateWord = worker ? `停在 ${workerStateOf(worker)}` : '已不存在'
    const workerSession = worker ? workerSessionOf(input, worker) : null
    const workerRow = workerSession
      ? input.sessions.find((row) => row.chatId === workerSession)
      : undefined
    // An independent-session worker may mail from its own chat, not the orchestrator root: match the
    // worker's session first, then the mail coordinator, so the nudge still reaches its real owner.
    const coordinatorRow = coordinator
      ? input.sessions.find((row) => row.chatId === coordinator)
      : undefined
    const downstream = workerRow ?? coordinatorRow
    const routedBot = downstream?.botName ?? downstream?.botId ?? null
    // `routingBotName` and `routingChatId` are a pair: never pair one bot's name with another chat.
    const routingFields =
      downstream && routedBot
        ? {
            routingBotName: routedBot,
            targetBotName: routedBot,
            routingChatId: downstream.chatId,
          }
        : coordinator && orchestratorChats.has(coordinator)
          ? { routingChatId: coordinator }
          : {}
    const escalateChatId =
      downstream?.rootChatId ??
      (coordinator && orchestratorChats.has(coordinator) ? coordinator : null)
    alerts.push({
      id: `quota_resume_overdue:${dispatchId || taskId || message.id}`,
      kind: 'quota_resume_overdue',
      subKind: 'quota_resume_overdue',
      severity: 'critical',
      title: `额度恢复未续跑：${dispatchId || taskId || message.id}`,
      detail: [
        `额度限流已于 ${new Date(resumeAt).toISOString()} 恢复（含 ${WATCHDOG_RESUME_BUFFER_MS / 60_000} 分钟缓冲），`,
        `dispatch ${dispatchId || '（未标注）'} ${stateWord}，之后没有新的派发或回信。`,
        unverifiable ? '该 Worker 存活状态无法核实，属红线：插件不会自动重派。' : '',
      ]
        .join('')
        .trim(),
      remediationMode,
      ...(coordinator ? { targetChatId: coordinator } : {}),
      ...(escalateChatId ? { escalateChatId } : {}),
      ...routingFields,
      ...(dispatchId ? { dispatchId } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open',
    })
  }
  return alerts
}

/* ------------------------------------------------------------------ probe 2: workers */

/** The latest real activity any agent row reports for one session, or null when none does. */
function agentActivityOf(input: WatchdogScanInput, session: string | null): number | null {
  if (!session) return null
  let latest: number | null = null
  for (const agent of input.agents) {
    if (normalizeSessionId(agent.orcaSessionId) !== session) continue
    const stamp = stampOf(agent.updatedAt)
    if (stamp !== null && (latest === null || stamp > latest)) latest = stamp
  }
  return latest
}

/**
 * The newest timestamp that really exists for one worker. A missing timestamp is `null`, never
 * `0`: an invented epoch would make every quiet worker look stalled forever.
 */
function lastActivityOf(
  input: WatchdogScanInput,
  session: string | null,
  chat: RawChat | undefined,
  worker: RawWorker,
): number | null {
  const candidates = [chat?.lastActivityAt, agentActivityOf(input, session), worker.startedAt]
  let latest: number | null = null
  for (const candidate of candidates) {
    const stamp = stampOf(candidate)
    if (stamp !== null && (latest === null || stamp > latest)) latest = stamp
  }
  return latest
}

function workerAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  for (const worker of input.workers) {
    const state = workerStateOf(worker)
    const liveness = (worker.liveness ?? 'live').trim().toLowerCase()
    const terminalState = (worker.terminalState ?? '').trim().toLowerCase()
    const session = workerSessionOf(input, worker)
    const rootChatId = rootChatIdOf(input, session)
    const chat = session ? chats.get(session) : undefined
    const lastActivityAt = lastActivityOf(input, session, chat, worker)
    const silentFor = lastActivityAt === null ? null : options.now - lastActivityAt
    const base = {
      id: `worker_stalled_or_orphan:${worker.dispatchId}`,
      kind: 'worker_stalled_or_orphan' as const,
      dispatchId: worker.dispatchId,
      ...(session ? { targetChatId: session } : {}),
      ...(rootChatId ? { escalateChatId: rootChatId } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open' as WatchdogAlertStatus,
    }

    if (liveness === 'unverifiable' || terminalState === 'release_unknown') {
      alerts.push({
        ...base,
        subKind: 'unverifiable_worker',
        severity: 'critical',
        title: `Worker 存活未知：${worker.dispatchId}`,
        detail: `dispatch ${worker.dispatchId} 的存活状态无法核实（liveness=${liveness || 'unknown'}，terminalState=${terminalState || 'unknown'}），属红线：插件不会盲杀或自动重派。`,
        remediationMode: 'escalate_only',
      })
      continue
    }

    const settled = SETTLED_WORKER_STATES.has(state) || liveness === 'exited'
    if (terminalState === 'reclaimable' && settled) {
      alerts.push({
        ...base,
        subKind: 'reclaimable_worker',
        severity: 'warning',
        title: `可安全释放的残留 Worker：${worker.dispatchId}`,
        detail: `dispatch ${worker.dispatchId} 已终结（state=${state || 'unknown'}）且终端标记为 reclaimable，可直接 worker-release，不涉及代码或分支。`,
        remediationMode: 'auto_release_worker',
      })
      continue
    }

    if (LIVE_WORKER_STATES.has(state) && silentFor !== null && silentFor > WATCHDOG_STALL_MS) {
      alerts.push({
        ...base,
        subKind: 'stalled_worker',
        severity: 'critical',
        title: `Worker 疑似僵死：${worker.dispatchId}`,
        detail: `dispatch ${worker.dispatchId} 仍为 ${state}，但已 ${Math.round(silentFor / 60_000)} 分钟没有输出，属红线：需人工核实后再决定终止或重派。`,
        remediationMode: 'escalate_only',
      })
    }
  }
  return alerts
}

/* ------------------------------------------------------------------ probe 3: chats and items */

function chatAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  const staleMs = Math.max(1, options.staleHours) * 3_600_000
  // Without an orchestrator bot there is no orchestration chain to police: a plain downstream
  // session is not「非编排下游」and nobody could act on a needs-you or ghost finding.
  const orchestrator = resolveBot(input.bots, input.orchestratorBot)

  for (const binding of input.bindings) {
    const target = normalizeSessionId(binding.targetChatId)
    if (!target) continue
    const chat = chats.get(target)
    if (!chat || chat.closed !== true) continue
    const sessionId = normalizeSessionId(binding.sessionId)
    const owner = input.sessions.find((row) => row.chatId === sessionId)
    alerts.push({
      id: `orphan_chat_or_item:stale_binding:${sessionId ?? 'unknown'}:${target}`,
      kind: 'orphan_chat_or_item',
      subKind: 'stale_binding',
      severity: 'warning',
      title: `失效绑定：${target}`,
      detail: `绑定表里 ${sessionId ?? '（未知会话）'} 仍指向已关闭会话 ${target}${binding.subject ? `（${binding.subject}）` : ''}，需要解绑。`,
      remediationMode: 'auto_orchestrator_unbind',
      ...(sessionId ? { targetChatId: sessionId } : {}),
      ...(sessionId ? { routingChatId: owner?.rootChatId ?? sessionId } : {}),
      ...(owner?.botName ? { targetBotName: owner.botName } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open',
    })
  }

  for (const session of input.sessions) {
    if (session.home || session.closed) continue
    if (session.depth <= 0) continue
    const base = {
      kind: 'orphan_chat_or_item' as const,
      targetChatId: session.chatId,
      routingChatId: session.rootChatId,
      escalateChatId: session.rootChatId,
      ...(session.botName ? { targetBotName: session.botName } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open' as WatchdogAlertStatus,
    }

    if (orchestrator && session.itemStatuses.includes('needs_you')) {
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:downstream_needs_you:${session.chatId}`,
        subKind: 'downstream_needs_you',
        severity: 'warning',
        title: `下游误设待你确认：${session.botName ?? session.chatId}`,
        detail: `下游会话 ${session.chatId} 存在 needs-you Item「${session.itemTitles[session.itemStatuses.indexOf('needs_you')] ?? ''}」，应改回 planned 并把问题回传编排 Bot。`,
        remediationMode: 'auto_orchestrator_downgrade',
        // Execution-layer: mail the downstream Bot that actually holds the noisy Item.
        routingChatId: session.chatId,
        ...(session.botName ? { routingBotName: session.botName } : {}),
      })
    }

    // A binding that still points at this downstream chat in an active state (`waiting_user`,
    // `waiting_bot`, …) means the orchestrator is normally waiting on a person or a bot. Such a
    // keepalive is never an orphan just because it has been silent for a few hours; only an upstream
    // that is really gone, or a silent chat nobody binds, may be cleaned up.
    const activelyBound = input.bindings.some(
      (binding) =>
        normalizeSessionId(binding.targetChatId) === session.chatId &&
        !INACTIVE_BINDING_STATUSES.has((binding.status ?? '').trim().toLowerCase()),
    )
    const upstreamOpen = !session.rootClosed && !session.rootReclaimed
    const silentOnlyKeepalive =
      session.activeWorkerCount === 0 &&
      session.itemStatuses.length > 0 &&
      session.itemStatuses.every((status) => status === 'planned') &&
      session.lastActivityAt !== null &&
      options.now - session.lastActivityAt > staleMs &&
      !(upstreamOpen && activelyBound)
    // A downstream tree that still runs a worker is not orphaned by its upstream closing.
    const upstreamGone = (session.rootClosed || session.rootReclaimed) && session.activeWorkerCount === 0
    if (upstreamGone || silentOnlyKeepalive) {
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:orphan_downstream_chat:${session.chatId}`,
        subKind: 'orphan_downstream_chat',
        severity: 'warning',
        title: `残留下游会话：${session.botName ?? session.chatId}`,
        detail: upstreamGone
          ? `下游会话 ${session.chatId} 的上游任务已${session.rootClosed ? '关闭' : '回收'}，它仍未关闭，需要清理。`
          : `下游会话 ${session.chatId} 已静默超过 ${Math.round(staleMs / 3_600_000)} 小时，只剩 planned 保活 Item，需要清理。`,
        remediationMode: 'auto_orchestrator_cleanup',
      })
    }

    const ghost =
      Boolean(orchestrator) &&
      session.itemStatuses.includes('in_progress') &&
      session.activeWorkerCount === 0 &&
      (session.lastActivityAt === null || options.now - session.lastActivityAt > WATCHDOG_STALL_MS)
    if (ghost) {
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:ghost_in_progress:${session.chatId}`,
        subKind: 'ghost_in_progress',
        severity: 'critical',
        title: `假忙 Item：${session.botName ?? session.chatId}`,
        detail: `会话 ${session.chatId} 的 Item「${session.itemTitles[session.itemStatuses.indexOf('in_progress')] ?? ''}」处于 in_progress，但关联树没有活跃 Worker 且已超过 15 分钟无活动，属红线。`,
        remediationMode: 'escalate_only',
      })
    }
  }
  return alerts
}

/* ------------------------------------------------------------------ probe 4: worktrees */

/**
 * A worker that still owns its worktree: anything not settled or stopped, plus a worker whose
 * liveness could not be verified (killing or reclaiming that one would be blind).
 */
function holdsWorktree(worker: RawWorker): boolean {
  const liveness = (worker.liveness ?? 'live').trim().toLowerCase()
  if (liveness === 'unverifiable') return true
  const state = workerStateOf(worker)
  return !SETTLED_WORKER_STATES.has(state) && !STOPPED_WORKER_STATES.has(state)
}

function worktreeAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  const staleMs = Math.max(WORKTREE_MIN_STALE_HOURS, options.staleHours) * 3_600_000
  const busyPaths = new Set(
    input.workers
      .filter((worker) => holdsWorktree(worker))
      .map((worker) => workspacePathOf(worker.workspace))
      .filter((path): path is string => Boolean(path)),
  )

  for (const worktree of input.worktrees) {
    const path = (worktree.path ?? '').trim()
    if (path.length === 0) continue
    if (worktree.isMainWorktree === true || worktree.botHome === true) continue
    if (busyPaths.has(path)) continue
    const worktreeAgents = worktree.agents ?? []
    const agentRows = input.agents.filter((agent) => (agent.worktreeId ?? '') === worktree.worktreeId)
    // A folder Orca never opened a session in is not this plugin's business.
    const sessionIds = worktreeAgents
      .map((agent) => normalizeSessionId(agent.orcaSessionId))
      .filter((id): id is string => Boolean(id))
    if (sessionIds.length === 0 && agentRows.length === 0) continue
    // An open pane — in `worktree ps` or in `agent list` — means a person is working in there.
    const openAgentStates = [...worktreeAgents, ...agentRows]
      .map((agent) => (agent.state ?? '').trim().toLowerCase())
      .filter((state) => state.length > 0 && !CLOSED_AGENT_STATES.has(state))
    if (openAgentStates.length > 0) continue
    const openSessions = sessionIds.filter((id) => chats.get(id)?.closed !== true)
    const openAgents = agentRows.filter(
      (agent) => !CLOSED_AGENT_STATES.has((agent.state ?? '').trim().toLowerCase()),
    )
    if (openSessions.length > 0 || openAgents.length > 0) {
      // Only real timestamps count: an unknown activity is never「很久没动」.
      const activities: number[] = []
      for (const id of openSessions) {
        const stamp = stampOf(chats.get(id)?.lastActivityAt)
        if (stamp !== null) activities.push(stamp)
      }
      for (const agent of openAgents) {
        const stamp = stampOf(agent.updatedAt)
        if (stamp !== null) activities.push(stamp)
      }
      if (activities.length === 0) continue
      if (options.now - Math.max(...activities) <= staleMs) continue
    }

    const probe = input.gitProbes[path]
    const reasons: string[] = []
    let verdict: string
    if (!probe) {
      // Never report「干净」for a worktree nobody probed: that would invite a blind delete.
      verdict = 'Git 状态未探测（待人工核查）'
    } else if (probe.error) {
      verdict = `Git 状态探测失败（待人工核查）：${probe.error}`
    } else {
      if (probe.isDirty) reasons.push(`未提交改动 ${probe.changedFiles.length} 个文件`)
      if (probe.aheadCount > 0) reasons.push(`未推送提交 ${probe.aheadCount} 个`)
      if (!probe.hasUpstream) reasons.push('无上游分支')
      verdict = reasons.length > 0 ? `存在${reasons.join('、')}` : '干净'
    }
    const branch = worktree.branch ?? '（无分支）'
    alerts.push({
      id: `orphan_worktree:${path}`,
      kind: 'orphan_worktree',
      subKind: 'orphan_worktree',
      severity: 'warning',
      title: `残留 Worktree：${branch}`,
      detail: `${path}（${branch}）无活跃 Worker、无未关闭会话关联，当前${verdict}。红线项：插件绝不自动删除任何 worktree 或分支。`,
      remediationMode: 'escalate_only',
      worktreePath: path,
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open',
    })
  }
  return alerts
}

/* ------------------------------------------------------------------ probe 5: un-relayed replies */

/**
 * A downstream Bot replied to the orchestrator, the mail is still unread, and it has sat silent past
 * the short threshold: the secretary has not relayed it to the owner. The reminder goes to the
 * secretary (orchestration layer) so it补传, never to the downstream Bot itself.
 */
function replyUnrelayedAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const roots = input.sessions.filter((session) => session.depth === 0 && !session.closed)
  if (roots.length === 0 || input.inbox.length === 0) return alerts
  const downstreamOfRoot = new Map<string, Set<string>>()
  for (const session of input.sessions) {
    if (session.depth <= 0) continue
    const rows = downstreamOfRoot.get(session.rootChatId) ?? new Set<string>()
    rows.add(session.chatId)
    downstreamOfRoot.set(session.rootChatId, rows)
  }
  for (const root of roots) {
    const descendants = downstreamOfRoot.get(root.chatId) ?? new Set<string>()
    if (descendants.size === 0) continue
    for (const message of input.inbox) {
      if ((message.read ?? 1) !== 0) continue
      if (isWatchdogMail(message)) continue
      const to = normalizeSessionId(message.to_handle)
      if (to !== root.chatId) continue
      const from = normalizeSessionId(message.from_handle)
      if (!from || !descendants.has(from)) continue
      const at = mailTime(message)
      if (at === 0 || options.now - at < REPLY_UNRELAYED_SILENT_MS) continue
      alerts.push({
        id: `reply_arrived_unrelayed:${root.chatId}:${message.id}`,
        kind: 'orphan_chat_or_item',
        subKind: 'reply_arrived_unrelayed',
        severity: 'warning',
        title: `回信未转达：${root.botName ?? root.chatId}`,
        detail: `下游会话 ${from} 回了信${message.subject ? `（${message.subject}）` : ''}，已超过 ${Math.round(REPLY_UNRELAYED_SILENT_MS / 60_000)} 分钟未转达给 owner，请${root.botName ?? '编排 Bot'}补传回信。`,
        remediationMode: 'auto_orchestrator_relay',
        targetChatId: root.chatId,
        routingChatId: root.chatId,
        sourceChatId: from,
        escalateChatId: root.chatId,
        ...(root.botName ? { routingBotName: root.botName } : {}),
        detectedAt: options.now,
        attempts: 0,
        maxAttempts: WATCHDOG_MAX_ATTEMPTS,
        status: 'open',
      })
    }
  }
  return alerts
}

/* ------------------------------------------------------------------ the scan */

const SEVERITY_RANK: Record<WatchdogAlert['severity'], number> = { critical: 0, warning: 1 }
const SUBKIND_ORDER: WatchdogSubKind[] = [
  'quota_resume_overdue',
  'reclaimable_worker',
  'stalled_worker',
  'unverifiable_worker',
  'orphan_downstream_chat',
  'stale_binding',
  'downstream_needs_you',
  'reply_arrived_unrelayed',
  'ghost_in_progress',
  'orphan_worktree',
]

/** The four read-only probes, deduplicated by their stable id and ordered for the drawer. */
export function scanWatchdog(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const found = [
    ...quotaAlerts(input, options),
    ...workerAlerts(input, options),
    ...chatAlerts(input, options),
    ...worktreeAlerts(input, options),
    ...replyUnrelayedAlerts(input, options),
  ]
  const unique = new Map<string, WatchdogAlert>()
  for (const alert of found) {
    if (!unique.has(alert.id)) unique.set(alert.id, alert)
  }
  return [...unique.values()].sort(
    (left, right) =>
      SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
      SUBKIND_ORDER.indexOf(left.subKind) - SUBKIND_ORDER.indexOf(right.subKind) ||
      left.id.localeCompare(right.id),
  )
}

/** The view both surfaces read: counts derived from the alerts, never stored. */
export function watchdogView(
  alerts: WatchdogAlert[],
  options: { enabled: boolean; lastScanAt: number | null },
): WatchdogView {
  // A project the watchdog has already handled on its own — or is silently cooling down before a
  // second attempt — is not something a person needs to see. Hiding `auto_dispatched` here keeps the
  // drawer and the「巡检」pill zero-noise for autonomous work. The finding still lives in the state
  // machine (`lastWatchdogAlerts` / `stored.watchdog`), so a problem that survives both cooldowns
  // reappears the moment it escalates to `circuit_broken`. `open` / `escalated` / `circuit_broken`
  // and a manually `ignored` alert stay visible.
  const visible = alerts.filter((alert) => alert.status !== 'auto_dispatched')
  return {
    enabled: options.enabled,
    lastScanAt: options.lastScanAt,
    alerts: visible,
    counts: {
      total: visible.length,
      critical: visible.filter((alert) => alert.severity === 'critical').length,
      warning: visible.filter((alert) => alert.severity === 'warning').length,
    },
  }
}

/* ------------------------------------------------------------------ state machine */

function stateEntry(alert: WatchdogAlert, previous: WatchdogAlertState | undefined): WatchdogAlertState {
  const signature = watchdogSignature(alert)
  if (previous && previous.signature === signature) return { ...previous }
  return { signature, attempts: 0 }
}

/** Re-applies the persisted history to a fresh scan, so the drawer shows the real attempt count. */
export function applyWatchdogState(
  alerts: WatchdogAlert[],
  state: WatchdogState,
  now: number,
): WatchdogAlert[] {
  return alerts.map((alert) => {
    const entry = stateEntry(alert, state[alert.id])
    const next: WatchdogAlert = { ...alert, attempts: entry.attempts ?? 0, status: 'open' }
    // A breaker / escalation is only real once the escalation mail actually landed: `escalatedAt` is
    // written after a successful send, so a refused send can never make the drawer claim「已熔断」.
    if (entry.ignoredUntil !== undefined && entry.ignoredUntil > now) next.status = 'ignored'
    else if (entry.escalatedAt !== undefined) {
      next.status = alert.remediationMode === 'escalate_only' ? 'escalated' : 'circuit_broken'
    } else if ((entry.attempts ?? 0) > 0) next.status = 'auto_dispatched'
    if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
    return next
  })
}

/** Drops history for alerts that disappeared: a fixed problem must not remember its attempts. */
export function pruneWatchdogState(state: WatchdogState, liveIds: string[]): WatchdogState {
  const live = new Set(liveIds)
  const next: WatchdogState = {}
  for (const [id, entry] of Object.entries(state)) {
    if (live.has(id)) next[id] = entry
  }
  return next
}

function remediationSteps(alert: WatchdogAlert): string[] {
  switch (alert.remediationMode) {
    case 'auto_orchestrator_resume':
      return [
        `1. 用 \`orca orchestration worker-show --dispatch ${alert.dispatchId ?? '<id>'}\` 核实该 Worker 已 exited。`,
        `2. 确认后重新派发：\`--retry-of ${alert.dispatchId ?? '<id>'}\`；若无法续跑，请说明原因。`,
        '3. 不要因为额度限流而跳过原任务范围。',
      ]
    case 'auto_orchestrator_cleanup':
      return [
        '1. 确认该下游会话没有未完成交付。',
        '2. 关闭它未关闭的 Item（`orca bot item done` / `item cancel`）并结束该会话。',
        '3. 不要删除任何 worktree 或分支。',
      ]
    case 'auto_orchestrator_unbind':
      return [
        '1. 在 memory/session-bindings.md 里删掉该行，或把 status 改成 released。',
        '2. 该绑定对应的 Item 若仍未关闭，先把它关闭。',
        '3. 不要重新打开那个已关闭的会话。',
      ]
    case 'auto_orchestrator_downgrade':
      return [
        '1. 把下游会话的 needs-you Item 改回 planned。',
        '2. 用 `orca orchestration reply` 把真正需要 owner 拍板的问题回传给编排 Bot。',
      ]
    case 'auto_orchestrator_relay':
      return [
        `1. 把下游会话 ${alert.sourceChatId ?? alert.targetChatId ?? ''} 的回信补传给 owner（转达核心结论与需要 owner 决策的点）。`,
        '2. 在绑定表把该分支的 current_action 更新为已转达。',
        '3. 不要重派或改写下游的原始结论。',
      ]
    default:
      return ['1. 该项属于红线：插件不会自动重派、终止或删除，请人工核实后给出结论。']
  }
}

function watchdogHandoff(alert: WatchdogAlert, orchestrator: { botName: string; chatId: string | null }, attempt: number): WatchdogAction {
  const chat = alert.routingChatId ?? orchestrator.chatId ?? undefined
  const bot = alert.routingBotName ?? orchestrator.botName
  return {
    kind: 'send_handoff',
    alertId: alert.id,
    bot,
    ...(chat ? { chat } : {}),
    subject: `${WATCHDOG_MARKER} 自治处置：${alert.title}`,
    body: [
      `${WATCHDOG_MARKER} 自治处置：${alert.title}`,
      '',
      alert.detail,
      '',
      ...remediationSteps(alert),
      '',
      '自治处置成功请静默闭环，无需打扰 owner；仅遇风险或无法处置时才升级。',
      `（第 ${attempt}/${alert.maxAttempts} 次自动催办；同一告警 15 分钟内不重复发送。）`,
    ].join('\n'),
    type: 'handoff',
  }
}

function escalationHandoff(alert: WatchdogAlert, orchestrator: { botName: string; chatId: string | null }): WatchdogAction {
  // P0-2: a breaker / red-line escalation is orchestration-layer. It always goes back to the
  // orchestrator bot (at the alert's root chat when known), never to the downstream bot the fault
  // happened to live under — that bot cannot decide anything for the owner.
  const chat = alert.escalateChatId ?? orchestrator.chatId ?? undefined
  const bot = orchestrator.botName
  const reason =
    alert.remediationMode === 'escalate_only'
      ? '该项属于红线，插件不做任何自动处置。'
      : `已自动催办 ${alert.attempts} 次仍未恢复，已熔断，插件不再自动处置。`
  return {
    kind: 'send_handoff',
    alertId: alert.id,
    bot,
    ...(chat ? { chat } : {}),
    subject: `${WATCHDOG_ESCALATE_MARKER} 需人工确认：${alert.title}`,
    body: [
      `${WATCHDOG_ESCALATE_MARKER} 需人工确认：${alert.title}`,
      '',
      alert.detail,
      '',
      reason,
      '请人工核实并给出结论；插件已同时提醒 owner。',
    ].join('\n'),
    type: 'handoff',
  }
}

/**
 * The tiered-autonomy decision: which alerts may be handled silently, which need one structured
 * nudge, and which are red lines or have already failed twice and must reach a human.
 */
export function planWatchdogActions(input: WatchdogPlanInput): WatchdogPlan {
  const state: WatchdogState = {}
  const alerts: WatchdogAlert[] = []
  const actions: WatchdogAction[] = []

  for (const alert of input.alerts) {
    const entry = stateEntry(alert, input.state[alert.id])
    const next: WatchdogAlert = { ...alert, attempts: entry.attempts ?? 0 }
    state[alert.id] = entry

    if (entry.ignoredUntil !== undefined && entry.ignoredUntil > input.now) {
      next.status = 'ignored'
      alerts.push(next)
      continue
    }

    const attempts = entry.attempts ?? 0
    const redLine = alert.remediationMode === 'escalate_only'
    const cooling =
      entry.lastDispatchedAt !== undefined && input.now - entry.lastDispatchedAt < WATCHDOG_COOLDOWN_MS
    // The second attempt gets its own cooldown window: the breaker only trips once that window has
    // expired and the finding is still there.
    if (redLine || (attempts >= alert.maxAttempts && !cooling)) {
      next.status = redLine ? 'escalated' : 'circuit_broken'
      if (entry.escalatedAt === undefined) {
        entry.escalatedAt = input.now
        if (input.orchestrator) {
          // `next` carries the real attempt count, so the escalation never says「已自动催办 0 次」.
          actions.push(escalationHandoff(next, input.orchestrator))
          next.lastActionMessage = '已升级给编排 Bot 与 owner'
        } else {
          next.lastActionMessage = '已提醒 owner（未配置编排 Bot）'
        }
        actions.push({
          kind: 'notify',
          alertId: alert.id,
          title: `Task Flow 健康巡检：${alert.title}`,
          body: alert.detail,
        })
        next.lastActionAt = input.now
      } else if (entry.lastDispatchedAt !== undefined) {
        next.lastActionAt = entry.lastDispatchedAt
      }
      alerts.push(next)
      continue
    }

    if (!input.autoDispatch) {
      next.status = 'open'
      alerts.push(next)
      continue
    }

    if (cooling) {
      next.status = attempts > 0 ? 'auto_dispatched' : 'open'
      next.lastActionAt = entry.lastDispatchedAt
      alerts.push(next)
      continue
    }

    if (alert.remediationMode === 'auto_release_worker') {
      if (!alert.dispatchId) {
        next.status = 'open'
        alerts.push(next)
        continue
      }
      entry.attempts = attempts + 1
      entry.lastDispatchedAt = input.now
      next.attempts = entry.attempts
      next.status = 'auto_dispatched'
      next.lastActionAt = input.now
      next.lastActionMessage = `已自动释放 Worker ${alert.dispatchId}（第 ${entry.attempts}/${alert.maxAttempts} 次）`
      actions.push({ kind: 'release_worker', alertId: alert.id, dispatchId: alert.dispatchId })
      alerts.push(next)
      continue
    }

    if (!input.orchestrator) {
      // Without a configured orchestrator bot there is nobody to instruct: stay open and silent.
      next.status = 'open'
      alerts.push(next)
      continue
    }

    entry.attempts = attempts + 1
    entry.lastDispatchedAt = input.now
    next.attempts = entry.attempts
    next.status = 'auto_dispatched'
    next.lastActionAt = input.now
    const routedDownstream = Boolean(
      alert.routingBotName &&
        alert.routingBotName.toLowerCase() !== input.orchestrator.botName.toLowerCase(),
    )
    next.lastActionMessage = routedDownstream
      ? `已把结构化处置指令发给下游 Bot ${alert.routingBotName}（第 ${entry.attempts}/${alert.maxAttempts} 次）`
      : `已把结构化处置指令发给编排 Bot（第 ${entry.attempts}/${alert.maxAttempts} 次）`
    actions.push(watchdogHandoff(alert, input.orchestrator, entry.attempts))
    alerts.push(next)
  }

  return { alerts, actions, state }
}
