// The health watchdog: four deterministic read-only probes plus the tiered-autonomy state machine
// that decides what the plugin may do about what they found. Everything in `scanWatchdog`,
// `collectWatchdogInput`, `planWatchdogActions` and `applyWatchdogState` is pure — same input, same
// output, no clock it was not handed — so every rule below is directly testable. The only side
// effects live in the runtime, which executes the actions this module plans.
import {
  CLOSED_ITEM_STATUSES,
  WATCHDOG_ESCALATE_MARKER,
  WATCHDOG_MARKER,
  isConfirmedNonGit,
  normalizePathForCompare,
  type BindingRow,
  type BoardCard,
  type GitProbe,
  type RawAgent,
  type RawBot,
  type RawChat,
  type RawInboxMessage,
  type RawItem,
  type RawItemQuestion,
  type RawWork,
  type RawWorker,
  type RawWorkerShow,
  type RawWorktree,
  type SessionNode,
  type SessionRelationTree,
  type WatchdogAlert,
  type WatchdogAlertStatus,
  type WatchdogDispatchOwner,
  type WatchdogKind,
  type WatchdogProbeFailures,
  type WatchdogRemediationMode,
  type WatchdogSubKind,
  type WatchdogView,
  type CloseRefusalCategory,
} from './protocol.ts'
import {
  classifyCloseRefusalV2,
} from './cleanup-policy.ts'
import {
  buildMainWorktreePathMatcher,
  dispatchRefsOfLink,
  normalizeSessionId,
  resolveBot,
  workerTerminalSessionId,
  workspacePathOf,
} from './graph-builder.ts'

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
  /**
   * Whether this session's Items were really read. `false` means `bot item list` failed for its bot,
   * so an empty `itemStatuses` is「unknown」, never evidence of「zero open Items」.
   */
  itemsKnown?: boolean
  /** An `agent list` row for this chat is `working` right now: the bot is busy, not idle history. */
  hasWorkingAgent?: boolean
  /** The worktree paths this session owns, so an agent working inside one still counts as activity. */
  workspacePaths?: string[]
  /** The session that spawned this one, when the tree knows it: lets `chainChatIds` walk any depth. */
  parentChatId?: string | null
  /** The needs-you Items this session holds, with their structured question cards. */
  needsYouItems?: { number: number | null; title: string; question?: RawItemQuestion | null }[]
  /** Structured last-turn state when Orca reports it; an open turn is active work, never orphaned. */
  lastTurn?: RawChat['lastTurn']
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
const HOUR_MS = 3_600_000
/** The full-scan Orphan Reaper's own silent-hours threshold (independent of `staleHours`). */
export const ORPHAN_CLOSE_STALE_HOURS = 4
/** Consecutive same-reason hard refusals before an orphan auto-close is silently let go (静默放过). */
export const ORPHAN_HARD_REFUSAL_LIMIT = 3
/** How many chats the full-scan Orphan Reaper inspects in a single round; the rest continue next round. */
export const REAPER_MAX_PER_ROUND = 100
/** The 5 finding kinds the watchdog handles autonomously and silently — never a visible alarm. */
const AUTO_HANDLED_SUBKINDS = new Set<WatchdogSubKind>([
  'reclaimable_worker',
  'stale_binding',
  'downstream_needs_you',
  'reply_arrived_unrelayed',
])
/**
 * A real failure streak after which an auto-handled finding degrades to a low-noise `info` drawer
 * hint instead of retrying silently forever. `retained` / `looking` / `already` never count.
 */
export const AUTO_HANDLED_MAX_REAL_FAILURES = 3
/**
 * Whether a finding belongs to the A-class the watchdog may handle on its own and keep out of every
 * visible surface (pill / counts / drawer / mobile). `orphan_downstream_chat` is split: its autoClose
 * variant is A-class, its leftover variant (open Item still pending) stays a visible B-class warning.
 */
export function isAutoHandledAlert(
  alert: Pick<WatchdogAlert, 'subKind' | 'remediationMode'>,
): boolean {
  if (AUTO_HANDLED_SUBKINDS.has(alert.subKind)) return true
  return alert.subKind === 'orphan_downstream_chat' && alert.remediationMode === 'auto_close_chat'
}
const EXECUTION_LAYER_MODES = new Set<WatchdogRemediationMode>([
  'auto_orchestrator_resume',
  'auto_orchestrator_cleanup',
  'auto_orchestrator_downgrade',
])
const ORCHESTRATION_LAYER_MODES = new Set<WatchdogRemediationMode>([
  'auto_orchestrator_unbind',
  'auto_orchestrator_relay',
])

const STOPPED_WORKER_STATES = new Set(['failed', 'stopped', 'exited', 'cancelled', 'canceled', 'error', 'dead'])
const LIVE_WORKER_STATES = new Set(['working', 'ready', 'active', 'running', 'started', 'in_progress', 'in-progress'])
/** States of a helper that really took the task over: aligned with the live worker states. */
const ACTIVE_HELPER_STATES = LIVE_WORKER_STATES
/** A terminal state only counts as settled when it is on this explicit list. */
const SETTLED_WORKER_STATES = new Set(['succeeded', 'failed', 'stopped', 'canceled', 'cancelled', 'abandoned'])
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
  /** Who owns each dispatch (executor bot chat + task root chat), keyed by dispatch id. */
  dispatchOwners?: WatchdogDispatchOwners
  /** Per-bot Item rows, so a dispatch can be tied to its Item and closed state. */
  itemsByBot?: Record<string, RawItem[]>
  /** Per-bot Work rows, carrying each dispatch's real `startedAt`. */
  workByBot?: Record<string, RawWork[]>
  /** `worktree ps` failed this round: worktree evidence is unknown, never「no active agent」. */
  worktreePsFailed?: boolean
  /** `worktree ps` returned a page-truncated result: active-agent evidence is incomplete. */
  worktreePsTruncated?: boolean
  /** The supplemental `agent list --state working` probe failed/errored this round. */
  supplementProbeFailed?: boolean
  /**
   * Bots whose `bot item list` failed this round: their Items are unknown, never「zero open Items」.
   * The Reaper skips every session of such a bot.
   */
  unknownItemBots?: string[]
  /** Which read-only probes failed this round; any global failure skips the Reaper wholesale. */
  probeFailures?: WatchdogProbeFailures
  /**
   * The 12-row `worker-show` probe budget truncated this round's details, so an active Worker may be
   * missing the detail that names its chat. Only then does an unattributable active Worker fall back
   * to a conservative whole-round skip (a resolved detail that names no chat is just a pure PTY).
   */
  workerDetailsTruncated?: boolean
  /**
   * Chat id → owning Bot id, so the full-scan Orphan Reaper can read a detached chat's Items and
   * decide `itemsKnown` without the relation tree. Absent in hand-built test inputs (no reaping).
   */
  chatBotIds?: Record<string, string>
}

/** `dispatchOwners` may be handed over as a plain record or a Map. */
export type WatchdogDispatchOwners =
  | Record<string, WatchdogDispatchOwner>
  | Map<string, WatchdogDispatchOwner>

export type WatchdogScanOptions = {
  now: number
  /** The silent-hours threshold for a downstream session that only keeps a planned item alive. */
  staleHours: number
  /**
   * The independent silent-hours threshold for the full-scan Orphan Reaper: a settled downstream chat
   * that nobody actively owns is closed after this quiet window, whatever `staleHours` says.
   */
  orphanCloseStaleHours?: number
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
  /** Bots whose `bot item list` failed this round: their Items are unknown, never empty. */
  unknownItemBots?: Set<string>
  dispatchOwners?: WatchdogDispatchOwners
  itemsByBot?: Record<string, RawItem[]>
  workByBot?: Record<string, RawWork[]>
  worktreePsFailed?: boolean
  worktreePsTruncated?: boolean
  supplementProbeFailed?: boolean
  /** Which read-only probes failed this round, so the Reaper can fail-safe to「skip」. */
  probeFailures?: WatchdogProbeFailures
  /** The `worker-show` detail budget was truncated this round (see `WatchdogScanInput`). */
  workerDetailsTruncated?: boolean
}

export type WatchdogAlertState = {
  /** The alert shape this history belongs to; a changed shape starts a fresh history. */
  signature: string
  attempts?: number
  lastDispatchedAt?: number
  escalatedAt?: number
  ignoredUntil?: number
  /** A person delegated this finding by hand: no re-dispatch and no escalation before this stamp. */
  delegatedUntil?: number
  /** The orchestrator chat that delegation opened, so the drawer can jump straight into it. */
  delegatedChatId?: string
  /** Real watchdog cycles this finding has survived; only `runWatchdogCycle` ever bumps it. */
  seenCycles?: number
  /** Set once A1 auto-delegated this fingerprint: it is never auto-delegated a second time. */
  autoDelegated?: boolean
  autoDelegatedAt?: number
  /** The alert family this history belongs to, so pruning can protect it by kind. */
  kind?: WatchdogKind
  /**
   * The state signature a permanent「不再提醒」was bound to. Equal → hidden forever (across 24h and
   * restarts); different → the underlying state really changed, so the alert revives.
   */
  permanentlyIgnoredSignature?: string
  /** Why a terminal was retained, persisted so a 15s refresh never loses the reason. */
  retainedReason?: string
  /** The state signature that was retained: equal → stop auto-releasing until the state changes. */
  retainedSignature?: string
  /**
   * A light, non-locking drawer hint (`looking`): the tab is being viewed, so auto-close backs off
   * for one cooldown and retries later; the alert is shown as `info` and never trips the breaker.
   */
  softHint?: 'looking'
  /**
   * Genuine failures (the autonomous action did not land) in a row for this target. `retained` /
   * `looking` / `already` answers never count. At {@link AUTO_HANDLED_MAX_REAL_FAILURES} the finding
   * degrades to a low-noise `info` drawer hint instead of retrying silently forever.
   */
  realFailures?: number
  /** Structured permanent target-unreachable failures, counted separately from the 2-strike breaker. */
  unreachableFailures?: number
  /** Set once a `reply_arrived_unrelayed` handoff was delivered: the same unread mail never re-wakes. */
  relayDeliveredAt?: number
  /** Consecutive same-reason hard refusals of `auto_close_chat` (looking / temporary busy never count). */
  hardRefusalCount?: number
  /** The refusal signature the current `hardRefusalCount` streak belongs to. */
  hardRefusalSignature?: string
  /**
   * Epoch ms the orphan auto-close was silently let go (静默放过) after the refusal limit. The field
   * keeps its historical `legacyPausedAt` name (renaming it would churn persisted state) but now means
   * the silent-pass stamp recorded by {@link recordHardRefusalForAlert}.
   */
  legacyPausedAt?: number
}

export type WatchdogState = Record<string, WatchdogAlertState>

function finiteStamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
}

/**
 * Records one hard refusal for an `auto_close_chat` alert. The streak only counts the same refusal
 * signature; a different reason restarts at 1. When the same reason reaches
 * {@link ORPHAN_HARD_REFUSAL_LIMIT} AND the chat's safety red lines are all clear, the alert is
 * **silently let go**: it stops auto-retrying, produces no warning / record / red dot, and only a
 * plugin log line is written. A refusal while safety is still unclear (`safetyClear === false`,
 * e.g. an unknown probe) never pauses the alert.
 */
export function recordHardRefusalForAlert(
  state: WatchdogAlertState,
  signature: string,
  now: number,
  options: { safetyClear?: boolean; probeFailures?: WatchdogProbeFailures } = {},
): WatchdogAlertState {
  const sig = String(signature ?? '').trim()
  // `looking` (viewed tab) and transient busy/unread are recoverable backoffs, never hard refusals:
  // they must not accumulate the stop-loss streak or silent-pass the orphan.
  const category = refusalCategoryFromText(sig)
  if (category === 'looking' || category === 'temporary') return { ...state }
  const same =
    state.hardRefusalSignature !== undefined &&
    state.hardRefusalSignature === sig &&
    (state.hardRefusalCount ?? 0) > 0
  const count = same ? (state.hardRefusalCount ?? 0) + 1 : 1
  const stamp = finiteStamp(now) ?? 0
  // B1: never silently pass while the safety red lines may still be unclear. An `open_items` / `safety`
  // refusal category, or a failed inbound-inbox probe, overrides any caller-supplied `safetyClear` so
  // the alert keeps blocking/retrying instead of vanishing into the silent-pass state.
  const safetyClear =
    options.safetyClear !== false &&
    category !== 'open_items' &&
    category !== 'safety' &&
    options.probeFailures?.inbox !== true
  const next: WatchdogAlertState = {
    ...state,
    hardRefusalCount: count,
    hardRefusalSignature: sig,
  }
  if (same && state.legacyPausedAt !== undefined) {
    // Keep the original silent-pass stamp once paused.
    next.legacyPausedAt = state.legacyPausedAt
  } else if (count >= ORPHAN_HARD_REFUSAL_LIMIT && safetyClear) {
    next.legacyPausedAt = stamp
  } else {
    delete next.legacyPausedAt
  }
  return next
}

/** True when an alert has been silently let go after repeated hard refusals and must stop retrying. */
export function isLegacyPausedAlert(state: WatchdogAlertState | undefined): boolean {
  return (
    state?.legacyPausedAt !== undefined &&
    typeof state.legacyPausedAt === 'number' &&
    Number.isFinite(state.legacyPausedAt)
  )
}

function refusalCategoryFromText(text: string): CloseRefusalCategory {
  const raw = String(text ?? '').trim()
  if (raw === '') return 'unknown'
  const lower = raw.toLowerCase()
  if (
    /hard_platform|platform_locked|open_bot_requests|dead[_ -]?request|automation|system protection|系统保护|死请求/.test(
      lower,
    )
  ) {
    return 'hard_platform'
  }
  if (/\bmanual\b|home chat|group chat|teammate|other app|外部应用|群聊|他人会话|home 对话/.test(lower)) {
    return 'manual'
  }
  if (/open_items|open item|has open items|\bblocked\b|未关闭\s*item/.test(lower)) return 'open_items'
  if (/\blooking\b|正被查看/.test(lower)) return 'looking'
  // Canonical Orca refusal texts first, so a temporary 「cannot tell yet whether it is working」 is
  // never misread as a safety hard refusal by the loose `working` legacy matcher below.
  const canonical = classifyCloseRefusalV2(raw)
  if (canonical !== 'unknown') return canonical
  if (/\bsafety\b|\bworker\b|working|活跃\s*worker|待拍板/.test(lower)) return 'safety'
  if (/\btemporary\b|\bbusy\b|unread|忙碌|未读/.test(lower)) return 'temporary'
  return 'unknown'
}

export type WatchdogAction =
  | { kind: 'release_worker'; alertId: string; dispatchId: string }
  /** Log-only: a silently-handled finding that needs no CLI action (e.g. a reclaimable Worker left to
   *  Orca autoReleaseAt). Writes one `orca.log` line and touches no visible surface. */
  | { kind: 'log'; alertId: string; message: string }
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
  /** A1: the watchdog itself opened a standard orchestration task for a red-line / breaker finding. */
  | {
      kind: 'auto_delegate'
      alertId: string
      bot: string
      subject: string
      body: string
      type: 'handoff'
    }
  /** Silently close a settled, silent, unbound orphan downstream chat. */
  | {
      kind: 'auto_close_chat'
      alertId: string
      botId: string | null
      bot: string
      chatId: string
    }
  /** Relay a downstream needs-you decision to the orchestrator and send the downgrade correction. */
  | {
      kind: 'relay_needs_you'
      alertId: string
      orchestratorBot: string
      sessionId: string
      botId: string | null
      bot: string
      botName?: string
      chatId: string
      itemNumber?: number | null
      itemTitle: string
      question?: RawItemQuestion | null
    }
  /** Silently release a binding that still points at a closed chat (plugin-owned storage, no mail). */
  | { kind: 'release_binding'; alertId: string; targetChatId: string; sessionId: string; targetBot: string }
  /** Relay an arrived-but-unrelayed downstream reply to the orchestrator as a formal handoff. */
  | {
      kind: 'relay_reply'
      alertId: string
      bot: string
      chat?: string
      subject: string
      body: string
    }

export type WatchdogPlanInput = {
  now: number
  alerts: WatchdogAlert[]
  state: WatchdogState
  autoDispatch: boolean
  /** A1: may a surviving red-line / breaker finding be handed to the orchestrator automatically? */
  autoDelegate?: boolean
  /**
   * Whether this pass is a real watchdog cycle. Only a real cycle bumps `seenCycles`; a 15s refresh
   * never reaches this function at all, and a manual single-alert retry must not count as one either.
   */
  countCycle?: boolean
  /** The configured orchestrator bot, or null when none is set. */
  orchestrator: { botName: string; chatId: string | null } | null
  /** Whether a candidate chat is known to be closed; a closed chat is never a valid send target. */
  isChatClosed?: (chatId: string) => boolean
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

/**
 * A chat id only when Orca still reports that chat open and it is not the Bot Home chat. Nothing is
 * ever mailed into a closed chat (`session_caller_not_live`), and an orchestration action must never
 * land in a Bot's Home chat even when `showHomeChat` is on or a binding points there.
 */
function resolveOpenChatId(
  chatId: string | null | undefined,
  chats: Map<string, RawChat>,
): string | undefined {
  if (!chatId) return undefined
  const chat = chats.get(chatId)
  if (chat?.closed === true || chat?.home === true) return undefined
  return chatId
}

/** An inbox body is either JSON (the worker's own escalation payload) or prose. */
function payloadOfBody(body: string | null | undefined): Record<string, unknown> | null {
  const text = (body ?? '').trim()
  if (!text.startsWith('{')) return null
  try {
    return recordOf(JSON.parse(text))
  } catch {
    return null
  }
}

/**
 * Shared structured-mail parser: `senderPayload` wins over the host's top-level `botRequest`; a host
 * envelope with only `botRequest` (or an unusable explicit `senderPayload`) is not a direct payload
 * and returns null so callers can fall back to the message's own JSON body without reading `botRequest`.
 */
export function structuredSenderPayloadOf(value: unknown): Record<string, unknown> | null {
  const direct = recordOf(value)
  if (direct) {
    if ('senderPayload' in direct) {
      const nested = direct.senderPayload
      const nestedObject = recordOf(nested)
      if (nestedObject && Object.keys(nestedObject).length > 0) return nestedObject
      const nestedText = textOf(nested)
      if (nestedText.length > 0) {
        const parsedNested = payloadOfBody(nestedText)
        if (parsedNested) return parsedNested
      }
      // An explicit senderPayload that is unusable must never fall through to top-level botRequest.
      return null
    }
    if ('botRequest' in direct) return null
    return direct
  }
  const raw = textOf(value)
  if (raw.length === 0) return null
  const parsed = payloadOfBody(raw)
  return parsed ? structuredSenderPayloadOf(parsed) : null
}

/**
 * The structured payload of one inbox message: its own `payload` field first (object or JSON string),
 * preferring the host-wrapped `parsed.senderPayload` over the top-level `botRequest`, then the legacy
 * JSON `body` the worker escalations used to carry. Prose stays prose for the time parser.
 */
function payloadOf(message: RawInboxMessage | string | null | undefined): Record<string, unknown> | null {
  if (typeof message === 'string' || message === null || message === undefined) {
    return structuredSenderPayloadOf(message)
  }
  const fromPayload = structuredSenderPayloadOf(message.payload)
  if (fromPayload) return fromPayload
  return payloadOfBody(message.body)
}

function stampOf(value: unknown): number | null {
  // A zero stamp is「unknown」for every Orca activity field: reading it as 1970 would make a quiet
  // worker look stalled forever.
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  const text = textOf(value)
  if (text.length === 0) return null
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** Like `stampOf`, but also reads an epoch-ms string (`"1714564800000"`). */
function epochStampOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  const text = textOf(value)
  if (text.length === 0) return null
  if (/^\d{10,}$/.test(text)) {
    const numeric = Number(text)
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null
  }
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function mailTime(message: RawInboxMessage): number {
  return stampOf(message.created_at) ?? 0
}

function workerStateOf(worker: RawWorker): string {
  return (worker.state ?? '').trim().toLowerCase()
}

/**
 * Whether a worker finished successfully and handed its terminal to a follow-up dispatch. Orca only
 * exposes that on `worker-show --full` (`worker-list` carries neither `handedOnTo` nor a projection):
 * `handedOnTo`, `projection.liveness.reason='handed_on'`, or `projection.resource.state='transferred'`.
 * Without a `succeeded` state or without any of those — including when we have no detail at all — it is
 * still a real unknown, so this never suppresses on a guess.
 */
function handedOnWorker(worker: RawWorker, detail: RawWorkerShow | undefined): boolean {
  if (workerStateOf(worker) !== 'succeeded') return false
  if (textOf(detail?.handedOnTo)) return true
  // `worker-list --full` also carries the projection, so the handoff is read even when the 12-row
  // `worker-show` detail was truncated away.
  const workerProjection = recordOf(worker.projection)
  const workerLiveness = recordOf(workerProjection?.liveness)
  const workerResource = recordOf(workerProjection?.resource)
  if (textOf(detail?.projection?.liveness?.reason).toLowerCase() === 'handed_on') return true
  if (textOf(detail?.projection?.resource?.state).toLowerCase() === 'transferred') return true
  if (textOf(workerLiveness?.reason).toLowerCase() === 'handed_on') return true
  if (textOf(workerResource?.state).toLowerCase() === 'transferred') return true
  return false
}

/** The terminal state a worker row or its detail reports, lowercased. */
function terminalStateOf(worker: RawWorker, detail: RawWorkerShow | undefined): string {
  const fromWorker = textOf(worker.terminalState).toLowerCase()
  if (fromWorker) return fromWorker
  const detailProjection = recordOf(detail?.projection)
  const detailResource = recordOf(detailProjection?.resource)
  return textOf(detailResource?.terminalState).toLowerCase()
}

/** Why a retained terminal was kept, lowercased. */
function retainedReasonOf(worker: RawWorker, detail: RawWorkerShow | undefined): string {
  const fromWorker = textOf(worker.retainedReason).toLowerCase()
  if (fromWorker) return fromWorker
  const workerProjection = recordOf(worker.projection)
  const workerResource = recordOf(workerProjection?.resource)
  const fromProjection = textOf(workerResource?.retainedReason).toLowerCase()
  if (fromProjection) return fromProjection
  const detailProjection = recordOf(detail?.projection)
  const detailResource = recordOf(detailProjection?.resource)
  return textOf(detailResource?.retainedReason).toLowerCase()
}

/** `requiresAction === false` on either the worker row or its detail projection. */
function attentionRequiresActionFalse(worker: RawWorker, detail: RawWorkerShow | undefined): boolean {
  const workerProjection = recordOf(worker.projection)
  const workerAttention = recordOf(workerProjection?.attention)
  if (workerAttention?.requiresAction === false) return true
  const detailProjection = recordOf(detail?.projection)
  const detailAttention = recordOf(detailProjection?.attention)
  return detailAttention?.requiresAction === false
}

/**
 * 1A: an `abandoned` worker whose terminal was `retained` only because identity could not be proven,
 * and whose worktree has no active agent, is harmless history across an Orca restart — never a
 * `release_unknown` red line and never something that holds its worktree off the orphan list.
 */
export function isHarmlessAbandonedResidual(
  input: WatchdogScanInput,
  worker: RawWorker,
  detail: RawWorkerShow | undefined,
): boolean {
  // `worktree ps` failed: worktree agent evidence is unknown, so never assume「no active agent」.
  if (input.worktreePsFailed === true) return false
  if (workerStateOf(worker) !== 'abandoned') return false
  if (terminalStateOf(worker, detail) !== 'retained') return false
  const reason = retainedReasonOf(worker, detail)
  if (reason !== 'identity_unproven' && !attentionRequiresActionFalse(worker, detail)) return false
  return !worktreeHasActiveAgentFor(input, worker)
}

/** Whether the worker's own worktree still has a `working` / `ready` agent in it. */
function worktreeHasActiveAgentFor(input: WatchdogScanInput, worker: RawWorker): boolean {
  const rawPath = workspacePathOf(worker.workspace)
  if (!rawPath) return false
  const target = normalizePathForCompare(rawPath)
  const matches = input.worktrees.filter(
    (worktree) => normalizePathForCompare(worktree.path ?? '') === target,
  )
  if (matches.length === 0) return false
  for (const worktree of matches) {
    for (const agent of worktree.agents ?? []) {
      const state = (agent.state ?? '').trim().toLowerCase()
      if (state === 'working' || state === 'ready') return true
    }
    const worktreeId = worktree.worktreeId
    if (!worktreeId) continue
    for (const agent of input.agents) {
      if ((agent.worktreeId ?? '') !== worktreeId) continue
      const state = (agent.state ?? '').trim().toLowerCase()
      if (state === 'working' || state === 'ready') return true
    }
  }
  return false
}

/* ------------------------------------------------------------------ dispatch ownership */

function dispatchOwnerMap(input: WatchdogScanInput): Map<string, WatchdogDispatchOwner> {
  const raw = input.dispatchOwners
  if (!raw) return new Map()
  if (raw instanceof Map) return raw
  return new Map(Object.entries(raw))
}

function botNameOfId(input: WatchdogScanInput, botId: string | null | undefined): string {
  const id = textOf(botId)
  if (!id) return ''
  return textOf(input.bots.find((bot) => bot.id === id)?.name) || id
}

/** A real chat id: never a `run:<id>` handle (those are not addressable chats). */
function realChatId(value: string | null | undefined): string | undefined {
  const text = textOf(value)
  if (!text) return undefined
  if (/^run:/i.test(text)) return undefined
  return normalizeSessionId(text) ?? undefined
}

/**
 * Who owns one dispatch: the direct `dispatchOwners` entry, or a sibling dispatch of the same run
 * when the exact id has no row (a retry / follow-up keeps the run's owner).
 */
function resolveOwnerForDispatch(
  input: WatchdogScanInput,
  dispatchId: string | null | undefined,
): WatchdogDispatchOwner | null {
  const id = textOf(dispatchId)
  if (!id) return null
  const owners = dispatchOwnerMap(input)
  const direct = owners.get(id)
  if (direct) return direct
  const runOfDispatch = (candidate: string): string => {
    const row = input.workers.find((workerRow) => workerRow.dispatchId === candidate)
    const fromRow = textOf(row?.runId)
    if (fromRow) return fromRow
    // A predecessor may have slid out of `worker-list`: its cached detail still carries the run id.
    const detail = input.workerDetails[candidate]
    const detailDispatch = recordOf(detail?.dispatch)
    const detailWorker = recordOf(detail?.worker)
    return textOf(detailDispatch?.runId) || textOf(detailWorker?.runId)
  }
  const runId = runOfDispatch(id)
  if (!runId) return null
  for (const [candidateId, owner] of owners) {
    if (candidateId === id) continue
    if (runOfDispatch(candidateId) === runId) return owner
  }
  for (const sibling of input.workers) {
    if (sibling.dispatchId === id) continue
    if (textOf(sibling.runId) !== runId) continue
    const owner = owners.get(sibling.dispatchId)
    if (owner) return owner
  }
  return null
}

/** The worker's real start time, in priority order, never an invented epoch. */
function workerStartedAtOf(input: WatchdogScanInput, worker: RawWorker): number | null {
  return startedAtOfDispatch(input, worker.dispatchId, worker)
}

function startedAtOfDispatch(
  input: WatchdogScanInput,
  dispatchId: string,
  worker?: RawWorker | null,
): number | null {
  const detail = input.workerDetails[dispatchId]
  const row = worker ?? input.workers.find((candidate) => candidate.dispatchId === dispatchId) ?? null
  const owner = resolveOwnerForDispatch(input, dispatchId)
  const detailWorker = recordOf(detail?.worker)
  const candidates: unknown[] = [
    detail?.dispatch?.dispatchedAt,
    detailWorker?.createdAt,
    row?.dispatchedAt,
    row?.createdAt,
    owner?.startedAt,
    row?.startedAt,
    row?.projection?.evidence?.lastObservedAt,
  ]
  for (const candidate of candidates) {
    const stamp = epochStampOf(candidate)
    if (stamp !== null) return stamp
  }
  return null
}

function isOrchestratorBotName(input: WatchdogScanInput, name: string | null | undefined): boolean {
  const candidate = textOf(name).toLowerCase()
  if (!candidate) return false
  const selector = input.orchestratorBot.trim()
  if (!selector) return false
  if (candidate === selector.toLowerCase()) return true
  const bot = resolveBot(input.bots, input.orchestratorBot)
  return bot !== null && candidate === bot.name.trim().toLowerCase()
}

function workerSessionOf(input: WatchdogScanInput, worker: RawWorker): string | null {
  // One shared reader for every place that needs「which chat does this terminal run in」: `effects`,
  // then a `structured:` process incarnation, then the `structured-agent-session-…` pane key. A
  // `pty:`/`pid:` incarnation is not a session and never gets read as one.
  return workerTerminalSessionId(input.workerDetails[worker.dispatchId])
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
  // A-class findings degrade their display severity to `info` (looking backoff / 3-failure hint).
  // That transient downgrade is not an identity change: keep the stable `warning` identity so the
  // state (attempts / realFailures / ignore markers) survives the downgrade and re-matches next scan.
  const identitySeverity =
    isAutoHandledAlert(alert) && alert.severity === 'info' ? 'warning' : alert.severity
  return [
    alert.kind,
    alert.subKind,
    identitySeverity,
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

/**
 * Derives dispatch ownership from the per-bot Item and Work lists the graph already fetched: who
 * started each dispatch, its real `startedAt`, and whether the Item it belongs to is closed.
 */
function deriveDispatchOwners(
  source: WatchdogCollectSource,
  sessions: WatchdogSession[],
): Record<string, WatchdogDispatchOwner> {
  const owners: Record<string, WatchdogDispatchOwner> = {}
  const rootByChat = new Map<string, string>()
  for (const row of sessions) rootByChat.set(row.chatId, row.rootChatId)
  const closedChats = new Map<string, boolean>()
  for (const rows of Object.values(source.chatsByBot)) {
    for (const chat of rows) {
      const id = normalizeSessionId(chat.id)
      if (id) closedChats.set(id, chat.closed === true)
    }
  }
  const botNameById = new Map(source.bots.map((bot) => [bot.id, bot.name]))
  const ensure = (
    dispatchId: string,
    botId: string,
    rawChatId: string | null | undefined,
    patch: { itemUid?: string; itemClosed?: boolean; startedAt?: number | null },
  ): void => {
    const existing = owners[dispatchId]
    const seedChat = realChatId(rawChatId)
    // Backfill a missing chat when a later seed knows the real sub-session; never overwrite a known one.
    const chat = existing?.chatId ?? seedChat ?? null
    const chatOpen = chat ? closedChats.get(chat) !== true : existing?.chatOpen ?? false
    const rootChatId =
      existing?.rootChatId ?? (chat ? (rootByChat.get(chat) ?? chat) : null)
    const next: WatchdogDispatchOwner = existing
      ? {
          ...existing,
          botId: existing.botId || botId,
          botName: existing.botName || botNameById.get(botId) || botId,
          chatId: chat,
          chatOpen,
          rootChatId,
        }
      : {
          dispatchId,
          botId,
          botName: botNameById.get(botId) ?? botId,
          chatId: chat,
          chatOpen,
          rootChatId,
        }
    if (patch.itemClosed !== undefined) {
      next.itemClosed = existing?.itemClosed === false ? false : patch.itemClosed
    }
    if (patch.itemUid) {
      const uids = new Set(existing?.itemUids ?? [])
      uids.add(patch.itemUid)
      next.itemUids = [...uids]
    }
    if (patch.startedAt !== undefined && patch.startedAt !== null && patch.startedAt > 0) {
      next.startedAt = Math.max(existing?.startedAt ?? 0, patch.startedAt)
    }
    owners[dispatchId] = next
  }

  for (const [botId, items] of Object.entries(source.itemsByBot ?? {})) {
    for (const item of items) {
      const itemChatId = realChatId(item.chat?.id)
      const itemClosed = CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase())
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch') continue
        for (const ref of dispatchRefsOfLink(link)) {
          ensure(ref, botId, itemChatId, {
            itemUid: item.uid,
            itemClosed,
            startedAt: epochStampOf(link.startedAt),
          })
        }
      }
    }
  }
  for (const [botId, works] of Object.entries(source.workByBot ?? {})) {
    for (const work of works) {
      const dispatchId = textOf(work.dispatchId)
      if (!dispatchId) continue
      ensure(dispatchId, botId, null, { startedAt: epochStampOf(work.startedAt) })
    }
  }

  // Propagate full ownership along follow-up / retry / handoff chains, so a continuation dispatch
  // inherits bot, chat, root chat, Item and closed state even when only its predecessor was linked.
  const predecessorsOf = new Map<string, Set<string>>()
  const addPredecessor = (target: string, predecessor: string): void => {
    if (!target || !predecessor || target === predecessor) return
    const rows = predecessorsOf.get(target) ?? new Set<string>()
    rows.add(predecessor)
    predecessorsOf.set(target, rows)
  }
  const linkRecord = (dispatchId: string, record: Record<string, unknown> | null): void => {
    if (!dispatchId || !record) return
    for (const key of ['followUpOf', 'retryOfDispatchId']) {
      const predecessor = textOf(record[key])
      if (predecessor) addPredecessor(dispatchId, predecessor)
    }
    const successor = textOf(record.handedOnTo)
    if (successor) addPredecessor(successor, dispatchId)
    const followedBy = textOf(record.followedBy)
    if (followedBy) addPredecessor(followedBy, dispatchId)
  }
  const candidates = new Set<string>(Object.keys(owners))
  for (const worker of source.workers ?? []) {
    if (!worker.dispatchId) continue
    candidates.add(worker.dispatchId)
    linkRecord(worker.dispatchId, recordOf(worker))
  }
  for (const [dispatchId, detail] of Object.entries(source.workerDetails ?? {})) {
    if (!dispatchId) continue
    candidates.add(dispatchId)
    linkRecord(dispatchId, recordOf(detail?.dispatch))
    linkRecord(dispatchId, recordOf(detail))
  }
  const mergeInherited = (
    dispatchId: string,
    existing: WatchdogDispatchOwner | undefined,
    inherited: WatchdogDispatchOwner,
  ): WatchdogDispatchOwner | null => {
    if (!existing) return { ...inherited, dispatchId }
    const chatId = existing.chatId ?? inherited.chatId
    const rootChatId = existing.rootChatId ?? inherited.rootChatId
    const itemUids =
      inherited.itemUids !== undefined || existing.itemUids !== undefined
        ? [...new Set([...(inherited.itemUids ?? []), ...(existing.itemUids ?? [])])]
        : undefined
    const itemClosed =
      existing.itemClosed === false || inherited.itemClosed === false
        ? false
        : existing.itemClosed ?? inherited.itemClosed
    const startedAt =
      existing.startedAt !== undefined && existing.startedAt !== null
        ? Math.max(existing.startedAt, inherited.startedAt ?? 0)
        : inherited.startedAt
    const next: WatchdogDispatchOwner = {
      ...inherited,
      ...existing,
      dispatchId,
      botId: existing.botId || inherited.botId,
      botName: existing.botName || inherited.botName,
      chatId,
      chatOpen: chatId ? (existing.chatId ? existing.chatOpen : inherited.chatOpen) : existing.chatOpen,
      rootChatId,
      ...(itemUids !== undefined ? { itemUids } : {}),
      ...(itemClosed !== undefined ? { itemClosed } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
    }
    const changed =
      next.botId !== existing.botId ||
      next.botName !== existing.botName ||
      next.chatId !== existing.chatId ||
      next.chatOpen !== existing.chatOpen ||
      next.rootChatId !== existing.rootChatId ||
      next.itemClosed !== existing.itemClosed ||
      (next.itemUids?.length ?? 0) !== (existing.itemUids?.length ?? 0) ||
      next.startedAt !== existing.startedAt
    return changed ? next : null
  }
  for (let pass = 0; pass <= 64; pass += 1) {
    let assigned = false
    for (const dispatchId of candidates) {
      const existing = owners[dispatchId]
      for (const predecessor of predecessorsOf.get(dispatchId) ?? []) {
        const inherited = owners[predecessor]
        if (!inherited) continue
        const next = mergeInherited(dispatchId, existing, inherited)
        if (!next) continue
        owners[dispatchId] = next
        assigned = true
        break
      }
    }
    if (!assigned) break
  }
  return owners
}

/** Folds the graph the snapshot already built into the flat rows the probes read. */
export function collectWatchdogInput(source: WatchdogCollectSource): WatchdogScanInput {
  const chats: RawChat[] = []
  const seenChats = new Set<string>()
  const chatBotIds: Record<string, string> = {}
  for (const [botId, rows] of Object.entries(source.chatsByBot)) {
    for (const chat of rows) {
      const id = normalizeSessionId(chat.id)
      if (!id) continue
      if (!(id in chatBotIds)) chatBotIds[id] = botId
      if (seenChats.has(id)) continue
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
  const unknownItemBots = source.unknownItemBots ?? new Set<string>()
  // A downstream bot that is working its own turn is busy right now, whatever its chat bubble says.
  const workingChats = new Set<string>()
  for (const agent of source.agents) {
    const id = normalizeSessionId(agent.orcaSessionId)
    if (id && (agent.state ?? '').trim().toLowerCase() === 'working') workingChats.add(id)
  }
  const chatByChatId = new Map<string, RawChat>()
  for (const chats of Object.values(source.chatsByBot)) {
    for (const chat of chats) {
      const id = normalizeSessionId(chat.id)
      if (id && !chatByChatId.has(id)) chatByChatId.set(id, chat)
    }
  }
  const sessions: WatchdogSession[] = []
  const seenSessions = new Set<string>()
  for (const tree of source.trees) {
    const rootId = tree.root.chatId
    const card = cards.get(rootId)
    const rootClosed = tree.root.closed
    const rootReclaimed = card ? card.cleanupState === 'reclaimed' || card.archived : false
    const parentByChat = new Map<string, string>()
    const walkParents = (node: SessionNode): void => {
      for (const child of node.children ?? []) {
        if (!parentByChat.has(child.chatId)) parentByChat.set(child.chatId, node.chatId)
        walkParents(child)
      }
    }
    walkParents(tree.root)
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
        // The same rule `chatCleanupFactsOf` uses: an Item list is known only when its bot was read.
        itemsKnown: Boolean(node.botId) && !unknownItemBots.has(node.botId as string),
        hasWorkingAgent: workingChats.has(node.chatId),
        workspacePaths: node.worktrees
          .map((worktree) => (worktree.path ?? '').trim())
          .filter((path) => path.length > 0),
        parentChatId: parentByChat.get(node.chatId) ?? null,
        ...(chatByChatId.get(node.chatId)?.lastTurn
          ? { lastTurn: chatByChatId.get(node.chatId)?.lastTurn }
          : {}),
        needsYouItems: node.items
          .filter((item) => (item.status ?? '').trim().toLowerCase() === 'needs_you')
          .map((item) => ({
            number: item.number ?? null,
            title: item.title,
            ...(item.question ? { question: item.question } : {}),
          })),
      })
    }
  }

  const derivedOwners =
    source.dispatchOwners ??
    (source.itemsByBot || source.workByBot ? deriveDispatchOwners(source, sessions) : undefined)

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
    ...(derivedOwners ? { dispatchOwners: derivedOwners } : {}),
    ...(source.itemsByBot ? { itemsByBot: source.itemsByBot } : {}),
    ...(source.workByBot ? { workByBot: source.workByBot } : {}),
    ...(source.worktreePsFailed === true ? { worktreePsFailed: true } : {}),
    ...(source.worktreePsTruncated === true ? { worktreePsTruncated: true } : {}),
    ...(source.supplementProbeFailed === true ? { supplementProbeFailed: true } : {}),
    ...(source.unknownItemBots && source.unknownItemBots.size > 0
      ? { unknownItemBots: [...source.unknownItemBots] }
      : {}),
    ...(source.probeFailures ? { probeFailures: source.probeFailures } : {}),
    ...(source.workerDetailsTruncated === true ? { workerDetailsTruncated: true } : {}),
    ...(Object.keys(chatBotIds).length > 0 ? { chatBotIds } : {}),
  }
}

/** Whether active-agent evidence is incomplete this round (worktree, worker-list or supplement). */
function worktreeProbeIncomplete(input: WatchdogScanInput): boolean {
  return (
    input.probeFailures?.worktreePs === true ||
    input.probeFailures?.workerList === true ||
    input.worktreePsFailed === true ||
    input.worktreePsTruncated === true ||
    input.supplementProbeFailed === true
  )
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

/**
 * The interrupted task's own chain, walking downward from any depth: a coordinator that is itself a
 * depth-1 / depth-2 session still reaches every descendant in its subtree.
 */
function chainChatIds(input: WatchdogScanInput, startChatId: string): Set<string> {
  const ids = new Set<string>([startChatId])
  const children = new Map<string, string[]>()
  const link = (parent: string, child: string): void => {
    if (parent === child) return
    const rows = children.get(parent) ?? []
    if (!rows.includes(child)) rows.push(child)
    children.set(parent, rows)
  }
  const hasParentInfo = input.sessions.some((row) => textOf(row.parentChatId).length > 0)
  for (const row of input.sessions) {
    const parent = textOf(row.parentChatId)
    if (parent) link(parent, row.chatId)
    // The flattened model always knows the tree root: rows rooted at the start chat are its subtree.
    if (row.chatId !== startChatId && row.rootChatId === startChatId) link(startChatId, row.chatId)
  }
  const startRow = input.sessions.find((row) => row.chatId === startChatId)
  if (!hasParentInfo && startRow && startRow.rootChatId !== startChatId) {
    // No explicit parent links: deeper rows in the same root tree are the only subtree evidence.
    for (const row of input.sessions) {
      if (row.chatId === startChatId) continue
      if (row.rootChatId === startRow.rootChatId && row.depth > startRow.depth) {
        link(startChatId, row.chatId)
      }
    }
  }
  const queue = [startChatId]
  while (queue.length > 0) {
    const current = queue.shift() as string
    for (const child of children.get(current) ?? []) {
      if (ids.has(child)) continue
      ids.add(child)
      queue.push(child)
    }
  }
  return ids
}

/** The orchestrator root a chat belongs to, when the session rows know it. */
function rootChatIdOf(input: WatchdogScanInput, chatId: string | null): string | null {
  if (!chatId) return null
  return input.sessions.find((row) => row.chatId === chatId)?.rootChatId ?? null
}

/**
 * The session a quota mail's coordinator really is. A `to_handle=run:<id>` is not a chat: it is
 * resolved through the dispatch owner (or the worker's own session root), never mailed as a chat.
 */
function coordinatorChatOf(
  input: WatchdogScanInput,
  message: RawInboxMessage,
  dispatchId: string | null,
  worker: RawWorker | null,
): string | null {
  const rawTo = textOf(message.to_handle)
  const normalizedTo = normalizeSessionId(message.to_handle)
  const toIsRun = /^run:/i.test(rawTo) || /^run:/i.test(normalizedTo ?? '')
  if (!toIsRun) return normalizedTo ?? normalizeSessionId(message.from_handle)
  const owner = resolveOwnerForDispatch(input, dispatchId)
  const fromOwner = realChatId(owner?.chatId) ?? realChatId(owner?.rootChatId)
  if (fromOwner) return fromOwner
  const workerRow = worker ??
    (textOf(message.run_id)
      ? (input.workers.find((row) => textOf(row.runId) === textOf(message.run_id)) ?? null)
      : null)
  if (workerRow) {
    const session = workerSessionOf(input, workerRow)
    if (session) return rootChatIdOf(input, session) ?? session
  }
  return null
}

/**
 * Whether anything moved after the reset: a reply, or the interrupted session speaking again. Only
 * deterministic evidence counts — never a fuzzy timestamp.
 */
function resumedSince(input: WatchdogScanInput, facts: QuotaFacts): boolean {
  const interruptedChat = facts.worker ? workerSessionOf(input, facts.worker) : null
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

/* ---------------------------------------------------------------- 2B evidence helpers */

type HelperCandidate = {
  dispatchId: string
  taskId: string
  runId: string
  state: string
  startedAt: number | null
  workspace: string | null
}

/** Every dispatch we know of, from `worker-list` and from `worker-show` details not in the list. */
function helperCandidates(input: WatchdogScanInput): HelperCandidate[] {
  const byDispatch = new Map<string, HelperCandidate>()
  for (const worker of input.workers) {
    const detail = input.workerDetails[worker.dispatchId]
    const detailWorker = recordOf(detail?.worker)
    const detailDispatch = recordOf(detail?.dispatch)
    byDispatch.set(worker.dispatchId, {
      dispatchId: worker.dispatchId,
      taskId: textOf(worker.taskId) || textOf(detailDispatch?.taskId),
      runId:
        textOf(worker.runId) || textOf(detailDispatch?.runId) || textOf(detailWorker?.runId),
      state: workerStateOf(worker) || textOf(detailWorker?.state).toLowerCase(),
      startedAt: workerStartedAtOf(input, worker),
      workspace: workspacePathOf(worker.workspace),
    })
  }
  for (const [dispatchId, detail] of Object.entries(input.workerDetails)) {
    if (byDispatch.has(dispatchId)) continue
    const detailWorker = recordOf(detail?.worker)
    const detailDispatch = recordOf(detail?.dispatch)
    const state = textOf(detailWorker?.state) || textOf(detailDispatch?.status)
    byDispatch.set(dispatchId, {
      dispatchId,
      taskId: textOf(detailDispatch?.taskId),
      runId: textOf(detailDispatch?.runId) || textOf(detailWorker?.runId),
      state: state.toLowerCase(),
      startedAt: startedAtOfDispatch(input, dispatchId),
      workspace: null,
    })
  }
  return [...byDispatch.values()]
}

function helperTookOver(candidate: HelperCandidate, resumeAt: number): boolean {
  if (candidate.startedAt === null || candidate.startedAt <= resumeAt) return false
  return ACTIVE_HELPER_STATES.has(candidate.state) || candidate.state === 'succeeded'
}

function isRetryOrFollowUpOf(input: WatchdogScanInput, dispatchId: string, target: string): boolean {
  if (!dispatchId || !target || dispatchId === target) return false
  const detail = input.workerDetails[dispatchId]
  const worker = input.workers.find((row) => row.dispatchId === dispatchId)
  const sources: unknown[] = [detail?.dispatch, recordOf(worker), recordOf(detail)]
  for (const source of sources) {
    const record = recordOf(source)
    if (!record) continue
    if (textOf(record.retryOfDispatchId) === target) return true
    if (textOf(record.followUpOf) === target) return true
  }
  // `followedBy` is a forward edge stored on the predecessor: only target.followedBy === dispatchId
  // proves `dispatchId` is the later successor. `dispatchId.followedBy === target` is the inverse
  // (target is the successor, not a resume of itself) and must never suppress target's alert.
  const targetDetail = input.workerDetails[target]
  const targetWorker = input.workers.find((row) => row.dispatchId === target)
  for (const source of [targetDetail?.dispatch, recordOf(targetWorker), recordOf(targetDetail)]) {
    const record = recordOf(source)
    if (!record) continue
    const successor = textOf(record.followedBy)
    if (successor && successor !== target && successor === dispatchId) return true
  }
  return false
}

/** The first known non-self forward `followedBy` successor of a dispatch, if any. */
function forwardFollowedBySuccessor(input: WatchdogScanInput, dispatchId: string): string | null {
  if (!dispatchId) return null
  const known = new Set<string>([
    ...input.workers.map((row) => row.dispatchId),
    ...Object.keys(input.workerDetails),
  ])
  const detail = input.workerDetails[dispatchId]
  const worker = input.workers.find((row) => row.dispatchId === dispatchId)
  for (const source of [detail?.dispatch, recordOf(worker), recordOf(detail)]) {
    const record = recordOf(source)
    if (!record) continue
    const successor = textOf(record.followedBy)
    if (successor && successor !== dispatchId && known.has(successor)) return successor
  }
  return null
}

/** Strong evidence 1: an explicit retry / follow-up / handed-on chain names this dispatch. */
function hasExplicitResumeChain(input: WatchdogScanInput, facts: QuotaFacts): boolean {
  const target = facts.dispatchId
  if (!target) return false
  const oldWorker = facts.worker
  const oldDetail = oldWorker ? input.workerDetails[oldWorker.dispatchId] : input.workerDetails[target]
  if (oldDetail && textOf(oldDetail.handedOnTo)) return true
  if (oldWorker && textOf(recordOf(oldWorker)?.handedOnTo)) return true
  if (oldWorker && handedOnWorker(oldWorker, oldDetail)) return true
  if (forwardFollowedBySuccessor(input, target)) return true
  const dispatchIds = new Set<string>([
    ...input.workers.map((row) => row.dispatchId),
    ...Object.keys(input.workerDetails),
  ])
  for (const dispatchId of dispatchIds) {
    if (dispatchId === target) continue
    if (isRetryOrFollowUpOf(input, dispatchId, target)) return true
  }
  return false
}

function itemsOfDispatch(
  input: WatchdogScanInput,
  dispatchId: string | null,
  owner: WatchdogDispatchOwner | null,
): RawItem[] {
  const items: RawItem[] = []
  const seen = new Set<string>()
  const push = (item: RawItem): void => {
    if (seen.has(item.uid)) return
    seen.add(item.uid)
    items.push(item)
  }
  for (const rows of Object.values(input.itemsByBot ?? {})) {
    for (const item of rows) {
      const refs = (item.links ?? []).flatMap((link) =>
        link.kind === 'dispatch' ? dispatchRefsOfLink(link) : [],
      )
      if (dispatchId && refs.includes(dispatchId)) push(item)
      else if (owner?.itemUids?.includes(item.uid)) push(item)
    }
  }
  return items
}

/** Strong evidence 2: the owning Item is closed, or a later helper took that same Item over. */
function itemResumedEvidence(input: WatchdogScanInput, facts: QuotaFacts): boolean {
  const owner = resolveOwnerForDispatch(input, facts.dispatchId)
  if (owner?.itemClosed === true) return true
  const items = itemsOfDispatch(input, facts.dispatchId, owner)
  if (items.length === 0) return false
  if (items.some((item) => CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()))) return true
  const helpers = helperCandidates(input)
  for (const item of items) {
    const refs = new Set(
      (item.links ?? []).flatMap((link) =>
        link.kind === 'dispatch' ? dispatchRefsOfLink(link) : [],
      ),
    )
    for (const helper of helpers) {
      if (helper.dispatchId === facts.dispatchId) continue
      if (!refs.has(helper.dispatchId)) continue
      if (helperTookOver(helper, facts.resumeAt)) return true
    }
  }
  return false
}

/** Strong evidence 3: a later active / succeeded helper carries the same taskId. */
function taskResumedEvidence(input: WatchdogScanInput, facts: QuotaFacts): boolean {
  if (!facts.taskId) return false
  for (const helper of helperCandidates(input)) {
    if (helper.dispatchId === facts.dispatchId) continue
    if (helper.taskId !== facts.taskId) continue
    if (helperTookOver(helper, facts.resumeAt)) return true
  }
  return false
}

/**
 * Weak evidence: the same runId has a later active / succeeded helper (same workspace preferred). It
 * is never proof the original task was replaced, so it only downgrades to a drawer-only info card.
 */
function weakCoveringHelper(
  input: WatchdogScanInput,
  facts: QuotaFacts,
  worker: RawWorker | null,
): HelperCandidate | null {
  const runId = textOf(facts.message.run_id) || textOf(worker?.runId)
  if (!runId) return null
  const candidates = helperCandidates(input).filter(
    (helper) =>
      helper.dispatchId !== facts.dispatchId &&
      helper.runId === runId &&
      helperTookOver(helper, facts.resumeAt),
  )
  if (candidates.length === 0) return null
  const rawWorkspace = worker ? workspacePathOf(worker.workspace) : null
  const normalizedWorkspace = rawWorkspace ? normalizePathForCompare(rawWorkspace) : null
  let pool = candidates
  if (normalizedWorkspace) {
    const sameWorkspace = candidates.filter(
      (helper) =>
        helper.workspace !== null &&
        normalizePathForCompare(helper.workspace) === normalizedWorkspace,
    )
    if (sameWorkspace.length > 0) pool = sameWorkspace
  }
  return pool.reduce<HelperCandidate | null>((latest, helper) => {
    if (latest === null) return helper
    return (helper.startedAt ?? 0) > (latest.startedAt ?? 0) ? helper : latest
  }, null)
}

function coveringActivityAtOf(input: WatchdogScanInput, covering: HelperCandidate): number {
  const worker = input.workers.find((row) => row.dispatchId === covering.dispatchId)
  const detail = input.workerDetails[covering.dispatchId]
  let activity: number | null = null
  if (worker) {
    const session = workerSessionOf(input, worker)
    const chat = session ? chatIndex(input).get(session) : undefined
    activity = lastActivityOf(input, session, chat, worker)
  }
  const completedAt = stampOf(detail?.dispatch?.completedAt)
  return Math.max(activity ?? 0, covering.startedAt ?? 0, completedAt ?? 0)
}

/* ---------------------------------------------------------------- 3A routing helpers */

type RoutingCandidate = {
  botName?: string | null
  chatId?: string | null
  rootChatId?: string | null
  open?: boolean
}

type PickedRouting = { botName: string; chatId: string; rootChatId?: string }

function pickRoutingCandidate(
  input: WatchdogScanInput,
  candidates: RoutingCandidate[],
  chats: Map<string, RawChat>,
): PickedRouting | null {
  const usable: PickedRouting[] = []
  for (const candidate of candidates) {
    if (candidate.open === false) continue
    const botName = textOf(candidate.botName)
    const chatId = realChatId(candidate.chatId)
    if (!botName || !chatId) continue
    if (resolveOpenChatId(chatId, chats) === undefined) continue
    usable.push({ botName, chatId, rootChatId: realChatId(candidate.rootChatId) })
  }
  // Prefer a real executor Bot's task sub-session; the zero-execution orchestrator is only a fallback
  // candidate so the planner can name it in `routingFallbackReason` and refuse to mail it.
  const executor = usable.find((candidate) => !isOrchestratorBotName(input, candidate.botName))
  return executor ?? usable[0] ?? null
}

/**
 * Why an execution-layer alert cannot be auto-nudged: it needs a real non-orchestrator executor Bot's
 * unclosed sub-session (`routingBotName && routingBotName !== orchestratorBotName && routingChatId`).
 * Shared by the scan (so the fallback text survives every 15s refresh) and the planner.
 */
function invalidExecutionRouting(
  routing: { botName?: string | null; chatId?: string | null },
  orchestratorBotName: string | null | undefined,
): { reason: string; hint: string } | null {
  const botName = textOf(routing.botName)
  const chatId = realChatId(routing.chatId)
  const orchestratorName = textOf(orchestratorBotName)
  const sameAsOrchestrator =
    botName.length > 0 &&
    orchestratorName.length > 0 &&
    botName.toLowerCase() === orchestratorName.toLowerCase()
  if (chatId && botName.length > 0 && !sameAsOrchestrator) return null
  return {
    reason: sameAsOrchestrator
      ? `唯一候选是零执行编排 Bot（${botName}），已拒绝向编排 Bot Home Chat 自动催办`
      : '未能定位归属执行子会话',
    hint: '未能定位归属执行子会话，已暂停自动催办；可在抽屉手动点击交由编排 Bot 新建对话转派。',
  }
}

function quotaAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  const orchestratorChats = new Set(input.orchestratorChatIds.map((id) => id.toLowerCase()))
  const staleMs = Math.max(1, options.staleHours) * HOUR_MS
  for (const message of input.inbox) {
    if ((message.type ?? '').trim().toLowerCase() !== 'escalation') continue
    const payload = payloadOf(message)
    const text = `${message.subject ?? ''}\n${message.body ?? ''}`
    if (!looksLikeUsageLimit(payload, text)) continue
    const resumeAt = resumeTimeOf(payload, text)
    if (resumeAt === null) continue
    if (options.now < resumeAt + WATCHDOG_RESUME_BUFFER_MS) continue
    // An inbox keeps months of history: a limit that reset days ago is settled history, not a finding.
    if (options.now - resumeAt > Math.max(72 * HOUR_MS, staleMs * 3)) continue

    let dispatchId =
      textOf(payload?.dispatchId ?? payload?.dispatch_id) || (text.match(/ctx_[A-Za-z0-9_-]+/)?.[0] ?? '')
    const taskId = textOf(payload?.taskId ?? payload?.task_id) || (text.match(/task_[A-Za-z0-9_-]+/)?.[0] ?? '')
    if (!dispatchId && textOf(message.run_id)) {
      const byRun = input.workers.filter((row) => textOf(row.runId) === textOf(message.run_id))
      // Prefer a stopped worker: an active helper in the same run is the covering attempt, not the
      // interrupted dispatch this quota mail is about.
      const stopped = byRun.find((row) => STOPPED_WORKER_STATES.has(workerStateOf(row)))
      const match = stopped ?? byRun[0]
      if (match) dispatchId = match.dispatchId
    }
    const worker = dispatchId ? (input.workers.find((row) => row.dispatchId === dispatchId) ?? null) : null
    if (worker && !STOPPED_WORKER_STATES.has(workerStateOf(worker))) continue

    const coordinator = coordinatorChatOf(input, message, dispatchId || null, worker)
    const facts: QuotaFacts = {
      message,
      resumeAt,
      dispatchId: dispatchId || null,
      taskId: taskId || null,
      coordinator,
      worker,
    }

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
    // A quota interruption on a task whose root card is already closed / reclaimed is history: the
    // task was finished or abandoned elsewhere, so a late resume finding would only add noise.
    const rootRow = downstream
      ? input.sessions.find((row) => row.chatId === downstream.rootChatId)
      : undefined
    if (
      downstream?.closed === true ||
      downstream?.rootClosed === true ||
      downstream?.rootReclaimed === true ||
      rootRow?.closed === true ||
      rootRow?.rootReclaimed === true ||
      (downstream === undefined && coordinator !== null && chats.get(coordinator)?.closed === true)
    ) {
      continue
    }

    // Strong evidence: someone provably took the task over — the alert is simply gone.
    if (hasExplicitResumeChain(input, facts)) continue
    if (itemResumedEvidence(input, facts)) continue
    if (taskResumedEvidence(input, facts)) continue
    if (resumedSince(input, facts)) continue

    // Weak evidence: a later helper in the same run tree. Never proof on its own, so it downgrades to
    // a low-noise info card that expires on its own once that covering activity is old enough.
    const covering = weakCoveringHelper(input, facts, worker)
    if (covering) {
      const coveringActivityAt = coveringActivityAtOf(input, covering)
      if (options.now - coveringActivityAt > Math.max(24 * HOUR_MS, staleMs)) continue
    }

    const unverifiable = (worker?.liveness ?? '').trim().toLowerCase() === 'unverifiable'
    const owner = resolveOwnerForDispatch(input, dispatchId)
    const ownerCandidate: RoutingCandidate | null = owner
      ? {
          botName: textOf(owner.botName) || botNameOfId(input, owner.botId),
          chatId: owner.chatId,
          rootChatId: owner.rootChatId,
          open: owner.chatOpen !== false,
        }
      : null
    const rowCandidate = (row: WatchdogSession | undefined): RoutingCandidate | null =>
      row
        ? {
            botName: row.botName ?? row.botId,
            chatId: row.chatId,
            rootChatId: row.rootChatId,
            open: row.closed !== true,
          }
        : null
    const routing = pickRoutingCandidate(
      input,
      [ownerCandidate, rowCandidate(workerRow), rowCandidate(coordinatorRow)].filter(
        (candidate): candidate is RoutingCandidate => candidate !== null,
      ),
      chats,
    )
    const coordinatorReal = realChatId(coordinator)
    const coordinatorChatId = resolveOpenChatId(
      coordinatorReal && orchestratorChats.has(coordinatorReal) ? coordinatorReal : null,
      chats,
    )
    const escalateChatId =
      resolveOpenChatId(realChatId(owner?.rootChatId) ?? realChatId(downstream?.rootChatId), chats) ??
      coordinatorChatId
    const targetChatId = coordinatorReal ?? routing?.chatId ?? escalateChatId

    const workerState = worker ? workerStateOf(worker) : ''
    const terminalState = worker ? terminalStateOf(worker, input.workerDetails[worker.dispatchId]) : ''

    if (covering) {
      const severity = 'info' as const
      const coveringId = covering.dispatchId
      alerts.push({
        id: `quota_resume_overdue:${dispatchId || taskId || message.id}`,
        kind: 'quota_resume_overdue',
        subKind: 'quota_resume_overdue',
        severity,
        title: `额度恢复未续跑（已有后续助手）：${dispatchId || taskId || message.id}`,
        detail: `额度限流已于 ${new Date(resumeAt).toISOString()} 恢复，但同任务树已有后续运行/成功助手（${coveringId}），已暂停自动催办，请确认原限流任务是否已被替代。`,
        humanHint: `同任务树已有后续运行/成功助手（${coveringId}），已暂停自动催办，请确认原限流任务是否已被替代。`,
        remediationMode: 'drawer_only',
        coveringDispatchId: coveringId,
        stateSignature: [
          'quota_resume_overdue',
          dispatchId || '',
          severity,
          workerState,
          terminalState,
          coveringId,
        ].join('|'),
        ...(targetChatId ? { targetChatId } : {}),
        ...(escalateChatId ? { escalateChatId } : {}),
        ...(routing
          ? {
              routingBotName: routing.botName,
              routingChatId: routing.chatId,
              targetBotName: routing.botName,
            }
          : {}),
        ...(dispatchId ? { dispatchId } : {}),
        detectedAt: options.now,
        attempts: 0,
        maxAttempts: WATCHDOG_MAX_ATTEMPTS,
        status: 'open',
      })
      continue
    }

    const remediationMode: WatchdogRemediationMode = unverifiable
      ? 'escalate_only'
      : 'auto_orchestrator_resume'
    const severity = 'critical' as const
    const stateWord = worker ? `停在 ${workerState}` : '已不存在'
    alerts.push({
      id: `quota_resume_overdue:${dispatchId || taskId || message.id}`,
      kind: 'quota_resume_overdue',
      subKind: 'quota_resume_overdue',
      severity,
      title: `额度恢复未续跑：${dispatchId || taskId || message.id}`,
      detail: [
        `额度限流已于 ${new Date(resumeAt).toISOString()} 恢复（含 ${WATCHDOG_RESUME_BUFFER_MS / 60_000} 分钟缓冲），`,
        `dispatch ${dispatchId || '（未标注）'} ${stateWord}，之后没有新的派发或回信。`,
        unverifiable ? '该 Worker 存活状态无法核实，属红线：插件不会自动重派。' : '',
      ]
        .join('')
        .trim(),
      humanHint: unverifiable
        ? '额度已恢复，但这个 Worker 之后没有新的派发或回信；可一键交给编排 Bot 核实是否还需续跑，插件不会自动重派。'
        : '额度已恢复但之后没有新的派发或回信；可一键交给编排 Bot 核实是否还需续跑，插件不会自动重派。',
      remediationMode,
      stateSignature: [
        'quota_resume_overdue',
        dispatchId || '',
        severity,
        workerState,
        terminalState,
        '',
      ].join('|'),
      ...(targetChatId ? { targetChatId } : {}),
      ...(escalateChatId ? { escalateChatId } : {}),
      ...(routing
        ? {
            routingBotName: routing.botName,
            routingChatId: routing.chatId,
            targetBotName: routing.botName,
          }
        : {}),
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

/** The newest activity of an agent row that sits on one of these terminal panes. */
function paneActivityOf(input: WatchdogScanInput, detail: RawWorkerShow | undefined): number | null {
  const panes = [detail?.dispatch?.assigneePaneKey, detail?.worker?.agentTerminalHandle]
    .map((value) => textOf(value))
    .filter((value) => value.length > 0)
  if (panes.length === 0) return null
  let latest: number | null = null
  for (const agent of input.agents) {
    if (!panes.includes(textOf(agent.paneKey))) continue
    const stamp = stampOf(agent.updatedAt)
    if (stamp !== null && (latest === null || stamp > latest)) latest = stamp
  }
  return latest
}

/**
 * The newest timestamp that really exists for one worker. A missing timestamp is `null`, never
 * `0`: an invented epoch would make every quiet worker look stalled forever. A reused terminal
 * reports its real activity in the heartbeat / projection fields, not in the chat bubble.
 */
function lastActivityOf(
  input: WatchdogScanInput,
  session: string | null,
  chat: RawChat | undefined,
  worker: RawWorker,
): number | null {
  const detail = input.workerDetails[worker.dispatchId]
  const candidates = [
    chat?.lastActivityAt,
    agentActivityOf(input, session),
    paneActivityOf(input, detail),
    workerStartedAtOf(input, worker),
    detail?.dispatch?.lastHeartbeatAt,
    detail?.dispatch?.progressUpdatedAt,
    detail?.projection?.evidence?.lastObservedAt,
    detail?.projection?.liveness?.observedAt,
    detail?.projection?.stage?.observedAt,
  ]
  let latest: number | null = null
  for (const candidate of candidates) {
    const stamp = stampOf(candidate)
    if (stamp !== null && (latest === null || stamp > latest)) latest = stamp
  }
  return latest
}

/** Whether `worker-show` says the worker is legitimately waiting on an agent (never stalled). */
function hasAgentWait(detail: RawWorkerShow | undefined): boolean {
  const wait = detail?.observation?.agentWait
  return wait !== undefined && wait !== null && wait !== false && wait !== ''
}

function workerAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  for (const worker of input.workers) {
    const state = workerStateOf(worker)
    const liveness = (worker.liveness ?? 'live').trim().toLowerCase()
    const detail = input.workerDetails[worker.dispatchId]
    const terminalState = terminalStateOf(worker, detail)
    const session = workerSessionOf(input, worker)
    const sessionRow = session ? input.sessions.find((row) => row.chatId === session) : undefined
    const owner = resolveOwnerForDispatch(input, worker.dispatchId)
    const ownerBotName = textOf(owner?.botName) || botNameOfId(input, owner?.botId)
    const ownerChatId = realChatId(owner?.chatId)
    const targetChatId = ownerChatId ?? realChatId(session) ?? realChatId(owner?.rootChatId)
    const targetBotName = ownerBotName || textOf(sessionRow?.botName)
    const rootChatId = rootChatIdOf(input, session)
    // The escalation target passes the same guard as every other routed id: a closed chat takes no mail.
    const escalateChatId = resolveOpenChatId(
      realChatId(owner?.rootChatId) ?? realChatId(rootChatId) ?? ownerChatId,
      chats,
    )
    const chat = session ? chats.get(session) : undefined
    const lastActivityAt = lastActivityOf(input, session, chat, worker)
    const silentFor = lastActivityAt === null ? null : options.now - lastActivityAt
    const retainedReason = retainedReasonOf(worker, detail)
    const workerSignature = (subKind: WatchdogAlert['subKind']): string =>
      [subKind, worker.dispatchId, state, terminalState, liveness, retainedReason].join('|')
    const base = {
      id: `worker_stalled_or_orphan:${worker.dispatchId}`,
      kind: 'worker_stalled_or_orphan' as const,
      dispatchId: worker.dispatchId,
      ...(targetChatId ? { targetChatId } : {}),
      ...(targetBotName ? { targetBotName } : {}),
      ...(escalateChatId ? { escalateChatId } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open' as WatchdogAlertStatus,
    }

    if (liveness === 'unverifiable' || terminalState === 'release_unknown') {
      // A succeeded worker whose terminal a follow-up dispatch took over is settled history, not a
      // live unknown: it must not raise the red line, accumulate cycles, or trigger a delegation.
      // `release_unknown` stays a red line on its own, so it is never suppressed here.
      if (isHarmlessAbandonedResidual(input, worker, detail)) continue
      if (liveness === 'unverifiable' && terminalState !== 'release_unknown' && handedOnWorker(worker, detail)) {
        continue
      }
      alerts.push({
        ...base,
        subKind: 'unverifiable_worker',
        severity: 'critical',
        stateSignature: workerSignature('unverifiable_worker'),
        title: `Worker 存活未知：${worker.dispatchId}`,
        detail: `dispatch ${worker.dispatchId} 的存活状态无法核实（liveness=${liveness || 'unknown'}，terminalState=${terminalState || 'unknown'}），属红线：插件不会盲杀或自动重派。`,
        humanHint:
          '通常是 Orca 重启或进程脱管导致无法核实存活；开启自动委派时连续 2 个巡检周期未消会自动交给编排 Bot 排查，也可立即手动转交（不会删除代码）。',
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
        stateSignature: workerSignature('reclaimable_worker'),
        title: `可安全释放的残留 Worker：${worker.dispatchId}`,
        detail: `dispatch ${worker.dispatchId} 已终结（state=${state || 'unknown'}）且终端标记为 reclaimable，可直接 worker-release，不涉及代码或分支。`,
        remediationMode: 'auto_release_worker',
      })
      continue
    }

    if (
      !hasAgentWait(detail) &&
      LIVE_WORKER_STATES.has(state) &&
      silentFor !== null &&
      silentFor > WATCHDOG_STALL_MS
    ) {
      alerts.push({
        ...base,
        subKind: 'stalled_worker',
        severity: 'critical',
        stateSignature: workerSignature('stalled_worker'),
        title: `Worker 疑似僵死：${worker.dispatchId}`,
        detail: `dispatch ${worker.dispatchId} 仍为 ${state}，但已 ${Math.round(silentFor / 60_000)} 分钟没有输出，属红线：需人工核实后再决定终止或重派。`,
        humanHint: '运行长时间无新输出；可一键交给编排 Bot 查看日志并决定停止或续跑。',
        remediationMode: 'escalate_only',
      })
    }
  }
  return alerts
}

/* ------------------------------------------------------------------ probe 3: chats and items */

/**
 * A downstream session's own worktree evidence: an agent working in (or moving through) a worktree this
 * session owns keeps the session busy even while its chat bubble stays quiet.
 */
function worktreeAgentEvidenceOf(
  input: WatchdogScanInput,
  session: WatchdogSession,
): { busy: boolean; lastActivityAt: number | null } {
  // A structured agent session names its chat inside the pane key: that is how a sub-worktree's
  // agent is traced back to the bot conversation that spawned it. Pane keys are compared folded, so a
  // differently-cased chat id still matches.
  const marker = `structured-agent-session-${session.chatId.toLowerCase()}:`
  const paths = new Set((session.workspacePaths ?? []).map((path) => normalizePathForCompare(path)))
  const ownPanes = new Set<string>()
  const dedicatedWorktreeIds = new Set<string>()
  let busy = false
  let latest: number | null = null
  const consider = (agent: { state?: string | null; updatedAt?: number | null }): void => {
    if ((agent.state ?? '').trim().toLowerCase() === 'working') busy = true
    const stamp = stampOf(agent.updatedAt)
    if (stamp !== null && (latest === null || stamp > latest)) latest = stamp
  }
  const matchesSession = (agent: {
    parentPaneKey?: string | null
    orcaSessionId?: string | null
  }): boolean =>
    (agent.parentPaneKey ?? '').toLowerCase().includes(marker) ||
    normalizeSessionId(agent.orcaSessionId) === session.chatId
  for (const worktree of input.worktrees) {
    // A main worktree or a bot home hosts every session: only this session's own agents count there.
    // A dedicated sub-worktree belongs to this session alone, so its whole folder is evidence (that is
    // how a Worker running in it without its own session row is still seen).
    const dedicated = worktree.isMainWorktree !== true && worktree.botHome !== true
    const path = normalizePathForCompare(worktree.path ?? '')
    const agents = worktree.agents ?? []
    const ownAgents = agents.filter(matchesSession)
    const ownedPath = dedicated && path.length > 0 && paths.has(path)
    if (!ownedPath && ownAgents.length === 0) continue
    if (ownedPath && worktree.worktreeId) dedicatedWorktreeIds.add(worktree.worktreeId)
    for (const agent of ownedPath ? agents : ownAgents) {
      consider(agent)
      const pane = (agent.paneKey ?? '').trim().toLowerCase()
      if (pane.length > 0) ownPanes.add(pane)
    }
  }
  // An `agent list` row belongs to this session when it names the chat, sits on one of its own panes, or
  // runs in one of its dedicated sub-worktrees — never because it merely shares a worktree with it.
  for (const agent of input.agents) {
    const pane = (agent.paneKey ?? '').trim().toLowerCase()
    const own =
      normalizeSessionId(agent.orcaSessionId) === session.chatId ||
      (pane.length > 0 && ownPanes.has(pane)) ||
      (agent.worktreeId !== undefined && agent.worktreeId !== null && dedicatedWorktreeIds.has(agent.worktreeId))
    if (!own) continue
    consider(agent)
  }
  return { busy, lastActivityAt: latest }
}

function chatAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  const staleMs = Math.max(1, options.staleHours) * 3_600_000
  // Settled downstream chats use the independent Orphan-Reaper threshold (default 4h), not the 24h
  // keepalive window, so reclaimed-card residues converge on the same schedule as detached orphans.
  const orphanStaleMs = Math.max(1, options.orphanCloseStaleHours ?? ORPHAN_CLOSE_STALE_HOURS) * HOUR_MS
  // Guard ⑤: a chat with inbound unread mail (`to_handle` only) still has someone waiting on it —
  // never auto-close it. Outbound mail this chat itself sent (`from_handle`) is not its own unread.
  const unreadChats = new Set<string>()
  for (const message of input.inbox) {
    if ((message.read ?? 1) !== 0) continue
    const id = normalizeSessionId(message.to_handle)
    if (id) unreadChats.add(id)
  }
  // Without an orchestrator bot there is no orchestration chain to police: a plain downstream
  // session is not「非编排下游」and nobody could act on a needs-you or ghost finding.
  const orchestrator = resolveBot(input.bots, input.orchestratorBot)

  for (const binding of input.bindings) {
    // The remediation text itself tells the orchestrator to delete the row or set it to `released`:
    // an inactive status therefore means「already unbound」and must never keep raising the alert.
    if (INACTIVE_BINDING_STATUSES.has((binding.status ?? '').trim().toLowerCase())) continue
    const target = normalizeSessionId(binding.targetChatId)
    if (!target) continue
    const chat = chats.get(target)
    if (!chat || chat.closed !== true) continue
    const sessionId = normalizeSessionId(binding.sessionId)
    const owner = input.sessions.find((row) => row.chatId === sessionId)
    // Never mail into a chat that is already closed: the unbind lands on the orchestrator home instead.
    const routingChatId = resolveOpenChatId(owner?.rootChatId ?? sessionId, chats)
    const ownerItemStatuses = [...(owner?.itemStatuses ?? [])].sort()
    alerts.push({
      id: `orphan_chat_or_item:stale_binding:${sessionId ?? 'unknown'}:${target}`,
      kind: 'orphan_chat_or_item',
      subKind: 'stale_binding',
      severity: 'warning',
      stateSignature: [
        'stale_binding',
        sessionId ?? '',
        String(ownerItemStatuses.length),
        ownerItemStatuses.join(','),
        String(owner?.activeWorkerCount ?? 0),
        textOf(binding.status).toLowerCase(),
      ].join('|'),
      title: `失效绑定：${target}`,
      detail: `绑定表里 ${sessionId ?? '（未知会话）'} 仍指向已关闭会话 ${target}${binding.subject ? `（${binding.subject}）` : ''}，需要解绑。`,
      humanHint: '绑定表里还挂着一个已经关闭的会话；可一键交给编排 Bot 解绑，不会重开或删除任何会话。',
      remediationMode: 'auto_orchestrator_unbind',
      // The binding row to release points at the closed chat, so the auto-handler releases it by that
      // id even when the legacy row has no sessionId. `sourceChatId` carries the sessionId (when known)
      // so a tombstone row can be written for a legacy markdown row.
      targetChatId: target,
      ...(sessionId ? { sourceChatId: sessionId } : {}),
      ...(routingChatId ? { routingChatId } : {}),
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
    // Every routed id passes this guard: a closed chat takes no mail, so the finding goes to the
    // orchestrator home (or a `--chat new` delegation) instead of a permanently refused send.
    const escalateChatId = resolveOpenChatId(session.rootChatId, chats)
    const openItemCount = session.itemStatuses.length
    const itemStatusSummary = [...session.itemStatuses].sort().join(',')
    const activeBinding = input.bindings.find(
      (binding) =>
        normalizeSessionId(binding.targetChatId) === session.chatId &&
        !INACTIVE_BINDING_STATUSES.has((binding.status ?? '').trim().toLowerCase()),
    )
    const bindingStatus = activeBinding ? textOf(activeBinding.status).toLowerCase() : ''
    const chatSignature = (subKind: WatchdogAlert['subKind']): string =>
      [
        subKind,
        session.chatId,
        String(openItemCount),
        itemStatusSummary,
        String(session.activeWorkerCount),
        bindingStatus,
      ].join('|')
    const base = {
      kind: 'orphan_chat_or_item' as const,
      targetChatId: session.chatId,
      ...(escalateChatId ? { escalateChatId } : {}),
      ...(session.botName ? { targetBotName: session.botName } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open' as WatchdogAlertStatus,
    }

    if (orchestrator && session.itemStatuses.includes('needs_you')) {
      // Execution-layer: mail the downstream Bot that actually holds the noisy Item.
      const routingChatId = resolveOpenChatId(session.chatId, chats)
      const noisy = session.needsYouItems?.[0]
      const noisyTitle =
        noisy?.title ?? session.itemTitles[session.itemStatuses.indexOf('needs_you')] ?? ''
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:downstream_needs_you:${session.chatId}`,
        subKind: 'downstream_needs_you',
        severity: 'warning',
        stateSignature: chatSignature('downstream_needs_you'),
        title: `下游误设待你确认：${session.botName ?? session.chatId}`,
        detail: `下游会话 ${session.chatId} 存在 needs-you Item「${noisy?.title ?? session.itemTitles[session.itemStatuses.indexOf('needs_you')] ?? ''}」，应改回 planned 并把问题回传编排 Bot。`,
        humanHint: '下游把等你拍板的问题留在了自己会话里；周期 1 会通知编排 Bot 并向下游发送降级纠偏，周期 2 仍存在才升级提醒。',
        remediationMode: 'auto_orchestrator_downgrade',
        targetBotId: session.botId,
        rootChatId: session.rootChatId,
        needsYouItemNumber: noisy?.number ?? null,
        needsYouItemTitle: noisyTitle,
        ...(noisy?.question ? { needsYouQuestion: noisy.question } : {}),
        ...(routingChatId ? { routingChatId } : {}),
        ...(routingChatId && session.botName ? { routingBotName: session.botName } : {}),
      })
    }

    // A binding that still points at this downstream chat in an active state (`waiting_user`,
    // `waiting_bot`, …) means the orchestrator is normally waiting on a person or a bot. Such a
    // keepalive is never an orphan just because it has been silent for a few hours; only an upstream
    // that is really gone, or a silent chat nobody binds, may be cleaned up.
    const activelyBound = activeBinding !== undefined
    const upstreamOpen = !session.rootClosed && !session.rootReclaimed
    const hasOpenItem = session.itemStatuses.length > 0
    const silentOnlyKeepalive =
      session.activeWorkerCount === 0 &&
      hasOpenItem &&
      session.itemStatuses.every((status) => status === 'planned') &&
      session.lastActivityAt !== null &&
      options.now - session.lastActivityAt > staleMs &&
      !(upstreamOpen && activelyBound)
    // A downstream tree that still runs a worker is not orphaned by its upstream closing.
    const upstreamGone = (session.rootClosed || session.rootReclaimed) && session.activeWorkerCount === 0
    // `cleanup-orchestrator` already treats a downstream chat that verifiably holds zero open Items,
    // zero active Workers and no working Agent as settled — and Orca does not flip `chat.closed` for
    // such a chat. Reading it as a leftover here is what mailed two useless cleanups and tripped the
    // breaker.「未知不算零」: a failed `bot item list` is never evidence of an empty session either.
    const settledDownstream =
      session.closed === true ||
      (session.itemsKnown !== false &&
        !hasOpenItem &&
        session.activeWorkerCount === 0 &&
        session.hasWorkingAgent !== true)
    const itemsUnknown = session.itemsKnown === false && !hasOpenItem
    const leftover =
      !settledDownstream &&
      !itemsUnknown &&
      session.hasWorkingAgent !== true &&
      hasOpenItem &&
      (upstreamGone || silentOnlyKeepalive)
    if (leftover) {
      // Option A: one hop to the Bot that owns the open Item closes it without a secretary round trip,
      // and it stays valid even when the upstream root chat is already closed.
      const routingChatId = session.botName ? resolveOpenChatId(session.chatId, chats) : undefined
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:orphan_downstream_chat:${session.chatId}`,
        subKind: 'orphan_downstream_chat',
        severity: 'warning',
        stateSignature: chatSignature('orphan_downstream_chat'),
        title: `残留下游会话：${session.botName ?? session.chatId}`,
        detail: upstreamGone
          ? `下游会话 ${session.chatId} 的上游任务已${session.rootClosed ? '关闭' : '回收'}，它仍未关闭，需要清理。`
          : `下游会话 ${session.chatId} 已静默超过 ${Math.round(staleMs / 3_600_000)} 小时，只剩 planned 保活 Item，需要清理。`,
        humanHint: '上游任务已经结束，这个下游会话还在占位；可一键交给编排 Bot 确认没有未交付内容后安全关闭。',
        remediationMode: 'auto_orchestrator_cleanup',
        ...(routingChatId && session.botName ? { routingChatId, routingBotName: session.botName } : {}),
      })
    }

    // 0.6.0: a downstream chat that is verifiably settled (0 open Items, 0 live Workers, not
    // working), silent past the stale window, unbound and with its upstream closed/reclaimed can be
    // closed silently by `closeChats`. Never the orchestrator root, Home, or an actively bound chat.
    const isOrchestratorOwned =
      session.botId !== null && orchestrator !== null && session.botId === orchestrator.id
    const latestChatRecord = chats.get(normalizeSessionId(session.chatId) ?? session.chatId)
    const autoCloseOrphan =
      Boolean(orchestrator) &&
      // Any incomplete worktree/agent probe or a failed inbound-inbox probe keeps the orphan branch
      // fail-safe: never close a chat whose active-work evidence is unknown or still open.
      !worktreeProbeIncomplete(input) &&
      session.lastTurn?.state !== 'open' &&
      latestChatRecord?.lastTurn?.state !== 'open' &&
      input.probeFailures?.inbox !== true &&
      session.depth > 0 &&
      !session.home &&
      !isOrchestratorOwned &&
      session.chatId !== session.rootChatId &&
      session.closed !== true &&
      !activelyBound &&
      session.itemsKnown !== false &&
      !hasOpenItem &&
      session.activeWorkerCount === 0 &&
      session.hasWorkingAgent !== true &&
      !unreadChats.has(session.chatId) &&
      upstreamGone &&
      session.lastActivityAt !== null &&
      options.now - session.lastActivityAt > orphanStaleMs
    if (autoCloseOrphan) {
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:orphan_downstream_chat:${session.chatId}`,
        subKind: 'orphan_downstream_chat',
        severity: 'warning',
        stateSignature: chatSignature('orphan_downstream_chat'),
        title: `残留下游会话：${session.botName ?? session.chatId}`,
        detail: `下游会话 ${session.chatId} 已结清并静默超过 ${Math.round(orphanStaleMs / 3_600_000)} 小时，上游任务已${session.rootClosed ? '关闭' : '回收'}且无活跃绑定，将自动关闭。`,
        humanHint: '该下游会话已结清且无活跃绑定，插件会静默调用 closeChats 关闭；若标签页正被查看会降级为温和提示，不会升级或熔断。',
        remediationMode: 'auto_close_chat',
        targetBotId: session.botId,
        ...(session.botName ? { routingBotName: session.botName } : {}),
      })
    }

    const worktreeEvidence = worktreeAgentEvidenceOf(input, session)
    const activityAt = [session.lastActivityAt, agentActivityOf(input, session.chatId), worktreeEvidence.lastActivityAt].reduce<number | null>(
      (latest, candidate) => {
        const stamp = stampOf(candidate)
        return stamp !== null && (latest === null || stamp > latest) ? stamp : latest
      },
      null,
    )
    const ghost =
      Boolean(orchestrator) &&
      session.itemStatuses.includes('in_progress') &&
      session.activeWorkerCount === 0 &&
      session.hasWorkingAgent !== true &&
      !worktreeEvidence.busy &&
      (activityAt === null || options.now - activityAt > WATCHDOG_STALL_MS)
    if (ghost) {
      alerts.push({
        ...base,
        id: `orphan_chat_or_item:ghost_in_progress:${session.chatId}`,
        subKind: 'ghost_in_progress',
        severity: 'critical',
        stateSignature: chatSignature('ghost_in_progress'),
        title: `假忙 Item：${session.botName ?? session.chatId}`,
        detail: `会话 ${session.chatId} 的 Item「${session.itemTitles[session.itemStatuses.indexOf('in_progress')] ?? ''}」处于 in_progress，但关联树没有活跃 Worker 且已超过 15 分钟无活动，属红线。`,
        humanHint: '任务标为进行中但已无活跃 Worker；可一键交给编排 Bot 核实并修正状态。',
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
function holdsWorktree(input: WatchdogScanInput, worker: RawWorker): boolean {
  if (isHarmlessAbandonedResidual(input, worker, input.workerDetails[worker.dispatchId])) return false
  const liveness = (worker.liveness ?? 'live').trim().toLowerCase()
  if (liveness === 'unverifiable') return true
  const state = workerStateOf(worker)
  return !SETTLED_WORKER_STATES.has(state) && !STOPPED_WORKER_STATES.has(state)
}

function gitProbeOf(input: WatchdogScanInput, path: string): GitProbe | undefined {
  const exact = input.gitProbes[path]
  if (exact) return exact
  const target = normalizePathForCompare(path)
  for (const [key, probe] of Object.entries(input.gitProbes)) {
    if (normalizePathForCompare(key) === target) return probe
  }
  return undefined
}

function worktreeAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const chats = chatIndex(input)
  // A main checkout whose host row omitted `isMainWorktree` must still never be reported as an orphan.
  const isMainWorktreePath = buildMainWorktreePathMatcher(input.worktrees)
  const staleMs = Math.max(WORKTREE_MIN_STALE_HOURS, options.staleHours) * 3_600_000
  const busyPaths = new Set(
    input.workers
      .filter((worker) => holdsWorktree(input, worker))
      .map((worker) => workspacePathOf(worker.workspace))
      .map((path) => (path ? normalizePathForCompare(path) : ''))
      .filter((path) => path.length > 0),
  )

  for (const worktree of input.worktrees) {
    const path = (worktree.path ?? '').trim()
    if (path.length === 0) continue
    if (worktree.isMainWorktree === true || worktree.botHome === true) continue
    if (isMainWorktreePath(path)) continue
    if (busyPaths.has(normalizePathForCompare(path))) continue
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

    const probe = gitProbeOf(input, path)
    // A ghost gone from disk, or a confirmed non-Git folder, is not an orphan worktree to report:
    // skip it so it is never mislabeled「无上游分支」.
    if (probe?.missing) continue
    if (probe && isConfirmedNonGit(probe)) continue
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
      // 4A: a leftover worktree is a drawer-only, low-noise finding: never auto-nudged, escalated,
      // auto-delegated, notified or counted into the red dot.
      severity: 'info',
      stateSignature: [
        'orphan_worktree',
        normalizePathForCompare(path),
        String(probe?.isRepo ?? ''),
        textOf(worktree.branch),
        String(probe?.isDirty === true),
        String(probe?.changedFiles?.length ?? 0),
        String(probe?.aheadCount ?? 0),
        [...openAgentStates].sort().join(','),
      ].join('|'),
      title: `残留 Worktree：${branch}`,
      detail: `${path}（${branch}）无活跃 Worker、无未关闭会话关联，当前${verdict}。红线项：插件绝不自动删除任何 worktree 或分支。`,
      humanHint:
        '无活跃任务关联的独立工作树；仅在抽屉展示，不会自动催办、升级或清理，可按需手动交给编排 Bot 核查是否已合入。',
      remediationMode: 'drawer_only',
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
  const chats = chatIndex(input)
  // A reclaimed root card is finished: a late reply arriving on it needs no relay chase.
  const roots = input.sessions.filter((session) => session.depth === 0 && !session.closed && !session.rootReclaimed)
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
      const relayChatId = resolveOpenChatId(root.chatId, chats)
      alerts.push({
        id: `reply_arrived_unrelayed:${root.chatId}:${message.id}`,
        kind: 'orphan_chat_or_item',
        subKind: 'reply_arrived_unrelayed',
        severity: 'warning',
        stateSignature: [
          'reply_arrived_unrelayed',
          root.chatId,
          String(root.itemStatuses.length),
          [...root.itemStatuses].sort().join(','),
          String(root.activeWorkerCount),
          '',
        ].join('|'),
        title: `回信未转达：${root.botName ?? root.chatId}`,
        detail: `下游会话 ${from} 回了信${message.subject ? `（${message.subject}）` : ''}，已超过 ${Math.round(REPLY_UNRELAYED_SILENT_MS / 60_000)} 分钟未转达给 owner，请${root.botName ?? '编排 Bot'}补传回信。`,
        humanHint: '下游已经回信，但结论一直没转达给你；可一键交给编排 Bot 补传（不会改写下游的原始结论）。',
        remediationMode: 'auto_orchestrator_relay',
        targetChatId: root.chatId,
        ...(relayChatId ? { routingChatId: relayChatId } : {}),
        sourceChatId: from,
        ...(relayChatId ? { escalateChatId: relayChatId } : {}),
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

/**
 * Full-scan Orphan Reaper (problem 3): every chat in `input.chats`, not only the ones a relation tree
 * still knows, is a candidate. Six fail-safe guards decide whether it may be closed silently — any
 * hit, or any unreadable state, skips it. `bot chats close`'s own server-side protection is the final
 * backstop. Guards: ① Home ② working ③ open Item ④ live Worker ⑤ unread mail ⑥ active binding.
 */
function orphanReaperAlerts(input: WatchdogScanInput, options: WatchdogScanOptions): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = []
  const orchestrator = resolveBot(input.bots, input.orchestratorBot)
  // Without a configured orchestration there is no downstream chain to reap: never touch a Bot chat.
  if (!orchestrator || input.chats.length === 0) return alerts
  // Fail-safe: any global read failure means「状态未知」— skip the whole round rather than risk a wrong
  // close. `botList` failure also means the Bot set itself may be stale/incomplete.
  const pf = input.probeFailures
  if (pf && (pf.botList === true || pf.workerList === true || pf.inbox === true || pf.worktreePs === true)) {
    return alerts
  }
  if (input.worktreePsFailed === true || input.worktreePsTruncated === true || input.supplementProbeFailed === true) {
    return alerts
  }
  const unknownItemBots = new Set(input.unknownItemBots ?? [])
  const staleMs = Math.max(1, options.orphanCloseStaleHours ?? ORPHAN_CLOSE_STALE_HOURS) * HOUR_MS
  const treeChatIds = new Set(input.sessions.map((row) => row.chatId))
  const knownChatIds = new Set<string>()
  for (const chat of input.chats) {
    const id = normalizeSessionId(chat.id)
    if (id) knownChatIds.add(id)
  }
  // Guard ②: a chat running a `working` agent is busy right now.
  const workingChats = new Set<string>()
  for (const agent of input.agents) {
    const id = normalizeSessionId(agent.orcaSessionId)
    if (id && (agent.state ?? '').trim().toLowerCase() === 'working') workingChats.add(id)
  }
  // Guard ④: live AND unverifiable workers, attributed through workerSessionOf → dispatchOwners → terminal.
  // Only a genuinely active Worker that belongs to a known chat blocks that chat. Handed-on history
  // and harmless abandoned/retained residuals are settled, never a live guard. A Worker we can still
  // tie to a Bot but not to one chat skips just that Bot; a resolved detail with no chat is a pure
  // PTY terminal (never a Bot chat) and must not paralyze other Bots' cleanup. Only a live Worker
  // whose detail was dropped by the `worker-show` budget stays conservatively unverified.
  const activeWorkerChats = new Set<string>()
  const activeWorkerBots = new Set<string>()
  for (const worker of input.workers) {
    const detail = input.workerDetails[worker.dispatchId]
    const state = workerStateOf(worker)
    const liveness = (worker.liveness ?? 'live').trim().toLowerCase()
    const active = LIVE_WORKER_STATES.has(state) || liveness === 'unverifiable' || state === 'unverifiable'
    if (!active) continue
    if (handedOnWorker(worker, detail)) continue
    if (isHarmlessAbandonedResidual(input, worker, detail)) continue
    const owner = resolveOwnerForDispatch(input, worker.dispatchId)
    const candidates = [
      normalizeSessionId(workerSessionOf(input, worker) ?? ''),
      normalizeSessionId(owner?.chatId ?? ''),
      normalizeSessionId(worker.terminal ?? ''),
    ].filter((id): id is string => Boolean(id))
    const chatId = candidates.find((id) => knownChatIds.has(id))
    if (chatId) {
      activeWorkerChats.add(chatId)
      continue
    }
    if (owner?.botId) {
      activeWorkerBots.add(owner.botId)
      continue
    }
    if (detail !== undefined) continue
    if (input.workerDetailsTruncated === true) return alerts
  }
  // Guard ⑤: inbound unread mail (`to_handle` only) still has someone waiting on it. Mail the chat
  // itself sent (`from_handle`) must never block its own orphan cleanup.
  const unreadChats = new Set<string>()
  for (const message of input.inbox) {
    if ((message.read ?? 1) !== 0) continue
    const id = normalizeSessionId(message.to_handle)
    if (id) unreadChats.add(id)
  }
  // Guard ⑥: a chat an active binding points at (by target chat OR owner session) is owned by an orchestration.
  const activeBindingChats = new Set<string>()
  for (const binding of input.bindings) {
    if (INACTIVE_BINDING_STATUSES.has((binding.status ?? '').trim().toLowerCase())) continue
    for (const raw of [binding.targetChatId, binding.sessionId]) {
      const id = normalizeSessionId(raw ?? '')
      if (id) activeBindingChats.add(id)
    }
  }
  // Downstream bots = every non-orchestrator Bot. Historical orphans commonly live on a Bot that no
  // longer keeps any session in an active tree (the 200+ orphans / 77 reclaimed-card residues), so a
  // tree-only allowlist would miss them entirely.
  const downstreamBotIds = new Set<string>()
  for (const bot of input.bots) {
    if (bot.id && bot.id !== orchestrator.id) downstreamBotIds.add(bot.id)
  }
  const botNameOf = (botId: string): string | null =>
    textOf(input.bots.find((bot) => bot.id === botId)?.name) || null
  // Prioritise the oldest silent chats so a >100 backlog is drained oldest-first over several rounds.
  const ordered = [...input.chats].sort(
    (a, b) => (stampOf(a.lastActivityAt) ?? Number.POSITIVE_INFINITY) - (stampOf(b.lastActivityAt) ?? Number.POSITIVE_INFINITY),
  )
  for (const chat of ordered) {
    if (alerts.length >= REAPER_MAX_PER_ROUND) break
    const chatId = normalizeSessionId(chat.id)
    if (!chatId) continue
    // A tree session is handled by `chatAlerts` (which also honours reclaimed roots); skip to avoid dupes.
    if (treeChatIds.has(chatId)) continue
    // Non-candidates first (so a batch of already-closed/history rows can never starve real orphans).
    if (chat.home === true) continue
    if (chat.closed === true) continue
    if (chat.lastTurn?.state === 'open') continue
    if (workingChats.has(chatId)) continue
    const botId = input.chatBotIds?.[chatId]
    if (!botId) continue
    if (botId === orchestrator.id) continue
    if (!downstreamBotIds.has(botId)) continue
    // Guard ③ + fail-safe: a failed Bot item list means「unknown」, never「zero open Items」.
    if (unknownItemBots.has(botId)) continue
    // Guard ④: this Bot owns an active/unverifiable Worker we could not pin to a single chat.
    if (activeWorkerBots.has(botId)) continue
    if (input.itemsByBot === undefined || input.itemsByBot[botId] === undefined) continue
    const openItems = (input.itemsByBot[botId] ?? []).filter(
      (item) =>
        normalizeSessionId(item.chat?.id) === chatId &&
        !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()),
    )
    if (openItems.length > 0) continue
    if (activeWorkerChats.has(chatId)) continue
    if (unreadChats.has(chatId)) continue
    if (activeBindingChats.has(chatId)) continue
    const lastActivityAt = stampOf(chat.lastActivityAt)
    // Fail-safe: an unknown last-activity time is never「long silent」.
    if (lastActivityAt === null) continue
    if (options.now - lastActivityAt < staleMs) continue
    const botName = botNameOf(botId)
    alerts.push({
      id: `orphan_chat_or_item:orphan_downstream_chat:${chatId}`,
      kind: 'orphan_chat_or_item',
      subKind: 'orphan_downstream_chat',
      severity: 'warning',
      stateSignature: ['orphan_downstream_chat', chatId, '0', '', '0', ''].join('|'),
      title: `残留下游会话：${botName ?? chatId}`,
      detail: `全量巡检发现已结清的下游会话 ${chatId} 静默超过 ${Math.round(staleMs / HOUR_MS)} 小时且无活跃绑定，将静默关闭。`,
      remediationMode: 'auto_close_chat',
      targetChatId: chatId,
      targetBotId: botId,
      ...(botName ? { targetBotName: botName } : {}),
      detectedAt: options.now,
      attempts: 0,
      maxAttempts: WATCHDOG_MAX_ATTEMPTS,
      status: 'open',
    })
  }
  return alerts
}

/* ------------------------------------------------------------------ the scan */

const SEVERITY_RANK: Record<WatchdogAlert['severity'], number> = { critical: 0, warning: 1, info: 2 }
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
    ...orphanReaperAlerts(input, options),
  ]
  const unique = new Map<string, WatchdogAlert>()
  for (const alert of found) {
    if (!unique.has(alert.id)) unique.set(alert.id, alert)
  }
  const alerts = [...unique.values()]
  // A-class: mark the 5 silently-autonomous finding kinds so every visible surface (desktop pill /
  // status bar / drawer and the mobile /api/watchdog) can filter them out at one point.
  for (const alert of alerts) {
    if (isAutoHandledAlert(alert)) alert.autoHandled = true
  }
  // Persist the execution-layer fallback text at scan time: `applyWatchdogState` re-applies fresh scan
  // alerts every 15s, so a planner-only fallback would be wiped before the user sees it.
  const orchestratorName = resolveBot(input.bots, input.orchestratorBot)?.name ?? input.orchestratorBot
  if (textOf(orchestratorName).length > 0) {
    for (const alert of alerts) {
      if (!EXECUTION_LAYER_MODES.has(alert.remediationMode)) continue
      const fallback = invalidExecutionRouting(
        { botName: alert.routingBotName, chatId: alert.routingChatId },
        orchestratorName,
      )
      if (!fallback) continue
      alert.routingFallbackReason = fallback.reason
      alert.humanHint = fallback.hint
    }
  }
  return alerts.sort(compareWatchdogAlerts)
}

function compareWatchdogAlerts(left: WatchdogAlert, right: WatchdogAlert): number {
  return (
    SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
    SUBKIND_ORDER.indexOf(left.subKind) - SUBKIND_ORDER.indexOf(right.subKind) ||
    left.id.localeCompare(right.id)
  )
}

/**
 * The stable semantic state signature: what a permanent「不再提醒」is bound to. Volatile per-cycle
 * fields (relative durations, timestamps, attempts) are never part of it; a real change to the
 * underlying facts (a new dirty file, an unpushed commit, a new covering dispatch) changes it and
 * revives the alert.
 */
export function watchdogStateSignature(alert: WatchdogAlert): string {
  if (alert.stateSignature) return alert.stateSignature
  switch (alert.subKind) {
    case 'orphan_worktree':
      return [
        'orphan_worktree',
        normalizePathForCompare(alert.worktreePath ?? ''),
        '',
        '',
        '',
        '',
        '',
        '',
      ].join('|')
    case 'quota_resume_overdue':
      return [
        'quota_resume_overdue',
        alert.dispatchId ?? '',
        alert.severity,
        '',
        '',
        alert.coveringDispatchId ?? '',
      ].join('|')
    case 'unverifiable_worker':
    case 'reclaimable_worker':
    case 'stalled_worker':
      return [alert.subKind, alert.dispatchId ?? '', '', '', '', ''].join('|')
    default:
      return [alert.subKind, alert.targetChatId ?? '', '', '', '', ''].join('|')
  }
}

/**
 * The view both surfaces read: counts derived from the alerts, never stored.
 * `counts.total` is strictly `critical + warning` (never includes the `info` drawer tier), and
 * `permanentlyIgnoredCount` only names permanent ignores — never the 24h `ignoredUntil` ones.
 */
export function watchdogView(
  alerts: WatchdogAlert[],
  options: { enabled: boolean; lastScanAt: number | null; state?: WatchdogState },
): WatchdogView {
  // A project the watchdog has already handled on its own — or is silently cooling down before a
  // second attempt — is not something a person needs to see. Hiding `auto_dispatched` here keeps the
  // drawer and the「巡检」pill zero-noise for autonomous work. The finding still lives in the state
  // machine (`lastWatchdogAlerts` / `stored.watchdog`), so a problem that survives both cooldowns
  // reappears the moment it escalates to `circuit_broken`. `delegated` is hidden for the same reason:
  // a person just handed it to the orchestrator, so the red dot must not keep nagging while it is
  // being fixed. `open` / `escalated` / `circuit_broken` and a manually `ignored` alert stay visible.
  const state = options.state ?? {}
  const isPermanentlyIgnored = (alert: WatchdogAlert): boolean => {
    const entry = state[alert.id]
    if (!entry?.permanentlyIgnoredSignature) return false
    return entry.permanentlyIgnoredSignature === watchdogStateSignature(alert)
  }
  const visible = alerts
    .filter(
      (alert) =>
        alert.status !== 'auto_dispatched' &&
        alert.status !== 'delegated' &&
        // A-class findings are handled silently: never a pill / count / drawer red dot. Only a genuine
        // 3-failure downgrade clears `autoHandled` (and sets `severity: 'info'`) so it shows in the drawer.
        alert.autoHandled !== true &&
        // A paused legacy alert never counts as a normal watchdog alarm (no duplicate red dot).
        !isLegacyPausedAlert(state[alert.id]) &&
        !isPermanentlyIgnored(alert),
    )
    .sort(compareWatchdogAlerts)
  const critical = visible.filter((alert) => alert.severity === 'critical').length
  const warning = visible.filter((alert) => alert.severity === 'warning').length
  const info = visible.filter((alert) => alert.severity === 'info').length
  return {
    enabled: options.enabled,
    lastScanAt: options.lastScanAt,
    // The frontend never needs the heavy structured question payload (long prose/images); the worker
    // keeps it in its own alert memory for the relay while the wire view stays slim.
    alerts: visible.map((alert) => {
      const { needsYouQuestion: _question, ...rest } = alert
      return rest
    }),
    counts: { total: critical + warning, critical, warning, info },
    permanentlyIgnoredCount: alerts.filter(isPermanentlyIgnored).length,
  }
}

/* ------------------------------------------------------------------ delegation */

/** `manual` is a person pressing the drawer button; `auto` is A1's guarded self-delegation. */
export type DelegationMode = 'manual' | 'auto'

/**
 * What the drawer's「交给 <编排 Bot> 处理」button — and A1's auto-delegation — send. It is a *standard*
 * orchestration task, never a `[task-flow:watchdog]` silent self-heal nudge, so the orchestrator opens
 * a real「推进中」task and routes it to whichever specialist bot fits. The orchestrator is a
 * zero-execution coordinator: every mode tells it not to run underlying Worker/Git CLI commands and to
 * delegate the concrete read-only check, resume or lossless closeout to an executor Bot instead. The
 * text never names a bot (the caller addresses the configured orchestrator) and never carries a
 * watchdog marker.
 */
export function buildDelegationToOrchestrator(
  alert: WatchdogAlert,
  options: { mode?: DelegationMode } = {},
): { subject: string; body: string } {
  const mode = options.mode ?? 'manual'
  const draft = delegationDraft(alert, mode)
  return { subject: draft.subject, body: draft.body }
}

/** The pure orchestration-layer boundary shared by every delegation branch. */
const ORCHESTRATION_BOUNDARY =
  '请勿直接执行底层 Worker/Git CLI 命令，也不要自行终止、重派或结案；请结合上下文研判，并将具体的只读核查、续跑或无损结案转派给对应执行 Bot（如项目经理），由执行 Bot 遵守不强杀未知进程、不删未提交代码的安全边界。'

function delegationDraft(alert: WatchdogAlert, mode: DelegationMode): { subject: string; body: string } {
  if (mode === 'auto') {
    if (alert.subKind === 'unverifiable_worker') {
      return {
        subject: `只读排查连续 2 个巡检周期存活未知的 Worker ${alert.dispatchId ?? ''}`,
        body: `这是连续 2 个巡检周期都发现的存活未知 Worker（dispatch ${alert.dispatchId ?? ''}）：${alert.detail} ${ORCHESTRATION_BOUNDARY}请让执行 Bot 只读核查：它属于哪个任务、目前是否还在运行、对应工作区是否有未提交或未推送改动；只有在确认进程已彻底退出、原任务不再需要继续且没有任何残留未提交/未推送改动时，才由执行 Bot 无损结案并汇报结果，严禁删除任何代码或 worktree。只要它仍在运行、仍有残留改动或存在任何不确定，就整理清晰现状与可选方案让我拍板。`,
      }
    }
    return {
      subject: `只读排查自动恢复失败已熔断的异常：${alert.title}`,
      body: `这是自动恢复连续失败后熔断的巡检异常：${alert.title}。${alert.detail} ${ORCHESTRATION_BOUNDARY}请让执行 Bot 只读排查现状与成因（哪一步失败、相关 Worker/会话/Item 当前的真实状态）；只有在确认相关进程已彻底退出且没有残留未提交/未推送改动时，才由执行 Bot 无损结案（或修正明显失真的 Item 状态），严禁删除任何代码、分支或 worktree；其余情况一律只汇报现状与可选方案，等我拍板。`,
    }
  }
  switch (alert.subKind) {
    case 'unverifiable_worker':
      return {
        subject: `排查并结案存活未知的 Worker ${alert.dispatchId ?? ''}`,
        body: `请帮我核查 dispatch ${alert.dispatchId ?? ''} 是哪个任务、目前还在不在跑。${ORCHESTRATION_BOUNDARY}请让执行 Bot 在确认进程已彻底退出且原任务不再需要继续后无损结案，不要删除任何代码或 worktree，处理完把结果告诉我。`,
      }
    case 'stalled_worker':
      return {
        subject: `排查疑似僵死的 Worker ${alert.dispatchId ?? ''}`,
        body: `请帮我核查 dispatch ${alert.dispatchId ?? ''}（${alert.detail}）目前是不是卡死了。${ORCHESTRATION_BOUNDARY}如需续跑请让执行 Bot 说明方案，处理完把结论告诉我。`,
      }
    case 'orphan_worktree':
      return {
        subject: `核查残留 Worktree ${alert.worktreePath ?? ''}`,
        body: `请帮我核查残留 worktree ${alert.worktreePath ?? ''}（${alert.detail}）对应的改动是否已经合入主分支或还需要保留。${ORCHESTRATION_BOUNDARY}若已干净且已合入，由执行 Bot 安全清理；若有未提交/未推送改动须给出精准提交或处置建议，严禁盲目丢弃本地改动，处理完告诉我结果。`,
      }
    case 'ghost_in_progress':
      return {
        subject: `核查假忙状态 Item（${alert.targetBotName ?? alert.targetChatId ?? ''}）`,
        body: `请帮我核查会话 ${alert.targetChatId ?? ''} 名下的假忙 Item（${alert.detail}），确认它实际是已完工、卡住还是误标。${ORCHESTRATION_BOUNDARY}请让执行 Bot 在核实后修正它的状态（改回 planned 或 done）并把结果告诉我。`,
      }
    case 'quota_resume_overdue':
      return {
        subject: `排查额度恢复后未续跑的 Worker ${alert.dispatchId ?? ''}`,
        body: `请帮我核查额度限流中断后未续跑的 dispatch ${alert.dispatchId ?? ''}（${alert.detail}），确认它是否已退出以及原任务是否还需继续。${ORCHESTRATION_BOUNDARY}若需要续跑或无需继续，均由执行 Bot 按安全边界处理，处理完把结果告诉我。`,
      }
    default:
      return {
        subject: `协助处理巡检异常：${alert.title}`,
        body: `请帮我核查并处理这条巡检异常：${alert.detail}。${ORCHESTRATION_BOUNDARY}安全前提下由执行 Bot 处置闭环，如有风险请列出选项让我拍板，并把结果告诉我。`,
      }
  }
}

/* ------------------------------------------------------------------ state machine */

function stateEntry(alert: WatchdogAlert, previous: WatchdogAlertState | undefined): WatchdogAlertState {
  const signature = watchdogSignature(alert)
  if (previous && previous.signature === signature) {
    return { ...previous, kind: previous.kind ?? alert.kind }
  }
  const next: WatchdogAlertState = { signature, attempts: 0, kind: alert.kind }
  // A permanent ignore is bound to the semantic state signature, not to the alert shape: keep it
  // across a shape change so `applyWatchdogState` can compare it against the new state signature.
  if (previous?.permanentlyIgnoredSignature !== undefined) {
    next.permanentlyIgnoredSignature = previous.permanentlyIgnoredSignature
  }
  // The alert id already pins the exact unread message; a change in unrelated root state must not
  // forget that this same message was delivered and re-wake it again.
  if (previous?.relayDeliveredAt !== undefined) {
    next.relayDeliveredAt = previous.relayDeliveredAt
  }
  return next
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
    const stateSignature = watchdogStateSignature(alert)
    // A breaker / escalation is only real once the escalation mail actually landed: `escalatedAt` is
    // written after a successful send, so a refused send can never make the drawer claim「已熔断」.
    // A manual delegation outranks both: the person already asked the orchestrator to take it over.
    if (entry.delegatedUntil !== undefined && entry.delegatedUntil > now) next.status = 'delegated'
    // A permanent「不再提醒」hides the alert forever (across 24h and restarts) while its semantic
    // state is unchanged; a changed state signature revives it immediately.
    else if (
      entry.permanentlyIgnoredSignature !== undefined &&
      entry.permanentlyIgnoredSignature === stateSignature
    ) {
      next.status = 'ignored'
    }
    else if (entry.ignoredUntil !== undefined && entry.ignoredUntil > now) next.status = 'ignored'
    // A finding A1 already delegated once comes back into the drawer after its window instead of
    // being hidden forever as「已自动处理」: it is never auto-delegated again, so a person must see it.
    else if (entry.autoDelegated === true) {
      // Nothing was escalated to a person here — it was delegated — so a red line shows as plain
      //「待处理」and a breaker keeps its breaker badge.
      next.status = alert.remediationMode === 'escalate_only' ? 'open' : 'circuit_broken'
    }
    else if (entry.escalatedAt !== undefined) {
      next.status = alert.remediationMode === 'escalate_only' ? 'escalated' : 'circuit_broken'
    } else if ((entry.attempts ?? 0) > 0) next.status = 'auto_dispatched'
    if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
    // A retained terminal converged: surface why it is protected and that automatic release stopped,
    // across every 15s refresh, until the state signature changes or a person retries by hand.
    if (entry.softHint === 'looking' && next.status === 'open') {
      next.severity = 'info'
      next.lastActionMessage = '标签页正被查看，切离后自动关闭'
      next.humanHint = '标签页正被查看，切离后会自动关闭；不会升级告警或熔断。'
    }
    if (
      entry.retainedReason !== undefined &&
      !entry.retainedReason.startsWith('refused:') &&
      entry.retainedSignature === stateSignature
    ) {
      if (entry.retainedReason === 'target_unreachable') {
        next.lastActionMessage = '自动处置目标不可达，已停止自动重试'
        next.humanHint = '目标会话已关闭或不存在，已停止自动重复投递；待状态变化后自动恢复，也可手动重试。'
      } else {
        next.lastActionMessage = `终端受平台保护处于保留态（${entry.retainedReason}），已停止自动重复释放`
        next.humanHint = `终端受平台保护处于保留态（${entry.retainedReason}），已停止自动重复释放；可在抽屉手动重试，或待状态变化后再自动释放。`
      }
    }
    // A-class: keep the finding out of every visible surface while it is being handled silently. A
    // genuine failure streak (or the `looking` info hint above) degrades it to a low-noise `info`
    // drawer hint — never a desktop notification, red dot or pill count.
    if (isAutoHandledAlert(alert)) {
      const realFailures = entry.realFailures ?? 0
      if (realFailures >= AUTO_HANDLED_MAX_REAL_FAILURES) {
        next.autoHandled = false
        next.severity = 'info'
        next.status = 'open'
        next.lastActionMessage = '自动处理连续失败，已降级为信息提示，请人工关注'
      } else {
        next.autoHandled = true
      }
    }
    // A silently-let-go (静默放过) alert stays out of every visible surface (no red-dot count / drawer alarm);
    // the silent-pass state is its only home.
    if (isLegacyPausedAlert(entry)) {
      next.autoHandled = true
      next.severity = 'info'
      next.status = 'open'
      next.lastActionMessage = '连续 3 次被宿主硬拒绝关闭，已暂停自动重试'
      next.humanHint = '该会话连续被宿主拒绝关闭，已暂停自动重试。'
      if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
    }
    return next
  })
}

function inferredKindOfAlertId(id: string): WatchdogKind | null {
  if (id.startsWith('quota_resume_overdue:')) return 'quota_resume_overdue'
  if (id.startsWith('worker_stalled_or_orphan:')) return 'worker_stalled_or_orphan'
  if (id.startsWith('orphan_chat_or_item:')) return 'orphan_chat_or_item'
  if (id.startsWith('reply_arrived_unrelayed:')) return 'orphan_chat_or_item'
  if (id.startsWith('orphan_worktree:')) return 'orphan_worktree'
  return null
}

function protectedByFailedProbe(
  id: string,
  entry: WatchdogAlertState,
  failedProbes: WatchdogProbeFailures,
): boolean {
  // A failed `bot list` is a full-scan degradation: every persisted record is kept, whatever its kind.
  if (failedProbes.botList === true) return true
  const kind = entry.kind ?? inferredKindOfAlertId(id)
  const isReplyUnrelayed = id.startsWith('reply_arrived_unrelayed:')
  const isGhostInProgress = id.includes(':ghost_in_progress:')
  const isStaleBinding = id.includes(':stale_binding:')
  if (
    failedProbes.workerList === true &&
    (kind === 'worker_stalled_or_orphan' || kind === 'quota_resume_overdue')
  ) {
    return true
  }
  if (failedProbes.inbox === true && (kind === 'quota_resume_overdue' || isReplyUnrelayed)) {
    return true
  }
  if (
    failedProbes.worktreePs === true &&
    (kind === 'orphan_worktree' ||
      kind === 'worker_stalled_or_orphan' ||
      isGhostInProgress ||
      isStaleBinding)
  ) {
    return true
  }
  if (
    (failedProbes.botItemsBots?.length ?? 0) > 0 &&
    (kind === 'orphan_chat_or_item' || kind === 'quota_resume_overdue')
  ) {
    return true
  }
  return false
}

/**
 * Drops history for alerts that disappeared: a fixed problem must not remember its attempts. A probe
 * that failed this round is not an answer, so its alert kinds are protected from pruning.
 */
export function pruneWatchdogState(
  state: WatchdogState,
  liveIds: string[],
  failedProbes?: WatchdogProbeFailures,
): WatchdogState {
  const live = new Set(liveIds)
  const next: WatchdogState = {}
  for (const [id, entry] of Object.entries(state)) {
    // Live alerts (and probe-failure protected ones) keep the whole history, including the hard
    // refusal streak / paused stamp, so the legacy stop-loss state is never silently reset.
    if (live.has(id)) {
      next[id] = entry
      continue
    }
    if (failedProbes && protectedByFailedProbe(id, entry, failedProbes)) {
      next[id] = entry
    }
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
        '2. 真正需要 owner 拍板的问题，改用 MCP 工具 `taskflow_request_decision` 上报，由编排 Bot 在编排会话创建标准待确认卡片。',
        '3. 不要在下游会话直接建 needs-you Item。',
      ]
    case 'auto_close_chat':
      return ['1. 该下游会话已结清且无活跃绑定，插件会静默调用 closeChats 关闭。']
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
  const orchestrator = input.orchestrator
  // Guard 2: one auto-delegation per cycle, so a restart storm can never open a burst of chats.
  let autoDelegateBudget = 1

  for (const alert of input.alerts) {
    const entry = stateEntry(alert, input.state[alert.id])
    const next: WatchdogAlert = { ...alert, attempts: entry.attempts ?? 0 }
    state[alert.id] = entry
    // Guard 1: only a real watchdog cycle counts towards the 2-cycle debounce. A 15s refresh never
    // calls this function, and a manual single-alert retry is not a cycle either.
    if (input.countCycle !== false) entry.seenCycles = (entry.seenCycles ?? 0) + 1

    // A person already handed this finding to the orchestrator by hand: neither re-dispatch nor
    // escalate it again inside the suppression window, and keep it out of the drawer meanwhile.
    if (entry.delegatedUntil !== undefined && entry.delegatedUntil > input.now) {
      next.status = 'delegated'
      alerts.push(next)
      continue
    }

    const stateSignature = watchdogStateSignature(alert)
    if (entry.permanentlyIgnoredSignature !== undefined) {
      if (entry.permanentlyIgnoredSignature === stateSignature) {
        next.status = 'ignored'
        alerts.push(next)
        continue
      }
      // The underlying state really changed: the permanent ignore is stale, so revive the alert and
      // drop the dead marker from the persisted state.
      delete entry.permanentlyIgnoredSignature
    }

    if (entry.ignoredUntil !== undefined && entry.ignoredUntil > input.now) {
      next.status = 'ignored'
      alerts.push(next)
      continue
    }

    // Silently let go (静默放过) after repeated same-reason hard refusals: stop generating `auto_close_chat`
    // so the orphan no longer spins every round; it now lives only in the silent-pass state.
    if (isLegacyPausedAlert(entry)) {
      next.status = 'open'
      next.autoHandled = true
      next.severity = 'info'
      next.lastActionMessage = '连续 3 次被宿主硬拒绝关闭，已暂停自动重试'
      next.humanHint = '该会话连续被宿主拒绝关闭，已暂停自动重试。'
      if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
      alerts.push(next)
      continue
    }

    // Legacy hard refusals were once persisted as `retainedReason: 'refused:…'`, which short-circuited
    // every retry. They now converge through the bounded 3-strike hard-refusal stop-loss instead.
    if (alert.remediationMode === 'auto_close_chat' && entry.retainedReason?.startsWith('refused:')) {
      delete entry.retainedReason
      delete entry.retainedSignature
    }
    // A retained marker is bound to the semantic state signature: a real state change makes it stale.
    if (entry.retainedReason !== undefined && entry.retainedSignature !== stateSignature) {
      delete entry.retainedReason
      delete entry.retainedSignature
    }
    // Legacy `looking` retained markers are not locks: clear them so the next cooldown retries.
    if (entry.retainedReason === 'looking') {
      delete entry.retainedReason
      delete entry.retainedSignature
    }
    // A terminal Orca retained is a settled answer: never spawn `worker-release` again every 15 minutes
    // for the same unchanged state. Only a state change or a manual retry clears this guard. `looking`
    // is deliberately excluded: it backs off only for one cooldown and retries when the user leaves.
    if (
      (alert.remediationMode === 'auto_release_worker' ||
        alert.remediationMode === 'auto_close_chat' ||
        entry.retainedReason === 'target_unreachable') &&
      entry.retainedReason !== undefined &&
      entry.retainedSignature === stateSignature
    ) {
      const unreachable = entry.retainedReason === 'target_unreachable'
      next.status = 'open'
      next.lastActionMessage = unreachable
        ? '自动处置目标不可达，已停止自动重试'
        : `终端受平台保护处于保留态（${entry.retainedReason}），已停止自动重复释放`
      next.humanHint = unreachable
        ? '目标会话已关闭或不存在，已停止自动重复投递；待状态变化后自动恢复，也可手动重试。'
        : `终端受平台保护处于保留态（${entry.retainedReason}），已停止自动重复释放；可在抽屉手动重试，或待状态变化后再自动释放。`
      if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
      alerts.push(next)
      continue
    }

    // Drawer-only / info findings never auto-nudge, auto-delegate, escalate, notify or trip the breaker.
    // `auto_close_chat` is the one exception: its `looking` backoff renders as info, yet after the
    // cooldown it must be retried (a viewed tab is not a permanent lock).
    if (
      alert.remediationMode === 'drawer_only' ||
      (alert.severity === 'info' && alert.remediationMode !== 'auto_close_chat')
    ) {
      next.status = 'open'
      alerts.push(next)
      continue
    }

    // A-class: silently autonomous. It never notifies, never mails an escalation/handoff and never
    // trips the breaker; it performs its own safe action and stays hidden. Only a real failure streak
    // of AUTO_HANDLED_MAX_REAL_FAILURES degrades it to a low-noise `info` drawer hint.
    if (isAutoHandledAlert(alert)) {
      const realFailures = entry.realFailures ?? 0
      if (realFailures >= AUTO_HANDLED_MAX_REAL_FAILURES) {
        next.severity = 'info'
        next.status = 'open'
        next.autoHandled = false
        next.lastActionMessage = '自动处理连续失败，已降级为信息提示，请人工关注'
        alerts.push(next)
        continue
      }
      next.autoHandled = true
      if (!input.autoDispatch) {
        next.status = 'open'
        alerts.push(next)
        continue
      }
      if (alert.subKind === 'reply_arrived_unrelayed' && entry.relayDeliveredAt !== undefined) {
        // The mail is still unread, but this exact message was already relayed successfully. Re-waking
        // every cooldown forever would spam the orchestrator; the alert stays settled and hidden.
        next.status = 'auto_dispatched'
        next.autoHandled = true
        next.lastActionAt = entry.relayDeliveredAt
        alerts.push(next)
        continue
      }
      const lookingHint = entry.softHint === 'looking'
      const cooling =
        entry.lastDispatchedAt !== undefined && input.now - entry.lastDispatchedAt < WATCHDOG_COOLDOWN_MS
      if (cooling) {
        next.status = lookingHint ? 'open' : (entry.attempts ?? 0) > 0 ? 'auto_dispatched' : 'open'
        if (lookingHint) {
          next.severity = 'info'
          next.lastActionMessage = '标签页正被查看，切离后自动关闭'
          next.humanHint = '标签页正被查看，切离后会自动关闭；不会升级告警或熔断。'
        }
        if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
        alerts.push(next)
        continue
      }
      const dispatch = (action: WatchdogAction): void => {
        delete entry.softHint
        entry.attempts = (entry.attempts ?? 0) + 1
        entry.lastDispatchedAt = input.now
        next.attempts = entry.attempts
        next.status = 'auto_dispatched'
        next.lastActionAt = input.now
        actions.push(action)
      }
      if (alert.subKind === 'reclaimable_worker') {
        // Reuse Orca's native `autoReleaseAt`: never spawn a (possibly cross-coordinator) worker-release,
        // never build a visible alert. A settled reclaimable Worker is silently dropped with one log line.
        if (!alert.dispatchId) {
          next.status = 'open'
          alerts.push(next)
          continue
        }
        dispatch({
          kind: 'log',
          alertId: alert.id,
          message: `可安全释放的残留 Worker ${alert.dispatchId} 交由 Orca autoReleaseAt 自释放`,
        })
        alerts.push(next)
        continue
      }
      if (alert.remediationMode === 'auto_close_chat') {
        const targetBotName = (alert.targetBotName ?? '').trim()
        if (!alert.targetChatId || !targetBotName) {
          next.status = 'open'
          alerts.push(next)
          continue
        }
        dispatch({
          kind: 'auto_close_chat',
          alertId: alert.id,
          botId: alert.targetBotId ?? null,
          bot: targetBotName,
          chatId: alert.targetChatId,
        })
        alerts.push(next)
        continue
      }
      if (alert.subKind === 'downstream_needs_you') {
        const orchestratorName = orchestrator?.botName ?? ''
        const actionBot = (alert.routingBotName ?? alert.targetBotName ?? '').trim()
        if (!orchestrator || !orchestratorName || !actionBot) {
          next.status = 'open'
          next.routingFallbackReason = !orchestrator || !orchestratorName
            ? '未配置编排 Bot，已暂停自动转达'
            : '未能定位下游会话所属 Bot，已暂停自动纠偏'
          alerts.push(next)
          continue
        }
        const sessionCandidates = [alert.escalateChatId, alert.rootChatId, orchestrator.chatId]
          .map((value) => realChatId(value))
          .filter((value): value is string => Boolean(value))
        const sessionId = sessionCandidates.find((candidate) => input.isChatClosed?.(candidate) !== true)
        if (!sessionId) {
          next.status = 'open'
          next.routingFallbackReason = '未能定位未关闭的编排会话，已暂停自动转达'
          alerts.push(next)
          continue
        }
        dispatch({
          kind: 'relay_needs_you',
          alertId: alert.id,
          orchestratorBot: orchestratorName,
          sessionId,
          botId: alert.targetBotId ?? null,
          bot: actionBot,
          ...(alert.targetBotName ? { botName: alert.targetBotName } : {}),
          chatId: alert.targetChatId ?? '',
          ...(alert.needsYouItemNumber !== undefined ? { itemNumber: alert.needsYouItemNumber } : {}),
          itemTitle: alert.needsYouItemTitle ?? '',
          ...(alert.needsYouQuestion ? { question: alert.needsYouQuestion } : {}),
        })
        alerts.push(next)
        continue
      }
      if (alert.subKind === 'stale_binding') {
        const closedChatId = realChatId(alert.targetChatId)
        if (!closedChatId) {
          next.status = 'open'
          alerts.push(next)
          continue
        }
        dispatch({ kind: 'release_binding', alertId: alert.id, targetChatId: closedChatId, sessionId: alert.sourceChatId ?? '', targetBot: alert.targetBotName ?? alert.routingBotName ?? '' })
        alerts.push(next)
        continue
      }
      if (alert.subKind === 'reply_arrived_unrelayed') {
        if (!orchestrator || !orchestrator.botName) {
          next.status = 'open'
          alerts.push(next)
          continue
        }
        // 3A boundary: never fall back to the orchestrator Home chat — only a real, non-Home, unclosed
        // downstream routing chat may receive the relay.
        const chat = realChatId(alert.routingChatId)
        const notHome = chat !== undefined && (orchestrator.chatId === null || chat !== orchestrator.chatId)
        if (!chat || !notHome) {
          next.status = 'open'
          next.routingFallbackReason = '未能定位非 Home 的未关闭下游会话，已暂停自动转达'
          alerts.push(next)
          continue
        }
        dispatch({
          kind: 'relay_reply',
          alertId: alert.id,
          bot: orchestrator.botName,
          chat,
          subject: `回信待转达：${alert.title}`,
          body: `${alert.detail}\n\n补传步骤：把下游会话 ${alert.sourceChatId ?? alert.targetChatId ?? ''} 的回信补传给 owner，转达后静默结束本轮。`,
        })
        alerts.push(next)
        continue
      }
      next.status = 'open'
      alerts.push(next)
      continue
    }

    // 3A: execution-layer autonomy may only mail a real executor Bot sub-session; orchestration-layer
    // autonomy may only mail a real unclosed task root chat. Never fall back to the orchestrator Home.
    const executionMode = EXECUTION_LAYER_MODES.has(alert.remediationMode)
    const orchestrationMode = ORCHESTRATION_LAYER_MODES.has(alert.remediationMode)
    if (orchestrator !== null && (executionMode || orchestrationMode)) {
      const routingChatId = realChatId(alert.routingChatId)
      const notHomeChat =
        routingChatId !== undefined &&
        (orchestrator.chatId === null || routingChatId !== orchestrator.chatId)
      const executionFallback = executionMode
        ? invalidExecutionRouting(
            { botName: alert.routingBotName, chatId: alert.routingChatId },
            orchestrator.botName,
          )
        : null
      const orchestrationInvalid = orchestrationMode && !(Boolean(routingChatId) && notHomeChat)
      if (executionFallback || orchestrationInvalid) {
        next.status = 'open'
        next.routingFallbackReason = executionFallback?.reason ?? '未能定位未关闭的任务会话 rootChatId'
        next.humanHint =
          executionFallback?.hint ??
          '未能定位未关闭的任务会话，已暂停自动催办；可在抽屉手动点击交由编排 Bot 新建对话转派。'
        if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
        alerts.push(next)
        continue
      }
    }

    const attempts = entry.attempts ?? 0
    const redLine = alert.remediationMode === 'escalate_only'
    // A ghost / stalled red line fires only after two real cycles, like `unverifiable_worker`: one
    // snapshot of a worker that just started (or an Item whose link was not written yet) is not proof.
    // A person pressing「重试」is an explicit instruction, so a manual single-alert retry acts at once.
    const twoCycleDebounce =
      (alert.subKind === 'ghost_in_progress' || alert.subKind === 'stalled_worker') &&
      input.countCycle !== false
    if (redLine && twoCycleDebounce && (entry.seenCycles ?? 0) < 2) {
      next.status = 'open'
      alerts.push(next)
      continue
    }
    const cooling =
      entry.lastDispatchedAt !== undefined && input.now - entry.lastDispatchedAt < WATCHDOG_COOLDOWN_MS
    // The second attempt gets its own cooldown window: the breaker only trips once that window has
    // expired and the finding is still there.
    const breakerTripped = !redLine && attempts >= alert.maxAttempts && !cooling

    // A1: only a worker whose liveness nobody can verify, and a finding whose automatic recovery has
    // already failed (breaker), are ever auto-delegated — and never an orphan worktree, which stays a
    // drawer-only manual decision. Both must have survived two real cycles first.
    const autoTarget =
      alert.subKind === 'unverifiable_worker' || (breakerTripped && alert.subKind !== 'orphan_worktree')
    // A1 owns this finding for good once the switch is on and the orchestrator can be reached: the old
    // escalation must then never fire for it — neither while the 2-cycle debounce / single-slot budget
    // defers the delegation, nor after an earlier auto-delegation whose 24h window has expired.
    const autoOwned = input.autoDelegate === true && orchestrator !== null && autoTarget
    const autoPending = autoOwned && entry.autoDelegated !== true
    if (orchestrator !== null && autoPending && (entry.seenCycles ?? 0) >= 2 && autoDelegateBudget > 0) {
      autoDelegateBudget -= 1
      const delegation = buildDelegationToOrchestrator(alert, { mode: 'auto' })
      entry.autoDelegated = true
      entry.autoDelegatedAt = input.now
      entry.delegatedUntil = input.now + WATCHDOG_IGNORE_MS
      next.status = 'delegated'
      next.lastActionAt = input.now
      next.lastActionMessage = '已自动交给编排 Bot 新建会话处理'
      // No `escalationHandoff` and no owner notification here: the delegation *is* the escalation, so
      // the orchestrator must never receive a second copy of the same finding.
      actions.push({
        kind: 'auto_delegate',
        alertId: alert.id,
        bot: orchestrator.botName,
        subject: delegation.subject,
        body: delegation.body,
        type: 'handoff',
      })
      alerts.push(next)
      continue
    }
    // Deferred (still inside the 2-cycle debounce, or this cycle's single slot is already taken) or
    // already delegated once: the finding stays visible in the drawer for a person to act on, and the
    // old escalation never fires — a second message about the same finding is exactly the double mail
    // A1 exists to prevent. The next cycle retries the delegation.
    if (autoOwned || (autoTarget && entry.autoDelegated === true)) {
      next.status = breakerTripped ? 'circuit_broken' : 'open'
      alerts.push(next)
      continue
    }

    if (redLine || breakerTripped) {
      // A red-line escalation whose last mail was permanently refused waits out the normal cooldown
      // before retrying: the finding stays visible and un-stamped, but a dead target cannot produce a
      // 5-minute error storm. Once the target is reachable again the escalation lands normally.
      if (redLine && cooling && entry.escalatedAt === undefined) {
        next.status = 'open'
        if (entry.lastDispatchedAt !== undefined) next.lastActionAt = entry.lastDispatchedAt
        alerts.push(next)
        continue
      }
      next.status = redLine ? 'escalated' : 'circuit_broken'
      if (entry.escalatedAt === undefined) {
        entry.escalatedAt = input.now
        if (orchestrator) {
          // `next` carries the real attempt count, so the escalation never says「已自动催办 0 次」.
          actions.push(escalationHandoff(next, orchestrator))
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
