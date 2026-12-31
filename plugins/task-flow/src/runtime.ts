// The worker runtime: settings, the polling loop, the event-driven refresh, the status bar, the
// prompt hook and every board RPC handler. All IO arrives through `OrcaCli` and the Orca
// worker API, so the whole runtime can be mounted in a test with a fake CLI.
import type { OrcaWorkerApi } from 'orca/worker'
import type { IncomingMessage } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  hostname as osHostname,
  networkInterfaces as osNetworkInterfaces,
  type NetworkInterfaceInfo,
} from 'node:os'
import { join } from 'node:path'
import {
  BOARD_FILE_NAME,
  BOARD_FOLDER_NAME,
  ensureBoardFile,
  PLUGIN_KEY,
  pluginDataDir,
  userDataDir,
  sameFolderPath,
  type PathEnv,
} from './board-file.ts'
import {
  advanceCleanup,
  buildMinimalCleanupBody,
  classifyCloseRefusal,
  closeCandidatesFor,
  CLEANING_HARD_TIMEOUT_MS,
  closeoutTierForInspection,
  executeCleanup,
  inspectCleanup,
  inspectionHasWorktreeRisk,
  inspectionNeedsCloseout,
  type BotTarget,
  type ChatCleanupFacts,
  type CleanupIo,
} from './cleanup-orchestrator.ts'
import {
  sanitizeReasonText,
  type CardConvergenceSafety,
} from './cleanup-policy.ts'
import {
  agentIsRunningOrWaiting,
  buildReadiness,
  openItemSummary,
  scanCleanupDescendants,
  unreadCountFromInbox,
  type CleanupDescendantScanResult,
} from './cleanup-scan.ts'
import {
  buildDecisionHandoffBody,
  buildDecisionHandoffSubject,
  createMcpMessageHandler,
  parseQuestionForDecision,
  startTaskFlowMcpHttpServer,
  type AnswerDecisionInput,
  type CloseDownstreamInput,
  type DismissDecisionInput,
  type DispatchInput,
  type ListDecisionsInput,
  type McpHttpServer,
  type ReportInput,
  type RequestDecisionInput,
  type TaskFlowMcpTools,
  type ToolResult,
} from './mcp.ts'
import { buildGraph, buildMainWorktreePathMatcher, dispatchRefsOfLink, isReplyMail, mailCreatedAt, normalizeSessionId, normalizeWorkerState, propagateDispatchOwners, resolveBot, slimTreeForSnapshot, workerTerminalSessionId, workspacePathOf, type GraphInput, type GraphResult } from './graph-builder.ts'
import {
  CLEANUP_MARKER,
  CLOSED_ITEM_STATUSES,
  DECISION_MARKER,
  DECISION_TEXT_MAX_LENGTH,
  DOWNGRADE_MARKER,
  MAX_HANDOFF_BODY_CHARS,
  normalizeOrphanCleanupSentAt,
  truncateByCodePoints,
  codePointLength,
  OWNER_ANSWER_MARKER,
  OWNER_ANSWER_PROTOCOL_MARKER,
  TASK_FLOW_VERSION,
  UNBIND_MARKER,
  buildReturnCommandHint,
  isReturnHandoffMessage,
  isFinishedParkedWorker,
  normalizeChatHandle,
  normalizePathForCompare,
  REPORT_KIND_LABEL,
  REPORT_MARKER,
  WORKER_ROUTES_FILE_NAME,
  WORKER_ROUTES_REVISION_ABSENT,
  applyReportToBinding,
  workerModelOf,
  snapshotSignature,
  type ReportKind,
  type WorkerApprovalResponse,
  type DenyWorkerApprovalResponse,
} from './protocol.ts'
import {
  DEFAULT_MOBILE_WEB_PORT,
  listMobileAddresses,
  type InterfacesMap,
} from './mobile-network.ts'
import {
  appendOwnerMessageCheckBlock,
  buildOwnerAnswerMessage,
  isNeedsYouStatus,
  inspectApprovalRecord,
  normalizeAgentReadEntries,
  normalizeApprovalId,
  normalizeDecisionItem,
  normalizeStoredDecision,
  parseApprovalDenyInput,
  type OwnerMessagePendingItem,
} from './mobile-chat.ts'
import {
  MobileHttpError,
  startMobileWebServer,
  type MobileWebHandlers,
  type MobileWebServer,
} from './web-server.ts'
import {
  chatIdOf,
  containsSensitiveText,
  createExecFile,
  createOrcaCli,
  hasAmbiguousUnquotedPathBoundary,
  isPlaceholderChatId,
  leaksInternalPathOrCommand,
  pathPresenceOf,
  redactCredentialText,
  redactSensitiveText,
  type ActiveTerminalIdentity,
  type DispatchShowResult,
  type CliErrorEnvelope,
  type ExecFileFn,
  type HandoffResult,
  type OrcaCli,
} from './orca-cli.ts'
import {
  createAgentCliManager,
  type SpawnProcessFn,
} from './agent-clis.ts'
import { readBotAvatar, avatarFingerprint, initialsAvatar, readProfileStateAvatars, type AvatarCache } from './avatars.ts'
import { assignDecisionsToItems, createAnswerService } from './answer-service.ts'
import {
  EMPTY_WORKER_ROUTE_HEALTH,
  createWorkerRoutesGateway,
  sanitizeWorkerRouteHealth,
  type WorkerRoutesRuntimeLike,
} from './worker-routes-gateway.ts'
import { decidePromptHook, detectOwnerAnswerPrompt, extractOriginSessionIds, FROM_HEADER, shouldAppendOrchestratorHint, appendOrchestratorStateHint } from './prompt-hook.ts'
import {
  applyWatchdogState,
  buildDelegationToOrchestrator,
  collectWatchdogInput,
  structuredSenderPayloadOf,
  isAutoHandledAlert,
  ORPHAN_HARD_REFUSAL_LIMIT,
  planWatchdogActions,
  pruneWatchdogState,
  recordHardRefusalForAlert,
  scanWatchdog,
  watchdogSignature,
  watchdogStateSignature,
  watchdogView,
  WATCHDOG_COOLDOWN_MS,
  WATCHDOG_IGNORE_MS,
  type WatchdogAction,
  type WatchdogAlertState,
  type WatchdogState,
} from './watchdog.ts'
import type {
  AgentCliProgress,
  AnswerNeedsYouBatchRequest,
  AnswerNeedsYouBatchResponse,
  AnswerNeedsYouRequest,
  AnswerNeedsYouResponse,
  AvatarInfo,
  BoardCard,
  type ChatCloseReadiness,
  CleanupCloseIssue,
  type CleanupTargetRecord,
  CloseChatOutcome,
  CloseoutInspection,
  DecisionOption,
  StoredBinding,
  StoredDecision,
  StoredEdge,
  CloseoutTier,
  FlowCardNode,
  FocusResult,
  FocusTarget,
  GitProbe,
  LaneId,
  LocalTodo,
  MobileDecisionItem,
  MobileDecisionQuestion,
  NeedsYouBatchConflict,
  NeedsYouContextRequest,
  NeedsYouContextResponse,
  NeedsYouExplanationEntry,
  NeedsYouSpeakerKind,
  OrchestratorBrief,
  NeedsYouSourceHop,
  MobileWebView,
  ProjectOption,
  RawBot,
  RawChat,
  RawItem,
  RawAgent,
  RawWorker,
  RawInboxMessage,
  RawInstalledAgent,
  BindingRow,
  RawWorkerShow,
  RawWork,
  RawWorktree,
  RawWorktreePsResult,
  SessionRelationTree,
  SettingsView,
  Snapshot,
  StoredCardState,
  CleanupActionMode,
  CleanupCloseIssue,
  CleanupState,
  CleanupTargetRecord,
  CleanupTargetState,
  TodoProjectBinding,
  WatchdogAlert,
  WatchdogProbeFailures,
  WatchdogView,
  WorkerTranscriptResponse,
  WorkerRouteHealth,
  WorkerRouteListInput,
  WorkerRouteListResult,
  WorkerRouteResolveInput,
  WorkerRouteResolveResult,
  WorkerRouteWarning,
  WorkerRoutesProbeState,
  RouteAgentView,
  RouteModelView,
  GetWorkerRoutesResult,
  ListRouteAgentsResult,
  ListRouteModelsInput,
  ListRouteModelsResult,
  PreviewWorkerRoutesInput,
  PreviewWorkerRoutesResult,
  SaveWorkerRoutesInput,
  SaveWorkerRoutesResult,
} from './protocol.ts'

const STATUS_BAR_ID = 'task-flow-status'
/** Legacy single-key storage from <= v0.14.0; read once during lossless migration and then deleted. */
export const LEGACY_STORAGE_KEY = 'taskflow.state.v1'
/** v0.15.0 multi-key shard layout (meta commit key + five bounded data shards). */
export const STORAGE_SHARD_KEYS = {
  meta: 'taskflow.meta.v1',
  cards: 'taskflow.cards.v1',
  bindings: 'taskflow.bindings.v1',
  edges: 'taskflow.edges.v1',
  watchdog: 'taskflow.watchdog.v1',
  decisions: 'taskflow.decisions.v1',
} as const
export type StorageShard = keyof typeof STORAGE_SHARD_KEYS
const DATA_SHARDS: readonly StorageShard[] = ['cards', 'bindings', 'edges', 'watchdog', 'decisions']
const ALL_SHARDS: readonly StorageShard[] = ['cards', 'bindings', 'edges', 'watchdog', 'decisions', 'meta']
/** dispose() waits this long for any in-flight shard write before returning. */
export const DISPOSE_PERSIST_TIMEOUT_MS = 2_000
/** Automatic retry cadence for a failed storage read attempt. */
const LOAD_RETRY_MS = 100
const PERSIST_WARNING_PREFIX = '部分状态暂未写入本地存储（已保留内存状态，正在自动重试）'
/** Beyond this a snapshot post is trimmed before it risks the 256 KiB host cap. */
const SNAPSHOT_SAFE_BYTES = 200 * 1024
/** Hard cap for the read-only per-bot `choices` passthrough in a snapshot. */
const BOT_CHOICES_MAX_BYTES = 1100

export function sanitizeBotChoicesForWire(
  choices: RawBot['choices'] | null | undefined,
): RawBot['choices'] | undefined {
  if (!choices || typeof choices !== 'object' || Array.isArray(choices)) return undefined
  const record = choices as Record<string, unknown>
  const codeWork = record.codeWork === 'self' || record.codeWork === 'workers' ? record.codeWork : undefined
  const questions =
    record.questions === 'chat' || record.questions === 'needs-you' ? record.questions : undefined
  if (codeWork === undefined && questions === undefined) return undefined
  const copy: RawBot['choices'] = {
    ...(codeWork !== undefined ? { codeWork } : {}),
    ...(questions !== undefined ? { questions } : {}),
  }
  if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > BOT_CHOICES_MAX_BYTES) return undefined
  return copy
}
const BOARD_ACTIVE_MS = 90_000
const IDLE_REFRESH_MS = 60_000
const EVENT_DEBOUNCE_MS = 1500
/** Never start two background refreshes closer together than this; a manual `fresh` bypasses it. */
const MIN_REFRESH_GAP_MS = 5_000
/** `bot list` metadata rarely changes: reuse it for five minutes unless a manual refresh / new bot forces a re-read. */
const BOT_LIST_TTL_MS = 5 * 60_000
/** Projects change even more rarely than bots: reuse the picker list for five minutes unless fresh is asked. */
const PROJECT_LIST_TTL_MS = 5 * 60_000
/** A live worker's detail barely changes between polls; re-fetch it at most once a minute or on a state change. */
const WORKER_DETAIL_TTL_MS = 60_000
/** After opening the board, the workspace change it causes must not fire an immediate refresh. */
const BOARD_OPEN_SUPPRESS_MS = 2_500
/** After a card jump, the workspace change it causes must not fire an immediate refresh either. */
const JUMP_SUPPRESS_MS = 2_500
/** A bot's face is re-read from disk at most this often; a manual refresh or a new bot forces it. */
const AVATAR_CACHE_TTL_MS = 5 * 60_000
/** How long after a card jump the workspace switch it caused may still be treated as its own. */
const KEEP_HIGHLIGHT_MS = 3000
const MAX_BOTS = 16
const MAX_WORKER_DETAILS = 12
/** Upper bound on the settled-detail cache; a periodic wipe is forbidden (it drops live cards). */
const MAX_WORKER_DETAIL_CACHE = 500
/** A dispatch creator is immutable, so its resolved id is cached for the process; bounded LRU wipe. */
const MAX_CREATOR_CACHE = 500
/** After a failed `dispatch-show` probe, wait this long before retrying that dispatch (short TTL). */
const CREATOR_BACKOFF_MS = 30_000
/** At most this many `dispatch-show` probes run at once per refresh, so a cold start never storms. */
const MAX_CREATOR_CONCURRENCY = 6
/**
 * Wall-clock budget for the whole creator-probe phase of one refresh: a slow/hung CLI must never hold
 * the board refresh past its poll interval. Targets left unresolved retry on the next round.
 */
const CREATOR_PROBE_BUDGET_MS = 2_500
/** Hard cap on how many creator probes a single refresh may start, even if each answers quickly. */
const MAX_CREATOR_PROBES_PER_REFRESH = 24
/** At most this many `worker-show` probes run at once in one refresh, so a cold start or a failing
 *  CLI can never fan the detail probes out into a CLI storm. */
const MAX_WORKER_DETAIL_CONCURRENCY = 6
const MAX_PROBED_WORKTREES = 24
/** How many `gitProbe` subprocesses a single `probeAll` may run at once. */
const PROBE_CONCURRENCY = 6
/** A pre-flight inspection may reuse a Git probe taken this recently instead of spawning git again. */
const GIT_PROBE_FRESH_WINDOW_MS = 5_000
/** Event-registered orchestrator terminals younger than this survive a full-scan prune (not yet seen by a poll). */
const ORCHESTRATOR_OWN_TERMINAL_GRACE_MS = 5 * 60_000
/** Hard cap for event-registered orchestrator terminals, so a long-lived worker cannot grow unbounded. */
const MAX_ORCHESTRATOR_OWN_TERMINALS = 256
/** Wait at least this long after the unbind handoff before auto-closing the orchestrator root chat. */
const ROOT_CLOSE_SETTLE_MS = 10_000
/** Capacity / expiry bounds for plugin-owned structured bindings and decisions. */
export const MAX_STORED_BINDINGS = 200
/** Soft UTF-8 budget for the wrapped bindings shard: only strips optional `lastRequestId`, never core rows. */
export const SOFT_STORED_BINDINGS_BYTES = 240 * 1024
/** Hard UTF-8 cap for the wrapped bindings shard (matches Orca's 256 KiB shard cap); drops oldest rows only past this. */
export const MAX_STORED_BINDINGS_BYTES = 256 * 1024
/** Retained for API compatibility; open decisions are no longer capped, only closed rows are. */
export const MAX_STORED_DECISIONS = 200
/** Closed (resolved/dismissed) decisions kept by updatedAt desc before the 180KB byte budget pass. */
export const MAX_CLOSED_STORED_DECISIONS = 60
/** Hard UTF-8 byte budget for the decisions shard; closed rows are trimmed until it is met. */
export const MAX_STORED_DECISIONS_BYTES = 180 * 1024
export const STORED_DECISION_TTL_MS = 30 * 24 * 60 * 60_000
/** Hard UTF-8 budget for the complete wrapped cards shard (cards + todos + pending requests). */
export const MAX_CARDS_SHARD_BYTES = 256 * 1024
/** Capacity / expiry bounds for the persisted multilevel downstream delegation edges. */
export const MAX_STORED_EDGES = 300
export const STORED_EDGE_TTL_MS = 30 * 24 * 60 * 60_000
/** Deep inbox window swept once per process start to recover edges that scrolled out before startup. */
export const DEEP_LIMIT = 500
/** Consecutive full scans an edge may point at missing chats before the dirty-edge reaper drops it. */
export const DIRTY_EDGE_MISS_LIMIT = 3
/** Bounded wait for storage before rejecting a write/read instead of hanging forever. */
const DEFAULT_STORAGE_WAIT_TIMEOUT_MS = 3_000
/** Read endpoints wait at most this long for startup loading before reporting retryable unavailability. */
const READ_STORAGE_WAIT_TIMEOUT_MS = 1_000
/** Total budget for cold-start mobile ownership probes across all bots (client times out at 20s). */
const DEFAULT_MOBILE_READ_ONLY_DEADLINE_MS = 8_000
/** Thrown by an in-flight scan whose storage epoch was superseded; callers discard it silently. */
class StorageEpochChangedError extends Error {}
/** Legacy residual-key cleanup backoff after a failed v2-startup probe/delete. */
const DEFAULT_LEGACY_CLEANUP_BACKOFF_MS = [5_000, 30_000, 60_000] as const
/** One stable gentle warning shown whenever the running Orca CLI lacks `bot chats close`. */
export const CLOSE_UNSUPPORTED_WARNING =
  '当前 Orca 版本不支持自动关闭会话（bot chats close），已降级为既有回收流程'

export const DEFAULT_SETTINGS: SettingsView = {
  orchestratorBot: '',
  closeoutBot: '',
  bindingFilePath: '',
  refreshSeconds: 15,
  autoCollapseArchivedHours: 24,
  enablePromptProtocolHook: true,
  showHomeChat: false,
  showBoardProjectInSidebar: false,
  closeOrchestratorOnReclaim: true,
  orcaCli: '',
  watchdogEnabled: true,
  watchdogIntervalMinutes: 5,
  watchdogAutoDispatch: true,
  watchdogAutoDelegate: true,
  watchdogStaleHours: 24,
  enableMobileWeb: false,
  mobileWebPort: DEFAULT_MOBILE_WEB_PORT,
}

type PendingNotification = {
  bot: string
  chat: string
  subject: string
  body: string
  type: string
  payload: string
}

type PendingMutationRequest = {
  operation: string
  fingerprint: string
  requestId: string
  /** Decision row id bound to this pending notification, so a retry reuses the same payload. */
  decisionId?: string
  /** Exact redacted handoff params persisted with the pending id, reused verbatim after restart. */
  notification?: PendingNotification
  updatedAt: number
}

const MAX_PENDING_MUTATION_REQUESTS = 64
const MAX_PENDING_NOTIFICATION_BYTES = 64 * 1024
const PENDING_NOTIFICATION_LIMITS = {
  bot: 256,
  chat: 256,
  subject: 512,
  body: 32_000,
  type: 32,
  payload: 4096,
} as const

function sanitizePendingNotification(raw: unknown): PendingNotification | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const read = (key: keyof typeof PENDING_NOTIFICATION_LIMITS, allowNewlines = false): string | undefined => {
    const value = record[key]
    if (typeof value !== 'string' || value.length > PENDING_NOTIFICATION_LIMITS[key]) return undefined
    const control = allowNewlines
      ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
      : /[\u0000-\u001f\u007f]/
    if (control.test(value)) return undefined
    return value
  }
  const bot = read('bot')
  const chat = read('chat')
  const subject = read('subject')
  const body = read('body', true)
  const type = read('type')
  const payload = read('payload', true)
  if (
    bot === undefined ||
    chat === undefined ||
    subject === undefined ||
    body === undefined ||
    type === undefined ||
    payload === undefined ||
    bot.trim().length === 0 ||
    chat.trim().length === 0
  ) {
    return undefined
  }
  const notification: PendingNotification = {
    bot: bot.trim(),
    chat: chat.trim(),
    subject,
    body,
    type: type.trim() || 'handoff',
    payload,
  }
  if (Buffer.byteLength(JSON.stringify(notification), 'utf8') > MAX_PENDING_NOTIFICATION_BYTES) return undefined
  return notification
}

/** Redacts sensitive text inside a pending notification payload (JSON-aware when possible). */
function redactPendingNotification(notification: PendingNotification): PendingNotification {
  const redactValue = (value: unknown): unknown => {
    if (typeof value === 'string') return redactSensitiveText(value)
    if (Array.isArray(value)) return value.map(redactValue)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, redactValue(entry)]),
      )
    }
    return value
  }
  let payload = notification.payload
  try {
    payload = JSON.stringify(redactValue(JSON.parse(notification.payload)))
  } catch {
    payload = redactSensitiveText(notification.payload)
  }
  return {
    ...notification,
    subject: redactSensitiveText(notification.subject),
    body: redactSensitiveText(notification.body),
    payload,
  }
}

class PendingMutationCapacityError extends Error {
  constructor() {
    super('pending_limit')
    this.name = 'PendingMutationCapacityError'
  }
}

class PendingMutationBudgetError extends Error {
  constructor() {
    super('pending_budget')
    this.name = 'PendingMutationBudgetError'
  }
}

function sanitizePendingMutationRequests(raw: unknown): PendingMutationRequest[] {
  if (!Array.isArray(raw)) return []
  const out: PendingMutationRequest[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const operation = typeof record.operation === 'string' ? record.operation.trim().slice(0, 64) : ''
    const fingerprint = typeof record.fingerprint === 'string' ? record.fingerprint.trim().slice(0, 128) : ''
    const requestId = typeof record.requestId === 'string' ? record.requestId.trim() : ''
    if (!operation || !fingerprint || !requestId || requestId.length > 128 || /[\u0000-\u001f\u007f]/.test(requestId)) {
      continue
    }
    const decisionIdRaw = typeof record.decisionId === 'string' ? record.decisionId.trim() : ''
    const decisionId =
      decisionIdRaw.length > 0 && decisionIdRaw.length <= 128 && !/[\u0000-\u001f\u007f]/.test(decisionIdRaw)
        ? decisionIdRaw
        : undefined
    const notification = sanitizePendingNotification(record.notification)
    const key = `${operation}\u0000${fingerprint}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      operation,
      fingerprint,
      requestId,
      ...(decisionId ? { decisionId } : {}),
      ...(notification ? { notification } : {}),
      updatedAt:
        typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
    })
  }
  // Never silently evict an unresolved pending request on load: losing its id would mint a new UUID
  // and could double-send after a restart. New inserts are refused at the 64-entry boundary instead.
  return out.sort((left, right) => right.updatedAt - left.updatedAt)
}

function pendingMutationKey(operation: string, fingerprint: string): string {
  return `${operation}\u0000${fingerprint}`
}

function trimPendingMutationRequests(rows: readonly PendingMutationRequest[]): PendingMutationRequest[] {
  return [...rows].sort((left, right) => right.updatedAt - left.updatedAt)
}

type StoredState = {
  cards: Record<string, StoredCardState>
  watchdog: WatchdogState
  todos: LocalTodo[]
  /** Structured downstream bindings owned by this plugin (primary truth over legacy Markdown). */
  bindings: StoredBinding[]
  /** Structured decisions relayed between downstream chats and the orchestrator. */
  decisions: StoredDecision[]
  /** Persisted multilevel downstream delegation edges observed in earlier inbox windows. */
  discoveredEdges?: StoredEdge[]
  /** Bounded pending mutation request ids (operation + request fingerprint) that survive a restart. */
  pendingRequests?: PendingMutationRequest[]
  /** Set once the first-install board open has succeeded, so a restart never steals focus again. */
  onboardingOpened?: boolean
}

/** UTF-8 size of the complete wrapped cards shard, including every pending request row. */
function cardsShardPayloadBytes(
  cards: Record<string, StoredCardState>,
  todos: StoredState['todos'],
  rows: readonly PendingMutationRequest[],
): number {
  const payload: Record<string, unknown> = { cards, todos }
  if (rows.length > 0) payload.pendingRequests = trimPendingMutationRequests(rows)
  return Buffer.byteLength(JSON.stringify({ [STORAGE_SHARD_KEYS.cards]: payload }), 'utf8')
}

/**
 * Fits the wrapped cards shard into its 256 KiB UTF-8 budget by dropping the oldest
 * `cleanup.orphanCleanupSentAt` markers first (globally across cards). Pending mutation rows and all
 * other card/todo state are strictly preserved. Returns the fitted cards snapshot and its byte size.
 */
function fitCardsShardToBudget(
  cards: Record<string, StoredCardState>,
  todos: StoredState['todos'],
  rows: readonly PendingMutationRequest[],
): { cards: Record<string, StoredCardState>; bytes: number; trimmed: boolean } {
  const initialBytes = cardsShardPayloadBytes(cards, todos, rows)
  if (initialBytes <= MAX_CARDS_SHARD_BYTES) {
    return { cards, bytes: initialBytes, trimmed: false }
  }
  type MarkerRef = { cardId: string; key: string; sentAt: number }
  const refs: MarkerRef[] = []
  for (const [cardId, card] of Object.entries(cards)) {
    const markers = card.cleanup?.orphanCleanupSentAt
    if (!markers) continue
    for (const [key, sentAt] of Object.entries(markers)) {
      refs.push({ cardId, key, sentAt })
    }
  }
  if (refs.length === 0) return { cards, bytes: initialBytes, trimmed: false }
  refs.sort(
    (left, right) =>
      left.sentAt - right.sentAt ||
      left.cardId.localeCompare(right.cardId) ||
      left.key.localeCompare(right.key),
  )
  const cardsWithoutOldest = (removeCount: number): Record<string, StoredCardState> => {
    if (removeCount <= 0) return cards
    const removals = new Map<string, Set<string>>()
    for (let index = 0; index < removeCount; index += 1) {
      const ref = refs[index]!
      const keys = removals.get(ref.cardId) ?? new Set<string>()
      keys.add(ref.key)
      removals.set(ref.cardId, keys)
    }
    const nextCards: Record<string, StoredCardState> = { ...cards }
    for (const [cardId, keys] of removals) {
      const card = nextCards[cardId]
      const cleanup = card?.cleanup
      if (!cleanup?.orphanCleanupSentAt) continue
      const markers = { ...cleanup.orphanCleanupSentAt }
      for (const key of keys) delete markers[key]
      const nextCleanup = { ...cleanup }
      if (Object.keys(markers).length > 0) nextCleanup.orphanCleanupSentAt = markers
      else delete nextCleanup.orphanCleanupSentAt
      nextCards[cardId] = { ...card, cleanup: nextCleanup }
    }
    return nextCards
  }
  const allMarkersRemoved = cardsWithoutOldest(refs.length)
  const allRemovedBytes = cardsShardPayloadBytes(allMarkersRemoved, todos, rows)
  if (allRemovedBytes > MAX_CARDS_SHARD_BYTES) {
    return { cards: allMarkersRemoved, bytes: allRemovedBytes, trimmed: true }
  }
  let low = 1
  let high = refs.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const candidate = cardsWithoutOldest(mid)
    if (cardsShardPayloadBytes(candidate, todos, rows) <= MAX_CARDS_SHARD_BYTES) high = mid
    else low = mid + 1
  }
  const fittedCards = cardsWithoutOldest(low)
  return { cards: fittedCards, bytes: cardsShardPayloadBytes(fittedCards, todos, rows), trimmed: true }
}

/**
 * Structured approval evidence captured from the raw `worker-read` payload before display
 * normalization drops ownership / closure fields. Internal only: never serialized to the wire.
 */
export type WorkerReadApprovalEvidence = {
  root: Record<string, unknown> | null
  entries: Record<string, unknown>[]
}

/** One bounded `orca orchestration worker-read` answer, parsed but not yet normalized for the wire. */
export type WorkerReadResult = {
  ok: boolean
  error?: string
  title?: string
  entries?: unknown[]
  truncated?: boolean
  cursor?: string | null
  nextCursor?: string | null
  state?: string | null
  approvalEvidence?: WorkerReadApprovalEvidence
  approvalEvidenceIncomplete?: boolean
}

export type RuntimeDeps = {
  cli?: OrcaCli
  now?: () => number
  env?: PathEnv
  /** Overridable so a test can prove the hook fails open when its own logic throws. */
  decide?: typeof decidePromptHook
  /** An explicit `profile-state.db`; `null` disables it so a test never reads the host's database. */
  profileStateDbPath?: string | null
  /** Overridable so a unit test can shorten the event debounce instead of waiting 1.5s per case. */
  eventDebounceMs?: number
  /** Overridable so a unit test can prove a waiting write times out instead of hanging forever. */
  storageWaitTimeoutMs?: number
  /** Overridable legacy residual cleanup backoff (production 5s → 30s → 60s). */
  legacyCleanupBackoffMs?: readonly number[]
  /** Overridable total deadline for cold-start mobile chat ownership probes. */
  mobileReadOnlyDeadlineMs?: number
  /** Overridable so a unit test never waits the production 5s minimum refresh gap. */
  minRefreshGapMs?: number
  /** Injected so a test can count how many times a graph is built in one refresh. */
  buildGraph?: typeof buildGraph
  /**
   * How a worktree path's on-disk presence is judged. Injected so a unit test can prove the ghost
   * logic without touching the real filesystem (and so EACCES is never mistaken for ENOENT).
   */
  pathPresence?: (path: string) => 'present' | 'absent' | 'unknown'
  /** The loopback MCP port; omitted/null disables the endpoint (unit tests default to off). */
  mcpPort?: number | null
  /** Injected runner for Agent CLI detection (version/manager probes). */
  agentCliExecFile?: ExecFileFn
  /** Injected streaming runner for Agent CLI install/update (cancel tests). */
  agentCliSpawn?: SpawnProcessFn
  /** Injected `orca agent installed --json` reader for Agent CLI recognition. */
  listOrcaInstalled?: () => Promise<RawInstalledAgent[] | null>
  /** The shell environment handed to Agent CLI probes and the worker-read runner (defaults to process.env). */
  shellEnv?: Record<string, string | undefined>
  /** Override platform for the Agent CLI toolchain ordering (unit tests). */
  platform?: NodeJS.Platform
  /** Override home for common-path probing (unit tests). */
  home?: string
  /** Injected network-interface reader for mobile address discovery (defaults to live os.networkInterfaces). */
  mobileInterfaces?: InterfacesMap | (() => InterfacesMap)
  /** Injected hostname for mobile Host allow-listing (defaults to live os.hostname). */
  mobileHostname?: string | (() => string)
  /** Injected static asset directory for mobile web tests. */
  mobileStaticRoot?: string
  /** Injected remote-address seam for mobile loopback/local-only checks. */
  mobileResolveRemoteAddress?: (request: IncomingMessage) => string | undefined
  /** Injected logger for mobile web request/listener logs. */
  mobileLogger?: (message: string) => void
  /** Test seam for a bot's raw avatar data URL; production leaves this unset and reads bot homes. */
  avatarDataUrl?: (botId: string) => string | null | undefined
  /** Injected `orca orchestration worker-read` reader for the read-only mobile transcript endpoint. */
  workerRead?: (input: { dispatchId: string; limit: number }) => Promise<WorkerReadResult | null>
  /** Injected runner for the default `worker-read` probe (never hits the real CLI in unit tests). */
  workerReadExecFile?: ExecFileFn
  /**
   * Injected Worker-route probe+service pair (B + C). Production never sets this and loads
   * `worker-routes-probe.ts` / `worker-routes-service.ts` on demand; a unit test injects a fake
   * so D's wiring can be proven before A/B/C land.
   */
  workerRoutes?: WorkerRoutesRuntimeLike
}

/**
 * A worktree path's presence on disk. Re-exported from `orca-cli` so both the probe and the runtime
 * share one definition (and a unit test can import it from either seam).
 */
export { pathPresenceOf } from './orca-cli.ts'
export {
  createWorkerRoutesGateway,
  sanitizeWorkerRouteHealth,
  type WorkerRoutesGateway,
  type WorkerRoutesProbeLike,
  type WorkerRoutesRuntimeLike,
  type WorkerRoutesServiceLike,
} from './worker-routes-gateway.ts'

export type WorkerRuntime = {
  /** `fresh` bypasses the in-memory Git and Bot-face caches, even if a poll is already running. */
  refresh(fresh?: boolean, options?: { bypassGap?: boolean; watchdogScan?: boolean }): Promise<Snapshot | null>
  /** The live loopback MCP endpoint when enabled, else null. */
  readonly mcpUrl?: string | null
  dispose(): Promise<void>
}

/**
 * The newest probe per path: `advanceCleanups` re-probes mid-refresh, so the snapshot rebuilt after it
 * must use that fresh state instead of publishing the pre-cleanup probes and waiting another poll.
 */
export function freshestProbes(
  paths: readonly string[],
  probes: Record<string, GitProbe>,
  cache: ReadonlyMap<string, GitProbe>,
): Record<string, GitProbe> {
  const merged: Record<string, GitProbe> = { ...probes }
  for (const path of paths) {
    const newest = cache.get(path) ?? cache.get(normalizePathForCompare(path))
    if (newest) merged[path] = newest
  }
  return merged
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/** Every setting coerced to its declared type, so a stale or hand-edited value cannot crash a poll. */
export function coerceSettings(raw: Record<string, unknown>): SettingsView {
  const text = (value: unknown, fallback: string): string =>
    typeof value === 'string' ? value.trim().slice(0, 1024) : fallback
  return {
    orchestratorBot: text(raw.orchestratorBot, DEFAULT_SETTINGS.orchestratorBot),
    closeoutBot: text(raw.closeoutBot, DEFAULT_SETTINGS.closeoutBot),
    bindingFilePath: text(raw.bindingFilePath, DEFAULT_SETTINGS.bindingFilePath),
    refreshSeconds: Math.round(clampNumber(raw.refreshSeconds, DEFAULT_SETTINGS.refreshSeconds, 5, 300)),
    autoCollapseArchivedHours: clampNumber(
      raw.autoCollapseArchivedHours,
      DEFAULT_SETTINGS.autoCollapseArchivedHours,
      1,
      720,
    ),
    enablePromptProtocolHook:
      typeof raw.enablePromptProtocolHook === 'boolean'
        ? raw.enablePromptProtocolHook
        : DEFAULT_SETTINGS.enablePromptProtocolHook,
    showHomeChat:
      typeof raw.showHomeChat === 'boolean' ? raw.showHomeChat : DEFAULT_SETTINGS.showHomeChat,
    showBoardProjectInSidebar:
      typeof raw.showBoardProjectInSidebar === 'boolean'
        ? raw.showBoardProjectInSidebar
        : DEFAULT_SETTINGS.showBoardProjectInSidebar,
    closeOrchestratorOnReclaim:
      typeof raw.closeOrchestratorOnReclaim === 'boolean'
        ? raw.closeOrchestratorOnReclaim
        : DEFAULT_SETTINGS.closeOrchestratorOnReclaim,
    orcaCli: text(raw.orcaCli, DEFAULT_SETTINGS.orcaCli),
    watchdogEnabled:
      typeof raw.watchdogEnabled === 'boolean' ? raw.watchdogEnabled : DEFAULT_SETTINGS.watchdogEnabled,
    watchdogIntervalMinutes: Math.round(
      clampNumber(raw.watchdogIntervalMinutes, DEFAULT_SETTINGS.watchdogIntervalMinutes, 1, 60),
    ),
    watchdogAutoDispatch:
      typeof raw.watchdogAutoDispatch === 'boolean'
        ? raw.watchdogAutoDispatch
        : DEFAULT_SETTINGS.watchdogAutoDispatch,
    watchdogAutoDelegate:
      typeof raw.watchdogAutoDelegate === 'boolean'
        ? raw.watchdogAutoDelegate
        : DEFAULT_SETTINGS.watchdogAutoDelegate,
    watchdogStaleHours: clampNumber(raw.watchdogStaleHours, DEFAULT_SETTINGS.watchdogStaleHours, 1, 168),
    enableMobileWeb:
      typeof raw.enableMobileWeb === 'boolean'
        ? raw.enableMobileWeb
        : DEFAULT_SETTINGS.enableMobileWeb,
    mobileWebPort: (() => {
      const parsed = typeof raw.mobileWebPort === 'number' ? raw.mobileWebPort : Number(raw.mobileWebPort)
      return Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535
        ? parsed
        : DEFAULT_SETTINGS.mobileWebPort
    })(),
  }
}

/** A real chat id, never a routing placeholder such as `new`/`pending` or an empty handle. */
function realChatIdOf(value: string | null | undefined): string {
  if (isPlaceholderChatId(value)) return ''
  return normalizeSessionId(value) ?? ''
}

/**
 * The chat id a `--chat new` handoff created. Prefer the printed id, then read the receipt's
 * `messageId`/`requestId` back from the inbox, and finally ask the host's request receipt. '' means
 * the id is not confirmed yet (callers keep pending state instead of writing the literal `new`).
 */
export async function resolveNewChatId(cli: OrcaCli, sent: HandoffResult): Promise<string> {
  // A printed id may still carry a `chat:` / `orca_session_id:` prefix; the chat index is keyed by the
  // bare lowercase id, so an unnormalised one would be looked up and never found.
  const printed = realChatIdOf(sent.message)
  if (printed) return printed
  const messageId = String(sent.messageId ?? '').trim()
  const requestId = String((sent as HandoffResult & { requestId?: string }).requestId ?? '').trim()
  if (messageId && typeof cli.orchestrationInbox === 'function') {
    try {
      const inbox = await cli.orchestrationInbox(60)
      const byMessage = inbox.find((message) => message.id === messageId)
      const fromMessage = realChatIdOf(byMessage?.to_handle)
      if (fromMessage) return fromMessage
    } catch {
      // fall through to request-show; unresolved stays pending/manual per caller
    }
  }
  if (requestId && typeof cli.orchestrationRequestShow === 'function') {
    try {
      const shown = await cli.orchestrationRequestShow(requestId)
      const shownRecord = shown as unknown as Record<string, unknown>
      const shownRequestId = String(shown.requestId ?? '').trim()
      // Only the exact request whose receipt is explicitly completed can name a real chat. Pending
      // or absent receipts, unrelated inbox text, run ids and request params are never evidence.
      if (shown.ok && shownRequestId === requestId && (shown.state ?? '').toLowerCase() === 'completed') {
        const chatIdFrom = (value: unknown): string => {
          const direct = chatIdOf(value)
          if (direct) return direct
          if (!value || typeof value !== 'object') return ''
          const record = value as Record<string, unknown>
          return chatIdOf(record.result) || chatIdOf(record.data) || chatIdOf(record.response)
        }
        const fromShow =
          chatIdFrom(shownRecord) ||
          chatIdFrom(shownRecord.receipt) ||
          chatIdFrom(shownRecord.result) ||
          chatIdFrom(shownRecord.response)
        if (fromShow) return realChatIdOf(fromShow)
      }
    } catch {
      // unresolved
    }
  }
  return ''
}

/**
 * Whether the closeout bot really reported back. Three false positives are excluded on purpose:
 * an empty reply, a chat whose agent is still `working` (it may say「我先看一下」and keep going), and a
 * reused executor chat whose old reply predates the request.
 */
export function closeoutReplySeen(
  chat: RawChat | undefined,
  cleanup: NonNullable<StoredCardState['cleanup']>,
  agents: RawAgent[] = [],
): boolean {
  if (!chat) return false
  if (chat.closed === true) return true
  const lastTurn = chat.lastTurn
  if (lastTurn?.state === 'open') return false
  if (
    lastTurn?.state === 'settled' &&
    (lastTurn.outcome === 'failure' || lastTurn.outcome === 'cancellation')
  ) {
    return false
  }
  const said = typeof chat.lastSaid === 'string' ? chat.lastSaid.trim() : ''
  if (said.length === 0) return false
  if ((chat.lastActivityAt ?? 0) <= cleanup.startedAt) return false
  const baseline = cleanup.closeoutBaselineLastSaid
  if (baseline !== undefined && said === baseline.trim()) return false
  // settled（success 或无 outcome）是强结束信号，不再因滞后的 agent working 状态否认回执。
  if (lastTurn?.state === 'settled') return true
  const chatId = normalizeSessionId(chat.id)
  return !agents.some(
    (agent) =>
      normalizeSessionId(agent.orcaSessionId) === chatId &&
      (agent.state ?? '').trim().toLowerCase() === 'working',
  )
}

/** A stable key for the middle bar's active session, or '' when nothing is focused. */
export function activeTerminalKey(active: ActiveTerminalIdentity | null | undefined): string {
  if (!active) return ''
  return active.handles[0] ?? active.sessionIds[0] ?? ''
}

let todoSeq = 0
function newTodoId(nowMs: number): string {
  todoSeq += 1
  return `todo-${nowMs.toString(36)}-${todoSeq}`
}

/** Validates one todo's project binding; a malformed id/name drops the whole binding. */
export function sanitizeTodoProject(raw: unknown): TodoProjectBinding | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  if (!id || !name) return undefined
  const path = typeof record.path === 'string' ? record.path.trim() : ''
  const kind = record.kind === 'git' || record.kind === 'folder' ? record.kind : undefined
  return {
    id,
    name,
    ...(path ? { path } : {}),
    ...(kind ? { kind } : {}),
  }
}

/** Keeps only well-shaped structured bindings from persisted storage. */
type StoredBindingWithDispatchGeneration = StoredBinding & { dispatchGeneration?: number }

/** Reads the persisted per-binding dispatch generation (runtime-only optional field, legacy rows have none). */
function bindingDispatchGeneration(binding: StoredBinding | undefined): number | undefined {
  const raw = (binding as StoredBindingWithDispatchGeneration | undefined)?.dispatchGeneration
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : undefined
}

/** Caller-facing binding projection: internal idempotency/recovery credentials never leave the plugin. */
export function bindingProjectionOf(
  binding: StoredBinding,
): Omit<StoredBinding, 'dispatchKey' | 'pendingDecisionRoute'> {
  const { dispatchKey: _dispatchKey, pendingDecisionRoute: _pendingDecisionRoute, ...projection } = binding
  return projection
}

export function sanitizeBindings(raw: unknown): StoredBinding[] {
  if (!Array.isArray(raw)) return []
  const out: StoredBinding[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim().slice(0, 128) : ''
    const targetChatId = typeof record.targetChatId === 'string' ? record.targetChatId.trim().slice(0, 128) : ''
    const targetBot = typeof record.targetBot === 'string' ? record.targetBot.trim().slice(0, 128) : ''
    if (!sessionId || !targetChatId || !targetBot) continue
    const key = `${sessionId.toLowerCase()}\u0000${targetChatId.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    const status = record.status === 'released' ? 'released' : 'active'
    const roleTopic = typeof record.roleTopic === 'string' ? record.roleTopic.trim().slice(0, 200) : ''
    const currentAction = typeof record.currentAction === 'string' ? record.currentAction.trim().slice(0, 300) : ''
    // Legacy rows stored a plaintext JSON key (capped at 512); new rows store a fixed-length sha256
    // fingerprint. Both read back unchanged so an active binding is never dropped on upgrade.
    const dispatchKey = typeof record.dispatchKey === 'string' ? record.dispatchKey.trim().slice(0, 512) : ''
    // Delivery evidence is optional: an old storage row simply has none, and a malformed value is
    // dropped exactly like any other invalid field (never invented, never crashes the read).
    const deliveredAt =
      typeof record.deliveredAt === 'number' && Number.isFinite(record.deliveredAt) ? record.deliveredAt : undefined
    const deliveredMessageId =
      typeof record.deliveredMessageId === 'string' ? record.deliveredMessageId.trim().slice(0, 128) : ''
    const deliveredKind = typeof record.deliveredKind === 'string' ? record.deliveredKind.trim().slice(0, 32) : ''
    const rawLastRequestId = typeof record.lastRequestId === 'string' ? record.lastRequestId.trim() : ''
    const lastRequestId =
      rawLastRequestId.length > 0 &&
      rawLastRequestId.length <= 128 &&
      !/[\u0000-\u001f\u007f]/.test(rawLastRequestId)
        ? rawLastRequestId
        : ''
    const rawGeneration = record.dispatchGeneration
    const dispatchGeneration =
      typeof rawGeneration === 'number' && Number.isFinite(rawGeneration) && rawGeneration >= 1
        ? Math.trunc(rawGeneration)
        : undefined
    const pendingRaw =
      record.pendingDecisionRoute && typeof record.pendingDecisionRoute === 'object'
        ? (record.pendingDecisionRoute as Record<string, unknown>)
        : null
    const pendingDecisionId =
      typeof pendingRaw?.decisionId === 'string' ? pendingRaw.decisionId.trim().slice(0, 128) : ''
    const pendingAnswer =
      typeof pendingRaw?.answer === 'string'
        ? truncateByCodePoints(pendingRaw.answer.trim(), DECISION_TEXT_MAX_LENGTH)
        : ''
    const pendingPreviousChatId =
      typeof pendingRaw?.previousTargetChatId === 'string'
        ? pendingRaw.previousTargetChatId.trim().slice(0, 128)
        : ''
    const pendingTargetBot =
      typeof pendingRaw?.targetBot === 'string' ? pendingRaw.targetBot.trim().slice(0, 128) : ''
    const pendingDecisionRoute =
      pendingDecisionId && pendingAnswer && pendingPreviousChatId && pendingTargetBot
        ? {
            decisionId: pendingDecisionId,
            answer: pendingAnswer,
            ...(typeof pendingRaw?.messageId === 'string' && pendingRaw.messageId.trim()
              ? { messageId: pendingRaw.messageId.trim().slice(0, 256) }
              : {}),
            ...(typeof pendingRaw?.requestId === 'string' && pendingRaw.requestId.trim()
              ? { requestId: pendingRaw.requestId.trim().slice(0, 256) }
              : {}),
            ...(typeof pendingRaw?.routedToChatId === 'string' && pendingRaw.routedToChatId.trim()
              ? { routedToChatId: pendingRaw.routedToChatId.trim().slice(0, 128) }
              : {}),
            ...(pendingRaw?.wasNewChat === true ? { wasNewChat: true } : {}),
            previousTargetChatId: pendingPreviousChatId,
            targetBot: pendingTargetBot,
            sentAt:
              typeof pendingRaw?.sentAt === 'number' && Number.isFinite(pendingRaw.sentAt)
                ? pendingRaw.sentAt
                : 0,
          }
        : null
    const row: StoredBindingWithDispatchGeneration = {
      sessionId,
      targetChatId,
      targetBot,
      status,
      ...(roleTopic ? { roleTopic } : {}),
      ...(currentAction ? { currentAction } : {}),
      ...(dispatchKey ? { dispatchKey } : {}),
      ...(lastRequestId ? { lastRequestId } : {}),
      ...(deliveredAt !== undefined ? { deliveredAt } : {}),
      ...(deliveredMessageId ? { deliveredMessageId } : {}),
      ...(deliveredKind ? { deliveredKind } : {}),
      ...(dispatchGeneration !== undefined ? { dispatchGeneration } : {}),
      ...(pendingDecisionRoute ? { pendingDecisionRoute } : {}),
      updatedAt: typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
    }
    out.push(row)
  }
  return enforceBindingsByteBudget(out)
}

/** Keeps only well-shaped persisted delegation edges; missing/invalid fields are dropped, never invented. */
export function sanitizeDiscoveredEdges(raw: unknown): StoredEdge[] {
  if (!Array.isArray(raw)) return []
  const out: StoredEdge[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const parent = normalizeSessionId(typeof record.parent === 'string' ? record.parent : '')
    const child = normalizeSessionId(typeof record.child === 'string' ? record.child : '')
    if (!parent || !child || parent === child) continue
    const updatedAt =
      typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0
    const source = record.source === 'lastAsked' ? 'lastAsked' : 'inbox'
    out.push({ parent, child, updatedAt, source })
  }
  return out
}

/** Keeps only well-shaped structured decisions from persisted storage. */
export function sanitizeDecisions(raw: unknown): StoredDecision[] {
  if (!Array.isArray(raw)) return []
  const out: StoredDecision[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const decisionId = typeof record.decisionId === 'string' ? record.decisionId.trim().slice(0, 128) : ''
    const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim().slice(0, 128) : ''
    const targetChatId = typeof record.targetChatId === 'string' ? record.targetChatId.trim().slice(0, 128) : ''
    const targetBot = typeof record.targetBot === 'string' ? record.targetBot.trim().slice(0, 128) : ''
    const ask = typeof record.ask === 'string' ? record.ask.trim().slice(0, 140) : ''
    if (!decisionId || !sessionId || !targetChatId || !targetBot || !ask) continue
    if (seen.has(decisionId)) continue
    seen.add(decisionId)
    const options: DecisionOption[] = []
    if (Array.isArray(record.options)) {
      for (const option of record.options.slice(0, 8)) {
        if (!option || typeof option !== 'object') continue
        const label = typeof (option as Record<string, unknown>).label === 'string'
          ? ((option as Record<string, unknown>).label as string).trim().slice(0, 80)
          : ''
        if (!label) continue
        const detail = typeof (option as Record<string, unknown>).detail === 'string'
          ? ((option as Record<string, unknown>).detail as string).trim().slice(0, 200)
          : ''
        options.push({ label, ...(detail ? { detail } : {}) })
      }
    }
    const recommended = typeof record.recommended === 'string' ? record.recommended.trim().slice(0, 80) : ''
    const context =
      typeof record.context === 'string'
        ? truncateByCodePoints(record.context.trim(), DECISION_TEXT_MAX_LENGTH)
        : ''
    const answer =
      typeof record.answer === 'string'
        ? truncateByCodePoints(record.answer.trim(), DECISION_TEXT_MAX_LENGTH)
        : ''
    const routedToChatId = typeof record.routedToChatId === 'string' ? record.routedToChatId.trim().slice(0, 128) : ''
    const requestFingerprint =
      typeof record.requestFingerprint === 'string' && /^[0-9a-f]{64}$/i.test(record.requestFingerprint)
        ? record.requestFingerprint.toLowerCase()
        : ''
    const status =
      record.status === 'resolved' ? 'resolved' : record.status === 'dismissed' ? 'dismissed' : 'open'
    const stamp = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
    const pendingRaw =
      record.pendingRoute && typeof record.pendingRoute === 'object'
        ? (record.pendingRoute as Record<string, unknown>)
        : null
    const pendingAnswer =
      status === 'open' && typeof pendingRaw?.answer === 'string'
        ? truncateByCodePoints(pendingRaw.answer.trim(), DECISION_TEXT_MAX_LENGTH)
        : ''
    const pendingPreviousChatId =
      typeof pendingRaw?.previousTargetChatId === 'string'
        ? pendingRaw.previousTargetChatId.trim().slice(0, 128)
        : ''
    const pendingTargetBot =
      typeof pendingRaw?.targetBot === 'string' ? pendingRaw.targetBot.trim().slice(0, 128) : ''
    const pendingRoute =
      pendingAnswer && pendingPreviousChatId && pendingTargetBot
        ? {
            answer: pendingAnswer,
            ...(typeof pendingRaw?.messageId === 'string' && pendingRaw.messageId.trim()
              ? { messageId: pendingRaw.messageId.trim().slice(0, 256) }
              : {}),
            ...(typeof pendingRaw?.requestId === 'string' && pendingRaw.requestId.trim()
              ? { requestId: pendingRaw.requestId.trim().slice(0, 256) }
              : {}),
            ...(typeof pendingRaw?.routedToChatId === 'string' && pendingRaw.routedToChatId.trim()
              ? { routedToChatId: pendingRaw.routedToChatId.trim().slice(0, 128) }
              : {}),
            ...(pendingRaw?.wasNewChat === true ? { wasNewChat: true } : {}),
            previousTargetChatId: pendingPreviousChatId,
            targetBot: pendingTargetBot,
            sentAt: stamp(pendingRaw?.sentAt),
          }
        : null
    const dismissReason =
      status === 'dismissed' && typeof record.dismissReason === 'string'
        ? sanitizeDismissReasonText(record.dismissReason)
        : ''
    out.push({
      decisionId,
      sessionId,
      targetChatId,
      targetBot,
      ask,
      options,
      ...(recommended ? { recommended } : {}),
      ...(record.multi === true ? { multi: true } : {}),
      ...(context ? { context } : {}),
      status,
      ...(requestFingerprint ? { requestFingerprint } : {}),
      ...(answer ? { answer } : {}),
      ...(routedToChatId ? { routedToChatId } : {}),
      ...(pendingRoute ? { pendingRoute } : {}),
      createdAt: stamp(record.createdAt),
      updatedAt: stamp(record.updatedAt),
      ...(status === 'resolved' ? { resolvedAt: stamp(record.resolvedAt) } : {}),
      ...(status === 'dismissed'
        ? {
            dismissedAt: stamp(record.dismissedAt ?? record.updatedAt),
            ...(dismissReason ? { dismissReason } : {}),
            dismissNotified: record.dismissNotified === true,
          }
        : {}),
    })
  }
  return out
}

/** Byte size of the wrapped `{ [bindings shard key]: rows }` storage value, not the bare array. */
function bindingsShardBytes(bindings: readonly StoredBinding[]): number {
  return Buffer.byteLength(JSON.stringify({ [STORAGE_SHARD_KEYS.bindings]: bindings }), 'utf8')
}

/**
 * Two-tier bindings shard budget, measured on the wrapped storage value:
 * 1. Over {@link SOFT_STORED_BINDINGS_BYTES} (240 KiB), strip optional `lastRequestId` oldest-first;
 *    core binding rows are never touched by the soft pass.
 * 2. Only after every optional field is gone and the wrapped shard still exceeds the hard
 *    {@link MAX_STORED_BINDINGS_BYTES} (256 KiB) cap, drop the oldest core rows as a last resort.
 */
function enforceBindingsByteBudget(bindings: StoredBinding[]): StoredBinding[] {
  let out = bindings
  if (bindingsShardBytes(out) > SOFT_STORED_BINDINGS_BYTES) {
    out = out.map((binding) => ({ ...binding }))
    const oldestFirst = out
      .map((binding, index) => ({
        index,
        updatedAt: Number.isFinite(binding.updatedAt) ? binding.updatedAt : 0,
      }))
      .sort((left, right) => left.updatedAt - right.updatedAt || left.index - right.index)
    for (const { index } of oldestFirst) {
      const binding = out[index]
      if (!binding || binding.lastRequestId === undefined) continue
      delete binding.lastRequestId
      if (bindingsShardBytes(out) <= SOFT_STORED_BINDINGS_BYTES) break
    }
  }
  if (bindingsShardBytes(out) <= MAX_STORED_BINDINGS_BYTES) return out
  if (out === bindings) out = out.map((binding) => ({ ...binding }))
  while (out.length > 0 && bindingsShardBytes(out) > MAX_STORED_BINDINGS_BYTES) {
    let oldestIndex = 0
    for (let index = 1; index < out.length; index += 1) {
      if ((out[index]?.updatedAt ?? 0) < (out[oldestIndex]?.updatedAt ?? 0)) oldestIndex = index
    }
    out.splice(oldestIndex, 1)
  }
  return out
}

/** Keeps the newest 200 bindings (oldest released rows fall away first by updatedAt) within budget. */
export function trimBindings(bindings: readonly StoredBinding[]): StoredBinding[] {
  return enforceBindingsByteBudget(
    [...bindings].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_STORED_BINDINGS),
  )
}

/** Redact local paths / credentials from a dismiss reason and bound it to 500 characters. */
export function sanitizeDismissReasonText(raw: string): string {
  const text = String(raw ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
  if (!text) return ''
  if (containsSensitiveText(text)) return '原因含敏感信息，已脱敏'
  return text
}

/**
 * Keeps every OPEN decision, expires closed (resolved/dismissed) rows after 30 days, keeps at most
 * 60 of the newest closed rows, then trims the oldest closed rows further until the serialized
 * UTF-8 payload fits {@link MAX_STORED_DECISIONS_BYTES}. Open decisions are NEVER dropped.
 */
export function trimDecisions(
  decisions: readonly StoredDecision[],
  nowMs: number,
): StoredDecision[] {
  const cutoff = nowMs - STORED_DECISION_TTL_MS
  const closedAt = (decision: StoredDecision): number =>
    decision.status === 'dismissed'
      ? (decision.dismissedAt ?? decision.updatedAt)
      : (decision.resolvedAt ?? decision.updatedAt)
  const open = decisions
    .filter((decision) => decision.status === 'open')
    .sort((left, right) => right.updatedAt - left.updatedAt)
  const closed = decisions
    .filter((decision) => decision.status !== 'open' && closedAt(decision) >= cutoff)
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_CLOSED_STORED_DECISIONS)
  let kept = [...open, ...closed].sort((left, right) => right.updatedAt - left.updatedAt)
  while (Buffer.byteLength(JSON.stringify(kept), 'utf8') > MAX_STORED_DECISIONS_BYTES) {
    let oldestClosedIndex = -1
    for (let index = kept.length - 1; index >= 0; index -= 1) {
      if (kept[index]!.status !== 'open') {
        oldestClosedIndex = index
        break
      }
    }
    if (oldestClosedIndex < 0) break
    kept = kept.filter((_, index) => index !== oldestClosedIndex)
  }
  return kept
}

/**
 * Deduplicates persisted delegation edges by `(parent, child)` keeping the newest `updatedAt`, drops
 * edges older than the 30-day TTL, orders newest-first and caps the set at {@link MAX_STORED_EDGES}.
 */
export function trimDiscoveredEdges(edges: readonly StoredEdge[], nowMs: number): StoredEdge[] {
  const cutoff = nowMs - STORED_EDGE_TTL_MS
  const byKey = new Map<string, StoredEdge>()
  for (const edge of edges) {
    if (edge.updatedAt < cutoff) continue
    const key = `${edge.parent}\u0000${edge.child}`
    const existing = byKey.get(key)
    if (!existing || edge.updatedAt >= existing.updatedAt) byKey.set(key, edge)
  }
  return [...byKey.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_STORED_EDGES)
}

/** `From:` header of a `lastAsked` snippet, boxed (`──── From:`) or plain. */
const LAST_ASKED_FROM_LINE = /^(?:─+\s*)?From:/
/** The message type is the last parenthesised lowercase token of the `From:` line, e.g. `(handoff)`. */
const LAST_ASKED_TYPE = /\(([a-z_]+)\)[^()]*$/
/** The sender is the structured `(orca_session_id:<id>)` token, never the human display name. */
const LAST_ASKED_SENDER = /\(\s*orca_session_id:([A-Za-z0-9._-]+)\s*\)/i
/** A bare `orca_session_id:<id>` token, used only when the `From:` line omits the parenthesised form. */
const LAST_ASKED_SENDER_BARE = /orca_session_id:([A-Za-z0-9._-]+)/i

/**
 * The parent chat id a `lastAsked` snippet names, or null. Only a downward dispatch header qualifies:
 * the `From:` line's last parenthesised token must be exactly `handoff` or `question` (a `(status)` /
 * reply header is rejected), and the sender must be a resolvable `orca_session_id:`. Pure; the caller
 * still runs the resulting edge through every graph-builder `addEdge` guard.
 */
export function resolveLastAskedParent(lastAsked: string | null | undefined): string | null {
  const text = lastAsked ?? ''
  if (text.length === 0) return null
  let header: string | null = null
  for (const line of text.split('\n')) {
    if (LAST_ASKED_FROM_LINE.test(line)) {
      header = line
      break
    }
  }
  if (!header) return null
  const type = header.match(LAST_ASKED_TYPE)?.[1]?.toLowerCase() ?? null
  if (type !== 'handoff' && type !== 'question') return null
  const sender =
    header.match(LAST_ASKED_SENDER)?.[1] ?? header.match(LAST_ASKED_SENDER_BARE)?.[1] ?? ''
  return normalizeSessionId(sender)
}

/**
 * Records the parent edge each active chat's own `lastAsked` header still names, so a chain whose
 * dispatch message scrolled out of every inbox window (deep backfill included) is still recovered.
 * Only a chat with no parent from a binding / inbox / already-known edge, that has not delivered (a
 * reply/status/handoff back up) and is not closed, contributes — and only a `(handoff)` / `(question)`
 * `From:` header counts. Edges are upserted with `source: 'lastAsked'`; the graph-builder applies them
 * AFTER the live inbox pass, so a real in-window dispatch always wins. Pure and exported for testing.
 */
export function observeLastAskedEdges(
  chats: Record<string, RawChat[]>,
  inbox: readonly RawInboxMessage[],
  bindings: readonly BindingRow[],
  edges: readonly StoredEdge[],
  nowMs: number = Date.now(),
): { edges: StoredEdge[]; changed: boolean } {
  const byKey = new Map<string, StoredEdge>()
  for (const edge of edges) {
    const key = `${edge.parent}\u0000${edge.child}`
    const existing = byKey.get(key)
    if (!existing || edge.updatedAt >= existing.updatedAt) byKey.set(key, edge)
  }
  const known = new Set<string>()
  for (const list of Object.values(chats)) {
    for (const chat of list) {
      const id = normalizeSessionId(chat.id)
      if (id) known.add(id)
    }
  }
  // A chat already parented by the structured binding table or a known downward edge needs no
  // lastAsked edge; recording one for it would only add a losing edge the graph drops anyway.
  const parented = new Set<string>()
  for (const edge of byKey.values()) parented.add(edge.child)
  for (const row of bindings) {
    const child = normalizeSessionId(row.targetChatId)
    if (child) parented.add(child)
  }
  // A chat that has truly reported back UP has its parent link settled elsewhere. Build the ancestor
  // chain from the known parent edges + the structured bindings, so a DOWNWARD dispatch (a parent
  // mailing its child bot) is never mistaken for a return: only a reply, or a handoff whose `to` is an
  // ancestor of its sender, marks the sender as delivered and suppresses its own lastAsked edge.
  const parentOf = new Map<string, string>()
  for (const edge of byKey.values()) {
    if (!parentOf.has(edge.child)) parentOf.set(edge.child, edge.parent)
  }
  for (const row of bindings) {
    const child = normalizeSessionId(row.targetChatId)
    const parent = normalizeSessionId(row.sessionId)
    if (child && parent && !parentOf.has(child)) parentOf.set(child, parent)
  }
  const ancestorsOf = (chatId: string): Set<string> => {
    const seen = new Set<string>()
    let cursor = parentOf.get(chatId)
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      cursor = parentOf.get(cursor)
    }
    return seen
  }
  const delivered = new Set<string>()
  for (const message of inbox) {
    const from = normalizeSessionId(message.from_handle)
    if (!from) continue
    const to = normalizeSessionId(message.to_handle)
    if (isReplyMail(message)) {
      delivered.add(from)
      continue
    }
    const type = (message.type ?? '').trim().toLowerCase()
    if (type === 'handoff' && to !== null && to !== from && ancestorsOf(from).has(to)) {
      delivered.add(from)
    }
  }
  let changed = false
  for (const list of Object.values(chats)) {
    for (const chat of list) {
      const child = normalizeSessionId(chat.id)
      if (!child || chat.closed === true) continue
      if (parented.has(child) || delivered.has(child)) continue
      const parent = resolveLastAskedParent(chat.lastAsked)
      if (!parent || parent === child || !known.has(parent)) continue
      const key = `${parent}\u0000${child}`
      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, { parent, child, updatedAt: nowMs, source: 'lastAsked' })
        changed = true
      } else if (existing.updatedAt !== nowMs || existing.source !== 'lastAsked') {
        byKey.set(key, { parent, child, updatedAt: nowMs, source: 'lastAsked' })
        changed = true
      }
      parented.add(child)
    }
  }
  return { edges: [...byKey.values()], changed }
}

/**
 * Drops a persisted edge after it has pointed at a chat missing from the current chatIndex for
 * {@link DIRTY_EDGE_MISS_LIMIT} consecutive full scans (the stored misses map is memory-only). Any
 * edge whose two endpoints are both present resets its miss streak. Pure; returns a fresh array only
 * when an edge is actually reaped.
 */
export function reclaimDirtyEdges(
  edges: readonly StoredEdge[],
  presentChatIds: ReadonlySet<string>,
  misses: ReadonlyMap<string, number>,
  preserveKeys?: ReadonlySet<string>,
): { edges: StoredEdge[]; misses: Map<string, number>; changed: boolean } {
  const nextMisses = new Map<string, number>()
  const kept: StoredEdge[] = []
  let changed = false
  for (const edge of edges) {
    const key = `${edge.parent}\u0000${edge.child}`
    if (preserveKeys?.has(key)) {
      // Keep unresolved cleanup bridge evidence alive until the missing path is positively verified.
      kept.push(edge)
      continue
    }
    if (presentChatIds.has(edge.parent) && presentChatIds.has(edge.child)) {
      kept.push(edge)
      continue
    }
    const count = (misses.get(key) ?? 0) + 1
    if (count >= DIRTY_EDGE_MISS_LIMIT) {
      changed = true
      continue
    }
    nextMisses.set(key, count)
    kept.push(edge)
  }
  return { edges: kept, misses: nextMisses, changed }
}

/**
 * Plugin storage is the primary binding truth; the legacy Markdown table is merged read-only and
 * deduplicated by `(sessionId, targetChatId)` so old rows never duplicate or override stored ones.
 */
export function mergeBindings(stored: readonly StoredBinding[], legacy: readonly BindingRow[]): BindingRow[] {
  const out: BindingRow[] = []
  const seen = new Set<string>()
  const keyOf = (sessionId: string, targetChatId: string): string =>
    `${(normalizeSessionId(sessionId) ?? sessionId).toLowerCase()}\u0000${(normalizeSessionId(targetChatId) ?? targetChatId).toLowerCase()}`
  for (const binding of stored) {
    const key = keyOf(binding.sessionId, binding.targetChatId)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      sessionId: binding.sessionId,
      targetChatId: binding.targetChatId,
      targetBot: binding.targetBot,
      status: binding.status,
      ...(binding.roleTopic ? { roleTopic: binding.roleTopic } : {}),
      ...(binding.currentAction ? { currentAction: binding.currentAction } : {}),
      ...(binding.deliveredAt !== undefined ? { deliveredAt: binding.deliveredAt } : {}),
      ...(binding.deliveredMessageId ? { deliveredMessageId: binding.deliveredMessageId } : {}),
      ...(binding.deliveredKind ? { deliveredKind: binding.deliveredKind } : {}),
      updatedAt: new Date(binding.updatedAt).toISOString(),
    })
  }
  for (const row of legacy) {
    const sessionId = (row.sessionId ?? '').trim()
    const targetChatId = (row.targetChatId ?? '').trim()
    if (!sessionId && !targetChatId) continue
    const key = keyOf(sessionId, targetChatId)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

/** Inbox `type` values that unambiguously travel downstream→orchestrator (not a dispatch). */
const RETURN_MAIL_TYPES = new Set(['reply', 'status', 'worker_done', 'worker-done', 'result', 'merge_ready'])
/** A `Re:`/`回复:` subject also marks a return even when the sender left `type` empty. */
const RETURN_SUBJECT_RE = /^\s*(?:re|回复)\s*[:：]/i

/**
 * Records persisted delivery evidence on active bindings from observed inbox messages. This is the
 * durable side of「下游回传」: it answers「this downstream chat has already reported back」from storage,
 * so a short-lived inbox (60-row window) scrolling the reply away can never flip the card back to
 * `in_progress`. A dispatch/cleanup handoff (orchestrator→downstream) and any released binding are
 * never evidence. Only a strictly newer message than what is already recorded changes a binding.
 *
 * Pure and exported for direct testing; returns a new array only when something changed.
 */
export function observeDeliveryEvidence(
  bindings: readonly StoredBinding[],
  inbox: readonly RawInboxMessage[],
  nowMs: number = Date.now(),
): { bindings: StoredBinding[]; changed: boolean } {
  if (bindings.length === 0 || inbox.length === 0) return { bindings: bindings as StoredBinding[], changed: false }
  // Index every dispatch edge (`targetChatId → sessionId`) once, so a binding's real ancestor chain can
  // be walked upstream without rescanning the whole list. A downstream chat may only report into a
  // binding whose own lineage (its sessionId or an ancestor of it) contains the message's `to`; a
  // sibling / unrelated orchestrator D is never in A→B's lineage, so `B → D` is not recorded for A→B.
  const parentsByTarget = new Map<string, string[]>()
  for (const binding of bindings) {
    const target = normalizeChatHandle(binding.targetChatId)
    const parent = normalizeChatHandle(binding.sessionId)
    if (!target || !parent) continue
    const list = parentsByTarget.get(target)
    if (list) list.push(parent)
    else parentsByTarget.set(target, [parent])
  }
  const ancestorsCache = new Map<string, Set<string>>()
  // `sessionId` plus every orchestrator that directly or indirectly dispatched into it (cycle-safe).
  const ancestorsOfSession = (sessionId: string): Set<string> => {
    const start = normalizeChatHandle(sessionId)
    if (!start) return new Set<string>()
    const cached = ancestorsCache.get(start)
    if (cached) return cached
    const found = new Set<string>()
    const stack: string[] = [start]
    while (stack.length > 0) {
      const current = stack.pop() as string
      if (found.has(current)) continue
      found.add(current)
      for (const parent of parentsByTarget.get(current) ?? []) {
        if (!found.has(parent)) stack.push(parent)
      }
    }
    ancestorsCache.set(start, found)
    return found
  }
  let changed = false
  const next = bindings.map((binding) => {
    if (binding.status === 'released') return binding
    const target = normalizeChatHandle(binding.targetChatId)
    if (!target) return binding
    const allowed = ancestorsOfSession(binding.sessionId)
    if (allowed.size === 0) return binding
    let best: { deliveredAt: number; deliveredMessageId: string; deliveredKind: string } | null = null
    for (const message of inbox) {
      if (!message.id) continue
      if (normalizeChatHandle(message.from_handle ?? '') !== target) continue
      const to = normalizeChatHandle(message.to_handle ?? '')
      if (!to) continue
      // Direction is scoped to THIS binding's own ancestor chain, not a global orchestrator set.
      //  - a return handoff (downstream→upstream) must land inside the chain;
      //  - a reply/status/result类 or a `Re:`/`回复:` subject must explicitly target a chain member.
      const normalizedType = String(message.type ?? '').trim().toLowerCase()
      const isHandoff = normalizedType === 'handoff'
      const isReplySubject = RETURN_SUBJECT_RE.test(String(message.subject ?? ''))
      let isReturn = false
      if (isHandoff) isReturn = isReturnHandoffMessage(message, allowed)
      else if (RETURN_MAIL_TYPES.has(normalizedType)) isReturn = allowed.has(to)
      else if (isReplySubject) isReturn = allowed.has(to)
      if (!isReturn) continue
      const parsed = Date.parse(message.created_at ?? '')
      const ts = Number.isFinite(parsed) ? parsed : nowMs
      if (ts <= (binding.deliveredAt ?? 0)) continue
      const deliveredKind = normalizedType || (isReplySubject ? 'reply' : '')
      if (!best || ts > best.deliveredAt) {
        best = { deliveredAt: ts, deliveredMessageId: message.id, deliveredKind }
      }
    }
    if (!best) return binding
    changed = true
    return {
      ...binding,
      deliveredAt: best.deliveredAt,
      deliveredMessageId: best.deliveredMessageId.slice(0, 128),
      ...(best.deliveredKind ? { deliveredKind: best.deliveredKind.slice(0, 32) } : {}),
    }
  })
  return { bindings: changed ? next : (bindings as StoredBinding[]), changed }
}

/**
 * Records the downward delegation edges this inbox window still carries into the persisted
 * `discoveredEdges` store, so a multilevel chain survives after its dispatch message scrolls out of
 * the 60-row window. This stage enforces direction + topology itself (it does NOT go through the
 * graph-builder's `addEdge`):
 * - a message that travels up to an ancestor (`to` ∈ ancestors of `from`) is a return for EVERY type
 *   (handoff, question, …), so it is dropped rather than persisted as a reverse edge;
 * - a reply-class row ({@link isReplyMail}: reply / status / worker_done / `Re:`) is dropped;
 * - a self-loop (`from === to`) is dropped.
 * Only a downward edge whose normalized `from`/`to` are both non-empty is upserted (same
 * `(parent, child)` refreshes `updatedAt`). Pure and exported for direct testing; returns a new array
 * only when something changed. This stage records `source: 'inbox'` only (no `lastAsked` yet).
 */
export type ObserveDiscoveredEdgesContext = {
  /** Current chat ids; when provided, an edge is only built when BOTH ends are present. */
  presentChatIds?: ReadonlySet<string>
  /** Authoritative bindings (`sessionId` → `targetChatId`) used to pre-fill/correct direction. */
  bindings?: readonly { sessionId: string; targetChatId: string; status?: string }[]
}

const isPseudoChatHandle = (id: string): boolean => id.startsWith('plugin:') || id.startsWith('run:')

export function observeDiscoveredEdges(
  edges: readonly StoredEdge[],
  inbox: readonly RawInboxMessage[],
  nowMs: number = Date.now(),
  context: ObserveDiscoveredEdgesContext = {},
): { edges: StoredEdge[]; changed: boolean } {
  const present = context.presentChatIds
  const endpointAllowed = (id: string): boolean =>
    !isPseudoChatHandle(id) && (!present || present.has(id))

  // Authoritative direction first: bindings map downstream child → orchestrator parent.
  const bindingParentOf = new Map<string, string>()
  for (const binding of context.bindings ?? []) {
    if (binding.status === 'released') continue
    const parent = normalizeSessionId(binding.sessionId)
    const child = normalizeSessionId(binding.targetChatId)
    if (!parent || !child || parent === child) continue
    if (!endpointAllowed(parent) || !endpointAllowed(child)) continue
    if (!bindingParentOf.has(child)) bindingParentOf.set(child, parent)
  }
  const bindingAncestorsOf = (chatId: string): Set<string> => {
    const seen = new Set<string>()
    let cursor = bindingParentOf.get(chatId)
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      cursor = bindingParentOf.get(cursor)
    }
    return seen
  }
  const isBindingAncestor = (ancestor: string, chatId: string): boolean =>
    ancestor !== chatId && bindingAncestorsOf(chatId).has(ancestor)
  /**
   * An edge is compatible with authoritative bindings when its parent is an ancestor of its child
   * (including the direct parent). A parent that is a descendant of the child points upward, and an
   * unrelated parent on an already-authoritatively-parented child contradicts the table.
   */
  const conflictsWithBindings = (parent: string, child: string): boolean => {
    if (parent === child) return true
    if (bindingAncestorsOf(child).has(parent)) return false
    if (isBindingAncestor(child, parent)) return true
    if (bindingParentOf.has(child)) return true
    return false
  }

  const byKey = new Map<string, StoredEdge>()
  const keyOf = (edge: { parent: string; child: string }): string => `${edge.parent}\u0000${edge.child}`
  const upsertSeed = (edge: StoredEdge): void => {
    const key = keyOf(edge)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, edge)
      return
    }
    if (edge.updatedAt > existing.updatedAt || (edge.updatedAt === existing.updatedAt && edge.source !== existing.source)) {
      byKey.set(key, edge)
    }
  }
  for (const edge of edges) {
    if (isPseudoChatHandle(edge.parent) || isPseudoChatHandle(edge.child)) continue
    const directReverse = bindingParentOf.get(edge.parent) === edge.child
    const candidate: StoredEdge = directReverse
      ? {
          parent: edge.child,
          child: edge.parent,
          updatedAt: edge.updatedAt,
          source: edge.source,
        }
      : edge
    if (conflictsWithBindings(candidate.parent, candidate.child)) continue
    upsertSeed(candidate)
  }
  // A live parent map pre-filled from authoritative bindings, then persisted edges: a return message
  // (`to` is an ancestor of `from`) is dropped rather than persisted as a reverse edge.
  const parentOf = new Map<string, string>(bindingParentOf)
  for (const edge of byKey.values()) {
    if (!parentOf.has(edge.child)) parentOf.set(edge.child, edge.parent)
  }
  const ancestorsOf = (chatId: string): Set<string> => {
    const seen = new Set<string>()
    let cursor = parentOf.get(chatId)
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      cursor = parentOf.get(cursor)
    }
    return seen
  }
  // Oldest-first, matching the graph-builder inbox pass, so a dispatch that arrives before its return
  // handoff always establishes the forward edge first.
  const messageTime = (message: RawInboxMessage): number => {
    const created = mailCreatedAt(message)
    return created > 0 ? created : nowMs
  }
  const ordered = [...inbox].sort((left, right) => messageTime(left) - messageTime(right))
  for (const message of ordered) {
    const from = normalizeSessionId(message.from_handle)
    const to = normalizeSessionId(message.to_handle)
    if (!from || !to) continue
    if (from === to) continue
    if (!endpointAllowed(from) || !endpointAllowed(to)) continue
    if (ancestorsOf(from).has(to)) continue
    if (conflictsWithBindings(from, to)) continue
    if (isReplyMail(message)) continue
    const stamp = messageTime(message)
    const key = `${from}\u0000${to}`
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, { parent: from, child: to, updatedAt: stamp, source: 'inbox' })
    } else if (
      stamp > existing.updatedAt ||
      (stamp === existing.updatedAt && existing.source !== 'inbox')
    ) {
      byKey.set(key, { parent: from, child: to, updatedAt: stamp, source: 'inbox' })
    }
    if (!parentOf.has(to)) parentOf.set(to, from)
  }
  const finalEdges = [...byKey.values()]
  // `changed` is the NET difference between the input and final set, never an intermediate cleanup
  // flag: a conflict dropped during seeding and then replayed identically by inbox must stay quiet.
  const originalByKey = new Map<string, StoredEdge>()
  for (const edge of edges) {
    const key = keyOf(edge)
    const previous = originalByKey.get(key)
    if (
      !previous ||
      edge.updatedAt > previous.updatedAt ||
      (edge.updatedAt === previous.updatedAt && edge.source !== previous.source)
    ) {
      originalByKey.set(key, edge)
    }
  }
  let changed = finalEdges.length !== edges.length || finalEdges.length !== originalByKey.size
  if (!changed) {
    for (const edge of finalEdges) {
      const previous = originalByKey.get(keyOf(edge))
      if (
        !previous ||
        previous.parent !== edge.parent ||
        previous.child !== edge.child ||
        previous.updatedAt !== edge.updatedAt ||
        previous.source !== edge.source
      ) {
        changed = true
        break
      }
    }
  }
  return { edges: finalEdges, changed }
}

/**
 * The exact body a「开始」click mails to the orchestrator Bot. Unbound todos keep the original shape;
 * a bound project is named on the first line (right after the optional target-bot routing line) so
 * both the secretary and a person reading the new chat know which project the task belongs to.
 */
export function formatStartTodoBody(todo: LocalTodo): string {
  const baseBody = todo.description ? `${todo.title}\n\n${todo.description}` : todo.title
  const projectLine = todo.project
    ? `关联项目：${todo.project.name}（${todo.project.path ? `路径：${todo.project.path}` : `id: ${todo.project.id}`}）`
    : ''
  const withProject = projectLine ? `${projectLine}\n${baseBody}` : baseBody
  const routed = todo.targetBot ? `请交给 ${todo.targetBot} 处理：\n${withProject}` : withProject
  return routed
}

/** Keeps only well-shaped todos from persisted storage, never throwing on a hand-edited value. */
export function sanitizeTodos(raw: unknown): LocalTodo[] {
  if (!Array.isArray(raw)) return []
  const out: LocalTodo[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    if (!id || !title) continue
    const project = sanitizeTodoProject(record.project)
    out.push({
      id,
      title,
      description: typeof record.description === 'string' ? record.description : '',
      createdAt: typeof record.createdAt === 'number' ? record.createdAt : 0,
      updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
      ...(typeof record.targetBot === 'string' && record.targetBot.trim()
        ? { targetBot: record.targetBot.trim().slice(0, 64) }
        : {}),
      ...(project ? { project } : {}),
      ...(typeof record.linkedChatId === 'string' && record.linkedChatId.trim()
        ? { linkedChatId: record.linkedChatId.trim() }
        : {}),
    })
  }
  return out
}

const CARD_STATE_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const CLEANUP_STATE_VALUES = new Set<string>(['idle', 'closing_out', 'cleaning', 'reclaimed', 'blocked'])
const CLEANUP_MODE_VALUES = new Set<string>([
  'auto_clean',
  'delegate_closeout_then_clean',
  'keep_changes_close_sessions',
])
const CLEANUP_TARGET_STATE_VALUES = new Set<string>([
  'pending',
  'scanning',
  'closing',
  'waiting_items',
  'retrying',
  'closed',
  'quarantined',
  'blocked_safety',
])
const CLOSE_REFUSAL_CATEGORY_VALUES = new Set<string>([
  'looking',
  'temporary',
  'open_items',
  'hard_platform',
  'safety',
  'manual',
  'unknown',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cardStampOf(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

function cardTextOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cardStringListOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const text = entry.trim()
    if (text.length > 0) out.push(text)
  }
  return out
}

function isSafeTargetKey(key: string): boolean {
  const trimmed = key.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length <= 256 &&
    !CARD_STATE_FORBIDDEN_KEYS.has(trimmed) &&
    !/[\\/\s]/.test(trimmed)
  )
}

function sanitizeCleanupTarget(
  raw: unknown,
  fallbackKey: string,
): CleanupTargetRecord | null {
  if (!isPlainRecord(raw)) return null
  const chatId = cardTextOf(raw.chatId) || fallbackKey.trim()
  if (chatId.length === 0 || CARD_STATE_FORBIDDEN_KEYS.has(chatId)) return null
  const state = CLEANUP_TARGET_STATE_VALUES.has(String(raw.state ?? ''))
    ? (raw.state as CleanupTargetState)
    : 'pending'
  const record: CleanupTargetRecord = { chatId, state }
  const botName = cardTextOf(raw.botName)
  if (botName.length > 0) record.botName = botName
  const title = cardTextOf(raw.title)
  if (title.length > 0) record.title = title
  const attempts = cardStampOf(raw.attempts)
  if (attempts !== null) record.attempts = attempts
  const nextRetryAt = cardStampOf(raw.nextRetryAt)
  if (nextRetryAt !== null) record.nextRetryAt = nextRetryAt
  const quarantinedAt = cardStampOf(raw.quarantinedAt)
  if (quarantinedAt !== null) record.quarantinedAt = quarantinedAt
  const lastReasonKind = cardTextOf(raw.lastReasonKind)
  if (lastReasonKind.length > 0) record.lastReasonKind = lastReasonKind
  if (typeof raw.lastReasonText === 'string' && raw.lastReasonText.trim().length > 0) {
    record.lastReasonText = sanitizeReasonText(raw.lastReasonText, chatId)
  }
  const openItemIds = cardStringListOf(raw.openItemIds)
  if (openItemIds !== null) record.openItemIds = openItemIds
  const cleanupItemFingerprint = cardTextOf(raw.cleanupItemFingerprint)
  if (/^[0-9a-f]{40}$/.test(cleanupItemFingerprint)) {
    record.cleanupItemFingerprint = cleanupItemFingerprint
  }
  const cleanupSentAt = cardStampOf(raw.cleanupSentAt)
  if (cleanupSentAt !== null) record.cleanupSentAt = cleanupSentAt
  if (raw.requiresSettledTurn === true) record.requiresSettledTurn = true
  return record
}

function sanitizeCloseIssues(raw: unknown): CleanupCloseIssue[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: CleanupCloseIssue[] = []
  for (const entry of raw) {
    if (!isPlainRecord(entry)) continue
    const chatId = cardTextOf(entry.chatId)
    if (chatId.length === 0 || CARD_STATE_FORBIDDEN_KEYS.has(chatId)) continue
    const kind =
      entry.kind === 'looking' || entry.kind === 'manual' || entry.kind === 'blocked'
        ? entry.kind
        : 'blocked'
    const reason = typeof entry.reason === 'string' ? entry.reason : ''
    const rawMessage = typeof entry.message === 'string' ? entry.message : ''
    const issue: CleanupCloseIssue = {
      chatId,
      kind,
      reason,
      message: sanitizeReasonText(rawMessage || reason, chatId),
      retryable: entry.retryable === true,
    }
    if (typeof entry.category === 'string' && CLOSE_REFUSAL_CATEGORY_VALUES.has(entry.category)) {
      issue.category = entry.category as CleanupCloseIssue['category']
    }
    if (typeof entry.reasonText === 'string' && entry.reasonText.trim().length > 0) {
      issue.reasonText = sanitizeReasonText(entry.reasonText, chatId)
    }
    out.push(issue)
  }
  return out
}

function sanitizeCardCleanup(raw: Record<string, unknown>): NonNullable<StoredCardState['cleanup']> {
  const cleanup: Record<string, unknown> = { ...raw }
  for (const forbidden of CARD_STATE_FORBIDDEN_KEYS) delete cleanup[forbidden]
  cleanup.state = CLEANUP_STATE_VALUES.has(String(raw.state ?? ''))
    ? (raw.state as CleanupState)
    : 'idle'
  cleanup.mode = CLEANUP_MODE_VALUES.has(String(raw.mode ?? ''))
    ? (raw.mode as CleanupActionMode)
    : 'auto_clean'
  cleanup.startedAt = cardStampOf(raw.startedAt) ?? 0
  cleanup.updatedAt = cardStampOf(raw.updatedAt) ?? 0
  cleanup.pendingChatIds = cardStringListOf(raw.pendingChatIds) ?? []

  if (typeof raw.message === 'string') cleanup.message = raw.message
  else delete cleanup.message

  const closeoutChatId = cardTextOf(raw.closeoutChatId)
  if (closeoutChatId.length > 0) cleanup.closeoutChatId = closeoutChatId
  else delete cleanup.closeoutChatId

  if (typeof raw.closeoutBaselineLastSaid === 'string') {
    cleanup.closeoutBaselineLastSaid = raw.closeoutBaselineLastSaid
  } else delete cleanup.closeoutBaselineLastSaid

  if (raw.closeoutTier === 'A' || raw.closeoutTier === 'B') cleanup.closeoutTier = raw.closeoutTier
  else delete cleanup.closeoutTier

  if (typeof raw.unboundSent === 'boolean') cleanup.unboundSent = raw.unboundSent
  else delete cleanup.unboundSent

  const unboundAt = cardStampOf(raw.unboundAt)
  if (unboundAt !== null) cleanup.unboundAt = unboundAt
  else delete cleanup.unboundAt

  if (typeof raw.archiveOnReclaim === 'boolean') cleanup.archiveOnReclaim = raw.archiveOnReclaim
  else delete cleanup.archiveOnReclaim

  if (typeof raw.blockedBySafety === 'boolean') cleanup.blockedBySafety = raw.blockedBySafety
  else delete cleanup.blockedBySafety

  if (typeof raw.orchestratorRootClosed === 'boolean') {
    cleanup.orchestratorRootClosed = raw.orchestratorRootClosed
  } else delete cleanup.orchestratorRootClosed

  if (typeof raw.orchestratorCloseNote === 'string') {
    cleanup.orchestratorCloseNote = raw.orchestratorCloseNote
  } else delete cleanup.orchestratorCloseNote

  const closeIssues = sanitizeCloseIssues(raw.closeIssues)
  if (closeIssues !== undefined && closeIssues.length > 0) cleanup.closeIssues = closeIssues
  else delete cleanup.closeIssues

  const orphanMarkers = normalizeOrphanCleanupSentAt(raw.orphanCleanupSentAt)
  if (Object.keys(orphanMarkers).length > 0) cleanup.orphanCleanupSentAt = orphanMarkers
  else delete cleanup.orphanCleanupSentAt

  if (isPlainRecord(raw.targets)) {
    const targets: Record<string, CleanupTargetRecord> = {}
    for (const [key, value] of Object.entries(raw.targets)) {
      if (!isSafeTargetKey(key)) continue
      const record = sanitizeCleanupTarget(value, key)
      if (!record) continue
      targets[key.trim()] = record
    }
    cleanup.targets = targets
  } else delete cleanup.targets

  // v0.10.0 deadlock-isolation fields were removed in v0.11.0; drop any legacy persisted values.
  delete cleanup.isolatedAt
  delete cleanup.legacyLocked
  delete cleanup.archivedNotice
  delete cleanup.isolatedCount

  return cleanup as unknown as NonNullable<StoredCardState['cleanup']>
}

function unbindKeyPart(value: string | null | undefined): string {
  return normalizeSessionId(value) ?? (value ?? '').trim().toLowerCase()
}

/** Stable card/session base key shared by every unbind scope for the same binding cycle. */
function unbindBaseOperationKey(cardId: string, sessionId: string | null | undefined): string {
  return `${unbindKeyPart(cardId)}::${unbindKeyPart(sessionId ?? cardId)}`
}

/** Whole-session unbind key (finish-line cleanup and clear-all stale bindings). */
function cleanupUnbindOperationKey(cardId: string, sessionId: string | null | undefined): string {
  return `${unbindBaseOperationKey(cardId, sessionId)}::all`
}

/** Single-target stale-binding unbind key; a null target is the whole-session scope. */
function staleBindingUnbindOperationKey(
  cardId: string,
  sessionId: string | null | undefined,
  targetChatId?: string | null,
): string {
  const target = (targetChatId ?? '').trim()
  return target
    ? `${unbindBaseOperationKey(cardId, sessionId)}::target:${unbindKeyPart(target)}`
    : cleanupUnbindOperationKey(cardId, sessionId)
}

/** Normalizes the pre-scope legacy key (`card::session`) into the explicit whole-session key. */
function normalizeUnbindOperationKey(cardId: string, operationKey: string): string {
  const normalizedCard = unbindKeyPart(cardId)
  const key = operationKey.trim()
  if (!key.startsWith(`${normalizedCard}::`)) return key
  const rest = key.slice(normalizedCard.length + 2)
  return rest.includes('::') ? key : `${key}::all`
}

function sanitizeUnbindHandoffRecord(
  raw: unknown,
  cardId: string,
): NonNullable<StoredCardState['unbindHandoff']> | undefined {
  if (!isPlainRecord(raw)) return undefined
  const operationKeyRaw = cardTextOf(raw.operationKey)
  const requestId = cardTextOf(raw.requestId)
  const handoffState = raw.state
  const updatedAt = cardStampOf(raw.updatedAt)
  if (
    operationKeyRaw.length === 0 ||
    requestId.length === 0 ||
    (handoffState !== 'sending' && handoffState !== 'sent' && handoffState !== 'skipped') ||
    updatedAt === null
  ) {
    return undefined
  }
  const operationKey = normalizeUnbindOperationKey(cardId, operationKeyRaw)
  const cycleId = cardTextOf(raw.cycleId)
  const sentAt = cardStampOf(raw.sentAt)
  const messageId = cardTextOf(raw.messageId)
  return {
    operationKey,
    requestId,
    ...(cycleId.length > 0 ? { cycleId } : {}),
    state: handoffState,
    updatedAt,
    ...(sentAt !== null ? { sentAt } : {}),
    ...(messageId.length > 0 ? { messageId } : {}),
  }
}

/** Keeps only well-shaped persisted card cleanup states, migrating legacy unbind markers on load. */
export function sanitizeCardStates(raw: unknown): Record<string, StoredCardState> {
  if (!isPlainRecord(raw)) return {}
  const out: Record<string, StoredCardState> = {}
  for (const [key, value] of Object.entries(raw)) {
    const cardId = key.trim()
    if (cardId.length === 0 || CARD_STATE_FORBIDDEN_KEYS.has(cardId) || !isPlainRecord(value)) continue
    const card: Record<string, unknown> = { ...value }
    for (const forbidden of CARD_STATE_FORBIDDEN_KEYS) delete card[forbidden]
    const archivedAt = cardStampOf(value.archivedAt)
    if (archivedAt !== null) card.archivedAt = archivedAt
    else delete card.archivedAt
    const records = new Map<string, NonNullable<StoredCardState['unbindHandoff']>>()
    const addRecord = (entry: unknown): void => {
      const record = sanitizeUnbindHandoffRecord(entry, cardId)
      if (!record) return
      const previous = records.get(record.operationKey)
      if (!previous || record.updatedAt >= previous.updatedAt) records.set(record.operationKey, record)
    }
    if (isPlainRecord(value.unbindHandoffs)) {
      for (const entry of Object.values(value.unbindHandoffs)) addRecord(entry)
    }
    if (isPlainRecord(value.unbindHandoff)) addRecord(value.unbindHandoff)
    if (isPlainRecord(value.cleanup)) {
      const cleanup = sanitizeCardCleanup(value.cleanup)
      card.cleanup = cleanup
      if (cleanup.unboundSent === true) {
        const wholeKey = cleanupUnbindOperationKey(cardId, cardId)
        if (!records.has(wholeKey)) {
          const legacyUpdatedAt = cleanup.unboundAt ?? cleanup.updatedAt ?? 0
          records.set(wholeKey, {
            operationKey: wholeKey,
            requestId: `legacy:${wholeKey}`,
            state: 'sent',
            updatedAt: legacyUpdatedAt,
            ...(cleanup.unboundAt !== undefined ? { sentAt: cleanup.unboundAt } : {}),
          })
        } else {
          const record = records.get(wholeKey)!
          if (record.state !== 'sent' || record.sentAt === undefined) {
            records.set(wholeKey, {
              ...record,
              state: 'sent',
              ...(record.sentAt === undefined && cleanup.unboundAt !== undefined
                ? { sentAt: cleanup.unboundAt }
                : {}),
            })
          }
        }
      }
    } else {
      delete card.cleanup
    }
    const allRecords = [...records.values()]
    if (allRecords.length > 0) {
      card.unbindHandoffs = Object.fromEntries(records)
      const latest = allRecords.reduce((left, right) =>
        right.updatedAt >= left.updatedAt ? right : left,
      )
      card.unbindHandoff = latest
    } else {
      delete card.unbindHandoffs
      delete card.unbindHandoff
    }
    out[cardId] = card as unknown as StoredCardState
  }
  return out
}

function chatsClosedMap(chatsByBot: Record<string, RawChat[]>): Record<string, boolean> {
  const closed: Record<string, boolean> = {}
  for (const chats of Object.values(chatsByBot)) {
    // Normalise the key (strip `chat:` / `orca_session_id:` and fold case) so it matches the bare chat
    // ids the tree uses; an un-normalised key silently misses the lookup and keeps a closed chat「open」.
    for (const chat of chats) {
      const id = normalizeSessionId(chat.id)
      if (id) closed[id] = chat.closed === true
    }
  }
  return closed
}

function chatsBySession(chatsByBot: Record<string, RawChat[]>): Map<string, RawChat> {
  const byId = new Map<string, RawChat>()
  for (const chats of Object.values(chatsByBot)) {
    for (const chat of chats) byId.set(chat.id.toLowerCase(), chat)
  }
  return byId
}

/**
 * The body of the one-time finish-line「unbind」handoff. A positively non-Home orchestrator session
 * (`settleOpenItems`) is also asked to close out every still-open Item it owns: the board cannot close
 * another session's chat tab, and `orca bot item done` only runs inside that bot's own session, so the
 * secretary must do it itself. A Home chat — or a root chat whose tree we cannot inspect — keeps the
 * original delete-bindings-only semantics, so a Home chat's Items are never touched. No variant ever
 * claims a chat tab is auto-closed.
 */
export function buildUnbindBody(sessionId: string, settleOpenItems: boolean): string {
  const lines = [`${UNBIND_MARKER} 清理全部绑定`]
  if (settleOpenItems) {
    lines.push(
      `编排会话 ${sessionId} 已收尾完成，请完成以下收尾（仅针对本会话 ${sessionId}）：`,
      `1. 静默删除 memory/session-bindings.md 中 session_id = ${sessionId} 的全部绑定行。`,
      `2. 将归属本编排会话 ${sessionId} 名下的全部未关闭 Item 逐一执行 orca bot item done 结清；仅限本会话，绝不触碰其它会话的 Item。`,
      '3. 不启动新任务 / 新 Worker，不删除代码 / 分支 / worktree，静默结束本轮（NO_REPLY）。',
    )
  } else {
    lines.push(
      `编排会话 ${sessionId} 已收尾完成，请静默删除 memory/session-bindings.md 中 session_id = ${sessionId} 的全部绑定行。`,
    )
  }
  return lines.join('\n')
}

/**
 * Per-chat read-only close readiness (v0.10.0): paged open Items, live Workers, running/waiting Agents,
 * pending needs-you Items and inbound-only unread mail. Any failed probe is fail-safe `unknown`, never 0.
 * The caller decides which chats are due; `targetChatIds` limits both item and unread probes so the
 * ordinary 15s snapshot never fans out per-chat inbox reads.
 */
export async function chatCleanupFactsOf(input: {
  tree: SessionRelationTree
  chatsByBot: Record<string, RawChat[]>
  itemsByBot?: Record<string, RawItem[]>
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  agents: RawAgent[]
  /** Worktree agent rows (`worktrees[].agents[].state`) for running/waiting detection. */
  worktrees?: RawWorktree[]
  unknownItemBots?: Set<string>
  /** Chat ids that must have facts even when absent from `tree.nodes` (pending / closeout chats). */
  extraChatIds: Iterable<string>
  /** When provided, readiness is computed only for these chat ids (targets of a cleanup advance). */
  targetChatIds?: Iterable<string>
  /** Fallback owner-Bot resolver for chats absent from the chat/item indexes. */
  resolveBotId?: (chatId: string) => string | null
  /** Paged per-chat item probe (`client.botItemsForChat`). Absent → fallback to itemsByBot. */
  fetchItemsForChat?: (
    botId: string,
    chatId: string,
  ) => Promise<{ ok: boolean; items: RawItem[]; unknown?: boolean }>
  /** On-demand per-chat inbound inbox probe (`client.orchestrationInboxForChat`). */
  fetchUnreadForChat?: (
    chatId: string,
  ) => Promise<{ ok: boolean; messages: RawInboxMessage[]; unknown?: boolean }>
  /** Legacy inbox rows used only when no on-demand probe is injected (still inbound-only). */
  inbox?: RawInboxMessage[]
}): Promise<Record<string, ChatCloseReadiness>> {
  const {
    tree,
    chatsByBot,
    itemsByBot = {},
    workers,
    workerDetails,
    agents,
    worktrees,
    unknownItemBots = new Set<string>(),
    extraChatIds,
    targetChatIds,
    resolveBotId,
    fetchItemsForChat,
    fetchUnreadForChat,
    inbox,
  } = input

  // chatId -> owning Bot + chat record, from the full chat list.
  const chatIndex = new Map<string, { botId: string; chat: RawChat }>()
  for (const [botId, chats] of Object.entries(chatsByBot)) {
    for (const chat of chats) {
      const id = normalizeSessionId(chat.id)
      if (id && !chatIndex.has(id)) chatIndex.set(id, { botId, chat })
    }
  }

  // Per-chat item Bot attribution from the full item lists (worker ownership still needs them).
  const itemBotByChat = new Map<string, string>()
  for (const [botId, items] of Object.entries(itemsByBot)) {
    for (const item of items) {
      const chatId = normalizeSessionId(item.chat?.id)
      if (!chatId) continue
      itemBotByChat.set(chatId, botId)
    }
  }

  // dispatch -> its executing session (the worker terminal), so a Worker is attributed to the chat it runs in.
  const sessionByDispatch = new Map<string, string>()
  for (const [dispatchId, detail] of Object.entries(workerDetails)) {
    const sid = workerTerminalSessionId(detail)
    if (sid) sessionByDispatch.set(dispatchId, sid)
  }
  const ownerByDispatch = new Map<string, string>()
  for (const items of Object.values(itemsByBot)) {
    for (const item of items) {
      const chatId = normalizeSessionId(item.chat?.id)
      if (!chatId) continue
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch') continue
        for (const ref of dispatchRefsOfLink(link)) {
          const sid = sessionByDispatch.get(ref)
          ownerByDispatch.set(ref, sid && chatIndex.has(sid) ? sid : chatId)
        }
      }
    }
  }
  const activeWorkerByChat = new Map<string, number>()
  propagateDispatchOwners(ownerByDispatch, workers, workerDetails)
  for (const worker of workers) {
    // A finished-but-parked worker (stage.activity === 'done') is never live: its `state:'ready'`
    // otherwise reads as `working` and keeps the owning chat from closing. This loop reads the raw
    // row directly, so it must apply the same guard as buildWorkerNode.
    if (isFinishedParkedWorker(worker)) continue
    if (normalizeWorkerState(worker.state) !== 'working') continue
    if ((worker.liveness ?? 'live') !== 'live') continue
    const owner = ownerByDispatch.get(worker.dispatchId)
    if (owner) activeWorkerByChat.set(owner, (activeWorkerByChat.get(owner) ?? 0) + 1)
  }

  // Running/waiting Agent states come from worktrees[].agents[].state (the host's authoritative view).
  const agentStatesBySession = new Map<string, string[]>()
  const addAgentState = (sessionId: string | null | undefined, state: string | null | undefined): void => {
    const id = normalizeSessionId(sessionId)
    if (!id) return
    const list = agentStatesBySession.get(id) ?? []
    list.push(String(state ?? ''))
    agentStatesBySession.set(id, list)
  }
  for (const worktree of worktrees ?? []) {
    for (const agent of worktree.agents ?? []) {
      const state = agent.state ?? ''
      const sessionId = normalizeSessionId(agent.orcaSessionId) ?? normalizeSessionId(agent.paneKey)
      addAgentState(sessionId, state)
    }
  }
  for (const agent of agents) {
    addAgentState(agent.orcaSessionId, agent.state)
  }

  const want = new Set<string>()
  if (targetChatIds !== undefined) {
    for (const raw of targetChatIds) {
      const id = normalizeSessionId(raw)
      if (id) want.add(id)
    }
  } else {
    for (const node of tree.nodes) {
      const id = normalizeSessionId(node.chatId)
      if (id) want.add(id)
    }
    for (const raw of extraChatIds) {
      const id = normalizeSessionId(raw)
      if (id) want.add(id)
    }
  }

  const readiness: Record<string, ChatCloseReadiness> = {}
  for (const chatId of want) {
    const info = chatIndex.get(chatId)
    const node = tree.nodes.find((candidate) => normalizeSessionId(candidate.chatId) === chatId)
    const botId =
      itemBotByChat.get(chatId) ??
      info?.botId ??
      resolveBotId?.(chatId) ??
      node?.botId ??
      null

    let items: RawItem[] | null = null
    let itemsUnknown = true
    if (botId && fetchItemsForChat) {
      const fetched = await fetchItemsForChat(botId, chatId)
      if (fetched.ok && !fetched.unknown) {
        items = fetched.items
        itemsUnknown = false
      }
    } else if (!fetchItemsForChat) {
      const itemsKnown = Boolean(botId) && !unknownItemBots.has(botId as string)
      if (itemsKnown) {
        items = (itemsByBot[botId as string] ?? []).filter(
          (item) => normalizeSessionId(item.chat?.id) === chatId,
        )
        itemsUnknown = false
      }
    }

    let unreadCount: number | null = null
    let unreadUnknown = true
    if (fetchUnreadForChat) {
      const fetched = await fetchUnreadForChat(chatId)
      if (fetched.ok && !fetched.unknown) {
        unreadCount = unreadCountFromInbox(fetched.messages, chatId)
        unreadUnknown = false
      }
    } else if (inbox) {
      unreadCount = unreadCountFromInbox(inbox, chatId)
      unreadUnknown = false
    }

    const agentStates = agentStatesBySession.get(chatId) ?? []
    const lastTurn = info?.chat.lastTurn ?? node?.lastTurn
    readiness[chatId] = buildReadiness({
      chatId,
      closed: info?.chat.closed === true || node?.closed === true,
      items,
      itemsUnknown,
      activeWorkerCount: activeWorkerByChat.get(chatId) ?? 0,
      agentStates,
      ...(lastTurn ? { lastTurn } : {}),
      unreadCount,
      unreadUnknown,
    })
  }
  return readiness
}

/** A succeeded worker whose terminal is (or may be) handed to a follow-up dispatch. */
function isSucceededUnverifiable(worker: RawWorker | undefined): boolean {
  if (!worker) return false
  return (
    (worker.state ?? '').trim().toLowerCase() === 'succeeded' &&
    (worker.liveness ?? '').trim().toLowerCase() === 'unverifiable'
  )
}

/** The handoff evidence only `worker-show --full` carries (`worker-list` has neither field). */
function detailHasHandoff(detail: RawWorkerShow | undefined): boolean {
  if (!detail) return false
  if ((detail.handedOnTo ?? '').trim()) return true
  if ((detail.projection?.liveness?.reason ?? '').trim().toLowerCase() === 'handed_on') return true
  return (detail.projection?.resource?.state ?? '').trim().toLowerCase() === 'transferred'
}

/**
 * A worker detail is only worth caching once it can no longer change. A just-finished worker whose
 * terminal is still live / owned / active will still change (it may be released, or a follow-up may
 * take the terminal over and flip `liveness` to `unverifiable`), so it must never be frozen; only a
 * truly released terminal or an irreversible handoff is a stable snapshot.
 */
function isSettledDetail(detail: RawWorkerShow): boolean {
  const verdict = (detail.projection?.liveness?.verdict ?? '').trim().toLowerCase()
  const reason = (detail.projection?.liveness?.reason ?? '').trim().toLowerCase()
  const resourceState = (detail.projection?.resource?.state ?? '').trim().toLowerCase()
  const terminalState = (detail.projection?.resource?.terminalState ?? '').trim().toLowerCase()
  // An irreversible handoff: the terminal now belongs to a follow-up dispatch and cannot change again.
  if ((detail.handedOnTo ?? '').trim() || reason === 'handed_on' || resourceState === 'transferred') {
    return true
  }
  // Still alive / owned / active: the detail can still change, so never cache it.
  if (verdict === 'live' || resourceState === 'owned' || terminalState === 'active') return false
  if (detail.dispatch?.completedAt) return true
  const status = (detail.dispatch?.status ?? '').toLowerCase()
  return ['succeeded', 'failed', 'cancelled', 'canceled', 'done', 'completed', 'settled', 'stopped'].includes(status)
}

/** Run `task` over `items` with at most `limit` in flight, so probes never fan out unbounded. */
async function mapWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      await task(items[index] as T)
    }
  })
  await Promise.all(runners)
}

/**
 * Keep the settled-detail cache bounded without ever wiping it: a periodic clear would drop every
 * live card's project attribution. Only the oldest non-active entries are dropped; an entry a
 * current card still links to is never evicted.
 */
export function evictWorkerDetailCache(
  cache: Map<string, RawWorkerShow>,
  activeDispatchIds: ReadonlySet<string>,
  limit: number,
): void {
  if (cache.size <= limit) return
  for (const dispatchId of cache.keys()) {
    if (cache.size <= limit) return
    if (!activeDispatchIds.has(dispatchId)) cache.delete(dispatchId)
  }
}

/** Bounded in-memory caches for the dispatch-creator fallback (see {@link resolveCreatorFallbacks}). */
export type CreatorProbeCache = {
  /** `dispatchId -> creator chat id`; an empty string means「resolved, no creator」. LRU-bounded. */
  creatorChat: Map<string, string>
  /** `dispatchId -> earliest epoch ms to retry after a failed probe` (short-TTL backoff). */
  backoffUntil: Map<string, number>
}

/** A fresh, empty creator cache (one per runtime instance). */
export function createCreatorProbeCache(): CreatorProbeCache {
  return { creatorChat: new Map<string, string>(), backoffUntil: new Map<string, number>() }
}

/** A `worker-list` row still doing real work: only these ever need a `dispatch-show` creator probe. */
function isLiveRawWorkerRow(worker: RawWorker): boolean {
  if ((worker.liveness ?? 'live') !== 'live') return false
  const state = normalizeWorkerState(worker.state ?? '')
  return state === 'working' || state === 'waiting'
}

/** Move a hit to the end of the Map so the least-recently-used creator is evicted first. */
function touchCreatorCache(cache: Map<string, string>, dispatchId: string): string | undefined {
  const value = cache.get(dispatchId)
  if (value === undefined) return undefined
  cache.delete(dispatchId)
  cache.set(dispatchId, value)
  return value
}

/** Store a resolved creator, evicting the least-recently-used entry once the cap is exceeded. */
function setCreatorCache(cache: Map<string, string>, dispatchId: string, creator: string): void {
  if (cache.has(dispatchId)) cache.delete(dispatchId)
  cache.set(dispatchId, creator)
  while (cache.size > MAX_CREATOR_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** Record a failed probe's retry-after, keeping the backoff map bounded the same way. */
function setCreatorBackoff(cache: CreatorProbeCache, dispatchId: string, until: number): void {
  cache.backoffUntil.delete(dispatchId)
  cache.backoffUntil.set(dispatchId, until)
  while (cache.backoffUntil.size > MAX_CREATOR_CACHE) {
    const oldest = cache.backoffUntil.keys().next().value
    if (oldest === undefined) break
    cache.backoffUntil.delete(oldest)
  }
}

/**
 * Resolve the creator-session fallback for live workers that have **no** item.links ownership. Only
 * such a worker (a bare `worker-start` with no `--item`) needs a `dispatch-show --task` probe; every
 * immutable answer is cached by dispatch id so a later poll never calls the CLI again, while a failed
 * probe backs off for a short TTL instead of retrying every round. Returns the `dispatchId -> creator
 * chat id` map to plumb into `GraphInput.creatorChatByDispatch`.
 */
export async function resolveCreatorFallbacks(args: {
  workers: readonly RawWorker[]
  /** Dispatch ids that an Item already links to: they have an authoritative owner, never probe them. */
  itemLinkedDispatchIds: ReadonlySet<string>
  cache: CreatorProbeCache
  now: number
  fetchCreator: (taskId: string) => Promise<DispatchShowResult>
  concurrency?: number
  /** Wall-clock budget for the probe phase; targets left unresolved retry on the next round. */
  budgetMs?: number
  /** Hard cap on how many probes this round may start. */
  maxProbes?: number
  /** Monotonic clock in ms, injectable for tests; defaults to `Date.now`. */
  clock?: () => number
}): Promise<Record<string, string>> {
  const { workers, itemLinkedDispatchIds, cache, now, fetchCreator } = args
  const result: Record<string, string> = {}
  const targets: RawWorker[] = []
  for (const worker of workers) {
    const dispatchId = worker.dispatchId
    if (!dispatchId || itemLinkedDispatchIds.has(dispatchId)) continue
    if (!isLiveRawWorkerRow(worker)) continue
    const taskId = (worker.taskId ?? '').trim()
    if (taskId.length === 0) continue
    // Forward-compat: a newer `worker-list` that already names the creator needs no CLI probe at all.
    // Only a trimmed non-empty value counts: a blank field must not mask the fallback map.
    const inlineCreator = [worker.creatorOrcaSessionId, worker.creator_orca_session_id]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .find((value) => value.length > 0)
    if (inlineCreator) continue
    const cached = touchCreatorCache(cache.creatorChat, dispatchId)
    if (cached !== undefined) {
      if (cached) result[dispatchId] = cached
      continue
    }
    if ((cache.backoffUntil.get(dispatchId) ?? 0) > now) continue
    targets.push(worker)
  }
  const clock = args.clock ?? (() => Date.now())
  const deadline = clock() + (args.budgetMs ?? CREATOR_PROBE_BUDGET_MS)
  const batch = targets.slice(0, args.maxProbes ?? MAX_CREATOR_PROBES_PER_REFRESH)
  const TIMED_OUT = Symbol('creator-probe-budget')
  await mapWithConcurrency(batch, args.concurrency ?? MAX_CREATOR_CONCURRENCY, async (worker) => {
    const dispatchId = worker.dispatchId
    const taskId = (worker.taskId ?? '').trim()
    const remaining = deadline - clock()
    if (remaining <= 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let answer: DispatchShowResult | typeof TIMED_OUT
    try {
      answer = await Promise.race<DispatchShowResult | typeof TIMED_OUT>([
        fetchCreator(taskId).catch(() => ({ ok: false, creatorOrcaSessionId: null, dispatchId: null })),
        new Promise<typeof TIMED_OUT>((resolve) => {
          timer = setTimeout(() => resolve(TIMED_OUT), remaining)
        }),
      ])
    } catch {
      // A thrown/timed-out probe must never break a board refresh; treat it as a miss to back off.
      answer = { ok: false, creatorOrcaSessionId: null, dispatchId: null }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    // Out of budget: leave this dispatch unresolved (no cache, no backoff) so the next round retries it.
    if (answer === TIMED_OUT) return
    if (!answer.ok) {
      setCreatorBackoff(cache, dispatchId, now + CREATOR_BACKOFF_MS)
      return
    }
    // A `dispatch-show --task` may answer with another dispatch in the same lineage: never cache or
    // attach a creator for the wrong dispatch id.
    const answeredId = (answer.dispatchId ?? '').trim()
    if (answeredId && answeredId !== dispatchId) {
      setCreatorBackoff(cache, dispatchId, now + CREATOR_BACKOFF_MS)
      return
    }
    cache.backoffUntil.delete(dispatchId)
    const creator = normalizeSessionId(answer.creatorOrcaSessionId)
    setCreatorCache(cache.creatorChat, dispatchId, creator ?? '')
    if (creator) result[dispatchId] = creator
  })
  return result
}

/**
 * `worktree ps` already lists every agent (`orcaSessionId` / `paneKey` / `state` / `agentType` /
 * `updatedAt`) that `agent list` would return, so the graph's `agents` array is derived here for free
 * — one fewer ~600ms CLI call every poll. Deduplicated by the most specific identifier it carries,
 * but never letting an idle/done row hide a working one for the same key (that would make the
 * watchdog report a live worker as stalled), and otherwise keeping the freshest `updatedAt`.
 */
export function deriveAgentsFromWorktrees(worktrees: readonly RawWorktree[]): RawAgent[] {
  const byKey = new Map<string, RawAgent>()
  const order: string[] = []
  const isWorking = (agent: RawAgent): boolean => (agent.state ?? '').trim().toLowerCase() === 'working'
  for (const worktree of worktrees) {
    for (const agent of worktree.agents ?? []) {
      const sessionId = (agent.orcaSessionId ?? '').trim()
      const paneKey = (agent.paneKey ?? '').trim()
      const key = sessionId || paneKey
      // An agent with no state carries no status the graph can use; the worktree's own `agents` list
      // still feeds terminal-id / pane mapping, so skip it here rather than invent an「open」agent.
      const state = (agent.state ?? '').trim()
      if (!key || state.length === 0) continue
      const candidate: RawAgent = {
        orcaSessionId: agent.orcaSessionId ?? '',
        paneKey: agent.paneKey ?? null,
        agent: agent.agentType ?? null,
        state,
        worktreeId: worktree.worktreeId,
        workspace: worktree.path,
        updatedAt: agent.updatedAt ?? null,
      }
      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, candidate)
        order.push(key)
        continue
      }
      // Working outranks any settled state; when the two agree, the fresher row wins.
      const candidateWins =
        isWorking(candidate) !== isWorking(existing)
          ? isWorking(candidate)
          : (candidate.updatedAt ?? 0) >= (existing.updatedAt ?? 0)
      if (candidateWins) byKey.set(key, candidate)
    }
  }
  return order.map((key) => byKey.get(key) as RawAgent)
}

/** Merge supplemental `agent list` rows into worktree-derived agents, deduped by session/pane key. */
export function mergeAgentRows(
  base: readonly RawAgent[],
  extra: readonly RawAgent[],
): RawAgent[] {
  const rows = new Map<string, RawAgent>()
  const order: string[] = []
  const aliasToKey = new Map<string, string>()
  const isWorking = (agent: RawAgent): boolean => (agent.state ?? '').trim().toLowerCase() === 'working'
  const identityKeysOf = (agent: RawAgent): string[] => {
    const keys = new Set<string>()
    const session = (agent.orcaSessionId ?? '').trim().toLowerCase()
    if (session) keys.add(session)
    const normalizedSession = normalizeSessionId(agent.orcaSessionId)
    if (normalizedSession) keys.add(normalizedSession)
    const pane = (agent.paneKey ?? '').trim().toLowerCase()
    if (pane) keys.add(pane)
    const normalizedPane = normalizeSessionId(agent.paneKey)
    if (normalizedPane) keys.add(normalizedPane)
    return [...keys]
  }
  const mergeRows = (winner: RawAgent, loser: RawAgent): RawAgent => {
    const merged: RawAgent = { ...loser, ...winner }
    const effectivePane = normalizeSessionId(merged.paneKey || loser.paneKey || winner.paneKey)
    const sessionCandidates = [winner.orcaSessionId, loser.orcaSessionId].filter(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    )
    const realSession = effectivePane
      ? sessionCandidates.find((value) => normalizeSessionId(value) !== effectivePane)
      : undefined
    if (realSession) merged.orcaSessionId = realSession
    else if (sessionCandidates.length > 0) merged.orcaSessionId = sessionCandidates[0]
    for (const field of ['paneKey', 'kind', 'agent', 'worktreeId', 'workspace', 'hostId', 'title'] as const) {
      if (merged[field] === undefined || merged[field] === null || merged[field] === '') {
        const fallback = loser[field]
        if (fallback !== undefined && fallback !== null && fallback !== '') {
          ;(merged as unknown as Record<string, unknown>)[field] = fallback
        }
      }
    }
    if (merged.updatedAt === undefined || merged.updatedAt === null) {
      merged.updatedAt = loser.updatedAt ?? null
    }
    return merged
  }
  const add = (agent: RawAgent): void => {
    const keys = identityKeysOf(agent)
    const state = (agent.state ?? '').trim()
    if (keys.length === 0 || state.length === 0) return
    const matchingKeys = [
      ...new Set(
        keys
          .map((key) => aliasToKey.get(key))
          .filter((key): key is string => key !== undefined && rows.has(key)),
      ),
    ]
    if (matchingKeys.length === 0) {
      const canonical = keys[0] as string
      const row = { ...agent, state }
      rows.set(canonical, row)
      order.push(canonical)
      for (const key of identityKeysOf(row)) aliasToKey.set(key, canonical)
      return
    }
    let canonical = matchingKeys[0] as string
    let current = rows.get(canonical) as RawAgent
    for (const otherKey of matchingKeys.slice(1)) {
      const other = rows.get(otherKey)
      if (!other) continue
      const otherWins =
        isWorking(other) !== isWorking(current)
          ? isWorking(other)
          : (other.updatedAt ?? 0) > (current.updatedAt ?? 0)
      current = otherWins ? mergeRows(other, current) : mergeRows(current, other)
      rows.delete(otherKey)
      const index = order.indexOf(otherKey)
      if (index >= 0) order.splice(index, 1)
      for (const [alias, target] of aliasToKey) if (target === otherKey) aliasToKey.set(alias, canonical)
    }
    const candidateWins =
      isWorking(agent) !== isWorking(current)
        ? isWorking(agent)
        : (agent.updatedAt ?? 0) >= (current.updatedAt ?? 0)
    const merged = candidateWins ? mergeRows(agent, current) : mergeRows(current, agent)
    rows.set(canonical, merged)
    for (const key of [...keys, ...identityKeysOf(merged), ...identityKeysOf(current)]) aliasToKey.set(key, canonical)
  }
  for (const agent of base) add(agent)
  for (const agent of extra) add(agent)
  return order.map((key) => rows.get(key) as RawAgent)
}

/** A chat's identity for merging a Fast Poll's active rows with the closed history of a Full Scan. */
function chatIdentity(chat: RawChat): string {
  return normalizeSessionId(chat.id) ?? chat.id
}

/**
 * A Fast Poll reads `bot chats` without `--all`, so Orca hides every closed chat. Overwriting the
 * cache with that list would make a finished card vanish and lose the `chat.closed === true` fact the
 * 0.5.5 cleanup and the watchdog's `stale_binding` depend on. So the fresh active rows are unioned
 * with the closed history the last Full Scan recorded; a row present in both takes the fresh copy.
 */
export function mergeChatsWithClosedHistory(fresh: readonly RawChat[], cached: readonly RawChat[]): RawChat[] {
  const seen = new Set(fresh.map(chatIdentity))
  const closedHistory = cached.filter((chat) => chat.closed === true && !seen.has(chatIdentity(chat)))
  return closedHistory.length === 0 ? [...fresh] : [...fresh, ...closedHistory]
}

/**
 * The same union for items: a Fast Poll's `bot item list` without `--all` only returns open items, so
 * the closed rows the last Full Scan knew are kept (they are what `stale_binding` and a done card's
 * history read). Open items are always taken from the fresh list, never the cache: a stale open row
 * would make 0.5.5 read「仍有开放 Item」and hang a cleanup forever.
 */
export function mergeItemsWithClosedHistory(fresh: readonly RawItem[], cached: readonly RawItem[]): RawItem[] {
  const seen = new Set(fresh.map((item) => item.uid))
  const closedHistory = cached.filter(
    (item) => CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()) && !seen.has(item.uid),
  )
  return closedHistory.length === 0 ? [...fresh] : [...fresh, ...closedHistory]
}

/**
 * A delivery error the CLI will keep answering forever: the target chat no longer exists, so the same
 * mail can never land and retrying it every cycle only produces a 5-minute error storm. The match is
 * deliberately narrow — a bare「has ended」also shows up in transient stream / process errors — so only
 * an exact session-not-live shape counts. Anything else keeps the old「roll back and retry」behaviour.
 */
const PERMANENT_DELIVERY_ERROR_CODES = new Set([
  'session_caller_not_live',
  'bot_chat_not_found',
  'session_caller_unknown',
  'session_caller_provider_id',
  'session_caller_host_boundary',
  'session_caller_terminal_agent',
])

export function isPermanentDeliveryFailure(
  message:
    | string
    | null
    | undefined
    | {
        message?: string | null
        code?: string | null
        errorCode?: string | null
        errorObject?: { code?: string | null; message?: string | null } | null
        error?: { code?: string | null; message?: string | null } | null
      },
  errorCode?: string | null,
  errorObject?: { code?: string | null; message?: string | null } | null,
): boolean {
  const structured =
    message !== null && typeof message === 'object' ? message : undefined
  const codeCandidates = [
    errorCode,
    errorObject?.code,
    structured?.errorCode,
    structured?.code,
    structured?.errorObject?.code,
    structured?.error?.code,
  ]
    .map((value) => (typeof value === 'string' ? value.trim().toLowerCase() : ''))
    .filter((value) => value.length > 0)
  if (codeCandidates.some((code) => PERMANENT_DELIVERY_ERROR_CODES.has(code))) return true
  const rawMessage =
    typeof message === 'string'
      ? message
      : (structured?.message ?? structured?.errorObject?.message ?? structured?.error?.message ?? '')
  const text = String(rawMessage ?? '').trim()
  if (text.length === 0) return false
  const lower = text.toLowerCase()
  for (const code of PERMANENT_DELIVERY_ERROR_CODES) {
    if (lower.includes(code)) return true
  }
  if (lower.includes('chat was closed')) return true
  if (lower.includes('chat has been closed')) return true
  return /agent session\b[^\n]*\bhas ended/i.test(text)
}

/**
 * Rolls back the terminal writes a planned-but-undelivered action made: an escalation stamp or a
 * delegation window must only exist once the mail really left, otherwise a refused escalation would
 * silently lock the finding (no re-mail, no escalation, no owner notification) forever.
 */
function restoreUndeliveredState(entry: WatchdogAlertState, previous: WatchdogAlertState | undefined): void {
  if (previous?.escalatedAt !== undefined) entry.escalatedAt = previous.escalatedAt
  else delete entry.escalatedAt
  if (previous?.autoDelegated !== undefined) entry.autoDelegated = previous.autoDelegated
  else delete entry.autoDelegated
  if (previous?.autoDelegatedAt !== undefined) entry.autoDelegatedAt = previous.autoDelegatedAt
  else delete entry.autoDelegatedAt
  if (previous?.delegatedUntil !== undefined) entry.delegatedUntil = previous.delegatedUntil
  else delete entry.delegatedUntil
  if (previous?.delegatedChatId !== undefined) entry.delegatedChatId = previous.delegatedChatId
  else delete entry.delegatedChatId
}

/** Whether a binding / inbox / bot home names a bot the cached `bot list` does not know. */
export function hasUnknownBot(
  bots: readonly RawBot[],
  bindings: readonly BindingRow[],
  inbox: readonly RawInboxMessage[],
  worktrees: readonly RawWorktree[],
): boolean {
  const known = new Set<string>()
  for (const bot of bots) {
    known.add(bot.id)
    known.add(bot.name)
    known.add(bot.name.toLowerCase())
  }
  const names = new Set<string>()
  for (const row of bindings) if (row.targetBot) names.add(row.targetBot.trim())
  for (const message of inbox) {
    for (const handle of [message.to_handle, message.from_handle]) {
      const text = (handle ?? '').trim()
      if (text.toLowerCase().startsWith('bot:')) names.add(text.slice(4).trim())
    }
  }
  for (const worktree of worktrees) if (worktree.botHome && worktree.bot) names.add(worktree.bot.trim())
  for (const name of names) {
    if (name.length === 0) continue
    if (!known.has(name) && !known.has(name.toLowerCase())) return true
  }
  return false
}

const SETTLED_DISPATCH_STATES = new Set([
  'succeeded',
  'failed',
  'stopped',
  'canceled',
  'cancelled',
  'abandoned',
  'done',
  'completed',
  'exited',
  'error',
  'dead',
])
/** A worker that is still running right now: its detail is what carries `observation.agentWait`. */
const LIVE_WORKER_STATES = new Set([
  'working',
  'ready',
  'active',
  'running',
  'started',
  'in_progress',
  'in-progress',
])
/**
 * Which dispatch ids are worth a `worker-show` probe, most important first. `bot item list` returns
 * every historical dispatch (hundreds), so a plain prefix would spend the whole budget on a closed
 * item's old attempts and leave the live worker — or the latest open-item failure — with no detail,
 * degrading its name to `task_xxx`.
 *
 * The ordering is layered so no single Item can starve the others: every Item gets its best dispatch
 * before any Item gets a second, and the second pass then fills the remaining history in global
 * (tier then recency) order. Tier 0 is a live / unsettled worker, tier 1 an open Item or one whose
 * session is still on a board card (even when its Item is `done` but the main card is unreclaimed),
 * tier 2 the closed history. A dispatch whose settled detail is already cached is skipped: it needs
 * no probe this round and is injected into `buildGraph` from the cache for free.
 */
export function orderDispatchesForDetails(input: {
  itemsByBot: Record<string, RawItem[]>
  workers: RawWorker[]
  /** Dispatch ids whose settled detail is already cached: no probe is needed this round. */
  cachedDispatchIds?: Set<string>
  /** Session ids on cards still shown on the board, so a done Item on a live card is reserved. */
  retainedSessionChatIds?: Set<string>
  /** Quota-interrupted workers the watchdog must still read (their session / resume evidence). */
  priorityDispatchIds?: Set<string>
}): string[] {
  const workerByDispatch = new Map(input.workers.map((worker) => [worker.dispatchId, worker]))
  const cached = input.cachedDispatchIds ?? new Set<string>()
  const retained = input.retainedSessionChatIds ?? new Set<string>()
  const priority = input.priorityDispatchIds ?? new Set<string>()

  type Row = { dispatchId: string; openItem: boolean; retained: boolean; at: number }
  const rowByDispatch = new Map<string, Row>()
  const groupOfDispatch = new Map<string, string>()
  const noteGroup = (groupKey: string, dispatchId: string): void => {
    if (!groupOfDispatch.has(dispatchId)) groupOfDispatch.set(dispatchId, groupKey)
  }

  for (const items of Object.values(input.itemsByBot)) {
    for (const item of items) {
      const open = !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase())
      const session = normalizeSessionId(item.chat?.id)
      const isRetained = open || (session !== null && retained.has(session))
      // Group by the owning session so one conversation with several Items cannot hog round 1;
      // fall back to the Item when the Item carries no chat.
      const groupKey = session ? `session:${session}` : `item:${item.uid}`
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch') continue
        for (const ref of dispatchRefsOfLink(link)) {
          const row = rowByDispatch.get(ref) ?? { dispatchId: ref, openItem: false, retained: false, at: 0 }
          row.openItem = row.openItem || open
          row.retained = row.retained || isRetained
          row.at = Math.max(row.at, link.startedAt ?? 0, workerByDispatch.get(ref)?.startedAt ?? 0)
          rowByDispatch.set(ref, row)
          noteGroup(groupKey, ref)
        }
      }
    }
  }
  // A worker with no Item link is its own group so it still gets a probe.
  for (const worker of input.workers) {
    const row =
      rowByDispatch.get(worker.dispatchId) ??
      { dispatchId: worker.dispatchId, openItem: false, retained: false, at: 0 }
    row.at = Math.max(row.at, worker.startedAt ?? 0)
    rowByDispatch.set(worker.dispatchId, row)
    if (!groupOfDispatch.has(worker.dispatchId)) noteGroup(`worker:${worker.dispatchId}`, worker.dispatchId)
  }

  const tierOf = (dispatchId: string): number => {
    const row = rowByDispatch.get(dispatchId)!
    const worker = workerByDispatch.get(dispatchId)
    if (worker) {
      const state = (worker.state ?? '').trim().toLowerCase()
      // An abandoned worker is historical residue: its terminal/retained reason already ride on
      // `worker-list --full`, so probing it would only spend the budget a live worker needs.
      if (state === 'abandoned') return 2
      const live = (worker.liveness ?? 'live') === 'live'
      if (LIVE_WORKER_STATES.has(state) || priority.has(dispatchId)) return 0
      if (live || !SETTLED_DISPATCH_STATES.has(state)) return 0
    }
    if (priority.has(dispatchId)) return 0
    return row.openItem || row.retained ? 1 : 2
  }
  /** Inside tier 0: a running worker first, then a quota-interrupted worker, then other unsettled. */
  const rankOf = (dispatchId: string): number => {
    const worker = workerByDispatch.get(dispatchId)
    const state = worker ? (worker.state ?? '').trim().toLowerCase() : ''
    if (worker && LIVE_WORKER_STATES.has(state)) return 0
    if (priority.has(dispatchId)) return 1
    return 2
  }

  // Tier 2 is closed history that is not on any board card: its detail changes nothing the person
  // sees, so probing it again every 15s is a pure CLI storm. Only tiers 0/1 are worth a probe.
  const flat = [...rowByDispatch.keys()]
    .filter((dispatchId) => !cached.has(dispatchId) && tierOf(dispatchId) < 2)
    .sort(
      (left, right) =>
        tierOf(left) - tierOf(right) ||
        rankOf(left) - rankOf(right) ||
        rowByDispatch.get(right)!.at - rowByDispatch.get(left)!.at,
    )

  // A group that already has an effective cached detail counts as covered, so its first-round slot
  // goes to a group that has none yet — that is what rotates >12 cards across rounds.
  const groupCount = new Map<string, number>()
  for (const [dispatchId, group] of groupOfDispatch) {
    if (cached.has(dispatchId)) groupCount.set(group, (groupCount.get(group) ?? 0) + 1)
  }

  const ordered: string[] = []
  const seen = new Set<string>()
  const push = (dispatchId: string): void => {
    if (seen.has(dispatchId)) return
    ordered.push(dispatchId)
    seen.add(dispatchId)
    const group = groupOfDispatch.get(dispatchId)
    if (group) groupCount.set(group, (groupCount.get(group) ?? 0) + 1)
  }
  // Pass 0: a live / unsettled worker first — its detail changes every poll.
  for (const dispatchId of flat) if (tierOf(dispatchId) === 0) push(dispatchId)
  // Pass 1: one per uncovered group (its best dispatch in the global order), so no group is starved.
  for (const dispatchId of flat) {
    if (seen.has(dispatchId)) continue
    const group = groupOfDispatch.get(dispatchId)
    if (group && (groupCount.get(group) ?? 0) > 0) continue
    push(dispatchId)
  }
  // Pass 2: the rest, still in global (tier then recency) order.
  for (const dispatchId of flat) push(dispatchId)
  return ordered
}

/** Dispatches named by a quota-limit escalation: their details are what proves their session / resume state. */
function quotaPriorityDispatchIds(inbox: RawInboxMessage[], workers: RawWorker[]): Set<string> {
  const ids = new Set<string>()
  const byRun = new Map<string, string[]>()
  for (const worker of workers) {
    const runId = (worker.runId ?? '').trim()
    if (!runId) continue
    const list = byRun.get(runId) ?? []
    list.push(worker.dispatchId)
    byRun.set(runId, list)
  }
  for (const message of inbox) {
    const structured = structuredSenderPayloadOf(message.payload)
    const payloadText = structured ? JSON.stringify(structured) : ''
    const text = `${message.subject ?? ''}\n${message.body ?? ''}\n${payloadText}`
    if (!/usage\s*limit|usagelimit|usage_limit|\bresetsAt\b|\bcontinuesAt\b|resets_at|continues_at/i.test(text)) {
      continue
    }
    for (const match of text.matchAll(/ctx_[A-Za-z0-9_-]+/g)) ids.add(match[0])
    if (structured) {
      for (const key of ['dispatchId', 'dispatch_id']) {
        const value = structured[key]
        if (typeof value === 'string' && value.trim().length > 0) ids.add(value.trim())
      }
    }
    const runId = (message.run_id ?? '').trim()
    if (runId) for (const id of byRun.get(runId) ?? []) ids.add(id)
  }
  return ids
}

/** Two cleanup records name the same run when the stamp and per-target state are unchanged. */
function sameCleanup(
  left: StoredCardState['cleanup'] | undefined,
  right: NonNullable<StoredCardState['cleanup']>,
): boolean {
  if (!left) return false
  if (
    left.state !== right.state ||
    left.mode !== right.mode ||
    left.startedAt !== right.startedAt ||
    left.updatedAt !== right.updatedAt
  ) {
    return false
  }
  const leftShape = JSON.stringify({
    targets: left.targets ?? null,
    pendingChatIds: left.pendingChatIds ?? [],
    closeIssues: left.closeIssues ?? null,
    unboundSent: left.unboundSent ?? null,
    blockedBySafety: left.blockedBySafety ?? null,
    orchestratorRootClosed: left.orchestratorRootClosed ?? null,
    orchestratorCloseNote: left.orchestratorCloseNote ?? null,
  })
  const rightShape = JSON.stringify({
    targets: right.targets ?? null,
    pendingChatIds: right.pendingChatIds ?? [],
    closeIssues: right.closeIssues ?? null,
    unboundSent: right.unboundSent ?? null,
    blockedBySafety: right.blockedBySafety ?? null,
    orchestratorRootClosed: right.orchestratorRootClosed ?? null,
    orchestratorCloseNote: right.orchestratorCloseNote ?? null,
  })
  return leftShape === rightShape
}

/**
 * Folds one cycle's outcome into the newest persisted history. Only the alerts this cycle really
 * acted on are touched, and only the fields it changed: a concurrent「忽略 24h」or manual retry
 * always wins over the plan an older read produced.
 */
function mergeWatchdogState(
  latest: WatchdogState,
  planned: WatchdogState,
  plannedFrom: WatchdogState,
): WatchdogState {
  const merged: WatchdogState = { ...latest }
  for (const [id, entry] of Object.entries(planned)) {
    const current = latest[id]
    const before = plannedFrom[id]
    if (!current) {
      merged[id] = entry
      continue
    }
    const next: WatchdogAlertState = { ...current, signature: entry.signature }
    let changed = false
    if ((entry.attempts ?? 0) !== (before?.attempts ?? 0)) {
      next.attempts = entry.attempts
      changed = true
    }
    if (entry.lastDispatchedAt !== before?.lastDispatchedAt) {
      if (entry.lastDispatchedAt === undefined) delete next.lastDispatchedAt
      else next.lastDispatchedAt = entry.lastDispatchedAt
      changed = true
    }
    if (entry.escalatedAt !== before?.escalatedAt) {
      if (entry.escalatedAt === undefined) delete next.escalatedAt
      else next.escalatedAt = entry.escalatedAt
      changed = true
    }
    // A1's own fields: a cycle that counted the finding or delegated it must survive a concurrent
    //「忽略 24h」/ manual retry that landed while this cycle was mailing.
    if (entry.seenCycles !== before?.seenCycles) {
      if (entry.seenCycles === undefined) delete next.seenCycles
      else next.seenCycles = entry.seenCycles
      changed = true
    }
    if (entry.autoDelegated !== before?.autoDelegated) {
      if (entry.autoDelegated === undefined) delete next.autoDelegated
      else next.autoDelegated = entry.autoDelegated
      changed = true
    }
    if (entry.autoDelegatedAt !== before?.autoDelegatedAt) {
      if (entry.autoDelegatedAt === undefined) delete next.autoDelegatedAt
      else next.autoDelegatedAt = entry.autoDelegatedAt
      changed = true
    }
    if (entry.delegatedUntil !== before?.delegatedUntil) {
      if (entry.delegatedUntil === undefined) delete next.delegatedUntil
      else next.delegatedUntil = entry.delegatedUntil
      changed = true
    }
    if (entry.delegatedChatId !== before?.delegatedChatId) {
      if (entry.delegatedChatId === undefined) delete next.delegatedChatId
      else next.delegatedChatId = entry.delegatedChatId
      changed = true
    }
    // A permanent「不再提醒」/ its kind is protected exactly like `ignoredUntil`: when a user clicked
    //「不再提醒」or「撤销/恢复」while this cycle was mailing, `current` is newer than `before` and must
    // win. Only a change this cycle itself made (current still equals `before`) is applied.
    if (entry.permanentlyIgnoredSignature !== before?.permanentlyIgnoredSignature) {
      if (current.permanentlyIgnoredSignature === before?.permanentlyIgnoredSignature) {
        if (entry.permanentlyIgnoredSignature === undefined) delete next.permanentlyIgnoredSignature
        else next.permanentlyIgnoredSignature = entry.permanentlyIgnoredSignature
        changed = true
      }
    }
    if (entry.kind !== before?.kind) {
      if (current.kind === before?.kind) {
        if (entry.kind === undefined) delete next.kind
        else next.kind = entry.kind
        changed = true
      }
    }
    // Retained-release convergence is only ever written by a watchdog cycle (serialized), so the
    // planned value wins; a manual retry strips it from `before`, which must still clear `current`.
    if (entry.retainedReason !== before?.retainedReason) {
      if (entry.retainedReason === undefined) delete next.retainedReason
      else next.retainedReason = entry.retainedReason
      changed = true
    } else if (
      entry.retainedReason === undefined &&
      before?.retainedReason === undefined &&
      current.retainedReason !== undefined
    ) {
      delete next.retainedReason
      changed = true
    }
    if (entry.retainedSignature !== before?.retainedSignature) {
      if (entry.retainedSignature === undefined) delete next.retainedSignature
      else next.retainedSignature = entry.retainedSignature
      changed = true
    } else if (
      entry.retainedSignature === undefined &&
      before?.retainedSignature === undefined &&
      current.retainedSignature !== undefined
    ) {
      delete next.retainedSignature
      changed = true
    }
    // Looking-tab backoff is only written by a watchdog cycle (serialized): a real attempt clears it,
    // a deferred refusal re-adds it, so it must merge exactly like the retained marker.
    if (entry.softHint !== before?.softHint) {
      if (entry.softHint === undefined) delete next.softHint
      else next.softHint = entry.softHint
      changed = true
    } else if (
      entry.softHint === undefined &&
      before?.softHint === undefined &&
      current.softHint !== undefined
    ) {
      delete next.softHint
      changed = true
    }
    // A-class real-failure streak: only a watchdog cycle ever writes it (serialized), so the planned
    // value wins over a concurrent refresh.
    if ((entry.realFailures ?? 0) !== (before?.realFailures ?? 0)) {
      if (entry.realFailures === undefined) delete next.realFailures
      else next.realFailures = entry.realFailures
      changed = true
    }
    if ((entry.unreachableFailures ?? 0) !== (before?.unreachableFailures ?? 0)) {
      if (entry.unreachableFailures === undefined) delete next.unreachableFailures
      else next.unreachableFailures = entry.unreachableFailures
      changed = true
    }
    if (entry.relayDeliveredAt !== before?.relayDeliveredAt) {
      if (entry.relayDeliveredAt === undefined) delete next.relayDeliveredAt
      else next.relayDeliveredAt = entry.relayDeliveredAt
      changed = true
    }
    // v0.10.0 orphan stop-loss: consecutive hard-refusal streak and legacy-paused marker.
    if ((entry.hardRefusalCount ?? 0) !== (before?.hardRefusalCount ?? 0)) {
      if (entry.hardRefusalCount === undefined) delete next.hardRefusalCount
      else next.hardRefusalCount = entry.hardRefusalCount
      changed = true
    }
    if (entry.hardRefusalSignature !== before?.hardRefusalSignature) {
      if (entry.hardRefusalSignature === undefined) delete next.hardRefusalSignature
      else next.hardRefusalSignature = entry.hardRefusalSignature
      changed = true
    }
    if (entry.legacyPausedAt !== before?.legacyPausedAt) {
      if (entry.legacyPausedAt === undefined) delete next.legacyPausedAt
      else next.legacyPausedAt = entry.legacyPausedAt
      changed = true
    }
    if (!changed) continue
    merged[id] = next
  }
  return merged
}

/** Drop the historical Worker spam a card never needs: keep only active or still-unresolved trouble. */
function trimCardWorkers(card: BoardCard): BoardCard {
  const workers = card.workers.filter(
    (worker) =>
      worker.active ||
      (!worker.superseded &&
        (worker.state === 'blocked' || worker.state === 'failed' || worker.state === 'waiting')),
  )
  return { ...card, workers }
}

/** Slim a snapshot for the wire: the deep `tree.nodes` history and old workers never ship. */
export function trimSnapshotForWire(snapshot: Snapshot): Snapshot {
  const trimmed: Snapshot = {
    ...snapshot,
    tree: snapshot.tree ? slimTreeForSnapshot(snapshot.tree) : null,
    cards: snapshot.cards.map(trimCardWorkers),
  }
  // The wire guard is part of the trim contract: if the slimmed snapshot (including any
  // activeWorkers[] detail) still breaches the cap, apply the done-first hard trim at once.
  if (Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= SNAPSHOT_SAFE_BYTES) return trimmed
  return hardTrimSnapshot(trimmed)
}

/** Drop the per-card live worker detail (the `activeWorkers[]` / `directActiveWorkers[]` lists) while
 *  keeping the counts, so a bloated snapshot can shrink without losing「推进中」/数量 semantics. */
function stripActiveWorkerDetail(card: BoardCard): BoardCard {
  return {
    ...card,
    participants: card.participants.map((participant) => {
      const { activeWorkers: _participantWorkers, directActiveWorkers: _participantDirect, ...rest } = participant
      return rest
    }),
    embeddedNodes: card.embeddedNodes.map((node) => {
      const { activeWorkers: _nodeWorkers, directActiveWorkers: _nodeDirect, ...rest } = node
      return rest
    }),
  }
}

/** v0.10.0 hard-trim degradation: keep cleanup counts + isolated count, drop per-item detail. */
function slimCleanupProgress(card: BoardCard): BoardCard {
  if (!card.cleanupProgress) return card
  const { items: _items, ...counts } = card.cleanupProgress
  return { ...card, cleanupProgress: counts }
}

/** Phase 1 of the hard trim: only「已完成」cards lose their heavy nested detail, so a done history can
 *  never squeeze active cards' detail out before it is even tried. */
function stripDoneCardHeavy(card: BoardCard): BoardCard {
  const slimCleanup = slimCleanupProgress(card)
  if (card.lane !== 'done') return slimCleanup
  const slimmed = stripActiveWorkerDetail(slimCleanup)
  return { ...slimmed, workers: [], embeddedNodes: [] }
}

/** A last-resort trim when even the slim snapshot is over the safe cap (never fatal). Progressive:
 *  first slim only the「已完成」history; then drop the project picker list; only if that still
 *  exceeds the cap trim every lane's workers/embedded nodes. */
export function hardTrimSnapshot(snapshot: Snapshot): Snapshot {
  const doneSlim: Snapshot = {
    ...snapshot,
    cards: snapshot.cards.map(stripDoneCardHeavy),
  }
  if (Buffer.byteLength(JSON.stringify(doneSlim), 'utf8') <= SNAPSHOT_SAFE_BYTES) return doneSlim
  const withoutProjects: Snapshot = { ...doneSlim, projects: [] }
  if (Buffer.byteLength(JSON.stringify(withoutProjects), 'utf8') <= SNAPSHOT_SAFE_BYTES) {
    return withoutProjects
  }
  const cleared: Snapshot = {
    ...withoutProjects,
    tree: snapshot.tree
      ? {
          ...slimTreeForSnapshot(snapshot.tree),
          nodes: [],
          flowNodes: snapshot.tree.flowNodes.map((node) => {
            const { activeWorkers: _nodeWorkers, directActiveWorkers: _nodeDirect, ...rest } = node
            return rest
          }),
        }
      : null,
    cards: snapshot.cards.map((card) => ({
      ...stripActiveWorkerDetail(card),
      workers: [],
      embeddedNodes: [],
    })),
  }
  if (Buffer.byteLength(JSON.stringify(cleared), 'utf8') <= SNAPSHOT_SAFE_BYTES) return cleared
  // Final byte guard: even a huge root node / flowNodes list must not breach the host cap. Empty
  // the tree payload and keep each card to a minimal, bounded shape.
  const minimalTree = snapshot.tree
    ? (() => {
        const base = slimTreeForSnapshot(snapshot.tree)
        return {
          ...base,
          nodes: [],
          flowNodes: [],
          driftAlerts: [],
          root: {
            ...base.root,
            chatId: base.root.chatId.slice(0, 120),
            chatTitle: base.root.chatTitle.slice(0, 200),
            botName: base.root.botName ? base.root.botName.slice(0, 120) : base.root.botName,
            items: [],
            workers: [],
            worktrees: [],
            driftAlerts: [],
            children: [],
          },
        }
      })()
    : null
  const minimal: Snapshot = {
    ...cleared,
    tree: minimalTree,
    cards: cleared.cards.map((card) => ({
      ...stripActiveWorkerDetail(card),
      cardId: card.cardId.slice(0, 120),
      orchestratorChatId: card.orchestratorChatId.slice(0, 120),
      title: card.title.slice(0, 200),
      subStatus: '',
      activityText: '',
      targetBots: [],
      participants: [],
      projects: [],
      branches: [],
      workers: [],
      embeddedNodes: [],
      confirmSummary: '',
      cleanupMessage: null,
      cleanupIssues: undefined,
      ...(card.cleanupProgress
        ? {
            cleanupProgress: {
              total: card.cleanupProgress.total,
              closed: card.cleanupProgress.closed,
              pending: card.cleanupProgress.pending,
            },
          }
        : {}),
      todo: undefined,
      avatar: { kind: 'initials', value: '', tone: '' },
      driftAlerts: [],
    })),
  }
  if (Buffer.byteLength(JSON.stringify(minimal), 'utf8') <= SNAPSHOT_SAFE_BYTES) return minimal
  let compact: Snapshot = {
    ...minimal,
    cards: minimal.cards.slice(0, 100).map((card) => ({ ...card, title: card.title.slice(0, 40) })),
    focus: { ...minimal.focus, botChatOptions: [], note: '' },
    watchdog: { ...minimal.watchdog, alerts: [] },
    sessions: [],
    todos: [],
    bots: [],
    warnings: [],
    projects: [],
  }
  // Loop rather than a single guess: a pathological snapshot can still exceed the cap after one
  // pass, and the host contract is that this function never returns ≥200KiB.
  while (Buffer.byteLength(JSON.stringify(compact), 'utf8') > SNAPSHOT_SAFE_BYTES && compact.cards.length > 0) {
    compact = { ...compact, cards: compact.cards.slice(0, Math.floor(compact.cards.length / 2)) }
  }
  if (Buffer.byteLength(JSON.stringify(compact), 'utf8') > SNAPSHOT_SAFE_BYTES) {
    compact = {
      ...compact,
      cards: [],
      sessions: [],
      todos: [],
      bots: [],
      warnings: [],
      projects: [],
      focus: { ...compact.focus, botChatOptions: [], note: '' },
      watchdog: { ...compact.watchdog, alerts: [] },
      tree: compact.tree
        ? {
            ...compact.tree,
            driftAlerts: [],
            root: { ...compact.tree.root, chatTitle: '', botName: null },
          }
        : null,
    }
  }
  // Last resort: settings/mobileWeb carry mutable strings and addresses that are not card payload,
  // but can still be huge. Re-check bytes after clearing cards/tree and strip them too.
  let bounded = compact
  if (Buffer.byteLength(JSON.stringify(bounded), 'utf8') > SNAPSHOT_SAFE_BYTES) {
    bounded = {
      ...bounded,
      cards: [],
      tree: null,
      sessions: [],
      todos: [],
      bots: [],
      warnings: [],
      projects: [],
      focus: { ...bounded.focus, botChatOptions: [], note: '' },
      watchdog: { ...bounded.watchdog, alerts: [], lastScanAt: null },
      settings: {
        ...bounded.settings,
        orchestratorBot: '',
        closeoutBot: '',
        bindingFilePath: '',
        orcaCli: '',
      },
      mobileWeb: {
        enabled: false,
        listening: false,
        port: null,
        configuredPort: bounded.mobileWeb.configuredPort,
        addresses: [],
      },
    }
  }
  // Final post-strip assertion: cliError and any remaining settings text are still mutable and can
  // be huge, so clear them too and fall back to a minimal skeleton if the byte cap is still missed.
  if (Buffer.byteLength(JSON.stringify(bounded), 'utf8') > SNAPSHOT_SAFE_BYTES) {
    bounded = {
      ...bounded,
      cards: [],
      tree: null,
      sessions: [],
      todos: [],
      bots: [],
      warnings: [],
      projects: [],
      cliError: null,
      focus: {
        mode: 'none',
        chatId: null,
        botId: null,
        botName: null,
        botChatOptions: [],
        note: '',
        highlightedNodeId: null,
      },
      watchdog: {
        enabled: false,
        lastScanAt: null,
        alerts: [],
        counts: { total: 0, critical: 0, warning: 0 },
      },
      settings: {
        ...bounded.settings,
        orchestratorBot: '',
        closeoutBot: '',
        bindingFilePath: '',
        orcaCli: '',
      },
      mobileWeb: {
        enabled: false,
        listening: false,
        port: null,
        configuredPort: bounded.mobileWeb.configuredPort,
        addresses: [],
      },
    }
  }
  // Second cleanup can itself be followed by another mutable field sneaking over the cap; keep
  // stripping to a minimal skeleton until the hard byte contract holds.
  if (Buffer.byteLength(JSON.stringify(bounded), 'utf8') > SNAPSHOT_SAFE_BYTES) {
    bounded = {
      ...bounded,
      cards: [],
      tree: null,
      sessions: [],
      todos: [],
      bots: [],
      warnings: [],
      projects: [],
      cliError: null,
      focus: {
        mode: 'none',
        chatId: null,
        botId: null,
        botName: null,
        botChatOptions: [],
        note: '',
        highlightedNodeId: null,
      },
      watchdog: { enabled: false, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0 } },
      settings: {
        orchestratorBot: '',
        closeoutBot: '',
        bindingFilePath: '',
        refreshSeconds: bounded.settings.refreshSeconds,
        autoCollapseArchivedHours: bounded.settings.autoCollapseArchivedHours,
        enablePromptProtocolHook: false,
        showHomeChat: false,
        showBoardProjectInSidebar: false,
        closeOrchestratorOnReclaim: false,
        orcaCli: '',
        watchdogEnabled: false,
        watchdogIntervalMinutes: bounded.settings.watchdogIntervalMinutes,
        watchdogAutoDispatch: false,
        watchdogAutoDelegate: false,
        watchdogStaleHours: bounded.settings.watchdogStaleHours,
        enableMobileWeb: false,
        mobileWebPort: bounded.settings.mobileWebPort,
      },
      mobileWeb: { enabled: false, listening: false, port: null, configuredPort: bounded.mobileWeb.configuredPort, addresses: [] },
    }
  }
  return bounded
}

const PROTOCOL_BLOCK_OPENER_AT = /(Payload|Agent\s*mail|Reply|tool|task-flow)(?=$|[\s:：\]])/iy
const REFERENCE_LINK_AT = /\[([^\[\]]+)\]\s*\[([^\[\]]+)\]/y
const MAIL_HEADER_LINE = /^[\s\u2500-\u257F─—=_-]{2,}\s*From\s*[:：]/u
const INTERNAL_PROTOCOL_MARKER =
  /^(?:Agent\s*mail|Payload|Reply|task-flow:(?!owner-(?:answer|message-check))[A-Za-z0-9_.:-]+)(?=$|[\s:：\]])/i
const OWNER_MESSAGE_CHECK_MARKER = '[task-flow:owner-message-check]'
const OWNER_MESSAGE_CHECK_TOKEN_AT = /task-flow:owner-message-check(?=$|[\s:：\]])/iy
const OWNER_ANSWER_HEADER_KEY =
  /^(?:itemNumber|itemVersion|batchCount|mode|decisionId|decisionIds|decision|itemTitle|title|chatId)\s*[:=]/

function protocolBlockOpenerAt(text: string, bracketIndex: number): RegExpExecArray | null {
  if (text[bracketIndex] !== '[') return null
  PROTOCOL_BLOCK_OPENER_AT.lastIndex = bracketIndex + 1
  return PROTOCOL_BLOCK_OPENER_AT.exec(text)
}

/** Normalize a Markdown reference-definition label for case/whitespace-insensitive matching. */
function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

const REFERENCE_DEFINITION_LINE =
  /^[ \t]{0,3}\[([^\[\]\r\n\\]+(?:\\.[^\[\]\r\n\\]*)*)\]:[ \t]*\S/

type ReferenceDefinitions = {
  labels: Set<string>
  defBracketStarts: Set<number>
}

/**
 * Collect Markdown reference definitions `[label]: target` in one O(n) line-by-line pass. Only
 * the first valid bracket pair after 0-3 leading spaces/tabs, with no unescaped inner brackets,
 * may open a definition; the exact `[` offsets are recorded for O(1) lookup in the shared parser.
 */
function collectReferenceDefinitions(text: string): ReferenceDefinitions {
  const labels = new Set<string>()
  const defBracketStarts = new Set<number>()
  let lineStart = 0
  while (lineStart < text.length) {
    const nl = text.indexOf('\n', lineStart)
    const lineEnd = nl === -1 ? text.length : nl
    const line = text.slice(lineStart, lineEnd)
    const match = REFERENCE_DEFINITION_LINE.exec(line)
    if (match) {
      const label = normalizeReferenceLabel(match[1]!)
      if (label.length > 0) {
        const indent = /^[ \t]*/.exec(line)?.[0].length ?? 0
        labels.add(label)
        defBracketStarts.add(lineStart + indent)
      }
    }
    lineStart = nl === -1 ? text.length : nl + 1
  }
  return { labels, defBracketStarts }
}

type ProtocolBracketMatch = {
  end: number
  /** true = protocol/system block to strip; false = real Markdown reference syntax to preserve. */
  protocol: boolean
  keyword?: string
}

/**
 * Single parser shared by cleaning and internal-envelope detection. It recognizes:
 * - a real Markdown reference link `[label][ref]` when `ref` is defined (returns protocol=false),
 * - a Markdown reference-definition line `[label]: target` (protocol=false),
 * - a protocol bracket block (`Payload` uses quote/escape-aware outer bracket matching) unless it
 *   is an inline Markdown link `[label](url)` or a non-protocol adjacent bracket.
 * Returns null when `start` is not the beginning of one of these constructs.
 */
function matchProtocolBracketBlockAt(
  text: string,
  start: number,
  refDefs: ReferenceDefinitions,
  lineStart: number,
): ProtocolBracketMatch | null {
  if (text[start] !== '[') return null
  if (refDefs.defBracketStarts.has(start)) {
    const nl = text.indexOf('\n', start)
    return { end: nl === -1 ? text.length : nl, protocol: false }
  }
  const nextChar = text[start + 1]
  if (nextChar !== undefined && nextChar !== '[' && nextChar !== ']') {
    REFERENCE_LINK_AT.lastIndex = start
    const referenceLink = REFERENCE_LINK_AT.exec(text)
    if (referenceLink && refDefs.labels.has(normalizeReferenceLabel(referenceLink[2]!))) {
      return { end: start + referenceLink[0].length, protocol: false }
    }
  }
  // Every protocol opener starts with P/A/R/T (Payload, Agent mail, Reply, tool, task-flow).
  if (!nextChar || !'pPaArRtT'.includes(nextChar)) return null
  const opener = protocolBlockOpenerAt(text, start)
  if (!opener) return null
  const keyword = opener[1]!.toLowerCase()
  if (keyword === 'task-flow') {
    // An inline mention of the owner-message-check marker is user prose, not a protocol block.
    OWNER_MESSAGE_CHECK_TOKEN_AT.lastIndex = start + 1
    if (OWNER_MESSAGE_CHECK_TOKEN_AT.exec(text)) return null
  }
  const quoteAware = keyword === 'payload'
  const scan = (quotes: boolean): { cursor: number; closed: boolean } => {
    let depth = 1
    let cursor = start + 1
    let quote: string | null = null
    let escaped = false
    while (cursor < text.length) {
      const char = text[cursor]!
      if (quotes) {
        if (escaped) {
          escaped = false
          cursor += 1
          continue
        }
        if (quote !== null) {
          if (char === '\\') escaped = true
          else if (char === quote) quote = null
          cursor += 1
          continue
        }
        if (char === '"') {
          quote = char
          cursor += 1
          continue
        }
      }
      if (char === '[') depth += 1
      else if (char === ']') {
        depth -= 1
        if (depth === 0) return { cursor: cursor + 1, closed: true }
      }
      cursor += 1
    }
    return { cursor, closed: false }
  }
  let result = scan(quoteAware)
  // A JSON payload whose quote never closes must not swallow everything to EOF: retry with
  // plain bracket depth and cut only the bracketed block.
  if (quoteAware && !result.closed) result = scan(false)
  if (!result.closed) return null
  const afterBlock = text[result.cursor]
  const adjacentProtocolBlock =
    afterBlock === '[' && protocolBlockOpenerAt(text, result.cursor) !== null
  if (afterBlock === '(' || (afterBlock === '[' && !adjacentProtocolBlock)) {
    // Inline Markdown link [tool docs](…) or undefined reference [tool docs][ref], not an envelope.
    return null
  }
  if (keyword === 'tool' && !adjacentProtocolBlock) {
    // A [tool …] pill is stripped only when it occupies a whole line by itself.
    let lineEnd = text.indexOf('\n', result.cursor)
    if (lineEnd === -1) lineEnd = text.length
    const before = text.slice(lineStart, start)
    const after = text.slice(result.cursor, lineEnd)
    if (before.trim().length > 0 || after.trim().length > 0) return null
  }
  return { end: result.cursor, protocol: true, keyword }
}

/**
 * True when raw text starts (ignoring leading blank lines) with an explicit mail header, or its
 * first non-empty line starts with an internal protocol envelope recognised by the shared outer
 * bracket + reference-definition parser. Owner-authored blocks and valid Markdown references are
 * never internal envelopes.
 */
function hasInternalEnvelope(raw: string): boolean {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n')
  const firstNonWhitespace = /\S/.exec(text)
  if (!firstNonWhitespace) return false
  const contentStart = firstNonWhitespace.index
  const lineStart = text.lastIndexOf('\n', contentStart - 1) + 1
  let lineEnd = text.indexOf('\n', contentStart)
  if (lineEnd === -1) lineEnd = text.length
  const head = text.slice(lineStart, lineEnd).trimStart()
  if (FROM_HEADER.test(head) || MAIL_HEADER_LINE.test(head)) return true
  if (text[contentStart] !== '[') return false
  const refDefs = collectReferenceDefinitions(text)
  const matched = matchProtocolBracketBlockAt(text, contentStart, refDefs, lineStart)
  if (!matched || !matched.protocol) return false
  const inner = text.slice(contentStart + 1, matched.end - 1).trim()
  return INTERNAL_PROTOCOL_MARKER.test(inner)
}

/**
 * Remove bracketed protocol/system blocks that may contain nested `[]` and span multiple lines.
 * Only JSON `Payload` gets double-quote/escape-aware matching (and falls back to plain bracket
 * depth if its quote never closes); every other protocol block uses bracket depth alone so an
 * apostrophe inside prose (`[Reply: it's fine]`) cannot swallow the rest of the explanation.
 * A keyword must be followed by `:`, whitespace or the closing bracket, and a closing `]`
 * immediately followed by `(` (or by `[` that is not itself a protocol opener) is a Markdown
 * link, not a protocol block. Adjacent protocol blocks like `[Agent mail][Payload: {}]` are both
 * stripped.
 */
function stripProtocolBracketBlocks(text: string): string {
  const refDefs = collectReferenceDefinitions(text)
  let out = ''
  let index = 0
  let lineStart = 0
  while (index < text.length) {
    if (text[index] === '[') {
      const matched = matchProtocolBracketBlockAt(text, index, refDefs, lineStart)
      if (matched) {
        const chunk = text.slice(index, matched.end)
        if (matched.protocol) {
          if (chunk.includes('\n')) out += '\n'
        } else {
          out += chunk
        }
        const lastNewline = chunk.lastIndexOf('\n')
        if (lastNewline >= 0) lineStart = index + lastNewline + 1
        index = matched.end
        continue
      }
    }
    const char = text[index]!
    out += char
    index += 1
    if (char === '\n') lineStart = index
  }
  return out
}
/**
 * Strip deterministic protocol/system envelopes from one assistant explanation, leaving clean
 * Markdown: the `──── From: … ────` mail header block (including its `Subject:`/field lines) and
 * bracket protocol blocks (`[Payload:…]`, `[Agent mail…]`, `[tool …]`, `[Reply:…]`), including
 * nested JSON/multiline ones. Normal prose lines beginning with `Subject:`/`From:` are preserved.
 * Pure: same input, same output.
 */
function looksLikeOwnerMessageChecklist(lines: string[]): boolean {
  const nonEmpty = lines.map((line) => line.trim()).filter((line) => line.length > 0)
  if (nonEmpty.length < 3) return false
  if (!nonEmpty[0]!.startsWith('本会话仍有以下未决事项')) return false
  if (!nonEmpty[nonEmpty.length - 1]!.startsWith('仅关闭/推进/作废')) return false
  return nonEmpty.slice(1, -1).every((line) => line.startsWith('- '))
}

/**
 * Strip only the real trailing checklist appended by `appendOwnerMessageCheckBlock`: the marker
 * must occupy its own line (trimmed exactly equal), follow a blank line, and precede the exact
 * deterministic checklist structure. Markdown links / inline mentions of the same text stay intact.
 */
function stripOwnerMessageCheckBlock(text: string): string {
  if (!text.includes(OWNER_MESSAGE_CHECK_MARKER)) return text
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.trim() !== OWNER_MESSAGE_CHECK_MARKER) continue
    if (i > 0 && lines[i - 1]!.trim().length > 0) continue
    if (!looksLikeOwnerMessageChecklist(lines.slice(i + 1))) continue
    return lines.slice(0, i).join('\n').replace(/\n+$/g, '')
  }
  return text
}

function stripOwnerAnswerEnvelope(text: string): string {
  const firstNonEmpty = text.split('\n').find((line) => line.trim().length > 0)?.trim() ?? ''
  if (!firstNonEmpty.startsWith('[task-flow:owner-answer]')) return text
  let body = text.replace(/(?:^|\n)[ \t]*\[task-flow:owner-answer-protocol:v\d+\][\s\S]*$/, '')
  body = body.replace(/(?:^|\n)[ \t]*拍板数据（JSON）[:：]\s*\n```json[\s\S]*?```\s*/g, '\n')
  return body
    .split('\n')
    .filter((line) => {
      if (/^\[task-flow:owner-answer\]\s*$/.test(line)) return false
      // Only top-level (column-0) header fields are protocol metadata; answer continuation lines
      // are indented by renderAnswerLines and preserved verbatim.
      if (OWNER_ANSWER_HEADER_KEY.test(line)) return false
      if (/^\[\d+\/\d+\]\s*$/.test(line)) return false
      if (/^owner 拍板结果[:：]\s*$/.test(line)) return false
      return true
    })
    .join('\n')
}

export function cleanExplanationMarkdown(raw: string): string {
  let normalized = String(raw ?? '').replace(/\r\n?/g, '\n')
  normalized = stripOwnerMessageCheckBlock(normalized)
  normalized = stripOwnerAnswerEnvelope(normalized)
  const text = stripProtocolBracketBlocks(normalized)
  const lines = text.split('\n')
  const kept: string[] = []
  let inMailHeader = false
  const headerSeparator = MAIL_HEADER_LINE
  const subjectLine = /^\s*(?:Subject|主题)\s*[:：]/iu
  const headerField = /^\s*(?:From|To|Cc|Bcc|Reply-To|Date|Sender|发件人|收件人)\s*[:：]/iu
  for (const original of lines) {
    if (headerSeparator.test(original)) {
      inMailHeader = true
      continue
    }
    if (inMailHeader) {
      if (original.trim() === '') {
        inMailHeader = false
        continue
      }
      if (headerField.test(original) || subjectLine.test(original)) continue
      if (/^\s*\[[^\]]*\]\s*$/u.test(original)) continue
      inMailHeader = false
    }
    kept.push(original.replace(/[ \t]+$/u, ''))
  }
  const cleaned = kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return cleaned
}

export type { NeedsYouExplanationEntry }

/** Speaker-resolution context: maps chat ids / bot ids to labels without inventing ids. */
export type NeedsYouSpeakerContext = {
  botIdForChat: (chatId: string) => string | null
  botNameForId: (botId: string | null | undefined) => string | undefined
  sourceChatId: string
  sourceBotName?: string
  knownBots?: { id: string; name: string }[]
}

export type NeedsYouExplanationOptions = {
  /** Optional positional anchor: only explanations before this raw-entry index are used. */
  beforeIndex?: number
  /** Optional speaker-resolution context. Omitting it keeps the legacy assistant-only labels. */
  speakerContext?: NeedsYouSpeakerContext
}

/** A raw session handle (`ORCA_SESSION_ID:…` / `orca_session_id:…`) is never shown as a speaker name. */
function isRawSessionHandle(label: string): boolean {
  return /^orca_session_id:/i.test(label)
}

/** The readable `From:` label of a raw explanation, or null when it carries no header. */
export function extractFromHeader(raw: string): string | null {
  const lines = String(raw ?? '').replace(/\r\n?/g, '\n').split('\n')
  const firstNonEmpty = lines.find((line) => line.trim().length > 0)
  if (firstNonEmpty === undefined) return null
  let rest: string
  if (FROM_HEADER.test(firstNonEmpty)) rest = firstNonEmpty.replace(FROM_HEADER, '')
  else if (MAIL_HEADER_LINE.test(firstNonEmpty)) rest = firstNonEmpty.replace(MAIL_HEADER_LINE, '')
  else return null
  // Drop a trailing box-drawing separator such as `────` after the label.
  rest = rest.replace(/[─—]+\s*$/u, '')
  const paren = rest.indexOf('(')
  if (paren >= 0) rest = rest.slice(0, paren)
  const label = rest.trim()
  return label.length > 0 ? label : null
}

/**
 * Decide who is speaking in one explanation, strictly before any protocol stripping. Never invents a
 * `speakerBotId`: it is set only when a real bot is resolved. An assistant is always the source
 * chat's bot; a user without a `From:` header is the owner, otherwise the header label is classified
 * as plugin / worker / run / resolved session bot / known bot / unknown. Orca's canonical preamble
 * carries the only resolvable `orca_session_id:<id>` inside parentheses, so the WHOLE header line is
 * scanned (via `extractOriginSessionIds`) rather than the truncated human label. A raw
 * `ORCA_SESSION_ID:`/`orca_session_id:` handle is never surfaced as `speakerName`.
 */
export function parseExplanationSpeaker(
  raw: string,
  role: 'assistant' | 'user',
  ctx: NeedsYouSpeakerContext,
): { speakerKind: NeedsYouSpeakerKind; speakerName?: string; speakerBotId?: string } {
  if (role === 'assistant') {
    const botId = ctx.botIdForChat(ctx.sourceChatId)
    const speakerName = ctx.botNameForId(botId) ?? ctx.sourceBotName
    return {
      speakerKind: 'bot',
      ...(speakerName ? { speakerName } : {}),
      ...(botId ? { speakerBotId: botId } : {}),
    }
  }
  const label = extractFromHeader(raw)
  if (label === null) {
    // Header/protocol-marked mail never counts as the owner, even when the bot mapping is missing.
    if (hasInternalEnvelope(raw)) return { speakerKind: 'unknown' }
    return { speakerKind: 'owner', speakerName: '你' }
  }
  const low = label.toLowerCase()
  if (low.includes('plugin:')) {
    const name = label.replace(/^plugin:/i, '').trim() || 'plugin'
    return { speakerKind: 'plugin', speakerName: name }
  }
  if (low.includes('structworker_')) {
    return { speakerKind: 'worker', speakerName: label }
  }
  if (low.includes('run:')) {
    return { speakerKind: 'run', speakerName: label }
  }
  // The human-readable name is the `From:` label unless it is itself a raw session handle.
  const humanLabel = isRawSessionHandle(label) ? undefined : label
  // Scan every `orca_session_id:<id>` in the header line, including parenthesised ones.
  const sessionIds = extractOriginSessionIds(raw)
  if (sessionIds.length > 0) {
    for (const id of sessionIds) {
      const botId = ctx.botIdForChat(id)
      if (botId) {
        const botName = ctx.botNameForId(botId) ?? humanLabel
        return {
          speakerKind: 'bot',
          ...(botName ? { speakerName: botName } : {}),
          speakerBotId: botId,
        }
      }
    }
    // A session marker is present but no bot resolves: unknown, never echo the raw handle.
    return { speakerKind: 'unknown', ...(humanLabel ? { speakerName: humanLabel } : {}) }
  }
  if (humanLabel) {
    const known = ctx.knownBots?.find((bot) => bot.name === humanLabel)
    if (known) return { speakerKind: 'bot', speakerName: known.name, speakerBotId: known.id }
  }
  return { speakerKind: 'unknown', ...(humanLabel ? { speakerName: humanLabel } : {}) }
}

/**
 * Whether a cleaned explanation is a `NO_REPLY` placeholder (with or without wrapping Markdown) or
 * pure whitespace. Never matches ordinary prose.
 */
export function isNoReplyMarkdown(md: string): boolean {
  let value = String(md ?? '').trim()
  // Peel any wrapping backticks / asterisks / underscores,
  // e.g. `` `NO_REPLY` ``, `*NO_REPLY*`, `_NO_REPLY_`.
  let previous = ''
  while (value !== previous) {
    previous = value
    value = value.replace(/^[`*_]+/u, '').replace(/[`*_]+$/u, '').trim()
  }
  if (value.length === 0) return true
  return /^NO_REPLY[.。!！]?$/i.test(value)
}

/** One cleaned explanation entry plus the raw window index it came from (stable for pagination). */
type CleanedExplanation = {
  role: 'assistant' | 'user'
  markdown: string
  timestamp?: string
  speakerKind: NeedsYouSpeakerKind
  speakerName?: string
  speakerBotId?: string
  rawIndex: number
  /** Raw text carried a mail header or internal protocol marker, so it is never a real owner. */
  internalEnvelope: boolean
}

/**
 * The single cleaning pipeline shared by `needsYouExplanationEntries` and `extractOrchestratorBrief`:
 * keep assistant/user text messages, drop system/tool/question rows, empty/cleaned-away text and
 * `NO_REPLY` placeholders, and resolve the speaker from the raw (pre-clean) text. The optional
 * `beforeIndex` caps the scan at a positional question anchor. Pure: same input, same output.
 */
function collectCleanedExplanationEntries(
  rawEntries: unknown[],
  speakerContext: NeedsYouSpeakerContext,
  beforeIndex?: number,
): CleanedExplanation[] {
  const cleaned: CleanedExplanation[] = []
  const rawList = Array.isArray(rawEntries) ? rawEntries : []
  for (let index = 0; index < rawList.length; index += 1) {
    if (beforeIndex !== undefined && index >= beforeIndex) break
    const raw = rawList[index]
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const kind = String(record.kind ?? '').trim().toLowerCase()
    if (kind.length > 0 && kind !== 'message' && kind !== 'text') continue
    const role = String(record.role ?? '').trim().toLowerCase()
    if (role !== 'assistant' && role !== 'user' && role !== '') continue
    const effectiveRole: 'assistant' | 'user' = role === 'user' ? 'user' : 'assistant'
    let text = typeof record.text === 'string' ? record.text : ''
    if (text.trim().length === 0 && Array.isArray(record.blocks)) {
      text = (record.blocks as unknown[])
        .map((block) => {
          if (!block || typeof block !== 'object') return ''
          const b = block as Record<string, unknown>
          return String(b.type ?? '').toLowerCase() === 'text' && typeof b.text === 'string' ? b.text : ''
        })
        .filter((part) => part.length > 0)
        .join('\n')
    }
    // Resolve the speaker from the raw text before cleaning strips the `From:` header.
    const internalEnvelope = hasInternalEnvelope(text)
    const speaker = parseExplanationSpeaker(text, effectiveRole, speakerContext)
    const markdown = cleanExplanationMarkdown(text)
    if (markdown.length === 0) continue
    if (isNoReplyMarkdown(markdown)) continue
    const timestamp = typeof record.timestamp === 'string' ? record.timestamp : undefined
    cleaned.push({
      role: effectiveRole,
      markdown,
      ...(timestamp ? { timestamp } : {}),
      speakerKind: speaker.speakerKind,
      ...(speaker.speakerName !== undefined ? { speakerName: speaker.speakerName } : {}),
      ...(speaker.speakerBotId !== undefined ? { speakerBotId: speaker.speakerBotId } : {}),
      rawIndex: index,
      internalEnvelope,
    })
  }
  return cleaned
}

/** Project one cleaned entry onto the wire DTO, keeping its stable raw `index`. */
function toExplanationEntry(entry: CleanedExplanation): NeedsYouExplanationEntry {
  return {
    role: entry.role,
    markdown: entry.markdown,
    index: entry.rawIndex,
    ...(entry.timestamp ? { timestamp: entry.timestamp } : {}),
    speakerKind: entry.speakerKind,
    ...(entry.speakerName !== undefined ? { speakerName: entry.speakerName } : {}),
    ...(entry.speakerBotId !== undefined ? { speakerBotId: entry.speakerBotId } : {}),
  }
}

/**
 * Turn `orca agent read` entries into the bounded, cleaned explanation list: assistant and user text
 * messages survive (system/tool/question rows, empty/cleaned-away text and `NO_REPLY` placeholders
 * are dropped). The real CLI carries no timestamps at all, so there is deliberately no time
 * filtering. By default the last `limit` entries in original order are kept; when a positional
 * question anchor is supplied, only explanations before it are considered. `hasMore` reports whether
 * earlier entries were cut off. Each kept entry gains a 0-based `index`, `isLatest` (last one) and
 * `isCore` (the last assistant row), plus speaker metadata resolved from the raw (pre-clean) text.
 */
export function needsYouExplanationEntries(
  rawEntries: unknown[],
  limit: number,
  options: NeedsYouExplanationOptions = {},
): { entries: NeedsYouExplanationEntry[]; hasMore: boolean } {
  const beforeIndex =
    typeof options.beforeIndex === 'number' && Number.isFinite(options.beforeIndex)
      ? Math.max(0, Math.trunc(options.beforeIndex))
      : undefined
  const speakerContext: NeedsYouSpeakerContext = options.speakerContext ?? {
    botIdForChat: () => null,
    botNameForId: () => undefined,
    sourceChatId: '',
  }
  const all = collectCleanedExplanationEntries(rawEntries, speakerContext, beforeIndex)
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.max(1, Math.trunc(limit)) : 6
  const entries: NeedsYouExplanationEntry[] = all.slice(-safeLimit).map(toExplanationEntry)
  let lastAssistantIndex = -1
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]!.role === 'assistant') {
      lastAssistantIndex = i
      break
    }
  }
  entries.forEach((entry, i) => {
    entry.index = i
    entry.isLatest = i === entries.length - 1
    entry.isCore = i === lastAssistantIndex
  })
  return { entries, hasMore: all.length > safeLimit }
}

export type OrchestratorBriefOptions = {
  includeEarlier?: boolean
  earlierBeforeIndex?: number
  earlierBeforeAnchor?: string
  earlierLimit?: number
  botName?: string
  closed?: boolean
  windowLimited?: boolean
}

/** Deterministic FNV-1a 32-bit fingerprint of `role + \0 + markdown` (hex, 8 chars). */
function briefAnchorHash(role: string, markdown: string): string {
  const input = `${String(role ?? '')}\0${String(markdown ?? '')}`
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function briefEntryAnchor(entry: { role?: string; markdown?: string; index?: number }): string {
  const rawIndex = typeof entry.index === 'number' && Number.isFinite(entry.index) ? Math.trunc(entry.index) : 0
  return `${Math.max(0, rawIndex)}:${briefAnchorHash(String(entry.role ?? ''), String(entry.markdown ?? ''))}`
}

function parseBriefAnchor(
  anchor: string,
): { index: number; hash: string; contextHash?: string } | null {
  const match = /^(\d+):([0-9a-f]{8})(?::([0-9a-f]{8}))?$/i.exec(String(anchor ?? '').trim())
  if (!match) return null
  const index = Number(match[1])
  if (!Number.isSafeInteger(index) || index < 0) return null
  return {
    index,
    hash: match[2]!.toLowerCase(),
    ...(match[3] ? { contextHash: match[3].toLowerCase() } : {}),
  }
}

/** Context-aware fingerprint for a boundary entry plus up to 2 neighbours on each side. */
function briefContextHash(entries: readonly CleanedExplanation[], position: number): string {
  const parts: string[] = []
  const start = Math.max(0, position - 2)
  const end = Math.min(entries.length - 1, position + 2)
  for (let i = start; i <= end; i += 1) {
    const entry = entries[i]!
    parts.push(`${entry.role}\u0000${entry.markdown}`)
  }
  return briefAnchorHash('ctx', parts.join('\u001e'))
}

function briefContextAnchor(entries: readonly CleanedExplanation[], position: number): string {
  const entry = entries[position]!
  return `${entry.rawIndex}:${briefAnchorHash(entry.role, entry.markdown)}:${briefContextHash(entries, position)}`
}

/** A real-owner boundary: positively `owner`, clean `user` row with no mail header/protocol marker. */
const isRealOwnerEntry = (entry: CleanedExplanation): boolean =>
  entry.role === 'user' && entry.speakerKind === 'owner' && !entry.internalEnvelope

/**
 * Extract the structured "orchestrator brief" from one `agent read` window: the latest assistant
 * reply burst that answers the real owner, whether the orchestrator is still waiting on the owner,
 * and an optional paginated slice of earlier dialogue. Pure (same input, same output). Internal
 * bot/plugin/worker mail (a `user` row whose speaker resolves to bot/plugin/worker/run) never counts
 * as an owner boundary, so it can neither trigger `waitingForReply` nor cut a reply burst.
 */
export function extractOrchestratorBrief(
  rawEntries: unknown[],
  speakerContext: NeedsYouSpeakerContext,
  options: OrchestratorBriefOptions = {},
): OrchestratorBrief {
  const cleaned = collectCleanedExplanationEntries(rawEntries, speakerContext)
  const assistantIn = (list: CleanedExplanation[]): NeedsYouExplanationEntry[] =>
    list.filter((entry) => entry.role === 'assistant').map(toExplanationEntry)
  const ownerIndices: number[] = []
  cleaned.forEach((entry, index) => {
    if (isRealOwnerEntry(entry)) ownerIndices.push(index)
  })
  const lastOwnerIdx = ownerIndices.length > 0 ? ownerIndices[ownerIndices.length - 1]! : -1

  let latestBurst: NeedsYouExplanationEntry[] = []
  let waitingForReply = false
  let latestUserMarkdown: string | undefined
  let earlierPool: CleanedExplanation[] = []
  let emptyReason: 'no_readable_messages' | undefined

  if (cleaned.length === 0) {
    emptyReason = 'no_readable_messages'
  } else if (lastOwnerIdx === -1) {
    // No real owner in the window: keep every effective assistant reply (正序) across any
    // interspersed internal non-owner mail; only non-assistant rows stay in the earlier pool.
    latestBurst = assistantIn(cleaned)
    earlierPool = cleaned.filter((entry) => entry.role !== 'assistant')
    if (latestBurst.length === 0) emptyReason = 'no_readable_messages'
  } else if (lastOwnerIdx === cleaned.length - 1) {
    // Waiting: the last message is the real owner's; show the previous round's assistant reply so
    // the card is never blank.
    waitingForReply = true
    latestUserMarkdown = cleaned[lastOwnerIdx]!.markdown
    const prevOwnerIdx = ownerIndices.length > 1 ? ownerIndices[ownerIndices.length - 2]! : -1
    latestBurst = assistantIn(cleaned.slice(prevOwnerIdx + 1, lastOwnerIdx))
    earlierPool = prevOwnerIdx >= 0 ? cleaned.slice(0, prevOwnerIdx + 1) : []
  } else {
    // Regular: a real owner message is followed by the bot's reply burst (possibly interleaved with
    // internal bot/plugin/worker mail, which never breaks the run).
    latestBurst = assistantIn(cleaned.slice(lastOwnerIdx + 1))
    earlierPool = cleaned.slice(0, lastOwnerIdx + 1)
    if (latestBurst.length === 0) {
      // Extreme edge: only internal non-owner mail after the last real owner, no assistant reply.
      // Fall back to the previous round's assistant burst rather than showing a blank card.
      waitingForReply = true
      latestUserMarkdown = cleaned[lastOwnerIdx]!.markdown
      const prevOwnerIdx = ownerIndices.length > 1 ? ownerIndices[ownerIndices.length - 2]! : -1
      latestBurst = assistantIn(cleaned.slice(prevOwnerIdx + 1, lastOwnerIdx))
      earlierPool = prevOwnerIdx >= 0 ? cleaned.slice(0, prevOwnerIdx + 1) : []
    }
  }

  const wantEarlier =
    options.includeEarlier === true ||
    options.earlierBeforeIndex !== undefined ||
    options.earlierBeforeAnchor !== undefined
  const rawLimit = options.earlierLimit
  const earlierLimit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.min(50, Math.max(1, Math.trunc(rawLimit)))
      : 10
  let earlierEntries: NeedsYouExplanationEntry[] | undefined
  let earlierCursor: string | undefined
  let windowShifted = false
  let hasMoreEarlier: boolean
  if (wantEarlier) {
    let poolForPage: CleanedExplanation[]
    if (options.earlierBeforeAnchor !== undefined) {
      const anchor = parseBriefAnchor(options.earlierBeforeAnchor)
      if (!anchor) {
        windowShifted = true
        poolForPage = []
      } else {
        const matches: number[] = []
        earlierPool.forEach((entry, position) => {
          if (briefAnchorHash(entry.role, entry.markdown) !== anchor.hash) return
          if (anchor.contextHash !== undefined && briefContextHash(earlierPool, position) !== anchor.contextHash) {
            return
          }
          matches.push(position)
        })
        if (matches.length !== 1) {
          // 0 matches (dropped) or >=2 matches (ambiguous duplicate context): never guess.
          windowShifted = true
          poolForPage = []
        } else {
          poolForPage = earlierPool.slice(0, matches[0]!)
        }
      }
    } else {
      poolForPage =
        options.earlierBeforeIndex !== undefined
          ? earlierPool.filter((entry) => entry.rawIndex < options.earlierBeforeIndex!)
          : earlierPool
    }
    earlierEntries = poolForPage.slice(-earlierLimit).map(toExplanationEntry)
    hasMoreEarlier = poolForPage.length > earlierEntries.length
    if (earlierEntries.length > 0) {
      const firstRawIndex = earlierEntries[0]!.index
      const poolPosition = earlierPool.findIndex((entry) => entry.rawIndex === firstRawIndex)
      earlierCursor =
        poolPosition >= 0
          ? briefContextAnchor(earlierPool, poolPosition)
          : briefEntryAnchor(earlierEntries[0]!)
    }
  } else {
    hasMoreEarlier = earlierPool.length > 0
  }

  return {
    ...(options.botName ? { botName: options.botName } : {}),
    latestBurst,
    waitingForReply,
    ...(latestUserMarkdown !== undefined ? { latestUserMarkdown } : {}),
    hasMoreEarlier,
    ...(earlierEntries !== undefined ? { earlierEntries } : {}),
    ...(earlierCursor !== undefined ? { earlierCursor } : {}),
    ...(windowShifted ? { windowShifted: true } : {}),
    windowLimited: options.windowLimited === true,
    closed: options.closed === true,
    ...(emptyReason ? { emptyReason } : {}),
  }
}

/** Whether the window contains at least one real-owner boundary (reuses the same cleaner). */
function hasRealOwnerBoundary(rawEntries: unknown[], speakerContext: NeedsYouSpeakerContext): boolean {
  return collectCleanedExplanationEntries(rawEntries, speakerContext).some(isRealOwnerEntry)
}

const MAX_TRANSCRIPT_ENTRY_CHARS = 4000
const MAX_TRANSCRIPT_TOTAL_CHARS = 24000
const MAX_TRANSCRIPT_TITLE_CHARS = 200
const MAX_TRANSCRIPT_TOOL_INPUT_CHARS = 200
const MAX_TRANSCRIPT_TOOL_RESULT_CHARS = 600

/** Entries already normalized + sanitized by parseWorkerReadPayload, so the wire loop never re-sanitizes
 *  a tool label like `rg · ...` (a second pass would mistake the leading tool name for a shell command). */
const parsedTranscriptEntries = new WeakSet<object>()

type ParsedTranscriptEntry = {
  kind: 'message' | 'tool'
  role?: 'assistant' | 'user' | 'system'
  text?: string
  label?: string
  timestamp?: string
  approvalId?: string
  isError?: boolean
}

const SENSITIVE_KEY_STEMS = [
  'passw',
  'passphrase',
  'passcode',
  'passwd',
  'pwd',
  'secret',
  'token',
  'credential',
  'authorization',
  'apikey',
  'privatekey',
  'secretkey',
  'accesskey',
  'authkey',
  'cookie',
]

const NON_SENSITIVE_PASS_AUTH_COMPACTS = new Set([
  'compass',
  'bypass',
  'passenger',
  'passage',
  'passages',
  'passive',
  'passport',
  'passports',
  'trespass',
  'overpass',
  'underpass',
  'surpass',
  'author',
  'authors',
  'authoring',
  'authorship',
  'authority',
  'authentic',
  'authenticate',
  'authenticated',
  'authentication',
])

function hasControlledPassAuthStem(key: string): boolean {
  const compact = keyCompactOf(key)
  if (NON_SENSITIVE_PASS_AUTH_COMPACTS.has(compact)) return false
  const words = keyWordsOf(key)
  if (words.some((word) => ['pass', 'passes', 'auth'].includes(word))) return true
  if (compact === 'pass' || compact.endsWith('pass') || compact.startsWith('pass')) return true
  if (compact === 'auth' || compact.endsWith('auth') || compact.startsWith('auth')) return true
  return false
}

const NON_ENV_UPPER_KEYS = new Set([
  'ERROR',
  'ERRORS',
  'ERROR_MESSAGE',
  'STATUS',
  'STATUS_CODE',
  'MESSAGE',
  'MESSAGES',
  'OUTPUT',
  'OUTPUTS',
  'STDOUT',
  'STDERR',
  'EXIT_CODE',
  'EXIT_STATUS',
  'FAILED',
  'PASSED',
  'SKIPPED',
  'WARNINGS',
  'WARNING',
  'DURATION',
  'DURATION_MS',
  'CREATED_AT',
  'UPDATED_AT',
  'STARTED_AT',
  'FINISHED_AT',
  'FILE_PATH',
  'IS_ERROR',
  'BRANCH',
  'COMMIT',
  'AUTHOR',
  'PATH',
  'PATHS',
  'CODE',
  'CODES',
  'TITLE',
  'NAME',
  'ID',
  'IDS',
  'TYPE',
  'KIND',
  'TEXT',
  'DATA',
  'RESULT',
  'RESULTS',
  'VALUE',
  'VALUES',
  'URL',
  'URI',
  'HOST',
  'PORT',
  'USER',
  'USERNAME',
  'METHOD',
  'BODY',
  'HEADERS',
  'STATE',
  'MODE',
  'VERSION',
  'SUCCESS',
  'OK',
  'LEVEL',
  'TIME',
  'TIMESTAMP',
  'COUNT',
  'TOTAL',
  'ITEMS',
  'ROWS',
  'FIELDS',
  'DETAIL',
  'DETAILS',
  'REASON',
  'SUMMARY',
  'SIZE',
  'LENGTH',
  'STACK',
  'CONTENT',
  'CONTENTS',
  'CONTENT_TYPE',
  'INFO',
  'FOO',
  'BAR',
  'FOO_BAR',
  'COMPASS',
  'BYPASS',
  'PASSENGER',
  'AUTHORING',
  'PROMPT',
  'RESPONSE',
  'REQUEST',
  'ARGS',
  'ARGUMENTS',
  'INPUT',
  'CWD',
  'DIR',
  'DIRECTORY',
  'FILE',
  'FILES',
  'LINE',
  'LINES',
])

function keyWordsOf(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function keyCompactOf(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

const NON_SENSITIVE_KEY_PATTERNS = [
  /token(?:s)?(?:count|counts|total|totals|usage|limit|length|size|num|number|budget|rate|window|izer|izers)$/,
  /^(?:prompt|completion|total|input|output|context|max|min)token(?:s)?$/,
  /^tokenizer(?:s)?$/,
  /^secretar(?:y|ies)$/,
]

function isNonSensitiveJsonKey(key: string): boolean {
  const compact = keyCompactOf(key)
  return NON_SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(compact))
}

function isTokensMetricKey(key: string): boolean {
  return keyCompactOf(key) === 'tokens'
}

function isNumericTokenMetricValue(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'number' && Number.isFinite(item))
  }
  return false
}

function isNumericTokenMetricAt(text: string, start: number): boolean {
  if (start >= text.length) return false
  if (text[start] === '[') {
    const end = scanBalancedEnd(text, start)
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end))
      return isNumericTokenMetricValue(parsed)
    } catch {
      return false
    }
  }
  const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(start))
  if (!match) return false
  const after = text[start + match[0].length]
  return after === undefined || /[\s&?;,}\])]/.test(after)
}

function isSensitiveJsonKey(key: string): boolean {
  if (isNonSensitiveJsonKey(key)) return false
  const compact = keyCompactOf(key)
  if (SENSITIVE_KEY_STEMS.some((stem) => compact.includes(stem))) return true
  if (hasControlledPassAuthStem(key)) return true
  const words = keyWordsOf(key)
  return words.some((word) => ['key', 'pass', 'auth', 'pwd', 'cookie'].includes(word))
}

function isStructuredEnvNameLike(name: string): boolean {
  if (NON_SENSITIVE_PASS_AUTH_COMPACTS.has(keyCompactOf(name))) return false
  if (/[0-9_]/.test(name)) return true
  return /(?:URL|URI|KEY|TOKEN|SECRET|PASS|AUTH|ENV)$/i.test(name)
}

function isCommandJsonKey(key: string): boolean {
  const words = keyWordsOf(key)
  return words.some((word) =>
    ['command', 'commands', 'cmd', 'argv', 'script', 'exec', 'shell'].includes(word),
  )
}

const ENV_CONTAINER_KEYS = new Set([
  'env',
  'envs',
  'environment',
  'environments',
  'variable',
  'variables',
  'env_vars',
  'envvars',
  'env_variables',
  'envvariables',
  'environment_variables',
  'environmentvariables',
  'environment_vars',
  'environmentvars',
])

function isEnvContainerKey(key: string): boolean {
  return ENV_CONTAINER_KEYS.has(key.trim().toLowerCase())
}

function isEnvContainerStringPreserveKey(key: string): boolean {
  const lower = key.trim().toLowerCase()
  return lower === 'environment' || lower === 'environments'
}

function isEnvLikeVariableKey(key: string): boolean {
  if (isEnvContainerKey(key) || isEnvContainerStringPreserveKey(key)) return false
  const lower = key.trim().toLowerCase()
  return lower.includes('_env') || lower.includes('env_')
}

function isEnvVariableKey(key: string): boolean {
  const trimmed = key.trim()
  if (!/^[A-Z][A-Z0-9_]{2,}$/.test(trimmed)) return false
  return !NON_ENV_UPPER_KEYS.has(trimmed)
}

function isSensitiveFlag(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!/^--?[A-Za-z0-9_.-]+$/.test(trimmed)) return false
  return isSensitiveJsonKey(trimmed.replace(/^--?/, ''))
}

const STRUCTURED_NAME_FIELD_KEYS = new Set(['name', 'key', 'flag', 'header'])
const STRUCTURED_VALUE_FIELD_KEYS = new Set([
  'value',
  'values',
  'val',
  'vals',
  'data',
  'content',
  'contents',
  'default',
  'defaults',
  'secret',
  'secrets',
  'credential',
  'credentials',
])

function isStructuredNameField(key: string): boolean {
  return STRUCTURED_NAME_FIELD_KEYS.has(key.trim().toLowerCase())
}

function isStructuredValueField(key: string): boolean {
  return STRUCTURED_VALUE_FIELD_KEYS.has(key.trim().toLowerCase())
}

function structuredNameKind(name: string): RedactionKind | null {
  const trimmed = name.trim()
  const isFlag = /^--?/.test(trimmed)
  const flagName = isFlag ? trimmed.replace(/^--?/, '') : trimmed
  if (isCommandJsonKey(flagName)) return 'command'
  // A bare `key` is a generic prose/object property, not a credential name; `--key` still is.
  if (!isFlag && flagName.toLowerCase() === 'key') return null
  if (isSensitiveJsonKey(flagName) || (isFlag && flagName.toLowerCase() === 'key')) {
    return 'credential'
  }
  if (isEnvLikeVariableKey(flagName)) return 'env'
  if (isEnvVariableKey(flagName)) {
    // Avoid treating ordinary all-caps words (VALUE/INFO/FOO) or generic flags as env names.
    if (isFlag || !isStructuredEnvNameLike(flagName)) return null
    return 'env'
  }
  return null
}

function structuredNameValueKind(obj: Record<string, unknown>): RedactionKind | null {
  for (const [key, nested] of Object.entries(obj)) {
    if (!isStructuredNameField(key) || typeof nested !== 'string') continue
    const kind = structuredNameKind(nested)
    if (kind) return kind
  }
  return null
}

function structuredMarkerForKind(kind: RedactionKind): string {
  return kind === 'env' ? '[环境变量已脱敏]' : kind === 'command' ? '[命令已脱敏]' : '[凭据已脱敏]'
}

function structuredArrayPairKind(value: unknown): RedactionKind | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!/^--?[A-Za-z0-9_.{}-]+$/.test(trimmed) && !/^[A-Za-z0-9_.{}-]+$/.test(trimmed)) return null
  return structuredNameKind(trimmed)
}

function tryStructuredJson(text: string, depth: number): string | null {
  if (depth > 2) return null
  const trimmed = text.trim()
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object') return null
    return JSON.stringify(sanitizeStructuredValue(parsed, undefined, depth))
  } catch {
    return null
  }
}

function sanitizeStructuredValue(
  value: unknown,
  keyHint: string | undefined,
  depth: number,
  envContext = false,
): unknown {
  if (keyHint && isCommandJsonKey(keyHint)) return '[命令已脱敏]'
  const envContainer = keyHint ? isEnvContainerKey(keyHint) : false
  if (keyHint && (envContext || envContainer) && isTokensMetricKey(keyHint)) {
    return '[环境变量已脱敏]'
  }
  if (
    keyHint &&
    isTokensMetricKey(keyHint) &&
    isNumericTokenMetricValue(value) &&
    !envContext &&
    !envContainer
  ) {
    return value
  }
  if (keyHint && isSensitiveJsonKey(keyHint)) return '[凭据已脱敏]'
  if (keyHint && isEnvVariableKey(keyHint)) return '[环境变量已脱敏]'
  if (keyHint && isEnvLikeVariableKey(keyHint)) return '[环境变量已脱敏]'
  const valueIsContainer = Array.isArray(value) || (!!value && typeof value === 'object')
  if (
    keyHint &&
    envContainer &&
    !valueIsContainer &&
    !(typeof value === 'string' && isEnvContainerStringPreserveKey(keyHint))
  ) {
    return '[环境变量已脱敏]'
  }
  if (keyHint && !envContainer && envContext) return '[环境变量已脱敏]'
  if (typeof value === 'string') {
    const nested = tryStructuredJson(value, depth + 1)
    return nested ?? sanitizePlainTranscriptText(value)
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    let redactNextKind: RedactionKind | null = null
    for (const item of value) {
      if (redactNextKind) {
        out.push(structuredMarkerForKind(redactNextKind))
        redactNextKind = null
        continue
      }
      if (envContext || envContainer) {
        out.push(
          item && typeof item === 'object'
            ? sanitizeStructuredValue(item, undefined, depth + 1, true)
            : '[环境变量已脱敏]',
        )
        continue
      }
      out.push(sanitizeStructuredValue(item, undefined, depth + 1, false))
      const pairKind = structuredArrayPairKind(item)
      if (pairKind) redactNextKind = pairKind
    }
    return out
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const pairKind = structuredNameValueKind(obj)
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(obj)) {
      if (pairKind && (isStructuredValueField(key) || !isStructuredNameField(key))) {
        out[key] = structuredMarkerForKind(pairKind)
        continue
      }
      if (pairKind && isStructuredNameField(key) && typeof nested === 'string') {
        out[key] = nested
        continue
      }
      out[key] = sanitizeStructuredValue(nested, key, depth + 1, envContext || envContainer)
    }
    return out
  }
  return value
}

function scanQuotedEnd(text: string, start: number, quote: string): number {
  let i = start + 1
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === quote) return i + 1
    i += 1
  }
  return text.length
}

function backslashRunLength(text: string, start: number): number {
  let i = start
  while (text[i] === '\\') i += 1
  return i - start
}

function countBackslashesBefore(text: string, index: number): number {
  let count = 0
  while (index - count >= 0 && text[index - count] === '\\') count += 1
  return count
}

function escapedQuoteAt(text: string, start: number): string | null {
  if (text[start] !== '\\') return null
  const run = backslashRunLength(text, start)
  const ch = text[start + run]
  return ch === '"' || ch === "'" ? ch : null
}

function scanEscapedQuotedEnd(text: string, start: number, quote: string): number {
  const run = backslashRunLength(text, start)
  if (run === 0 || text[start + run] !== quote) return start
  let i = start + run + 1
  while (i < text.length) {
    if (text[i] === quote && countBackslashesBefore(text, i - 1) >= run) return i + 1
    i += 1
  }
  return text.length
}

function scanBalancedEnd(text: string, start: number): number {
  const open = text[start]!
  const close = open === '[' ? ']' : '}'
  let depth = 0
  let i = start
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\') {
      const escapedQuote = escapedQuoteAt(text, i)
      if (escapedQuote) {
        i = scanEscapedQuotedEnd(text, i, escapedQuote)
        continue
      }
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = scanQuotedEnd(text, i, ch)
      continue
    }
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  return text.length
}

const SAFE_ABSORB_BOUNDARY_KEYS = new Set([
  'status',
  'status_code',
  'error',
  'error_message',
  'message',
  'reason',
  'code',
  'state',
  'result',
  'success',
  'failed',
  'ok',
  'count',
  'total',
  'duration',
  'duration_ms',
  'elapsed',
  'elapsed_ms',
  'exit_code',
  'exitcode',
  'level',
  'type',
  'mode',
  'version',
])

function trySanitizeEmbeddedJson(fragment: string): string | null {
  const candidates: [string, boolean][] = [[fragment, false]]
  if (fragment.includes('\\"') || fragment.includes("\\'")) {
    candidates.push([fragment.replace(/\\"/g, '"').replace(/\\'/g, "'"), true])
  }
  for (const [candidate, escaped] of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (!parsed || typeof parsed !== 'object') continue
      const sanitized = JSON.stringify(sanitizeStructuredValue(parsed, undefined, 0))
      return escaped ? sanitized.replace(/"/g, '\\"') : sanitized
    } catch {
      continue
    }
  }
  return null
}

function scanPlainValueEnd(text: string, start: number, absorbSensitive = false): number {
  if (start >= text.length) return start
  const ch = text[start]!
  if (ch === '\\') {
    const escapedQuote = escapedQuoteAt(text, start)
    if (escapedQuote) return scanEscapedQuotedEnd(text, start, escapedQuote)
  }
  if (ch === '"' || ch === "'" || ch === '`') return scanQuotedEnd(text, start, ch)
  if (ch === '[' || ch === '{') return scanBalancedEnd(text, start)
  let i = start
  if (absorbSensitive) {
    while (i < text.length) {
      const current = text[i]!
      if (/[\r\n}\])]/.test(current)) break
      if (/[ \t]/.test(current)) {
        let j = i
        while (j < text.length && /[ \t]/.test(text[j]!)) j += 1
        if (j < text.length) {
          if (text[j] === '-' && /^--?[A-Za-z0-9]/.test(text.slice(j))) break
          const keyMatch = /^([A-Za-z0-9_.{}-]+)\s*[:=]/.exec(text.slice(j))
          if (keyMatch && SAFE_ABSORB_BOUNDARY_KEYS.has(keyMatch[1]!.toLowerCase())) break
        }
      }
      i += 1
    }
    return i
  }
  while (i < text.length && !/[\s&?=;,}\]]/.test(text[i]!)) i += 1
  return i
}

type QuotedToken = {
  raw: string
  end: number
  quote: string
  escaped: boolean
}

function readQuotedToken(text: string, start: number): QuotedToken | null {
  const ch = text[start]
  if (ch === '\\') {
    const run = backslashRunLength(text, start)
    const quote = text[start + run]
    if (quote === '"' || quote === "'") {
      const end = scanEscapedQuotedEnd(text, start, quote)
      const closingBackslashes = countBackslashesBefore(text, end - 2)
      const rawStart = start + run + 1
      const rawEnd = end - 1 - closingBackslashes
      if (rawEnd < rawStart) return null
      return { raw: text.slice(rawStart, rawEnd), end, quote, escaped: true }
    }
  }
  if (ch === '"' || ch === "'") {
    const end = scanQuotedEnd(text, start, ch)
    if (end <= start + 1) return null
    return { raw: text.slice(start + 1, end - 1), end, quote: ch, escaped: false }
  }
  return null
}

type RedactionKind = 'env' | 'credential' | 'command'

function classifyRedactionKey(
  key: string,
  valueChar: string | undefined,
  text?: string,
  valueStart?: number,
): RedactionKind | null {
  if (isCommandJsonKey(key)) return 'command'
  if (
    text !== undefined &&
    valueStart !== undefined &&
    isTokensMetricKey(key) &&
    isNumericTokenMetricAt(text, valueStart)
  ) {
    return null
  }
  if (isSensitiveJsonKey(key)) return 'credential'
  if (isEnvVariableKey(key)) return 'env'
  if (isEnvLikeVariableKey(key)) return 'env'
  if (isEnvContainerKey(key)) {
    if (valueChar === '{' || valueChar === '[') return 'env'
    return isEnvContainerStringPreserveKey(key) ? null : 'env'
  }
  return null
}

function markerForKind(kind: RedactionKind, text: string, valueStart: number): string {
  const label = kind === 'env' ? '环境变量已脱敏' : kind === 'command' ? '命令已脱敏' : '凭据已脱敏'
  if (text[valueStart] === '\\') {
    const run = backslashRunLength(text, valueStart)
    const quote = text[valueStart + run]
    if (quote === '"' || quote === "'") {
      const prefix = text.slice(valueStart, valueStart + run + 1)
      return `${prefix}[${label}]${prefix}`
    }
  }
  const quote = text[valueStart]
  if (quote === '"' || quote === "'" || quote === '`') return `${quote}[${label}]${quote}`
  return `[${label}]`
}

const KEY_TOKEN_RE = /^[A-Za-z0-9_.{}-]+$/
const FLAG_TOKEN_RE = /^--?[A-Za-z0-9_.-]+$/
const ENGLISH_STOPWORDS = new Set([
  'a',
  'about',
  'above',
  'after',
  'again',
  'against',
  'all',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'because',
  'been',
  'before',
  'being',
  'below',
  'between',
  'both',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'doing',
  'down',
  'during',
  'each',
  'few',
  'for',
  'from',
  'further',
  'had',
  'has',
  'have',
  'having',
  'he',
  'her',
  'here',
  'hers',
  'herself',
  'him',
  'himself',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'itself',
  'just',
  'me',
  'more',
  'most',
  'my',
  'myself',
  'no',
  'nor',
  'not',
  'now',
  'of',
  'off',
  'on',
  'once',
  'only',
  'or',
  'other',
  'our',
  'ours',
  'ourselves',
  'out',
  'over',
  'own',
  'same',
  'she',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'theirs',
  'them',
  'themselves',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'too',
  'under',
  'until',
  'up',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  'yourself',
  'yourselves',
])

const PROSE_FLAG_CONTEXT_WORDS = new Set([
  ...ENGLISH_STOPWORDS,
  'said',
  'says',
  'asked',
  'asks',
  'wrote',
  'writes',
  'mentioned',
  'mentions',
  'called',
  'calls',
  'named',
  'names',
  'means',
  'mean',
  'meant',
  'described',
  'describes',
  'explained',
  'explains',
  'requires',
  'require',
  'required',
  'needs',
  'need',
  'needed',
  'accepts',
  'accept',
  'takes',
  'take',
  'supports',
  'support',
  'allows',
  'allow',
  'used',
  'uses',
])

const PROSE_FLAG_OBJECT_WORDS = new Set([
  'option',
  'flag',
  'parameter',
  'argument',
  'setting',
  'variable',
  'field',
  'syntax',
  'format',
  'usage',
  'description',
  'documentation',
  'docs',
  'requirement',
  'required',
  'optional',
  'supported',
  'available',
  'property',
  'value',
  'name',
  'word',
])

function nextWordAt(text: string, start: number): string | null {
  if (start >= text.length) return null
  let j = start
  while (j < text.length && !/[\s&?=;,}\])"'`]/.test(text[j]!)) j += 1
  if (j === start) return null
  return text.slice(start, j)
}

function looksLikeSecretToken(token: string): boolean {
  return !/^[a-z]+$/.test(token)
}

function isObviousProseFlagContext(text: string, flagStart: number): boolean {
  const lineStart = text.lastIndexOf('\n', Math.max(0, flagStart - 1)) + 1
  const before = text.slice(lineStart, flagStart).trim()
  if (!before) return false
  const lastToken = before
    .split(/\s+/)
    .pop()
    ?.replace(/^["'`]+|["'`]+$/g, '')
    .toLowerCase()
  return lastToken ? PROSE_FLAG_CONTEXT_WORDS.has(lastToken) : false
}

/** Single-pass scanner for plain text key/value, assignment, URL-query and flag credentials. */
function sanitizePlainStructuredText(text: string): string {
  let out = ''
  let i = 0
  const n = text.length
  const tryFlagValue = (
    flagStart: number,
    flagEnd: number,
    quoted: boolean,
  ): { valueStart: number; valueEnd: number } | null => {
    let j = flagEnd
    while (j < n && /\s/.test(text[j]!)) j += 1
    let explicitSeparator = false
    if (j < n && (text[j] === ',' || text[j] === '=' || text[j] === ':')) {
      explicitSeparator = true
      j += 1
      while (j < n && /\s/.test(text[j]!)) j += 1
    }
    if (j >= n) return null
    const next = text[j]!
    if (next === ']' || next === '}' || next === ')') return null
    if (next === '-' && /^--?[A-Za-z0-9_.-]/.test(text.slice(j))) return null
    if (!explicitSeparator) {
      const nextWord = nextWordAt(text, j)
      const nextWordEnd = nextWord ? j + nextWord.length : j
      const hasAssignmentSuffix = nextWordEnd < n && /[=&,;?]/.test(text[nextWordEnd]!)
      if (nextWord && !hasAssignmentSuffix && ENGLISH_STOPWORDS.has(nextWord)) return null
      const proseContext = isObviousProseFlagContext(text, flagStart)
      if (quoted && proseContext && nextWord && !hasAssignmentSuffix && !looksLikeSecretToken(nextWord)) {
        return null
      }
      if (!quoted && proseContext && nextWord && !hasAssignmentSuffix && PROSE_FLAG_OBJECT_WORDS.has(nextWord)) {
        return null
      }
    }
    const valueEnd = scanPlainValueEnd(text, j, true)
    if (valueEnd <= j) return null
    return { valueStart: j, valueEnd }
  }
  while (i < n) {
    const ch = text[i]!
    if (ch === '{' || ch === '[') {
      const end = scanBalancedEnd(text, i)
      if (end > i) {
        const embedded = trySanitizeEmbeddedJson(text.slice(i, end))
        if (embedded !== null) {
          out += embedded
          i = end
          continue
        }
      }
    }
    // Quoted or escaped-quoted token: flag or key.
    if (ch === '"' || ch === "'" || (ch === '\\' && escapedQuoteAt(text, i) !== null)) {
      const token = readQuotedToken(text, i)
      if (token) {
        if (FLAG_TOKEN_RE.test(token.raw)) {
          if (isSensitiveJsonKey(token.raw.replace(/^--?/, ''))) {
            const value = tryFlagValue(i, token.end, true)
            if (value) {
              out += text.slice(i, value.valueStart) + '[凭据已脱敏]'
              i = value.valueEnd
              continue
            }
          }
          // Consume the whole quoted flag token so an inner unquoted-flag pass cannot re-pair it.
          out += text.slice(i, token.end)
          i = token.end
          continue
        }
        if (KEY_TOKEN_RE.test(token.raw)) {
          let j = token.end
          while (j < n && /\s/.test(text[j]!)) j += 1
          if (j < n && (text[j] === ':' || text[j] === '=')) {
            let v = j + 1
            while (v < n && /\s/.test(text[v]!)) v += 1
            const kind = classifyRedactionKey(token.raw, text[v], text, v)
            if (kind) {
              let scanStart = v
              if (kind === 'credential') {
                const authPrefix = /^(?:Bearer|Basic|Token)\s+/i.exec(text.slice(v))
                if (authPrefix) {
                  scanStart = v + authPrefix[0].length
                }
              }
              const valueEnd = scanPlainValueEnd(text, scanStart, true)
              out += text.slice(i, v) + markerForKind(kind, text, v)
              i = valueEnd
              continue
            }
          }
        }
      }
    }
    // Unquoted flag.
    if (ch === '-' && (i === 0 || !/[A-Za-z0-9_.-]/.test(text[i - 1]!))) {
      const match = /^--?[A-Za-z0-9_.-]+/.exec(text.slice(i))
      if (match) {
        const flagToken = match[0]
        if (FLAG_TOKEN_RE.test(flagToken) && isSensitiveJsonKey(flagToken.replace(/^--?/, ''))) {
          const value = tryFlagValue(i, i + flagToken.length, false)
          if (value) {
            out += text.slice(i, value.valueStart) + '[凭据已脱敏]'
            i = value.valueEnd
            continue
          }
        }
      }
    }
    // Unquoted assignment key (including {{PASSWORD}} style keys).
    if (
      /[A-Za-z0-9_{]/.test(ch) &&
      (i === 0 || !/[A-Za-z0-9_.{}-]/.test(text[i - 1]!))
    ) {
      let j = i
      while (j < n && /[A-Za-z0-9_.{}-]/.test(text[j]!)) j += 1
      const keyRaw = text.slice(i, j)
      if (KEY_TOKEN_RE.test(keyRaw)) {
        let k = j
        while (k < n && /\s/.test(text[k]!)) k += 1
        if (k < n && (text[k] === ':' || text[k] === '=')) {
          let v = k + 1
          while (v < n && /\s/.test(text[v]!)) v += 1
          const kind = classifyRedactionKey(keyRaw, text[v], text, v)
          if (kind) {
            let scanStart = v
            if (kind === 'credential') {
              const authPrefix = /^(?:Bearer|Basic|Token)\s+/i.exec(text.slice(v))
              if (authPrefix) scanStart = v + authPrefix[0].length
            }
            const valueEnd = scanPlainValueEnd(text, scanStart, true)
            out += text.slice(i, v) + markerForKind(kind, text, v)
            i = valueEnd
            continue
          }
        }
      }
    }
    out += ch
    i += 1
  }
  return out
}

function sanitizePlainTranscriptText(raw: string): string {
  const base = cleanExplanationMarkdown(raw).replace(
    /\[(?:task-flow|orchestration|worker)[^\]]*\]/giu,
    '',
  )
  return sanitizePlainStructuredText(base)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/giu, '[私钥已脱敏]')
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})\b/g,
      '[凭据已脱敏]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[凭据已脱敏]')
    .replace(/\bBearer\s+[A-Za-z0-9._~-]{8,}/giu, '[凭据已脱敏]')
    .replace(/^\s*(?:\$|PS>)\s+.*$/gm, '[命令已脱敏]')
    .replace(
      /^\s*(?:sudo\s+)?(?:orca|git|npm|pnpm|yarn|node|npx|bash|sh|zsh|curl|wget|docker|kubectl|ssh|scp|cat|echo|rm|ls|sqlite3|find|grep|rg|sed|awk|head|tail|chmod|chown|cp|mv|mkdir|touch|python|python3|go|cargo|make)\s+.*$/gm,
      '[命令已脱敏]',
    )
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@:]*):([^\s/?#]+)@/giu, '$1[凭据已脱敏]@')
    .replace(/\bfile:\/\/\/[^\s"'`]+/giu, '[本地路径]')
    .replace(
      /\bhttps?:\/\/[^\s/"'`]+\/(?:Users|home|Volumes|private|var|tmp|root|mnt|[A-Za-z]:)\/[^\s"'`]*/giu,
      '[本地路径]',
    )
    .replace(/(?<![:\w/])\/(?:[A-Za-z0-9._~-]+\/)+[A-Za-z0-9._~-]+/g, '[本地路径]')
    .replace(/\b[A-Za-z]:\\[^\s"'`]+/g, '[本地路径]')
    .replace(/\\\\[A-Za-z0-9._$-]+\\[^\s"'`]*/g, '[本地路径]')
    // Bare long random-looking tokens (letters + digits), excluding 40-hex git SHAs and UUIDs.
    .replace(
      /(?<![A-Za-z0-9_\-+/=])(?=[A-Za-z0-9_\-+/=]*[A-Za-z])(?=[A-Za-z0-9_\-+/=]*[0-9])[A-Za-z0-9_\-+/=]{24,}(?![A-Za-z0-9_\-+/=])/g,
      (match) => {
        if (/^[0-9a-f]{40}$/i.test(match)) return match
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(match)) return match
        return '[凭据已脱敏]'
      },
    )
}

/**
 * Redact protocol noise, credentials, local paths, commands and environment variables from one
 * transcript block. JSON-parseable blocks are walked structurally (key-aware redaction of every
 * nested value), non-JSON text uses hardened line/quote rules; single-entry length is capped.
 */
export function sanitizeTranscriptText(raw: unknown): { text: string; truncated: boolean } {
  const input = typeof raw === 'string' ? raw : String(raw ?? '')
  const trimmed = input.trim()
  const structured =
    trimmed.startsWith('{') || trimmed.startsWith('[') ? tryStructuredJson(trimmed, 0) : null
  const cleaned = (structured ?? sanitizePlainTranscriptText(input)).trim()
  if (cleaned.length > MAX_TRANSCRIPT_ENTRY_CHARS) {
    return { text: cleaned.slice(0, MAX_TRANSCRIPT_ENTRY_CHARS), truncated: true }
  }
  return { text: cleaned, truncated: false }
}

function transcriptTimestampOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function transcriptRoleOf(value: unknown): 'assistant' | 'user' | 'system' {
  const role = String(value ?? '').trim().toLowerCase()
  return role === 'user' || role === 'system' ? role : 'assistant'
}

function stringifyToolValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function conciseTranscriptText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, max - 1))}…`, truncated: true }
}

function normalizeLegacyTranscriptEntry(raw: unknown): { entry: ParsedTranscriptEntry | null; truncated: boolean } {
  if (typeof raw === 'string') {
    const sanitized = sanitizeTranscriptText(raw)
    if (sanitized.text.length === 0) return { entry: null, truncated: sanitized.truncated }
    return {
      entry: { kind: 'message', role: 'assistant', text: sanitized.text },
      truncated: sanitized.truncated,
    }
  }
  if (!raw || typeof raw !== 'object') return { entry: null, truncated: false }
  const record = raw as Record<string, unknown>
  const kindRaw = String(record.kind ?? record.type ?? '').trim().toLowerCase()
  const timestamp = transcriptTimestampOf(record.timestamp)
  const legacyInspection = kindRaw === 'approval' ? inspectApprovalRecord(record) : null
  const legacyApprovalId = legacyInspection?.state === 'open' ? legacyInspection.approvalId : null
  if (kindRaw === 'approval' || kindRaw === 'question') {
    const rawPrompt = record.text ?? record.title ?? record.content ?? record.message ?? ''
    const sanitizedPrompt = sanitizeTranscriptText(rawPrompt)
    const text = sanitizedPrompt.text || (kindRaw === 'approval' ? '需要审批' : '需要确认')
    return {
      entry: {
        kind: 'message',
        role: 'assistant',
        text,
        ...(timestamp ? { timestamp } : {}),
        ...(legacyApprovalId ? { approvalId: legacyApprovalId } : {}),
      },
      truncated: sanitizedPrompt.truncated,
    }
  }
  const isToolResult = kindRaw === 'tool-result' || kindRaw === 'tool_result'
  const isTool =
    isToolResult || kindRaw === 'tool' || kindRaw === 'tool-call' || kindRaw === 'tool_call'
  if (isTool) {
    const isError = record.isError === true || record.is_error === true
    const rawLabel = isToolResult
      ? record.output ?? record.result ?? record.label ?? record.text ?? record.name ?? '工具'
      : record.label ?? record.command ?? record.text ?? record.name ?? '工具'
    const sanitized = sanitizeTranscriptText(rawLabel)
    let label = sanitized.text
    let truncated = sanitized.truncated
    if (isToolResult) {
      const short = conciseTranscriptText(label, MAX_TRANSCRIPT_TOOL_RESULT_CHARS)
      label = short.text
      truncated = truncated || short.truncated
    }
    if (label.length === 0) {
      if (!isError) return { entry: null, truncated }
      label = '工具执行失败'
    }
    return {
      entry: {
        kind: 'tool',
        label,
        ...(timestamp ? { timestamp } : {}),
        ...(isError ? { isError: true } : {}),
      },
      truncated,
    }
  }
  const rawText = record.text ?? record.content ?? record.message ?? record.line ?? record.output ?? ''
  const sanitized = sanitizeTranscriptText(rawText)
  if (sanitized.text.length === 0) return { entry: null, truncated: sanitized.truncated }
  return {
    entry: {
      kind: 'message',
      role: transcriptRoleOf(record.role ?? record.author),
      text: sanitized.text,
      ...(timestamp ? { timestamp } : {}),
    },
    truncated: sanitized.truncated,
  }
}

const WORKER_READ_APPROVAL_SCALAR_KEYS = [
  'kind',
  'type',
  'state',
  'status',
  'pending',
  'resolved',
  'closed',
  'denied',
  'rejected',
  'outcome',
  'approvalId',
  'approval_id',
  'dispatchId',
  'dispatch_id',
]

function isPlainEvidenceRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Keep only structured approval/ownership fields so display normalization cannot erase evidence. */
function projectApprovalEvidenceRecord(
  value: unknown,
  depth = 0,
  state: { depthExceeded: boolean } = { depthExceeded: false },
): Record<string, unknown> | null {
  if (!isPlainEvidenceRecord(value)) return null
  if (depth > 3) {
    state.depthExceeded = true
    return null
  }
  const source = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of WORKER_READ_APPROVAL_SCALAR_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key]
  }
  if (isPlainEvidenceRecord(source.worker)) {
    const worker: Record<string, unknown> = {}
    for (const key of ['dispatchId', 'dispatch_id']) {
      if (Object.prototype.hasOwnProperty.call(source.worker, key)) worker[key] = source.worker[key]
    }
    if (Object.keys(worker).length > 0) out.worker = worker
  }
  if (typeof source.dispatch === 'string') {
    out.dispatch = source.dispatch
  } else if (isPlainEvidenceRecord(source.dispatch)) {
    const dispatch: Record<string, unknown> = {}
    if (Object.prototype.hasOwnProperty.call(source.dispatch, 'id')) dispatch.id = source.dispatch.id
    if (Object.keys(dispatch).length > 0) out.dispatch = dispatch
  }
  for (const key of ['approval', 'pendingApproval', 'approvalRequest', 'permissionRequest']) {
    const container = source[key]
    if (Array.isArray(container)) {
      const projected = container
        .map((item) => projectApprovalEvidenceRecord(item, depth + 1, state))
        .filter((item): item is Record<string, unknown> => Boolean(item))
      if (projected.length > 0) out[key] = projected
    } else if (isPlainEvidenceRecord(container)) {
      const projected = projectApprovalEvidenceRecord(container, depth + 1, state)
      if (projected) out[key] = projected
    }
  }
  for (const key of ['pendingApprovals', 'approvals']) {
    const container = source[key]
    if (!Array.isArray(container)) continue
    const projected = container
      .map((item) => projectApprovalEvidenceRecord(item, depth + 1, state))
      .filter((item): item is Record<string, unknown> => Boolean(item))
    if (projected.length > 0) out[key] = projected
  }
  return Object.keys(out).length > 0 ? out : null
}

/**
 * Pure parser for one `orca orchestration worker-read` payload (or its `{ok, result}` envelope).
 * Prefers the Orca 1.4.321 `transcript.messages[].blocks[]` shape, then falls back to
 * `terminal.tail` and the legacy `entries`/`rows`/`lines` arrays. Never throws on unknown blocks.
 */
export function parseWorkerReadPayload(input: unknown): WorkerReadResult {
  if (!input || typeof input !== 'object') return { ok: false, error: 'worker-read 返回为空' }
  let root = input as Record<string, unknown>
  if (root.ok === false) {
    const error = root.error
    const message =
      error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? ((error as { message: string }).message as string)
        : 'orca orchestration worker-read 读取失败'
    return { ok: false, error: message }
  }
  const hasTopLevelPayload =
    root.transcript !== undefined ||
    root.entries !== undefined ||
    root.rows !== undefined ||
    root.lines !== undefined ||
    root.terminal !== undefined ||
    root.status !== undefined
  if (
    root.result &&
    typeof root.result === 'object' &&
    !hasTopLevelPayload
  ) {
    root = root.result as Record<string, unknown>
  }
  const transcript =
    root.transcript && typeof root.transcript === 'object'
      ? (root.transcript as Record<string, unknown>)
      : null
  const transcriptMessages = Array.isArray(transcript?.messages) ? transcript.messages : null
  const terminal =
    root.terminal && typeof root.terminal === 'object' ? (root.terminal as Record<string, unknown>) : null
  const terminalTail = Array.isArray(terminal?.tail)
    ? terminal.tail
    : typeof terminal?.tail === 'string'
      ? terminal.tail.split(/\r?\n/)
      : null
  const legacyEntries = Array.isArray(root.entries)
    ? root.entries
    : Array.isArray(root.rows)
      ? root.rows
      : Array.isArray(root.lines)
        ? root.lines
        : []
  // Capture ownership and open/closed evidence from the raw payload BEFORE transcript/legacy
  // normalization collapses entries to display-only messages/tools.
  const evidenceOwnerValues = (source: Record<string, unknown>): string[] => {
    const values: string[] = []
    const push = (value: unknown): void => {
      if (typeof value === 'string' && value.trim().length > 0) values.push(value.trim())
    }
    push(source.dispatchId)
    push(source.dispatch_id)
    if (isPlainEvidenceRecord(source.worker)) {
      push(source.worker.dispatchId)
      push(source.worker.dispatch_id)
    }
    if (typeof source.dispatch === 'string') push(source.dispatch)
    else if (isPlainEvidenceRecord(source.dispatch)) push(source.dispatch.id)
    return values
  }
  const applyEvidenceOwner = (projected: Record<string, unknown>, ownerValues: string[]): void => {
    const unique = [...new Set(ownerValues)]
    if (unique.length === 0) return
    delete projected.dispatchId
    delete projected.dispatch_id
    delete projected.worker
    delete projected.dispatch
    // Keep two distinct owners when parent/child conflict; runtime ownership checks then fail closed.
    projected.dispatchId = unique[0]
    if (unique.length > 1) projected.dispatch_id = unique[1]
  }
  const evidenceProjectionState = { depthExceeded: false }
  const transcriptEvidence: Record<string, unknown>[] = []
  const pushTranscriptEvidence = (raw: unknown, inheritedOwnerValues: string[]): void => {
    if (!isPlainEvidenceRecord(raw)) return
    const projected = projectApprovalEvidenceRecord(raw, 0, evidenceProjectionState)
    if (!projected) return
    applyEvidenceOwner(projected, [...inheritedOwnerValues, ...evidenceOwnerValues(raw)])
    transcriptEvidence.push(projected)
  }
  const transcriptOwnerValues = transcript ? evidenceOwnerValues(transcript) : []
  for (const rawMessage of transcriptMessages ?? []) {
    if (!isPlainEvidenceRecord(rawMessage)) continue
    pushTranscriptEvidence(rawMessage, transcriptOwnerValues)
    const messageOwnerValues = [...transcriptOwnerValues, ...evidenceOwnerValues(rawMessage)]
    if (Array.isArray(rawMessage.blocks)) {
      for (const rawBlock of rawMessage.blocks) pushTranscriptEvidence(rawBlock, messageOwnerValues)
    }
  }
  const transcriptRecord = transcript
    ? projectApprovalEvidenceRecord(transcript, 0, evidenceProjectionState)
    : null
  const approvalEvidence: WorkerReadApprovalEvidence = {
    root: projectApprovalEvidenceRecord(root, 0, evidenceProjectionState),
    entries: [
      ...legacyEntries
        .map((entry) => projectApprovalEvidenceRecord(entry, 0, evidenceProjectionState))
        .filter((entry): entry is Record<string, unknown> => Boolean(entry)),
      ...(transcriptRecord ? [transcriptRecord] : []),
      ...transcriptEvidence,
    ],
  }

  type ParsedEntries = { entries: ParsedTranscriptEntry[]; truncated: boolean }
  const parseTranscriptMessages = (): ParsedEntries => {
    const parsed: ParsedTranscriptEntry[] = []
    let truncated = false
    if (!transcriptMessages || transcriptMessages.length === 0) return { entries: parsed, truncated }
    for (const rawMessage of transcriptMessages) {
      if (!rawMessage || typeof rawMessage !== 'object') continue
      const message = rawMessage as Record<string, unknown>
      const messageRole = String(message.role ?? '').trim().toLowerCase()
      if (messageRole === 'reasoning') continue
      const timestamp = transcriptTimestampOf(message.timestamp)
      const blocks =
        Array.isArray(message.blocks) && message.blocks.length > 0
          ? message.blocks
          : typeof message.text === 'string' && message.text.trim().length > 0
            ? [{ type: 'text', text: message.text }]
            : []
      const beforeMessageCount = parsed.length
      for (const rawBlock of blocks) {
        if (!rawBlock || typeof rawBlock !== 'object') continue
        const block = rawBlock as Record<string, unknown>
        const blockType = String(block.type ?? block.kind ?? '').trim().toLowerCase()
        if (blockType === 'reasoning' || blockType === 'thinking') continue
        if (blockType === 'text') {
          const sanitized = sanitizeTranscriptText(block.text ?? block.content ?? '')
          if (sanitized.truncated) truncated = true
          if (sanitized.text.length === 0) continue
          parsed.push({
            kind: 'message',
            role: transcriptRoleOf(messageRole),
            text: sanitized.text,
            ...(timestamp ? { timestamp } : {}),
          })
          continue
        }
        if (blockType === 'tool-call' || blockType === 'tool_call') {
          const rawName = block.name ?? block.toolName ?? block.tool ?? '工具'
          const sanitizedName = sanitizeTranscriptText(rawName)
          if (sanitizedName.truncated) truncated = true
          const toolName = conciseTranscriptText(sanitizedName.text || '工具', 80)
          if (toolName.truncated) truncated = true
          const rawInput = block.input ?? block.arguments ?? block.args ?? block.parameters ?? ''
          const sanitizedInput = sanitizeTranscriptText(stringifyToolValue(rawInput))
          if (sanitizedInput.truncated) truncated = true
          const summary = conciseTranscriptText(sanitizedInput.text, MAX_TRANSCRIPT_TOOL_INPUT_CHARS)
          if (summary.truncated) truncated = true
          const label = summary.text.length > 0 ? `${toolName.text} · ${summary.text}` : toolName.text
          parsed.push({
            kind: 'tool',
            label,
            ...(timestamp ? { timestamp } : {}),
          })
          continue
        }
        if (blockType === 'tool-result' || blockType === 'tool_result') {
          const isError = block.isError === true || block.is_error === true || block.error === true
          const rawOutput = block.output ?? block.result ?? block.content ?? block.text ?? ''
          const sanitized = sanitizeTranscriptText(stringifyToolValue(rawOutput))
          if (sanitized.truncated) truncated = true
          const short = conciseTranscriptText(sanitized.text, MAX_TRANSCRIPT_TOOL_RESULT_CHARS)
          if (short.truncated) truncated = true
          let label = short.text
          if (label.length === 0) {
            if (!isError) continue
            label = '工具执行失败'
          }
          parsed.push({
            kind: 'tool',
            label,
            ...(timestamp ? { timestamp } : {}),
            ...(isError ? { isError: true } : {}),
          })
          continue
        }
        // Unknown or empty block types degrade safely to a no-op.
      }
      if (
        parsed.length === beforeMessageCount &&
        typeof message.text === 'string' &&
        message.text.trim().length > 0
      ) {
        const fallback = sanitizeTranscriptText(message.text)
        if (fallback.truncated) truncated = true
        if (fallback.text.length > 0) {
          parsed.push({
            kind: 'message',
            role: transcriptRoleOf(messageRole),
            text: fallback.text,
            ...(timestamp ? { timestamp } : {}),
          })
        }
      }
    }
    return { entries: parsed, truncated }
  }
  const parseTerminalTail = (): ParsedEntries => {
    const parsed: ParsedTranscriptEntry[] = []
    let truncated = false
    for (const line of terminalTail ?? []) {
      const sanitized = sanitizeTranscriptText(typeof line === 'string' ? line : stringifyToolValue(line))
      if (sanitized.truncated) truncated = true
      if (sanitized.text.length === 0) continue
      parsed.push({ kind: 'message', role: 'assistant', text: sanitized.text })
    }
    return { entries: parsed, truncated }
  }
  const parseLegacyEntries = (): ParsedEntries => {
    const parsed: ParsedTranscriptEntry[] = []
    let truncated = false
    for (const raw of legacyEntries) {
      const normalized = normalizeLegacyTranscriptEntry(raw)
      if (normalized.truncated) truncated = true
      if (normalized.entry) parsed.push(normalized.entry)
    }
    return { entries: parsed, truncated }
  }
  // Fall back by displayable entries: non-empty transcript messages that are all filtered
  // (reasoning/empty/unknown blocks) must not mask terminal.tail or legacy rows.
  let parsed = parseTranscriptMessages()
  if (parsed.entries.length === 0) parsed = parseTerminalTail()
  if (parsed.entries.length === 0) parsed = parseLegacyEntries()
  const entries = parsed.entries
  const entriesTruncated = parsed.truncated
  for (const entry of entries) parsedTranscriptEntries.add(entry)

  const legacyCursor =
    typeof root.cursor === 'string' && root.cursor.length > 0 ? root.cursor : null
  const transcriptNextCursorRaw = transcript?.nextCursor ?? transcript?.next_cursor
  const transcriptNextCursor =
    typeof transcriptNextCursorRaw === 'string' && transcriptNextCursorRaw.length > 0
      ? transcriptNextCursorRaw
      : null
  const legacyNextCursorRaw = root.nextCursor ?? root.next_cursor
  const legacyNextCursor =
    typeof legacyNextCursorRaw === 'string' && legacyNextCursorRaw.length > 0
      ? legacyNextCursorRaw
      : null
  const cursor = transcriptNextCursor ?? legacyCursor
  // Legacy `cursor` is an opaque request cursor, never proof that another page exists.
  const nextCursor = transcriptNextCursor ?? legacyNextCursor
  const statusObj =
    root.status && typeof root.status === 'object' ? (root.status as Record<string, unknown>) : null
  const statusWorker = typeof statusObj?.worker === 'string' ? statusObj.worker : null
  const legacyState = typeof root.state === 'string' ? root.state : null
  const stateRaw = statusWorker ?? legacyState
  const state = stateRaw ? normalizeWorkerState(stateRaw) : null
  const truncated =
    entriesTruncated ||
    transcript?.limited === true ||
    Boolean(transcriptNextCursor) ||
    transcript?.contentComplete === false ||
    root.contentComplete === false ||
    root.truncated === true ||
    nextCursor !== null
  const approvalEvidenceIncomplete =
    evidenceProjectionState.depthExceeded || truncated === true || nextCursor !== null

  return {
    ok: true,
    entries,
    truncated,
    cursor,
    nextCursor,
    ...(typeof root.title === 'string' ? { title: root.title } : {}),
    state,
    approvalEvidence,
    approvalEvidenceIncomplete,
  }
}

/** Parse and validate an uploaded avatar data URL: it must be a real `image/*` base64 payload. */
export function parseImageAvatarDataUrl(
  dataUrl: string | null | undefined,
): { contentType: string; payload: string; bytes: Uint8Array } | null {
  const match = typeof dataUrl === 'string'
    ? /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]*)$/s.exec(dataUrl)
    : null
  if (!match) return null
  const contentType = match[1]!.trim().toLowerCase()
  const payload = match[2]!.replace(/\s+/g, '')
  if (!contentType.startsWith('image/')) return null
  if (payload.length === 0 || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return null
  const bytes = Buffer.from(payload, 'base64')
  return bytes.length > 0 ? { contentType, payload, bytes } : null
}

/** A `project.setHidden`-ready project id: trimmed, non-empty, and never the CLI's `repo:<uuid>` form. */
export function normalizeProjectId(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  if (trimmed.length === 0) return null
  if (trimmed.toLowerCase().startsWith('repo:')) return null
  return trimmed
}

/**
 * LAN 手机响应白名单：整份快照不得携带原始告警 / CLI 错误 / 本机路径 / 路由原文。
 * 路由探针的原始失败会经共享 `warnings` 旁路进入快照，所以这里彻底清空 `warnings` 与 `cliError`，
 * 并抹去 settings 里的本机路径 / 命令（手机只依赖 orchestratorBot）；`workerRouteHealth` 严格三字段。
 */
/**
 * LAN 手机响应：**只做定向脱敏**，保留现有看板诊断 API 与安全状态。
 * - `warnings` / `cliError` 只剔除会泄露本机路径、原始 CLI 错误文本的项，普通中文诊断原样保留；
 * - 路由探针本已有封闭错误码，不会落入原始诊断，因此无需清空全部告警；
 * - `workerRouteHealth` 严格三字段（防路由泄露），其余既有 `settings` 字段不改。
 */
function isSensitiveCliDiagnostic(text: string): boolean {
  if (leaksInternalPathOrCommand(text)) return true
  // Raw CLI failure warnings come from `runJson`'s `<english label> 失败：<stderr>`; a Chinese-only
  // board hint (e.g.「设置里的编排 Bot…不在…」) never matches this, so normal diagnostics survive.
  if (/[A-Za-z][A-Za-z0-9 ._\/-]*\s*失败：/.test(text)) return true
  return /\b(stderr|ENOENT|EACCES|EPERM|ETIMEDOUT|Command failed|no such file|not recognized)\b/i.test(text) ||
    /不是内部或外部命令/.test(text)
}

export function sanitizeSnapshotForLan(snapshot: Snapshot, health?: WorkerRouteHealth | null): Snapshot {
  const safeHealth = sanitizeWorkerRouteHealth(health) ?? EMPTY_WORKER_ROUTE_HEALTH
  // Keep normal board diagnostics; only drop entries carrying a raw CLI error / internal path.
  // A persistence warning is never dropped entirely: if it carries diagnostic detail (e.g. raw
  // ETIMEDOUT), replace it with the fixed, detail-free warning so the phone still shows it.
  const warnings = snapshot.warnings.flatMap((warning) => {
    if (!isSensitiveCliDiagnostic(warning)) return [warning]
    if (warning.includes('本地存储')) {
      return [`${PERSIST_WARNING_PREFIX}：分片读写未完成（storage_error）`]
    }
    return []
  })
  // Redact a raw CLI error detail to a safe status instead of blanking the whole field.
  const cliError =
    snapshot.cliError !== null && isSensitiveCliDiagnostic(snapshot.cliError)
      ? 'orca CLI 暂不可用'
      : snapshot.cliError
  return { ...snapshot, warnings, cliError, workerRouteHealth: safeHealth }
}

export function createWorkerRuntime(orca: OrcaWorkerApi, deps: RuntimeDeps = {}): WorkerRuntime {
  const now = deps.now ?? (() => Date.now())
  const decide = deps.decide ?? decidePromptHook
  const env = deps.env ?? process.env
  const buildGraphFn = deps.buildGraph ?? buildGraph
  const eventDebounceMs = deps.eventDebounceMs ?? EVENT_DEBOUNCE_MS
  const minRefreshGapMs = deps.minRefreshGapMs ?? MIN_REFRESH_GAP_MS
  const storageWaitTimeoutMs = deps.storageWaitTimeoutMs ?? DEFAULT_STORAGE_WAIT_TIMEOUT_MS
  const legacyCleanupBackoffMs = deps.legacyCleanupBackoffMs ?? DEFAULT_LEGACY_CLEANUP_BACKOFF_MS
  const mobileReadOnlyDeadlineMs =
    deps.mobileReadOnlyDeadlineMs ?? DEFAULT_MOBILE_READ_ONLY_DEADLINE_MS
  const pathPresence = deps.pathPresence ?? pathPresenceOf
  const disposables: { dispose(): void }[] = []
  const workerDetailCache = new Map<string, RawWorkerShow>()
  /** When each cached worker detail was fetched, and the worker state at that moment (live-cache TTL). */
  const workerDetailAt = new Map<string, number>()
  const workerDetailState = new Map<string, string>()
  /** Dispatch-creator fallback cache: immutable per-dispatch creator ids + a short failure backoff. */
  const creatorProbeCache = createCreatorProbeCache()
  const warnings: string[] = []
  const shellEnv = deps.shellEnv ?? process.env
  /** Agent CLI manager: on-demand probes + whitelist installs, never touched by the 15s poll. */
  const agentCliManager = createAgentCliManager({
    execFile: deps.agentCliExecFile ?? createExecFile(deps.platform, shellEnv),
    spawn: deps.agentCliSpawn,
    listOrcaInstalled:
      deps.listOrcaInstalled ??
      (() => Promise.resolve(getCli().agentInstalled ? getCli().agentInstalled!() : null)),
    env: shellEnv,
    platform: deps.platform,
    home: deps.home,
    now: () => now(),
  })
  /** The default read-only `orca orchestration worker-read` runner (injectable in unit tests). */
  const workerReadFn: (input: { dispatchId: string; limit: number }) => Promise<WorkerReadResult | null> =
    deps.workerRead ??
    (async (input) => {
      const exec = deps.workerReadExecFile ?? createExecFile(deps.platform, shellEnv)
      const binary = getCli().binaryPath?.() ?? 'orca'
      const result = await exec(
        binary,
        ['orchestration', 'worker-read', '--dispatch', input.dispatchId, '--limit', String(input.limit), '--json'],
        { timeoutMs: 15_000 },
      )
      const text = (result.stdout ?? '').trim()
      let envelope: Record<string, unknown> | null = null
      try {
        const parsed = JSON.parse(text)
        envelope = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
      } catch {
        envelope = null
      }
      if (!envelope) {
        return { ok: false, error: (result.stderr ?? '').trim().slice(0, 300) || 'orca orchestration worker-read 无 JSON 输出' }
      }
      if (envelope.ok === false) {
        const error = envelope.error
        const message =
          error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
            ? ((error as { message: string }).message as string)
            : 'orca orchestration worker-read 读取失败'
        return { ok: false, error: message }
      }
      const payload =
        envelope.result && typeof envelope.result === 'object'
          ? (envelope.result as Record<string, unknown>)
          : envelope
      return parseWorkerReadPayload(payload)
    })

  // Worker 集中路由：A/B/C 未落地时走 deps.workerRoutes 注入；生产按需动态加载真实模块。
  // 加载失败只记固定安全码，绝不把原始异常（可含本机路径）写进日志或告警。
  const workerRoutesGateway = createWorkerRoutesGateway({
    load: async () => {
      if (deps.workerRoutes) return deps.workerRoutes
      try {
        const [probeModule, serviceModule] = await Promise.all([
          import('./worker-routes-probe.ts'),
          import('./worker-routes-service.ts'),
        ])
        const probe = probeModule.createWorkerRoutesProbe(getCli())
        const service = serviceModule.createWorkerRoutesService({
          path: join(pluginDataDir(env, deps.platform), WORKER_ROUTES_FILE_NAME),
          probe,
          // Trusted host userData root; C passes it to A's read/write options so A can verify every
          // path segment (plugins-data, plugin dir, file, lock) stays under this anchor.
          dataDir: userDataDir(env, deps.platform),
        } as never)
        return { probe, service }
      } catch {
        // Closed, path-free diagnostic: never echo the loader error (it can carry absolute paths).
        orca.log('task-flow: Worker 路由服务暂不可用（模块未就绪）')
        return null
      }
    },
  })
  /** 手机三字段摘要的已知值；只有手机读取路径刷新它，看板热路径不等待探测。 */
  let lastWorkerRouteHealth: WorkerRouteHealth = EMPTY_WORKER_ROUTE_HEALTH
  const refreshWorkerRouteHealth = async (): Promise<WorkerRouteHealth> => {
    lastWorkerRouteHealth = await workerRoutesGateway.health()
    return lastWorkerRouteHealth
  }
  /**
   * 手机 `/api/snapshot` 专用：叠加即时三字段摘要并抹去一切原始诊断。
   * 只在手机 HTTP 路径调用；桌面看板读路径仍走 currentSnapshot()（零额外 await）。
   */
  const mobileSnapshot = async (
    input: { selectedChatId?: string; refresh?: boolean } | undefined,
  ): Promise<Snapshot> => {
    const snapshot = (await invoke('taskflow.getSnapshot', input as never)) as Snapshot
    const health = await refreshWorkerRouteHealth()
    return sanitizeSnapshotForLan(snapshot, health)
  }

  let settings: SettingsView = { ...DEFAULT_SETTINGS }
  let stored: StoredState = { cards: {}, watchdog: {}, todos: [], bindings: [], decisions: [], discoveredEdges: [] }
  /** The watchdog JSON last actually written to / loaded from storage, so quiet cycles skip writes. */
  let lastPersistedWatchdogJson = JSON.stringify(stored.watchdog)
  const avatarCache: AvatarCache = new Map()
  const botAvatars: Record<string, AvatarInfo> = {}
  /** The real (possibly huge) bot avatar bytes, keyed by bot id, served on demand via `getAvatar`. */
  const avatarDataCache = new Map<string, { dataUrl: string | null; fingerprint: string | null }>()
  /** Resolved bot faces with the time they were read, so a poll reuses them for five minutes. */
  const botFaceCache = new Map<
    string,
    { at: number; info: AvatarInfo; dataUrl: string | null; fingerprint: string | null }
  >()
  /** `git status`-style state per worktree path, reused by the regular poll (see `cachedProbes`). */
  const gitProbeCache = new Map<string, GitProbe>()
  /** When each cached probe was taken, so a pre-flight can reuse a just-finished refresh's probe. */
  const gitProbeFreshAt = new Map<string, number>()
  /** Last probe time per path (all probes, fresh or not), so the watchdog scan can re-probe stale Git state. */
  const gitProbeAt = new Map<string, number>()
  /**
   * The hidden state this runtime last actually applied per board projectId — written only after a
   * successful `project.setHidden`, so a failed RPC stays retryable and never masquerades as applied.
   * A repeat sync of the same value is a no-op, never a redundant RPC.
   */
  const lastAppliedHiddenByProjectId = new Map<string, boolean>()
  /** The newest target `hidden` requested per board projectId; the serial flush loop always wins to it. */
  const pendingHiddenByProjectId = new Map<string, boolean>()
  /** The one in-flight flush loop per board projectId, so requests for it are serialized, not raced. */
  const hiddenFlushPromise = new Map<string, Promise<void>>()
  let lastFlowNodes = new Map<string, FlowCardNode>()
  let lastFlowNodeCard: Record<string, string> = {}
  let selectedChatId: string | null = null
  /** The focused workspace id from the last refresh, so a cross-workspace move clears the lock. */
  let lastFocusedWorkspaceId: string | null = null
  /** The session `agent.status.changed` last reported inside the current focused workspace. */
  let activeEventSessionId: string | null = null
  /** The exact flow card a card-click should highlight, overriding the derived highlight. */
  let manualHighlightNodeId: string | null = null
  /** Set by an explicit card jump so the very next refresh keeps the highlight it just applied. */
  let keepHighlightOnce = false
  /**
   * A card jump may land in another workspace, and Orca reports that move (an event, then
   * `workspace.readContext`) exactly like the person switching workspaces by hand — which clears
   * the lock. For a short window after the jump the first switch away from the workspace we were
   * on is treated as the jump's own and consumed, so the highlight survives; the next switch by
   * hand still resumes automatic following.
   */
  let keepHighlightUntil = 0
  let keepHighlightOriginWorkspaceId: string | null = null
  /** Todos whose start request is in flight. In memory only: a crash must never leave a todo
   *  permanently「starting」on disk. */
  const startingTodos = new Set<string>()
  /** Cards whose finish-line unbind mail is in flight, so a concurrent poll cannot send a second one. */
  const unbindingCards = new Set<string>()
  let lastSnapshot: Snapshot | null = null
  let lastSnapshotAt = 0
  /** Why the last `bot list` failed, carried into every snapshot as `cliError`. */
  let lastCliError: string | null = null
  let lastBoardRequestAt = 0
  let lastChainChatIds: string[] = []
  let lastOrchestratorChatIds: string[] = []
  let lastOrchestratorTerminalIds = new Set<string>()
  /**
   * The orchestrator's own non-worker terminals, as `agents.list` and `agent.status.changed` name
   * them. They live outside `worker-list`, so without this cache a `handoff` or `question` a
   * downstream bot sends the orchestrator would be read as a dispatch and get the protocol injected.
   */
  const orchestratorOwnTerminals = new Set<string>()
  /** When each own terminal was last registered, so an event-only id is not pruned before a poll sees it. */
  const orchestratorOwnTerminalAt = new Map<string, number>()
  let orchestratorOwnTerminalsFor = ''
  /** The bot home worktree ids, to tell the orchestrator's own agent events from downstream ones. */
  let lastOrchestratorWorkspaceIds = new Set<string>()
  let lastWorktreePaths = new Set<string>()
  /** True when worktreePs was truncated or the active-set supplement failed: watchdog must fail safe. */
  let lastWorktreeProbeIncomplete = false
  let lastChatsByBot: Record<string, RawChat[]> = {}
  /** The last full `bot item list` per Bot, so a cleanup fact lookup is not limited to tree chats. */
  let lastItemsByBot: Record<string, RawItem[]> = {}
  /** The last full read of each bot's works, so a Fast Poll that skips a bot still keeps its cards. */
  let lastWorkByBot: Record<string, RawWork[]> = {}
  /** The last `worker-list` rows and their details, to attribute active Workers to a chat. */
  let lastWorkers: RawWorker[] = []
  let lastWorkerDetails: Record<string, RawWorkerShow> = {}
  /** Whether last round's 12-row `worker-show` budget dropped details the Reaper needs to fail safe. */
  let lastWorkerDetailsTruncated = false
  /** The last `agents.list` rows: a closeout chat with a `working` agent has not reported yet. */
  let lastAgents: RawAgent[] = []
  /** Bots whose most recent `bot item list` fetch failed: their chats' items are「未知」, never「零」. */
  let lastItemsUnknownBots = new Set<string>()
  /** The last `orchestration inbox` rows, so root auto-close waits for unread mail to clear. */
  let lastInbox: RawInboxMessage[] = []
  /** The last merged binding rows (storage + legacy Markdown), so guards read live bindings. */
  let lastBindings: BindingRow[] = []
  /** Bot home worktrees from the last read, keyed by bot id/name, for on-demand binding-table probes. */
  let lastBotHomePathByName = new Map<string, string>()
  /** Cards whose retryCloseChats RPC is already in flight, so double clicks never race. */
  const retryingCloseCards = new Set<string>()
  /** Serialized storage writes, so a slow earlier persist never overwrites a newer state. */
  let persistChain: Promise<void> = Promise.resolve()
  /** v0.15.0 shard persistence state: commit flag, migration progress, retry set and safe error. */
  let metaWritten = false
  let migratedFromLegacyAt: number | undefined
  let legacyMigrationPending = false
  let pendingLegacyDelete = false
  const migrationPendingShards = new Set<StorageShard>()
  const pendingRetryShards = new Set<StorageShard>()
  let lastPersistError: string | null = null
  let lastLegacyCleanupError: string | null = null
  /**
   * Storage reads must finish successfully before any write is allowed. `loadPromise` is the one
   * initialization promise shared by panel writes, event refreshes and persist; waiters are bounded
   * by a timeout and cancelled immediately on dispose so an exited runtime never writes late.
   */
  let storageReady = false
  let storageEpoch = 0
  let loadAttempt: Promise<boolean> | null = null
  let loadRetryTimer: ReturnType<typeof setTimeout> | null = null
  let loadPromise: Promise<void> = Promise.resolve()
  let loadPromiseResolved = false
  let startupFinished = false
  type StorageWaitOutcome = 'ready' | 'disposed' | 'timeout'
  const storageReadyWaiters = new Set<(outcome: StorageWaitOutcome) => void>()
  const settleStorageReadyWaiters = (outcome: StorageWaitOutcome): void => {
    for (const resolve of [...storageReadyWaiters]) resolve(outcome)
    storageReadyWaiters.clear()
  }
  const markStorageReady = (): void => {
    if (disposed) return
    if (!storageReady) {
      storageReady = true
      storageEpoch += 1
    }
    if (loadPromiseResolved) settleStorageReadyWaiters('ready')
  }
  const waitForStorageReady = async (
    timeoutMs: number = storageWaitTimeoutMs,
  ): Promise<{ ok: true } | { ok: false; error: 'disposed' | 'storage_unavailable' }> => {
    if (disposed) return { ok: false, error: 'disposed' }
    if (storageReady && loadPromiseResolved) return { ok: true }
    return await new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (outcome: StorageWaitOutcome): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        storageReadyWaiters.delete(finish)
        if (outcome === 'ready') resolve({ ok: true })
        else resolve({ ok: false, error: outcome === 'disposed' ? 'disposed' : 'storage_unavailable' })
      }
      storageReadyWaiters.add(finish)
      timer = setTimeout(() => finish('timeout'), Math.max(1, timeoutMs))
      ;(timer as { unref?: () => void }).unref?.()
    })
  }
  let legacyResidualTimer: ReturnType<typeof setTimeout> | null = null
  let legacyResidualAttempt = 0
  let legacyResidualPending = false
  let signalDisposed: (() => void) | null = null
  const disposedPromise = new Promise<void>((resolve) => {
    signalDisposed = resolve
  })
  const awaitLoadReady = async (): Promise<boolean> => {
    if (disposed) return false
    if (!loadPromiseResolved) await Promise.race([loadPromise, disposedPromise])
    return !disposed
  }
  const assertScanEpoch = (epoch: number): void => {
    if (disposed || !storageReady || epoch !== storageEpoch) throw new StorageEpochChangedError()
  }
  /** Serialized MCP write tools, so concurrent calls cannot duplicate handoffs or overwrite state. */
  let mcpWriteChain: Promise<void> = Promise.resolve()
  /**
   * In-process idempotency ledger for `taskflow_report`: a retried identical
   * `(sessionId, chatId, kind, body)` maps to the message it already sent, so a retry never double-mails.
   * FIFO-bounded; different content always mails again (never silently dropped by a time window).
   */
  const reportSent = new Map<string, { messageId: string | null; redacted: boolean; notified: boolean }>()
  const MAX_REPORT_LEDGER = 200
  /** Operation + request fingerprint -> pending request id whose host outcome is still unknown. */
  const pendingMutationRequests = new Map<string, PendingMutationRequest>()
  /**
   * Per-(session, chat) re-dispatch generation, folded into the report dedup key. A `taskflow_dispatch`
   * that creates/replaces a binding bumps it, so an identical body sent in a NEW round is a fresh report
   * and is never swallowed by the previous round's ledger entry (no time-window heuristics).
   */
  const reportGeneration = new Map<string, number>()
  const reportGenerationKey = (sessionKey: string, chatKey: string): string => `${sessionKey}\u0000${chatKey}`
  /** Mirrors the persisted per-binding generation for the current process; binding value is authoritative. */
  const rememberReportGeneration = (sessionId: string, chatId: string, generation: number): void => {
    const key = reportGenerationKey(
      normalizeSessionId(sessionId) ?? sessionId.toLowerCase(),
      normalizeSessionId(chatId) ?? chatId.toLowerCase(),
    )
    reportGeneration.set(key, generation)
  }
  /** The last normalized state per agent/session, so a repeated heartbeat is not mistaken for activity. */
  const lastAgentState = new Map<string, string>()
  /** Per-chat backoff for the reclaimed-card residual backfill, so a refusal never re-spams every 15s. */
  const reclaimedBackfillCooldown = new Map<string, number>()
  let lastTrees = new Map<string, GraphResult['trees'][number]>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  /** A queued background refresh held until the minimum gap elapses (see `refresh`). */
  let gapTimer: ReturnType<typeof setTimeout> | null = null
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null
  let watchdogRunning = false
  let lastWatchdogAlerts: WatchdogAlert[] = []
  /**
   * Alerts whose delegation is in flight — a person's click and A1's own cycle share this lock, so two
   * paths can never open two orchestrator chats for the same finding.
   */
  const delegatingAlerts = new Set<string>()
  let lastWatchdogScanAt: number | null = null
  let decisionSeq = 0
  let mcpServer: McpHttpServer | null = null
  /** The singleton mobile web board listener and its reconciliation state. */
  let mobileServer: MobileWebServer | null = null
  let mobileWebError: string | undefined
  let mobileWebApplied: { enabled: boolean; port: number } | null = null
  let mobileReconcileTimer: ReturnType<typeof setTimeout> | null = null
  let mobileReconcileChain: Promise<void> = Promise.resolve()
  /** Per-chat in-flight send/decision locks and 30s clientRequestId dedupe cache. */
  const mobileSendLocks = new Set<string>()
  const mobileSendCache = new Map<
    string,
    { at: number; result: { requestId: string | null; delivery: string | null } }
  >()
  let inFlight: Promise<Snapshot | null> | null = null
  /** Whether the run being shared right now was asked to bypass the Git/avatar caches. */
  let inFlightFresh = false
  /** Whether the run being shared right now is a watchdog consistency scan. */
  let inFlightWatchdogScan = false
  let refreshQueued = false
  /** A queued refresh that must bypass the caches (manual refresh / settings change). */
  let refreshQueuedFresh = false
  /** A queued refresh that must run a watchdog consistency scan (fullScan + stale Git re-probe). */
  let refreshQueuedWatchdogScan = false
  /** A queued refresh that must bypass the minimum-gap cooldown (an explicit user write). */
  let refreshQueuedBypassGap = false
  let disposed = false
  /** The first-install registration poll's pending timer and its wake-up, cleared on `dispose()`. */
  let boardPollTimer: ReturnType<typeof setTimeout> | null = null
  let boardPollCancel: (() => void) | null = null
  /** The one in-flight first-install poll, so a second trigger reuses it instead of double-driving the timer. */
  let boardPollPromise: Promise<void> | null = null

  /** When the last successful refresh finished, so the minimum-gap cooldown is measured from real work. */
  let lastRefreshFinishedAt = 0
  /** True once a Full Scan has run, so the very first refresh (which is `fresh=false`) is still full. */
  let hasScannedFull = false
  /** True once the cold-start deep-window edge backfill has run; not keyed on the storage being empty. */
  let hasBackfilledEdges = false
  /** Per-edge consecutive full-scan misses, used by the memory-only dirty-edge reaper. */
  let dirtyEdgeMisses = new Map<string, number>()
  /** `bot list` is near-static metadata: cache it for a few minutes (see `loadBots`). */
  let botListCache: { at: number; bots: RawBot[]; config: string } | null = null
  /** The todo picker's slim project list and when it was read (five-minute TTL, see `loadProjects`). */
  let projectListCache: { at: number; projects: ProjectOption[] } | null = null
  /** The projects last loaded, carried on every snapshot built before the next refresh. */
  let lastProjects: ProjectOption[] = []
  /** The canonical content signature of the last snapshot actually posted, for push dedup. */
  let lastPublishedSignature: string | null = null
  /** The signature of `lastSnapshot`, kept strictly 1:1 so a heartbeat never reports a stale one. */
  let lastSnapshotSignature: string | null = null
  /** The last (text, tooltip, tone) posted to the status bar, to skip an identical re-call. */
  let lastStatusBarSignature: string | null = null
  /** When the board was last opened, so the workspace change it causes is not double-counted. */
  let lastBoardOpenAt = 0
  /** The board workspace id last resolved, so a reopen skips `workspace.list` entirely. */
  let boardWorkspaceCache: {
    workspaceId: string
    relativePath: string
    boardFilePath: string
    projectId: string | null
  } | null = null
  /** A workspace change before this time is the jump/open we just caused, not a person switching. */
  let suppressWorkspaceChangeUntil = 0
  /** In-flight card jumps, so a double click resolves to the same promise instead of a second CLI. */
  const openingNodes = new Map<string, Promise<boolean>>()

  let cli: OrcaCli | null = deps.cli ?? null
  let cliSelector = settings.orcaCli

  const getCli = (): OrcaCli => {
    if (deps.cli) return deps.cli
    if (!cli || cliSelector !== settings.orcaCli) {
      cliSelector = settings.orcaCli
      cli = createOrcaCli({
        orcaCli: settings.orcaCli,
        env,
        onWarning: (message) => noteWarning(message),
        onLog: (message) => orca.log(`task-flow: ${message}`),
      })
    }
    return cli!
  }
  /** Notification subject/body redaction shared by every decision handoff (ask/answer/reason). */
  const redactHandoffNotification = <T extends { subject: string; body: string }>(input: T): T => ({
    ...input,
    subject: redactSensitiveText(input.subject),
    body: redactSensitiveText(input.body),
  })

  const PERMANENT_DELIVERY_CODES_FOR_RUNTIME = new Set([
    'session_caller_not_live',
    'bot_chat_not_found',
    'session_caller_unknown',
    'session_caller_provider_id',
    'session_caller_host_boundary',
    'session_caller_terminal_agent',
  ])
  const mutationRequestIdFromError = (errorObject: CliErrorEnvelope | undefined): string => {
    const data = errorObject?.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) return ''
    const record = data as Record<string, unknown>
    const direct = record.orchestrationRequestId
    if (typeof direct === 'string' && direct.trim().length > 0 && direct.trim().length <= 128) {
      return direct.trim()
    }
    const recovery = record.recovery
    if (recovery && typeof recovery === 'object' && !Array.isArray(recovery)) {
      const nested = (recovery as Record<string, unknown>).orchestrationRequestId
      if (typeof nested === 'string' && nested.trim().length > 0 && nested.trim().length <= 128) {
        return nested.trim()
      }
    }
    return ''
  }
  const mutationFailureCode = (result: {
    errorCode?: string | null
    errorObject?: CliErrorEnvelope | null
  }): string =>
    String(result.errorCode ?? result.errorObject?.code ?? '').trim().toLowerCase()
  const isUnknownMutationFailure = (result: HandoffResult): boolean => {
    const code = mutationFailureCode(result)
    // Permanent failures are definitive: never run request-show or replay them.
    if (PERMANENT_DELIVERY_CODES_FOR_RUNTIME.has(code)) return false
    if (
      [
        'runtime_unavailable',
        'remote_runtime_unavailable',
        'runtime_timeout',
        'invalid_runtime_response',
        'delivery_in_progress',
        'operation_unknown',
        'timeout',
        'timed_out',
        'request_timeout',
        'etimedout',
        'transport_error',
        'network_error',
      ].includes(code)
    ) {
      return true
    }
    const data = result.errorObject?.data
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const record = data as Record<string, unknown>
      const recovery = record.recovery
      if (recovery && typeof recovery === 'object' && !Array.isArray(recovery)) {
        const disposition = String((recovery as Record<string, unknown>).disposition ?? '').toLowerCase()
        if (disposition === 'outcome_unknown' || disposition === 'in_progress') return true
      }
    }
    // A local process timeout can arrive as a bare message with no structured code.
    const message = `${result.message ?? ''}\n${result.errorObject?.message ?? ''}`.toLowerCase()
    return /\btimed?\s*out\b|\btimeout\b|\betimedout\b|\baborted\b|socket hang up|econnreset|连接超时|超时/.test(
      message,
    )
  }
  const requestShowStateOf = async (requestId: string): Promise<string | null> => {
    const client = getCli()
    if (typeof client.orchestrationRequestShow !== 'function') return null
    try {
      const shown = await client.orchestrationRequestShow(requestId)
      if (!shown.ok) return null
      return (shown.state ?? '').trim().toLowerCase()
    } catch {
      return null
    }
  }
  const shortFingerprint = (parts: unknown): string =>
    createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40)
  const handoffRequestFingerprint = (input: HandoffInput): string =>
    shortFingerprint({
      kind: 'handoff',
      bot: input.bot,
      chat: input.chat ?? '',
      subject: input.subject,
      body: input.body,
      type: input.type ?? 'handoff',
      payload: input.payload ?? null,
      taskId: input.taskId ?? '',
      dispatchId: input.dispatchId ?? '',
      outcome: input.outcome ?? '',
    })
  const persistShardConfirmed = async (shards: readonly StorageShard[]): Promise<boolean> => {
    await persist(shards)
    return storageReady && !disposed && shards.every((shard) => !pendingRetryShards.has(shard))
  }
  const persistPendingMutationRequests = async (): Promise<boolean> => {
    const rows = trimPendingMutationRequests([...pendingMutationRequests.values()])
    const next: StoredState = { ...stored }
    if (rows.length > 0) next.pendingRequests = rows
    else delete next.pendingRequests
    stored = next
    return await persistShardConfirmed(['cards'])
  }
  const restorePendingMutationRows = (): void => {
    const rows = trimPendingMutationRequests([...pendingMutationRequests.values()])
    if (rows.length > 0) stored = { ...stored, pendingRequests: rows }
    else {
      const next: StoredState = { ...stored }
      delete next.pendingRequests
      stored = next
    }
  }
  /**
   * Capacity recovery only removes entries the host positively answered `failed` for; completed or
   * absent receipts stay because dropping them would let a retry mint a fresh UUID and double-send.
   */
  const pruneFinalizedPendingMutationRequests = async (): Promise<void> => {
    let changed = false
    for (const [key, entry] of [...pendingMutationRequests.entries()]) {
      const state = await requestShowStateOf(entry.requestId)
      if (state === 'failed') {
        pendingMutationRequests.delete(key)
        changed = true
      }
    }
    if (changed) await persistPendingMutationRequests()
  }
  const rememberPendingMutationRequest = async (
    operation: string,
    fingerprint: string,
    requestId: string,
    decisionId?: string,
    notification?: PendingNotification,
  ): Promise<boolean> => {
    const key = pendingMutationKey(operation, fingerprint)
    const previous = pendingMutationRequests.get(key)
    if (!previous && pendingMutationRequests.size >= MAX_PENDING_MUTATION_REQUESTS) {
      await pruneFinalizedPendingMutationRequests()
      if (pendingMutationRequests.size >= MAX_PENDING_MUTATION_REQUESTS) {
        throw new PendingMutationCapacityError()
      }
    }
    const normalizedDecision = decisionId?.trim() || previous?.decisionId
    // The first persisted notification is authoritative: a retry after a restart must keep sending
    // the original redacted params even if display fields (e.g. sourceBot) changed meanwhile.
    const normalizedNotification = previous?.notification ?? sanitizePendingNotification(notification)
    const unchanged =
      previous !== undefined &&
      previous.operation === operation &&
      previous.fingerprint === fingerprint &&
      previous.requestId === requestId &&
      previous.decisionId === normalizedDecision &&
      JSON.stringify(previous.notification ?? null) === JSON.stringify(normalizedNotification ?? null)
    const nextRow: PendingMutationRequest = {
      operation,
      fingerprint,
      requestId,
      ...(normalizedDecision ? { decisionId: normalizedDecision } : {}),
      ...(normalizedNotification ? { notification: normalizedNotification } : {}),
      updatedAt: unchanged ? previous.updatedAt : now(),
    }
    const candidateMap = new Map(pendingMutationRequests)
    candidateMap.delete(key)
    candidateMap.set(key, nextRow)
    const fitted = fitCardsShardToBudget(stored.cards, stored.todos, [...candidateMap.values()])
    if (fitted.bytes > MAX_CARDS_SHARD_BYTES) {
      // Fail closed before mutating memory/storage: never evict an unresolved row or leave a placeholder.
      throw new PendingMutationBudgetError()
    }
    pendingMutationRequests.delete(key)
    pendingMutationRequests.set(key, nextRow)
    const rollback = (): void => {
      if (previous) pendingMutationRequests.set(key, previous)
      else pendingMutationRequests.delete(key)
      restorePendingMutationRows()
    }
    let persisted = false
    try {
      persisted = await persistPendingMutationRequests()
    } catch (error) {
      rollback()
      throw error
    }
    if (!persisted) {
      rollback()
      return false
    }
    return true
  }
  const clearPendingMutationRequestByKey = async (key: string): Promise<boolean> => {
    const previous = pendingMutationRequests.get(key)
    if (!previous) return true
    pendingMutationRequests.delete(key)
    const persisted = await persistPendingMutationRequests()
    if (!persisted) {
      // The clear did not reach storage: keep the original pending id alive in memory too.
      if (!pendingMutationRequests.has(key)) pendingMutationRequests.set(key, previous)
      restorePendingMutationRows()
      return false
    }
    return true
  }
  const clearPendingMutationRequest = async (operation: string, fingerprint: string): Promise<boolean> =>
    await clearPendingMutationRequestByKey(pendingMutationKey(operation, fingerprint))

  /**
   * Sends one handoff with a stable request id keyed by operation + request fingerprint. The pending
   * row is persisted BEFORE the host call; an unknown outcome keeps the original id across retries and
   * restarts and never mints a fresh id; a completed or pending host receipt is only replayed
   * idempotently with the same request identity. Callers with a business write pass `deferClear` and
   * clear only after that write is confirmed persisted.
   */
  const sendHandoffReliable = async (
    input: HandoffInput,
    options?: {
      requestId?: string
      onRequestId?: (requestId: string) => void
      operation?: string
      fingerprint?: string
      decisionId?: string
      /** Persist the exact redacted handoff params and reuse them verbatim on retries/restarts. */
      persistNotification?: boolean
      deferClear?: boolean
      /** Final async re-check right before every host send attempt (after probes/persist). */
      beforeAttempt?: () => Promise<boolean> | boolean
    },
  ): Promise<
    HandoffResult & {
      requestId?: string
      hostRequestId?: string
      pendingKey?: string
      hostAttempted?: boolean
    }
  > => {
    const client = getCli()
    const operation = options?.operation ?? 'handoff'
    const fingerprint = options?.fingerprint ?? handoffRequestFingerprint(input)
    const key = pendingMutationKey(operation, fingerprint)
    const pending = pendingMutationRequests.get(key)
    const supplied = (options?.requestId ?? input.requestId ?? '').trim()
    let requestId =
      pending?.requestId ??
      (supplied.length > 0 && supplied.length <= 128 ? supplied : randomUUID())
    const decisionId = pending?.decisionId ?? options?.decisionId
    let notification = pending?.notification
    if (!notification && options?.persistNotification) {
      const candidate = sanitizePendingNotification(
        redactPendingNotification({
          bot: input.bot,
          chat: input.chat ?? '',
          subject: input.subject,
          body: input.body,
          type: input.type ?? 'handoff',
          payload: input.payload ?? '',
        }),
      )
      if (!candidate) {
        const message = '决策通知参数超限（超过单条持久化上限），已拒绝发送'
        orca.log(`task-flow: ${message}`)
        return { ok: false, message, errorCode: 'pending_notification_too_large' }
      }
      notification = candidate
    }
    if (options?.persistNotification && !notification) {
      const message = '决策通知缺少可安全持久化的发送参数，已拒绝发送'
      orca.log(`task-flow: ${message}`)
      return { ok: false, message, errorCode: 'pending_notification_invalid' }
    }
    // The persisted notification is the single source of truth for both storage and the host call:
    // never fall back to the raw unredacted input after a redaction/size failure.
    const hadPendingBefore = pendingMutationRequests.has(key)
    const effectiveInput: HandoffInput = notification
      ? {
          ...input,
          bot: notification.bot,
          chat: notification.chat,
          subject: notification.subject,
          body: notification.body,
          type: notification.type as HandoffInput['type'],
          payload: notification.payload,
        }
      : input
    try {
      const persisted = await rememberPendingMutationRequest(
        operation,
        fingerprint,
        requestId,
        decisionId,
        notification,
      )
      if (!persisted) {
        return {
          ok: false,
          message: '待确认投递请求无法落盘，已取消发送',
          errorCode: 'pending_persist_failed',
        }
      }
    } catch (error) {
      if (error instanceof PendingMutationCapacityError) {
        const message = '待确认投递请求已达上限（64），已拒绝新增并取消发送'
        orca.log(`task-flow: ${message}`)
        return { ok: false, message, errorCode: 'pending_limit' }
      }
      if (error instanceof PendingMutationBudgetError) {
        const message = '待确认投递请求超限（超出 cards 分片 256 KiB 预算），已拒绝新增并取消发送'
        orca.log(`task-flow: ${message}`)
        return { ok: false, message, errorCode: 'pending_budget' }
      }
      throw error
    }
    const canAttempt = async (): Promise<boolean> => {
      if (!options?.beforeAttempt) return true
      try {
        return (await options.beforeAttempt()) === true
      } catch {
        return false
      }
    }
    const attempt = async (id: string): Promise<HandoffResult> => {
      if (!(await canAttempt())) {
        return { ok: false, message: '发送前复核未通过，已取消发送', errorCode: 'cycle_changed' }
      }
      return await client.sendHandoff({ ...effectiveInput, requestId: id })
    }
    const extractHostRequestId = (value: HandoffResult): string => {
      const record = value as HandoffResult & { requestId?: unknown; hostRequestId?: unknown }
      const raw = typeof record.hostRequestId === 'string' ? record.hostRequestId : record.requestId
      return typeof raw === 'string' ? raw.trim() : ''
    }
    const finalizeSuccess = async (
      value: HandoffResult,
      id: string,
    ): Promise<
      HandoffResult & {
        requestId?: string
        hostRequestId?: string
        pendingKey?: string
        hostAttempted?: boolean
      }
    > => {
      const hostRequestId = extractHostRequestId(value)
      if (!options?.deferClear) await clearPendingMutationRequestByKey(key)
      options?.onRequestId?.(id)
      return {
        ...value,
        requestId: id,
        ...(hostRequestId ? { hostRequestId } : {}),
        pendingKey: key,
      }
    }
    const result = await attempt(requestId)
    if (result.ok) return await finalizeSuccess(result, requestId)
    if (mutationFailureCode(result) === 'cycle_changed') {
      // This attempt never reached the host. Only release a pending row created by this call; an
      // older unknown row must stay pinned to its original request id.
      if (!hadPendingBefore) await clearPendingMutationRequestByKey(key)
      return { ...result, requestId, pendingKey: key, hostAttempted: false }
    }
    if (mutationFailureCode(result) === 'request_mismatch') {
      // A payload mismatch is not proof the original request never landed: never delete the pending
      // row (that would mint a fresh UUID and double-send); keep the original params for a safe retry.
      await rememberPendingMutationRequest(operation, fingerprint, requestId, decisionId, notification)
      return { ...result, requestId, pendingKey: key }
    }
    if (!isUnknownMutationFailure(result)) {
      await clearPendingMutationRequestByKey(key)
      return result
    }
    const reported = mutationRequestIdFromError(result.errorObject)
    if (reported && reported !== requestId) {
      requestId = reported
      await rememberPendingMutationRequest(operation, fingerprint, requestId, decisionId, notification)
    }
    const state = await requestShowStateOf(requestId)
    if (state === 'completed' || state === 'pending') {
      const replay = await attempt(requestId)
      if (replay.ok) return await finalizeSuccess(replay, requestId)
      if (mutationFailureCode(replay) === 'cycle_changed') {
        // The first attempt already reached the host (timeout/unknown) before this replay was
        // aborted, so it must stay an unknown outcome that preserves the original reservation.
        return { ...replay, requestId, pendingKey: key, hostAttempted: true }
      }
      if (mutationFailureCode(replay) === 'request_mismatch') {
        // Keep the original pending row and stop replaying automatically on a host payload mismatch.
        await rememberPendingMutationRequest(operation, fingerprint, requestId, decisionId, notification)
        return { ...replay, requestId, pendingKey: key }
      }
      if (!isUnknownMutationFailure(replay)) {
        await clearPendingMutationRequestByKey(key)
        return { ...replay, requestId, pendingKey: key }
      }
      const replayReported = mutationRequestIdFromError(replay.errorObject)
      if (replayReported && replayReported !== requestId) {
        requestId = replayReported
        await rememberPendingMutationRequest(operation, fingerprint, requestId, decisionId, notification)
      }
      return { ...replay, requestId, pendingKey: key }
    }
    // `absent` / a failed lookup cannot prove the host did not execute: keep the original id.
    return { ...result, requestId, pendingKey: key }
  }

  const workerMutationWithRequestId = async <T extends { ok?: boolean }>(
    operation: 'worker-stop' | 'worker-release' | 'worker-abandon',
    dispatchId: string,
    call: (requestId: string) => Promise<T>,
    isSuccess: (result: T) => boolean,
    isUnknownOutcome?: (result: T) => boolean,
  ): Promise<T> => {
    const fingerprint = shortFingerprint([operation, dispatchId])
    const key = pendingMutationKey(operation, fingerprint)
    const pending = pendingMutationRequests.get(key)
    const requestId = pending?.requestId ?? randomUUID()
    const failedPending = (message: string): T =>
      operation === 'worker-release'
        ? ({ ok: false, state: 'error', error: message } as unknown as T)
        : (false as unknown as T)
    try {
      const persisted = await rememberPendingMutationRequest(operation, fingerprint, requestId)
      if (!persisted) return failedPending('待确认投递请求无法落盘，已取消发送')
    } catch (error) {
      if (error instanceof PendingMutationCapacityError) {
        return failedPending('待确认投递请求已达上限（64），已拒绝新增并取消发送')
      }
      if (error instanceof PendingMutationBudgetError) {
        return failedPending('待确认投递请求超限（超出 cards 分片 256 KiB 预算），已拒绝新增并取消发送')
      }
      throw error
    }
    const first = await call(requestId)
    if (isSuccess(first)) {
      await clearPendingMutationRequestByKey(key)
      return first
    }
    const firstCode = mutationFailureCode(first as { errorCode?: string | null; errorObject?: CliErrorEnvelope | null })
    if (PERMANENT_DELIVERY_CODES_FOR_RUNTIME.has(firstCode)) {
      await clearPendingMutationRequestByKey(key)
      return first
    }
    if (!(isUnknownOutcome?.(first) ?? false)) {
      await clearPendingMutationRequestByKey(key)
      return first
    }
    const errorObject = (first as { errorObject?: CliErrorEnvelope }).errorObject
    const reported = mutationRequestIdFromError(errorObject)
    const activeId = reported || requestId
    if (activeId !== requestId) {
      await rememberPendingMutationRequest(operation, fingerprint, activeId)
    }
    const state = await requestShowStateOf(activeId)
    if (state === 'completed' || state === 'pending') {
      const replay = await call(activeId)
      if (isSuccess(replay)) {
        await clearPendingMutationRequestByKey(key)
        return replay
      }
      if (!(isUnknownOutcome?.(replay) ?? false)) {
        await clearPendingMutationRequestByKey(key)
      }
      return replay
    }
    return first
  }

  const AGENT_WAIT_FOLLOWUP_TIMEOUT_SECONDS = 1
  const MAX_AGENT_WAIT_FOLLOWUPS = 200
  const MAX_AGENT_WAIT_IN_FLIGHT = 4
  type AgentWaitConsumerState = {
    requestId: string
    chatId: string | null
    status: string | null
    outcome: string | null
    stage: string | null
    blockedOn: string | null
    reason: string | null
    ok: boolean
    updatedAt: number
  }
  const agentWaitStatesByChat = new Map<string, AgentWaitConsumerState>()
  const agentWaitCurrentRequestByChat = new Map<string, string>()
  const agentWaitWarningByChat = new Map<string, string>()
  const agentWaitFollowUpInFlight = new Map<string, string>()
  const clearAgentWaitWarning = (chatKey: string): void => {
    const previous = agentWaitWarningByChat.get(chatKey)
    if (!previous) return
    agentWaitWarningByChat.delete(chatKey)
    const index = warnings.indexOf(previous)
    if (index >= 0) warnings.splice(index, 1)
  }
  type AgentWaitFollowUpTask = { id: string; chatKey: string; normalizedChat: string }
  const agentWaitFollowUpQueue: AgentWaitFollowUpTask[] = []
  const queueAgentWaitFollowUp = (task: AgentWaitFollowUpTask): void => {
    if (agentWaitFollowUpQueue.length >= MAX_AGENT_WAIT_FOLLOWUPS) {
      orca.log(`task-flow: agent wait ${task.id} 跳过（等待队列已满）`)
      if (agentWaitCurrentRequestByChat.get(task.chatKey) === task.id) {
        agentWaitCurrentRequestByChat.delete(task.chatKey)
      }
      return
    }
    agentWaitFollowUpQueue.push(task)
  }
  const startAgentWaitFollowUp = (task: AgentWaitFollowUpTask): void => {
    const { id, chatKey, normalizedChat } = task
    agentWaitFollowUpInFlight.set(id, chatKey)
    const client = getCli()
    void (async () => {
      try {
        const result = await client.agentWait(id, { timeout: AGENT_WAIT_FOLLOWUP_TIMEOUT_SECONDS })
        // A newer send for the same chat superseded this request: ignore its late result.
        if (agentWaitCurrentRequestByChat.get(chatKey) !== id) return
        const entry: AgentWaitConsumerState = {
          requestId: id,
          chatId: normalizedChat.length > 0 ? normalizedChat : null,
          status: result.status ?? null,
          outcome: result.outcome ?? null,
          stage: result.stage ?? null,
          blockedOn: result.blockedOn ?? null,
          reason: result.reason ?? null,
          ok: result.ok,
          updatedAt: now(),
        }
        agentWaitStatesByChat.delete(chatKey)
        agentWaitStatesByChat.set(chatKey, entry)
        while (agentWaitStatesByChat.size > MAX_AGENT_WAIT_FOLLOWUPS) {
          const oldest = agentWaitStatesByChat.keys().next().value as string | undefined
          if (oldest === undefined) break
          agentWaitStatesByChat.delete(oldest)
          agentWaitCurrentRequestByChat.delete(oldest)
          clearAgentWaitWarning(oldest)
        }
        const silentUnknown =
          entry.status === 'unproven' ||
          (entry.reason ?? '').toLowerCase().replace(/[\s-]+/g, '_') === 'receipt_unavailable'
        const incomplete =
          !silentUnknown &&
          (result.ok !== true ||
            Boolean(entry.blockedOn) ||
            entry.status === 'timed_out' ||
            entry.status === 'refused' ||
            entry.status === 'fenced')
        if (incomplete) {
          const label = normalizedChat.length > 0 ? `会话 ${normalizedChat} 的` : ''
          const warning = sanitizeReasonText(
            `task-flow: ${label}Agent 等待未完成（status=${entry.status ?? 'unknown'}${
              entry.stage ? ` stage=${entry.stage}` : ''
            }${entry.blockedOn ? ` blockedOn=${entry.blockedOn}` : ''}${
              entry.reason ? ` reason=${entry.reason}` : ''
            }）`,
          )
          clearAgentWaitWarning(chatKey)
          agentWaitWarningByChat.set(chatKey, warning)
          noteWarning(warning)
        } else {
          clearAgentWaitWarning(chatKey)
        }
        orca.log(
          `task-flow: agent wait ${id} status=${entry.status ?? 'unknown'}${
            entry.outcome ? ` outcome=${entry.outcome}` : ''
          }${entry.stage ? ` stage=${entry.stage}` : ''}${
            entry.blockedOn ? ` blockedOn=${entry.blockedOn}` : ''
          }${entry.reason ? ` reason=${entry.reason}` : ''}`,
        )
      } catch {
        // Background follow-up is strictly best-effort and must never surface as a poll failure.
        // A thrown wait left no state row: drop its current-request pointer so it cannot pin the chat.
        const currentState = agentWaitStatesByChat.get(chatKey)
        if (agentWaitCurrentRequestByChat.get(chatKey) === id && currentState?.requestId !== id) {
          agentWaitCurrentRequestByChat.delete(chatKey)
        }
      } finally {
        agentWaitFollowUpInFlight.delete(id)
        while (agentWaitFollowUpInFlight.size < MAX_AGENT_WAIT_IN_FLIGHT && agentWaitFollowUpQueue.length > 0) {
          const next = agentWaitFollowUpQueue.shift() as AgentWaitFollowUpTask
          if (agentWaitCurrentRequestByChat.get(next.chatKey) !== next.id) continue
          startAgentWaitFollowUp(next)
        }
      }
    })()
  }
  const scheduleAgentWaitFollowUp = (requestId: string, chatId?: string | null): void => {
    const id = (requestId ?? '').trim()
    if (id.length === 0) return
    const normalizedChat = normalizeSessionId(chatId ?? '') ?? (chatId ?? '').trim().toLowerCase()
    const chatKey = normalizedChat.length > 0 ? `chat:${normalizedChat}` : `request:${id}`
    if (agentWaitCurrentRequestByChat.get(chatKey) === id && agentWaitStatesByChat.has(chatKey)) return
    if (agentWaitFollowUpInFlight.has(id)) return
    if (agentWaitFollowUpQueue.some((task) => task.id === id)) return
    const client = getCli()
    if (typeof client.agentWait !== 'function') return
    if (agentWaitCurrentRequestByChat.get(chatKey) !== id) clearAgentWaitWarning(chatKey)
    agentWaitCurrentRequestByChat.set(chatKey, id)
    const task: AgentWaitFollowUpTask = { id, chatKey, normalizedChat }
    if (agentWaitFollowUpInFlight.size >= MAX_AGENT_WAIT_IN_FLIGHT) {
      queueAgentWaitFollowUp(task)
      return
    }
    startAgentWaitFollowUp(task)
  }

  /**
   * A later natural settled/success turn for the same chat retires a stale timed_out warning without
   * needing another send. The settled stamp must be at or after the timed_out observation.
   */
  const reconcileAgentWaitSettlements = (chatsByBot: Record<string, RawChat[]>): void => {
    if (agentWaitStatesByChat.size === 0 && agentWaitWarningByChat.size === 0) return
    const chatById = new Map<string, RawChat>()
    for (const chats of Object.values(chatsByBot)) {
      for (const chat of chats) {
        const id = normalizeSessionId(chat.id) ?? chat.id.toLowerCase()
        if (id) chatById.set(id, chat)
      }
    }
    for (const [chatKey, entry] of [...agentWaitStatesByChat.entries()]) {
      if (entry.status !== 'timed_out') continue
      const chatId = entry.chatId ?? chatKey.replace(/^chat:/, '')
      const lastTurn = chatById.get(chatId)?.lastTurn
      if (!lastTurn || lastTurn.state !== 'settled') continue
      if (lastTurn.outcome === 'failure' || lastTurn.outcome === 'cancellation') continue
      if (typeof lastTurn.at !== 'number' || !Number.isFinite(lastTurn.at) || lastTurn.at < entry.updatedAt) continue
      agentWaitStatesByChat.delete(chatKey)
      if (agentWaitCurrentRequestByChat.get(chatKey) === entry.requestId) {
        agentWaitCurrentRequestByChat.delete(chatKey)
      }
      clearAgentWaitWarning(chatKey)
    }
  }

  const noteWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }

  /** Keeps `orchestratorOwnTerminals` truly bounded: FIFO (Set insertion order) drops the oldest ids. */
  const trimOrchestratorOwnTerminalsToCap = (): void => {
    while (orchestratorOwnTerminals.size > MAX_ORCHESTRATOR_OWN_TERMINALS) {
      const oldest = orchestratorOwnTerminals.values().next().value as string | undefined
      if (oldest === undefined) break
      orchestratorOwnTerminals.delete(oldest)
      orchestratorOwnTerminalAt.delete(oldest)
    }
  }

  /** Folds a terminal, pane or session handle to the bare lowercase id the hook compares on. */
  const noteOrchestratorTerminal = (handle: string | null | undefined): void => {
    const id = normalizeSessionId(handle)
    if (!id) return
    orchestratorOwnTerminals.add(id)
    orchestratorOwnTerminalAt.set(id, now())
    trimOrchestratorOwnTerminalsToCap()
  }

  /**
   * Drops the terminals cached for a previous orchestrator bot. Called the moment the setting
   * changes, so a cleared or switched `orchestratorBot` never keeps gating on stale ids until the
   * next poll's `agents.list` refills the set.
   */
  const forgetOrchestratorTerminals = (orchestratorBot: string): void => {
    if (orchestratorOwnTerminalsFor === orchestratorBot) return
    orchestratorOwnTerminals.clear()
    orchestratorOwnTerminalAt.clear()
    orchestratorOwnTerminalsFor = orchestratorBot
  }

  /**
   * Trims the long-lived own-terminal cache on a full scan. An id still present in the current
   * agents/chats snapshot is kept; an event-only id gets a grace window so it can never be dropped
   * before the poll that observes it; everything else is pruned. The FIFO hard cap then guarantees
   * the set never grows beyond MAX_ORCHESTRATOR_OWN_TERMINALS.
   */
  const pruneOrchestratorOwnTerminals = (active: ReadonlySet<string>): void => {
    const at = now()
    for (const id of [...orchestratorOwnTerminals]) {
      if (active.has(id)) continue
      const seenAt = orchestratorOwnTerminalAt.get(id) ?? 0
      if (at - seenAt < ORCHESTRATOR_OWN_TERMINAL_GRACE_MS) continue
      orchestratorOwnTerminals.delete(id)
      orchestratorOwnTerminalAt.delete(id)
    }
    trimOrchestratorOwnTerminalsToCap()
  }

  const isOrchestratorWorkspace = (workspaceId: string | null | undefined): boolean => {
    const id = (workspaceId ?? '').trim().toLowerCase()
    if (id.length === 0) return false
    for (const candidate of lastOrchestratorWorkspaceIds) {
      if (candidate === id || candidate.endsWith(`::${id}`)) return true
    }
    return false
  }

  /**
   * Whether a prompt's terminal belongs to the orchestrator itself, in either id form. The live
   * `orchestratorOwnTerminals` set counts too: an `agent.status.changed` event lands there at once,
   * so the guard holds inside the 800ms debounce window, before any poll rebuilds the snapshot.
   */
  const isOrchestratorOwnTerminal = (handle: string | null | undefined): boolean => {
    const id = normalizeSessionId(handle)
    if (!id) return false
    if (orchestratorOwnTerminals.has(id)) return true
    return lastOrchestratorTerminalIds.has(id) || lastOrchestratorTerminalIds.has(`orca_session_id:${id}`)
  }

  /** Whether two Orca workspace ids name the same workspace (`wt-id::/path` vs the bare id). */
  const sameWorkspaceId = (left: string, right: string): boolean => {
    const a = left.trim().toLowerCase()
    const b = right.trim().toLowerCase()
    if (a.length === 0 || b.length === 0) return false
    return a === b || a.endsWith(`::${b}`) || b.endsWith(`::${a}`)
  }

  /**
   * Consumes the one-shot grace `focusNode` set: true when this workspace change is a landing the
   * jump can have caused, so the selection it applied must survive. Any switch after the window (or
   * a switch back to the workspace we were already on) returns false so the board follows again.
   */
  const spareJumpWorkspace = (workspaceId: string): boolean => {
    if (now() >= keepHighlightUntil) {
      keepHighlightUntil = 0
      return false
    }
    const origin = keepHighlightOriginWorkspaceId
    keepHighlightUntil = 0
    keepHighlightOriginWorkspaceId = null
    if (origin !== null && sameWorkspaceId(workspaceId, origin)) return false
    return true
  }

  const boardActive = (): boolean => now() - lastBoardRequestAt < BOARD_ACTIVE_MS

  /** Whitelisted, non-diagnostic error categories used in user-visible storage warnings. */
  const storageErrorCategory = (error: unknown): string => {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code ?? '')
        : ''
    const name = error instanceof Error ? error.name : ''
    const message = error instanceof Error ? error.message : String(error ?? '')
    const combined = `${code} ${name} ${message}`
    if (/ETIMEDOUT|TIMEOUT|timed?\s*out/i.test(combined)) return 'timeout'
    if (/ENOSPC|QUOTA|quota/i.test(combined)) return 'quota'
    if (/EACCES|EPERM|EBUSY|ENOTFOUND|ECONN|unavailable|locked|busy/i.test(combined)) return 'unavailable'
    return 'storage_error'
  }

  const recordPersistFailure = (shard: StorageShard, error: unknown): void => {
    pendingRetryShards.add(shard)
    const category = storageErrorCategory(error)
    lastPersistError = `${shard} 分片保存未完成（${category}）`
    orca.log(`task-flow: 状态分片 ${shard} 保存未完成（${category}），将自动重试`)
  }

  const recordLegacyDeleteFailure = (error: unknown): void => {
    const category = storageErrorCategory(error)
    lastPersistError = `legacy 分片删除未完成（${category}）`
    orca.log(`task-flow: 旧版单一存储键删除未完成（${category}），将自动重试`)
  }

  const recordLoadFailure = (shard: StorageShard | 'legacy', error: unknown): void => {
    const category = storageErrorCategory(error)
    lastPersistError = `${shard} 分片读取未完成（${category}）`
    orca.log(`task-flow: 状态分片 ${shard} 读取未完成（${category}），将自动重试`)
  }

  const shardPayload = (snapshot: StoredState, shard: StorageShard): unknown => {
    switch (shard) {
      case 'meta':
        return {
          schemaVersion: 2,
          onboardingOpened: snapshot.onboardingOpened === true,
          ...(migratedFromLegacyAt !== undefined ? { migratedFromLegacyAt } : {}),
        }
      case 'cards': {
        const rows =
          snapshot.pendingRequests && snapshot.pendingRequests.length > 0
            ? trimPendingMutationRequests(snapshot.pendingRequests)
            : []
        const fitted = fitCardsShardToBudget(snapshot.cards, snapshot.todos, rows)
        return {
          cards: fitted.cards,
          todos: snapshot.todos,
          ...(rows.length > 0 ? { pendingRequests: rows } : {}),
        }
      }
      case 'bindings':
        return trimBindings(snapshot.bindings)
      case 'edges':
        return trimDiscoveredEdges(snapshot.discoveredEdges ?? [], now())
      case 'watchdog':
        return snapshot.watchdog
      case 'decisions':
        return trimDecisions(snapshot.decisions, now())
    }
  }

  const writeShard = async (snapshot: StoredState, shard: StorageShard): Promise<void> => {
    const result = (await orca.storage.set(
      STORAGE_SHARD_KEYS[shard],
      shardPayload(snapshot, shard) as never,
    )) as unknown
    if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
      throw new Error('storage rejected write with ok:false')
    }
  }

  const readStorageValue = async (
    key: string,
  ): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> => {
    try {
      const value = await orca.storage.get(key)
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        (value as { ok?: unknown }).ok === false
      ) {
        return { ok: false, error: value }
      }
      return { ok: true, value }
    } catch (error) {
      return { ok: false, error }
    }
  }

  const requestLegacyDelete = async (): Promise<{ ok: true } | { ok: false; error: unknown }> => {
    try {
      if (typeof orca.storage.delete === 'function') {
        const result = (await orca.storage.delete(LEGACY_STORAGE_KEY)) as unknown
        if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
          throw new Error('storage rejected delete with ok:false')
        }
      }
      return { ok: true }
    } catch (error) {
      return { ok: false, error }
    }
  }

  const deleteLegacyStorageKey = async (): Promise<boolean> => {
    const result = await requestLegacyDelete()
    if (!result.ok) {
      pendingLegacyDelete = true
      recordLegacyDeleteFailure(result.error)
      return false
    }
    pendingLegacyDelete = false
    return true
  }

  /**
   * Writes ONLY the dirty / previously failed shards (plus uncommitted migration shards), serialized
   * on `persistChain`. Any thrown error or `{ ok: false }` keeps the legacy key and meta unwritten,
   * records a closed redacted warning, and retries on later persists / snapshot rounds.
   */
  const persist = async (
    dirtyKeys?: readonly StorageShard[],
    options?: { bypassLoadGate?: boolean },
  ): Promise<void> => {
    // The initial load (including migration) writes through the explicit bypass; every external
    // caller waits for the same load promise and refuses to write until reads succeeded.
    if (!options?.bypassLoadGate) {
      if (!loadPromiseResolved) {
        if (!(await awaitLoadReady())) return
      } else if (disposed) {
        return
      }
    }
    if (!storageReady) return
    const snapshot = stored
    const explicit = new Set<StorageShard>(dirtyKeys ?? ALL_SHARDS)
    const watchdogJson = JSON.stringify(snapshot.watchdog)
    const run = persistChain.then(async () => {
      try {
        let failedInRun = false
        for (const shard of DATA_SHARDS) {
          const target =
            explicit.has(shard) ||
            pendingRetryShards.has(shard) ||
            (legacyMigrationPending && migrationPendingShards.has(shard))
          if (!target) continue
          try {
            await writeShard(snapshot, shard)
            pendingRetryShards.delete(shard)
            if (shard === 'watchdog') lastPersistedWatchdogJson = watchdogJson
            if (legacyMigrationPending) migrationPendingShards.delete(shard)
          } catch (error) {
            failedInRun = true
            recordPersistFailure(shard, error)
          }
        }
        const wantMeta =
          explicit.has('meta') || !metaWritten || pendingRetryShards.has('meta')
        const metaBlockedByMigration = legacyMigrationPending && migrationPendingShards.size > 0
        // Never commit meta before every migration shard succeeded. For a fresh install too, only
        // commit meta after this round's data shards all landed so a failed write cannot hide data.
        const canWriteMeta = wantMeta && !metaBlockedByMigration && !failedInRun
        if (canWriteMeta) {
          try {
            await writeShard(snapshot, 'meta')
            metaWritten = true
            pendingRetryShards.delete('meta')
          } catch (error) {
            failedInRun = true
            recordPersistFailure('meta', error)
          }
        } else if (wantMeta) {
          // A deferred explicit meta request (e.g. cards failed in the same batch) must stay marked
          // dirty until a later round actually writes it.
          pendingRetryShards.add('meta')
        }
        if (
          legacyMigrationPending &&
          migrationPendingShards.size === 0 &&
          metaWritten &&
          !pendingRetryShards.has('meta')
        ) {
          legacyMigrationPending = false
          pendingLegacyDelete = true
        }
        if (pendingLegacyDelete) {
          const deleted = await deleteLegacyStorageKey()
          if (!deleted) failedInRun = true
        }
        if (
          !failedInRun &&
          pendingRetryShards.size === 0 &&
          !legacyMigrationPending &&
          !pendingLegacyDelete
        ) {
          lastPersistError = null
        }
      } catch (error) {
        recordPersistFailure('meta', error)
      }
    })
    persistChain = run.catch(() => undefined)
    await run
  }

  const cardState = (cardId: string): StoredCardState => stored.cards[cardId] ?? {}

  const setCardState = async (
    cardId: string,
    next: StoredCardState,
    options?: { clearUnbindHandoff?: boolean },
  ): Promise<void> => {
    const current = stored.cards[cardId]
    // Cleanup updates built from an older card read must never erase newer persisted unbind markers.
    // Drag-out and failed reservations opt out explicitly so a fresh binding cycle can unbind again.
    let merged: StoredCardState = next
    if (!options?.clearUnbindHandoff) {
      const keepLatest =
        !Object.prototype.hasOwnProperty.call(next, 'unbindHandoff') && current?.unbindHandoff
      const keepMap =
        !Object.prototype.hasOwnProperty.call(next, 'unbindHandoffs') && current?.unbindHandoffs
      if (keepLatest || keepMap) {
        merged = {
          ...next,
          ...(keepLatest ? { unbindHandoff: current.unbindHandoff } : {}),
          ...(keepMap ? { unbindHandoffs: current.unbindHandoffs } : {}),
        }
      }
    }
    stored = { ...stored, cards: { ...stored.cards, [cardId]: merged } }
    await persist(['cards'])
  }

  const resolveBindingsPath = (botHomePath: string | null): string | null => {
    if (settings.bindingFilePath.trim().length > 0) return settings.bindingFilePath.trim()
    if (!botHomePath) return null
    return `${botHomePath.replace(/\/+$/, '')}/memory/session-bindings.md`
  }

  /**
   * Every bot's face, re-read from disk at most once per five minutes: the 15s poll reuses the last
   * resolution (so it never re-opens `profile-state.db` or re-reads a bot home), unless a manual
   * refresh / watchdog cycle forced one, or a bot id showed up that was never resolved before.
   */
  const resolveBotFaces = async (
    bots: RawBot[],
    worktrees: RawWorktree[],
    fresh: boolean,
  ): Promise<void> => {
    const at = now()
    for (const botId of botFaceCache.keys()) {
      if (bots.some((bot) => bot.id === botId)) continue
      botFaceCache.delete(botId)
      // The face bytes are ~700KB of base64 per Bot: a deleted Bot must not stay resident forever.
      delete botAvatars[botId]
      avatarDataCache.delete(botId)
    }
    const stale = bots.filter((bot) => {
      const cached = botFaceCache.get(bot.id)
      return fresh || !cached || at - cached.at > AVATAR_CACHE_TTL_MS
    })
    if (stale.length > 0) {
      // Orca's `profile-state.db` is the authority the real window draws, and it is read once for the
      // whole batch and shared: opening it sixteen times in parallel would be pure waste.
      const profileStateAvatars = await readProfileStateAvatars({
        profileStateDbPath: deps.profileStateDbPath,
      })
      await Promise.all(
        stale.map(async (bot) => {
          const home = worktrees.find((worktree) => worktree.botHome === true && worktree.bot === bot.name)?.path
          const resolved = await readBotAvatar({
            botId: bot.id,
            botName: bot.name,
            homePath: home ?? null,
            cache: avatarCache,
            profileStateAvatars,
          })
          // Never inline the bytes in the snapshot: keep them in worker memory and carry only a
          // lightweight reference (a few dozen bytes) the front end can resolve on demand.
          const injectedDataUrl = deps.avatarDataUrl?.(bot.id)
          const dataUrl =
            injectedDataUrl !== undefined
              ? injectedDataUrl
              : resolved.kind === 'dataUrl'
                ? resolved.value
                : null
          const fingerprint = dataUrl ? avatarFingerprint(dataUrl) : null
          const initials = initialsAvatar(bot.name)
          const info: AvatarInfo =
            dataUrl !== null && fingerprint !== null
              ? {
                  kind: 'botAvatar',
                  botId: bot.id,
                  fingerprint,
                  fallbackInitials: initials.value,
                  fallbackTone: initials.tone,
                }
              : resolved
          botFaceCache.set(bot.id, { at, info, dataUrl, fingerprint })
        }),
      )
    }
    for (const bot of bots) {
      const cached = botFaceCache.get(bot.id)
      if (!cached) continue
      botAvatars[bot.id] = cached.info
      avatarDataCache.set(bot.id, { dataUrl: cached.dataUrl, fingerprint: cached.fingerprint })
    }
  }

  const collectInput = async (
    fresh = false,
    retryBotList = true,
    fullScanRequested = false,
    epoch?: number,
  ): Promise<{
    input: GraphInput
    chatsByBot: Record<string, RawChat[]>
    itemsUnknownBots: Set<string>
    fullScan: boolean
    activeOrchestratorTerminals: Set<string>
  }> => {
    const client = getCli()
    const guard = (): void => {
      if (epoch !== undefined) assertScanEpoch(epoch)
    }
    const fullScan = fresh || fullScanRequested || !hasScannedFull
    const bots = await loadBots(fresh)
    guard()
    // A failed probe still answers with an empty list: the diagnostic is what tells「没有 Bot」
    // apart from「orca 跑不起来」, so the board can say which one it is.
    if (bots.length === 0) noteWarning('orca bot list 没有返回任何 Bot')
    const usedBots = bots.slice(0, MAX_BOTS)
    const orchestrator = resolveBot(bots, settings.orchestratorBot)
    if (settings.orchestratorBot.trim().length > 0 && !orchestrator) {
      noteWarning(`设置里的编排 Bot「${settings.orchestratorBot}」不在 orca bot list 里`)
    }

    // Read the world first, so the Fast Poll can decide which bots are worth a chats/items probe.
    const [worktrees, workers, inbox] = await Promise.all([
      client.worktreePs(300),
      client.orchestrationWorkerList(),
      client.orchestrationInbox(60),
    ])
    guard()
    const botHomePaths = new Map<string, string>()
    for (const worktree of worktrees) {
      if (worktree.botHome !== true || !worktree.bot || !worktree.path) continue
      botHomePaths.set(worktree.bot.trim().toLowerCase(), worktree.path)
      const bot = resolveBot(bots, worktree.bot)
      if (bot) {
        botHomePaths.set(bot.id.toLowerCase(), worktree.path)
        botHomePaths.set(bot.name.toLowerCase(), worktree.path)
      }
    }
    lastBotHomePathByName = botHomePaths
    // `worktree ps` already carries every agent `agent list` would return (same sessions, same
    // fields): derive `agents` from it instead of spending ~600ms on a duplicate CLI call. When the
    // list was truncated or an active chat/worker is not attached to any listed worktree, supplement
    // the active set from `agent list --state working` so a large workspace count never hides work.
    const worktreePsTruncated = (worktrees as RawWorktreePsResult).truncated === true
    let agents = deriveAgentsFromWorktrees(worktrees)
    lastWorktreePaths = new Set(
      worktrees
        .map((worktree) => normalizePathForCompare(worktree.path ?? ''))
        .filter((path) => path.length > 0),
    )
    // A checkout re-created on the same path is a different worktree: a probe left over from a path
    // that no longer exists must never satisfy the cache again (it is re-probed when it comes back).
    for (const path of gitProbeCache.keys()) {
      if (!lastWorktreePaths.has(normalizePathForCompare(path))) {
        gitProbeCache.delete(path)
        gitProbeFreshAt.delete(path)
        gitProbeAt.delete(path)
      }
    }

    const botHomes = orchestrator
      ? worktrees.filter((worktree) => worktree.botHome === true && worktree.bot === orchestrator.name)
      : []
    const botHome = botHomes[0]
    lastOrchestratorWorkspaceIds = new Set(botHomes.map((worktree) => worktree.worktreeId.toLowerCase()))
    // Another orchestrator owns a different set of terminals; the old ones must not linger.
    forgetOrchestratorTerminals(settings.orchestratorBot)
    const homeAgents = await Promise.all(
      botHomes.map((worktree) =>
        // A host without `agents.list` (or without that workspace) simply tells us nothing.
        orca.host.call('agents.list', { workspaceId: worktree.worktreeId }).catch(() => null),
      ),
    )
    guard()
    const activeOrchestratorTerminals = new Set<string>()
    const noteActiveOrchestratorTerminal = (handle: string | null | undefined): void => {
      const id = normalizeSessionId(handle)
      if (id) activeOrchestratorTerminals.add(id)
    }
    for (const list of homeAgents) {
      for (const agent of list?.agents ?? []) {
        noteOrchestratorTerminal(agent.sessionId)
        noteOrchestratorTerminal(agent.terminalId)
        noteActiveOrchestratorTerminal(agent.sessionId)
        noteActiveOrchestratorTerminal(agent.terminalId)
        const record = agent as unknown as Record<string, unknown>
        noteActiveOrchestratorTerminal(typeof record.orcaSessionId === 'string' ? record.orcaSessionId : null)
        noteActiveOrchestratorTerminal(typeof record.paneKey === 'string' ? record.paneKey : null)
      }
    }
    for (const worktree of botHomes) {
      for (const agent of worktree.agents ?? []) {
        noteActiveOrchestratorTerminal(agent.orcaSessionId)
        noteActiveOrchestratorTerminal(agent.paneKey)
        noteActiveOrchestratorTerminal(agent.parentPaneKey)
      }
    }
    const bindingsPath = resolveBindingsPath(botHome?.path ?? null)
    const legacyBindings = bindingsPath ? await client.readBindings(bindingsPath) : []
    guard()
    // Fold any downstream→orchestrator reply observed in this inbox into persisted delivery evidence
    // before the graph sees the bindings, so a reply that later scrolls out of the 60-row window still
    // keeps the card out of `in_progress`. Only writes storage when a binding actually advanced.
    guard()
    const evidence = observeDeliveryEvidence(stored.bindings, inbox, now())
    if (evidence.changed) {
      assertScanEpoch(epoch ?? storageEpoch)
      stored = { ...stored, bindings: trimBindings(evidence.bindings) }
      await persist(['bindings'])
      guard()
    }
    const bindings = mergeBindings(stored.bindings, legacyBindings)

    // A bot that shows up in a binding / inbox / bot home but in no cached `bot list` means the
    // five-minute cache is stale: drop it and re-read once, so a newly created bot is never missed.
    if (!fresh && botListCache && retryBotList && hasUnknownBot(bots, bindings, inbox, worktrees)) {
      botListCache = null
      return collectInput(fresh, false, fullScanRequested, epoch)
    }

    const isOpenItem = (item: RawItem): boolean =>
      !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase())
    const isUnfinishedWork = (work: RawWork): boolean =>
      !SETTLED_DISPATCH_STATES.has((work.state ?? '').trim().toLowerCase())
    const addBotByName = (target: Set<string>, nameOrId: string | null | undefined): void => {
      const bot = resolveBot(bots, nameOrId ?? '')
      if (bot) target.add(bot.id)
    }
    // The bots whose live data can actually change the board this round. A Fast Poll probes only these;
    // a Full Scan (first run / Watchdog / manual refresh) still reads every bot with `--all`.
    const activeBotIds = new Set<string>()
    addBotByName(activeBotIds, settings.orchestratorBot)
    addBotByName(activeBotIds, settings.closeoutBot)
    for (const row of bindings) if (row.targetBot) addBotByName(activeBotIds, row.targetBot)
    for (const message of inbox) {
      for (const handle of [message.to_handle, message.from_handle]) {
        const text = (handle ?? '').trim()
        if (text.toLowerCase().startsWith('bot:')) addBotByName(activeBotIds, text.slice(4))
      }
    }
    const botHomePathsByBot = new Map<string, Set<string>>()
    for (const worktree of worktrees) {
      if (worktree.botHome !== true || !worktree.bot) continue
      const bot = resolveBot(bots, worktree.bot)
      if (!bot) continue
      const set = botHomePathsByBot.get(bot.id) ?? new Set<string>()
      const homePath = normalizePathForCompare(worktree.path ?? '')
      if (homePath.length > 0) set.add(homePath)
      botHomePathsByBot.set(bot.id, set)
      if ((worktree.agents ?? []).some((agent) => (agent.state ?? '').toLowerCase() === 'working')) {
        activeBotIds.add(bot.id)
      }
    }
    const workerPath = (workspace: string | null | undefined): string => {
      const text = workspace ?? ''
      const after = text.includes('::') ? text.slice(text.indexOf('::') + 2) : text
      return normalizePathForCompare(after)
    }
    const botsWithLiveWorker = new Set<string>()
    for (const worker of workers) {
      if ((worker.liveness ?? 'live') !== 'live') continue
      const path = workerPath(worker.workspace)
      for (const [botId, paths] of botHomePathsByBot) if (path && paths.has(path)) botsWithLiveWorker.add(botId)
    }
    for (const botId of botsWithLiveWorker) activeBotIds.add(botId)
    // A bot that still has an open item / open chat / unfinished work from the previous round keeps
    // its cached data visible even when a Fast Poll skips its chats probe this time.
    for (const [botId, items] of Object.entries(lastItemsByBot)) if (items.some(isOpenItem)) activeBotIds.add(botId)
    for (const [botId, chats] of Object.entries(lastChatsByBot)) if (chats.some((chat) => chat.closed !== true)) activeBotIds.add(botId)
    for (const [botId, work] of Object.entries(lastWorkByBot)) if (work.some(isUnfinishedWork)) activeBotIds.add(botId)

    // 0.5.5 compatibility: a card in `closing_out` / `cleaning` decides「已结清」from each related chat's
    // live facts (0 open Items, no live Worker, no working Agent). If a Fast Poll skipped those Bots it
    // would serve a stale cached item list and could wrongly settle a chat that still has open items, so
    // every Bot behind such a card's tree, its pending chats and its closeout chat is forced active
    // (its `botChats` + `botItems` are re-read fresh this round).
    const botByChatId = (chatId: string): string | null => {
      for (const [botId, chats] of Object.entries(lastChatsByBot)) {
        if (chats.some((chat) => normalizeSessionId(chat.id) === chatId)) return botId
      }
      return null
    }
    /** Bots a running cleanup depends on: they must be read with `--all` so a just-closed chat is seen. */
    const cleanupBotIds = new Set<string>()
    for (const [cardId, cardState] of Object.entries(stored.cards)) {
      const cleanup = cardState.cleanup
      if (!cleanup || (cleanup.state !== 'closing_out' && cleanup.state !== 'cleaning')) continue
      // Within the initial cleanup window force `--all` so a just-closed chat is seen; once a card has
      // been stuck past the old hard window, drop back to normal polling (and let the Watchdog / Reaper
      // cadence review it) instead of an `--all` fetch storm every 15s.
      const forceAll =
        cleanup.state === 'closing_out' || now() - cleanup.startedAt <= CLEANING_HARD_TIMEOUT_MS
      const tree = lastTrees.get(cardId)
      for (const node of tree?.nodes ?? []) {
        if (node.botId) {
          activeBotIds.add(node.botId)
          if (forceAll) cleanupBotIds.add(node.botId)
        }
        const chatId = normalizeSessionId(node.chatId)
        const owner = chatId ? botByChatId(chatId) : null
        if (owner) {
          activeBotIds.add(owner)
          if (forceAll) cleanupBotIds.add(owner)
        }
      }
      const relatedChats = [
        ...(cleanup.pendingChatIds ?? []),
        ...(cleanup.closeoutChatId ? [cleanup.closeoutChatId] : []),
      ]
      for (const raw of relatedChats) {
        const id = normalizeSessionId(raw)
        const owner = id ? botByChatId(id) : null
        if (owner) {
          activeBotIds.add(owner)
          if (forceAll) cleanupBotIds.add(owner)
        }
      }
    }
    // A cleanup judges「已结清」from a chat's live `closed` flag, which a `--all`-less Fast Poll hides.
    // The closeout Bot is therefore always read in full while any card is being cleaned up.
    if (cleanupBotIds.size > 0) addBotByName(cleanupBotIds, settings.closeoutBot)

    const chatsByBot: Record<string, RawChat[]> = {}
    const itemsByBot: Record<string, RawItem[]> = {}
    const workByBot: Record<string, RawWork[]> = {}
    // When the active set cannot be pinned down (an all-idle world), never lose data: read them all.
    const toFetch = fullScan || activeBotIds.size === 0 ? usedBots : usedBots.filter((bot) => activeBotIds.has(bot.id))
    // A cleanup's Bots must see the whole history (a chat that just closed must show up as closed);
    // every other Bot's Fast Poll omits closed rows and is merged with the cached closed history below.
    const wantsAll = (botId: string): boolean => fullScan || cleanupBotIds.has(botId)
    const [chatsLists, itemsLists] = await Promise.all([
      Promise.all(toFetch.map((bot) => client.botChats(bot.id, { all: wantsAll(bot.id) }))),
      Promise.all(toFetch.map((bot) => client.botItems(bot.id, { all: wantsAll(bot.id) }))),
    ])
    toFetch.forEach((bot, index) => {
      const freshChats = chatsLists[index] ?? []
      const freshItems = itemsLists[index] ?? []
      // A `--all` read is authoritative; a Fast Poll's `--all`-less read is unioned with the closed
      // history the last Full Scan saw, so a finished card never blinks away on a quiet poll.
      chatsByBot[bot.id] = wantsAll(bot.id)
        ? freshChats
        : mergeChatsWithClosedHistory(freshChats, lastChatsByBot[bot.id] ?? [])
      itemsByBot[bot.id] = wantsAll(bot.id)
        ? freshItems
        : mergeItemsWithClosedHistory(freshItems, lastItemsByBot[bot.id] ?? [])
    })
    // Supplement the active set only when `worktree ps` was incomplete (truncated) or when a live
    // worker / non-orchestrator open chat is not attached to any listed worktree row. `agent list
    // --state working` is short and never blocks the 15s poll when no supplement is needed.
    const worktreeAgentKeys = new Set<string>()
    const addAgentIdentityKeys = (target: Set<string>, sessionId: unknown, paneKey: unknown): void => {
      for (const raw of [sessionId, paneKey]) {
        const text = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
        if (text) target.add(text)
        const normalized = normalizeSessionId(typeof raw === 'string' ? raw : '')
        if (normalized) target.add(normalized)
      }
    }
    for (const worktree of worktrees) {
      for (const agent of worktree.agents ?? []) {
        addAgentIdentityKeys(worktreeAgentKeys, agent.orcaSessionId, agent.paneKey)
      }
    }
    const worktreePathKeys = new Set(
      worktrees
        .map((worktree) => normalizePathForCompare(worktree.path ?? ''))
        .filter((path) => path.length > 0),
    )
    const workspaceKeyOf = (workspace: string | null | undefined): string => {
      const text = workspace ?? ''
      const after = text.includes('::') ? text.slice(text.indexOf('::') + 2) : text
      return normalizePathForCompare(after)
    }
    const workerIdentityKeys = (worker: RawWorker): string[] => {
      const detail = lastWorkerDetails[worker.dispatchId]
      const keys = new Set<string>()
      const candidates: unknown[] = [
        worker.terminal,
        detail?.dispatch?.assigneePaneKey,
        detail?.dispatch?.processIncarnation,
        detail?.worker?.agentTerminalHandle,
        workerTerminalSessionId(detail),
      ]
      for (const candidate of candidates) {
        const text = typeof candidate === 'string' ? candidate.trim().toLowerCase() : ''
        if (text) keys.add(text)
        const normalized = normalizeSessionId(typeof candidate === 'string' ? candidate : '')
        if (normalized) keys.add(normalized)
      }
      return [...keys]
    }
    const hasUnattachedLiveWorker = workers.some((worker) => {
      if (isFinishedParkedWorker(worker)) return false
      if (normalizeWorkerState(worker.state) !== 'working') return false
      if ((worker.liveness ?? 'live') !== 'live') return false
      const key = workspaceKeyOf(worker.workspace)
      const attachedByWorkspace = key.length > 0 && worktreePathKeys.has(key)
      const attachedByIdentity = workerIdentityKeys(worker).some((identity) => worktreeAgentKeys.has(identity))
      return !attachedByWorkspace && !attachedByIdentity
    })
    const hasUnattachedActiveChat = orchestrator !== null && Object.entries(chatsByBot).some(([, chats]) =>
      chats.some((chat) => {
        if (chat.closed === true || chat.home === true) return false
        const id = normalizeSessionId(chat.id)
        if (!id) return false
        return !worktreeAgentKeys.has(id)
      }),
    )
    let supplementFailed = false
    if (worktreePsTruncated || hasUnattachedLiveWorker || hasUnattachedActiveChat) {
      let supplemental: RawAgent[] = []
      try {
        supplemental = await client.agentList({ state: 'working' })
      } catch {
        supplementFailed = true
      }
      guard()
      agents = mergeAgentRows(agents, supplemental)
    }
    lastWorktreeProbeIncomplete = worktreePsTruncated || supplementFailed

    // A failed `bot item list` returns an empty list just like a real empty Bot: remember which Bots
    // failed so a chat's「0 open Item」is only trusted when its Bot's items were really read. Fetching
    // refreshed every cleanup-related Bot above, so this set is accurate for the chats whose facts matter.
    const itemsUnknownBots = client.botItemsFailedBots?.() ?? new Set<string>()
    // `bot work list` is a minor fallback; in a Fast Poll only bots that can still change it are read.
    const workBots = fullScan
      ? usedBots
      : usedBots.filter((bot) => botsWithLiveWorker.has(bot.id) || (lastWorkByBot[bot.id] ?? []).some(isUnfinishedWork))
    guard()
    const workLists = await Promise.all(workBots.map((bot) => client.botWork(bot.id)))
    guard()
    workBots.forEach((bot, index) => {
      workByBot[bot.id] = workLists[index] ?? []
    })
    // Keep the previous read for every bot a Fast Poll skipped, so its cards never blink away.
    for (const bot of usedBots) {
      if (!(bot.id in chatsByBot)) chatsByBot[bot.id] = lastChatsByBot[bot.id] ?? []
      if (!(bot.id in itemsByBot)) itemsByBot[bot.id] = lastItemsByBot[bot.id] ?? []
      if (!(bot.id in workByBot)) workByBot[bot.id] = lastWorkByBot[bot.id] ?? []
    }

    // Persist multilevel delegation edges before the graph snapshot sees them. This single block:
    //   1. sweeps a DEEP_LIMIT inbox window exactly once per process start — the latch is NOT keyed on
    //      the storage being empty, so an upgrade / restart still recovers edges rolled out while down;
    //   2. folds the still-visible downward dispatch edges into the store;
    //   3. records `lastAsked`-derived parent edges for otherwise-parentless, undelivered active chats;
    //   4. reaps edges that have pointed at missing chats for three consecutive full scans.
    // The deep sweep never runs on the 15s poll; only the first full scan of the process pays for it.
    let edgeStoreChanged = false
    let workEdges = stored.discoveredEdges ?? []
    let deepInbox: RawInboxMessage[] = []
    if (fullScan && !hasBackfilledEdges) {
      const deep = await client.orchestrationInbox(DEEP_LIMIT)
      guard()
      // Only latch on a REAL success. `orchestrationInbox` swallows a failed probe into `[]` and flags
      // it via `probeFailures().inbox`, so checking the flag keeps a transient failure from permanently
      // stranding this process on the shallow window — the next full scan retries.
      if (client.probeFailures?.().inbox !== true) {
        deepInbox = deep
        hasBackfilledEdges = true
      }
    }
    const presentChatIds = new Set<string>()
    for (const list of Object.values(chatsByBot)) {
      for (const chat of list) {
        const id = normalizeSessionId(chat.id)
        if (id) presentChatIds.add(id)
      }
    }
    const observed = observeDiscoveredEdges(
      workEdges,
      deepInbox.length > 0 ? [...deepInbox, ...inbox] : inbox,
      now(),
      { presentChatIds, bindings },
    )
    workEdges = observed.edges
    if (observed.changed) edgeStoreChanged = true
    const lastAsked = observeLastAskedEdges(chatsByBot, inbox, bindings, workEdges, now())
    workEdges = lastAsked.edges
    if (lastAsked.changed) edgeStoreChanged = true
    if (fullScan) {
      const unverifiedCleanupChatIds = new Set<string>()
      for (const [cardId, cardState] of Object.entries(stored.cards)) {
        const cleanup = cardState.cleanup
        if (!cleanup) continue
        if (cleanup.state === 'reclaimed') {
          // Reclaimed cards keep only their pending queue in memory; recompute the live bridge scan
          // on every full scan so an unverified path (even without a persisted target record) keeps
          // its edges until the missing mid is positively verified again.
          const scan = cleanupBridgeScanFor(
            cardId,
            lastTrees.get(cardId) ?? null,
            bots,
            { bindings, discoveredEdges: workEdges, chatsByBot, trees: lastTrees },
          )
          for (const [key, record] of Object.entries(scan.targets)) {
            if (!record || record.state !== 'blocked_safety') continue
            if (!(record.lastReasonText ?? '').includes('无法核验')) continue
            const id =
              normalizeSessionId(record.chatId || key) ??
              normalizeSessionId(key) ??
              (record.chatId || key)
            if (id) unverifiedCleanupChatIds.add(id)
          }
          continue
        }
        if (cleanup.state !== 'cleaning' && cleanup.state !== 'blocked') continue
        for (const [key, record] of Object.entries(cleanup.targets ?? {})) {
          if (!record || typeof record !== 'object') continue
          const id =
            normalizeSessionId(record.chatId || key) ??
            normalizeSessionId(key) ??
            (record.chatId || key)
          if (id && record.state === 'blocked_safety' && (record.lastReasonText ?? '').includes('无法核验')) {
            unverifiedCleanupChatIds.add(id)
          }
        }
      }
      const preservedBridgeEdgeKeys = new Set<string>()
      if (unverifiedCleanupChatIds.size > 0) {
        for (const edge of workEdges) {
          const parent = normalizeSessionId(edge.parent)
          const child = normalizeSessionId(edge.child)
          if (!parent || !child) continue
          if (unverifiedCleanupChatIds.has(parent) || unverifiedCleanupChatIds.has(child)) {
            preservedBridgeEdgeKeys.add(`${edge.parent}\u0000${edge.child}`)
          }
        }
      }
      const reclaimed = reclaimDirtyEdges(
        workEdges,
        presentChatIds,
        dirtyEdgeMisses,
        preservedBridgeEdgeKeys,
      )
      dirtyEdgeMisses = reclaimed.misses
      workEdges = reclaimed.edges
      if (reclaimed.changed) edgeStoreChanged = true
    }
    if (edgeStoreChanged) {
      assertScanEpoch(epoch ?? storageEpoch)
      stored = { ...stored, discoveredEdges: trimDiscoveredEdges(workEdges, now()) }
      await persist(['edges'])
      guard()
    }

    // Sessions still on a board card from the previous cycle (only roots that really are cards, not
    // every historical tree), plus every active binding's downstream session so the very first cold
    // poll already reserves a probe for a `done` Item on a live card.
    const retainedSessionChatIds = new Set<string>()
    const cardRootIds = new Set((lastSnapshot?.cards ?? []).map((card) => card.cardId))
    for (const [rootId, tree] of lastTrees) {
      if (!cardRootIds.has(rootId)) continue
      for (const node of tree.nodes) retainedSessionChatIds.add(node.chatId)
    }
    for (const binding of bindings) {
      const target = normalizeSessionId(binding.targetChatId)
      if (target) retainedSessionChatIds.add(target)
    }

    // Every dispatch the current cards link to: used for cache reuse, eviction and the stale check.
    const linkedDispatchIds = new Set<string>()
    // Dispatch ids that an Item links to: they already have an authoritative owner in the graph, so
    // they never need a `dispatch-show` creator probe (a bare `worker-start` writes no such link).
    const itemLinkedDispatchIds = new Set<string>()
    for (const items of Object.values(itemsByBot)) {
      for (const item of items) {
        for (const link of item.links ?? []) {
          if (link.kind !== 'dispatch') continue
          for (const ref of dispatchRefsOfLink(link)) {
            linkedDispatchIds.add(ref)
            itemLinkedDispatchIds.add(ref)
          }
        }
      }
    }
    for (const worker of workers) linkedDispatchIds.add(worker.dispatchId)

    const workerDetails: Record<string, RawWorkerShow> = {}
    const workerByDispatch = new Map(workers.map((worker) => [worker.dispatchId, worker]))
    const workerStateOf = new Map(workers.map((worker) => [worker.dispatchId, (worker.state ?? '').trim().toLowerCase()]))
    // A succeeded-but-unverifiable worker's cached snapshot is only trusted once it proves the handoff;
    // a stale (pre-handoff) entry must be re-probed, so it never enters the skip set (0.5.6 invariant).
    // Only a *settled* cached detail counts as「no probe needed」; a live cached one stays probe-eligible
    // so a worker state change re-reads it (the 60s TTL above decides reuse for an unchanged warm poll).
    const staleCachedDispatchIds = new Set<string>()
    const effectiveCachedDispatchIds = new Set<string>()
    for (const dispatchId of workerDetailCache.keys()) {
      const cached = workerDetailCache.get(dispatchId)
      if (
        isSucceededUnverifiable(workerByDispatch.get(dispatchId)) &&
        !detailHasHandoff(cached)
      ) {
        staleCachedDispatchIds.add(dispatchId)
      } else if (cached && isSettledDetail(cached)) {
        effectiveCachedDispatchIds.add(dispatchId)
      }
    }
    // The probe budget goes to the dispatches that can still change the board, not to the first
    // twelve ids `bot item list` happens to return. An Item that already has an effective cached
    // detail yields its first-round slot to a group that has none, so >12 cards keep rotating in.
    // Running workers (for `observation.agentWait`) and quota-interrupted workers rank first; a
    // handed-on terminal needs no probe because `worker-list --full` already carries its projection.
    const quotaDispatchIds = quotaPriorityDispatchIds(inbox, workers)
    const detailOrder = orderDispatchesForDetails({
      itemsByBot,
      workers,
      cachedDispatchIds: effectiveCachedDispatchIds,
      retainedSessionChatIds,
      priorityDispatchIds: quotaDispatchIds,
    })
    lastWorkerDetailsTruncated = detailOrder.length > MAX_WORKER_DETAILS
    const baseDispatches = detailOrder.slice(0, MAX_WORKER_DETAILS)
    const detailDispatches = [...new Set(baseDispatches)]
    // Serve everything we can from cache first. A stale handoff entry is bypassed and re-probed; a
    // settled detail never changes, and a live one is reused for the 60s TTL unless its state moved on.
    const toProbe: string[] = []
    for (const dispatchId of detailDispatches) {
      const cached = workerDetailCache.get(dispatchId)
      if (cached && !staleCachedDispatchIds.has(dispatchId)) {
        const cachedAt = workerDetailAt.get(dispatchId) ?? 0
        const unchangedState = (workerDetailState.get(dispatchId) ?? '') === (workerStateOf.get(dispatchId) ?? '')
        const liveReusable = !fresh && unchangedState && now() - cachedAt < WORKER_DETAIL_TTL_MS
        if (isSettledDetail(cached) || liveReusable) {
          workerDetails[dispatchId] = cached
          continue
        }
      }
      toProbe.push(dispatchId)
    }
    await mapWithConcurrency(toProbe, MAX_WORKER_DETAIL_CONCURRENCY, async (dispatchId) => {
      const detail = await client.orchestrationWorkerShow(dispatchId)
      if (!detail) return
      workerDetails[dispatchId] = detail
      // Cache a settled detail (stable) and a live one (reused for the 60s TTL), but never a
      // succeeded-but-unverifiable row that still lacks handoff proof: keep re-probing that one.
      const stillNeedsProof = isSucceededUnverifiable(workerByDispatch.get(dispatchId)) && !detailHasHandoff(detail)
      if (!stillNeedsProof) {
        workerDetailCache.set(dispatchId, detail)
        workerDetailAt.set(dispatchId, now())
        workerDetailState.set(dispatchId, workerStateOf.get(dispatchId) ?? '')
      }
    })
    // Reuse every cached settled detail for the dispatches the current cards link to, plus every
    // dispatch `worker-list` or a quota escalation still names: a dispatch that long ago left the
    // `worker-list` 100-row window still names its project, at zero extra CLI cost.
    const cachedDetailCandidates = new Set<string>([
      ...linkedDispatchIds,
      ...workers.map((worker) => worker.dispatchId),
      ...quotaDispatchIds,
    ])
    for (const dispatchId of cachedDetailCandidates) {
      if (workerDetails[dispatchId]) continue
      // Never serve a stale (pre-handoff) detail to a linked dispatch: it must be re-probed instead
      // of resurrecting an unproven「已成功但存活不可核」row for a card that still links it.
      if (staleCachedDispatchIds.has(dispatchId)) continue
      const cached = workerDetailCache.get(dispatchId)
      if (cached) workerDetails[dispatchId] = cached
    }
    // Never clear the whole cache: a periodic wipe would drop live cards' project attribution. Evict
    // oldest non-active entries only, and never an entry a current card still links to.
    evictWorkerDetailCache(workerDetailCache, linkedDispatchIds, MAX_WORKER_DETAIL_CACHE)

    // A bare `worker-start` (no `--item`) leaves its live Worker with no item.links owner, so the
    // graph cannot hang it under its Bot and the board drops it. Resolve the dispatch's authoritative
    // creator for those unlinked live workers only, with an immutable per-dispatch cache and a short
    // failure backoff, so a later poll costs zero CLI calls and one bad probe never drags a refresh.
    const creatorChatByDispatch = await resolveCreatorFallbacks({
      workers,
      itemLinkedDispatchIds,
      cache: creatorProbeCache,
      now: now(),
      fetchCreator: (taskId) => client.orchestrationDispatchShow(taskId),
    })

    // Each bot's face, resolved from its own home (bot.json + uploaded image), so cards can show it
    // without the front end reading the disk. A bot with no local home falls back to initials.
    guard()
    await resolveBotFaces(usedBots, worktrees, fresh)
    guard()

    const context = await orca.host.call('workspace.readContext').catch(() => null)
    guard()
    const focusedWorkspaceId = context?.workspaceId ?? null
    // A cross-workspace move (the person switches to another bot home / worktree) must drop any
    // manual lock, so the board follows the new workspace instead of a stale card.
    if (focusedWorkspaceId && focusedWorkspaceId !== lastFocusedWorkspaceId) {
      const wasKnown = lastFocusedWorkspaceId !== null
      // The switch this very jump caused keeps the card and the highlight it just applied; any
      // other switch drops the manual lock, so the board follows the new workspace again.
      const jumped = spareJumpWorkspace(focusedWorkspaceId)
      lastFocusedWorkspaceId = focusedWorkspaceId
      // Only a move *between* known workspaces drops the lock: the very first observation must not
      // wipe a selection the person made before any poll had recorded the workspace.
      if (wasKnown && !jumped) {
        activeEventSessionId = null
        selectedChatId = null
        manualHighlightNodeId = null
      }
    }
    // Orca 1.4.305 does not expose the front-most structured chat as a terminal, so highlight the
    // session `agent.status.changed` last reported inside this workspace. This never needs the
    // retired visual-layout probe (which always returned empty and cost ~600ms a round).
    if (keepHighlightOnce) keepHighlightOnce = false
    const activeTerminal = activeEventSessionId
      ? { handles: [], sessionIds: [activeEventSessionId], tabTitle: null }
      : null

    const input: GraphInput = {
      now: now(),
      orchestratorBot: settings.orchestratorBot,
      bots,
      chatsByBot,
      itemsByBot,
      workByBot,
      worktrees,
      ...(worktreePsTruncated ? { worktreePsTruncated: true } : {}),
      workers,
      workerDetails,
      creatorChatByDispatch,
      agents,
      inbox,
      bindings,
      discoveredEdges: stored.discoveredEdges ?? [],
      gitProbes: {},
      cardStates: stored.cards,
      focusedWorkspace: context
        ? {
            workspaceId: context.workspaceId,
            path: null,
            branch: context.branch ?? null,
            displayName: context.displayName ?? null,
          }
        : null,
      selectedChatId,
      showHomeChat: settings.showHomeChat,
      todos: stored.todos.map((todo) => (startingTodos.has(todo.id) ? { ...todo, starting: true } : todo)),
      botAvatars,
      activeTerminal,
      // 将既有 Item 读取失败集合以 `string[]` 形式注入图输入；原 `itemsUnknownBots`（Set）仍对外返回供 watchdog 使用。
      itemsUnknownBots: Array.from(itemsUnknownBots),
    }

    // The focused workspace's path only comes from `worktree ps`; match it by the id Orca gave us.
    if (context?.workspaceId) {
      const match = worktrees.find(
        (worktree) =>
          worktree.worktreeId === context.workspaceId ||
          worktree.worktreeId.endsWith(`::${context.workspaceId}`),
      )
      if (match?.path) input.focusedWorkspace = { ...input.focusedWorkspace, path: match.path }
    }

    // Full Scan only: bound the caches that otherwise grow for the life of the worker process.
    // `evictWorkerDetailCache` above already trims `workerDetailCache` while protecting every
    // `linkedDispatchIds` entry (the 0.5.7 project filter relies on those settled rows surviving
    // after a dispatch leaves `worker-list`), so we must NOT delete it again here — only keep the two
    // auxiliary maps aligned with whatever survived. `lastAgentState` is trimmed to the sessions
    // still in the current agents / chain / orchestrator set.
    if (fullScan) {
      for (const dispatchId of workerDetailAt.keys()) {
        if (!workerDetailCache.has(dispatchId)) workerDetailAt.delete(dispatchId)
      }
      for (const dispatchId of workerDetailState.keys()) {
        if (!workerDetailCache.has(dispatchId)) workerDetailState.delete(dispatchId)
      }
      const liveAgentKeys = new Set<string>()
      for (const agent of agents) {
        const id = normalizeSessionId(agent.orcaSessionId)
        if (id) liveAgentKeys.add(id)
        const pane = (agent.paneKey ?? '').trim()
        if (pane) liveAgentKeys.add(pane)
      }
      for (const id of lastChainChatIds) liveAgentKeys.add(id)
      for (const id of lastOrchestratorChatIds) liveAgentKeys.add(id)
      for (const key of lastAgentState.keys()) {
        if (!liveAgentKeys.has(key)) lastAgentState.delete(key)
      }
    }

    if (fullScan) hasScannedFull = true
    return { input, chatsByBot, itemsUnknownBots, fullScan, activeOrchestratorTerminals }
  }

  /** `bot list` is near-static metadata: reuse it for five minutes unless a manual refresh / new bot forces a re-read. */
  const loadBots = async (fresh: boolean): Promise<RawBot[]> => {
    const client = getCli()
    const config = `${settings.orchestratorBot}\u0000${settings.closeoutBot}`
    const cached = botListCache
    if (!fresh && cached && cached.config === config && now() - cached.at < BOT_LIST_TTL_MS) {
      return cached.bots
    }
    const bots = (await client.botList()).map((bot) => {
      const choices = sanitizeBotChoicesForWire(bot.choices)
      if (choices === undefined) {
        if (!('choices' in bot)) return bot
        const { choices: _drop, ...rest } = bot
        return rest
      }
      return { ...bot, choices }
    })
    const error = client.lastError?.() ?? null
    lastCliError = error
    // A failed `bot list` (broken CLI, unparsable JSON) must not be cached: doing so would pin an
    // empty board for five minutes and hide the very diagnostic the person needs. Keep the last good
    // list for this round's degraded render and let the next poll retry immediately.
    if (error === null) {
      botListCache = { at: now(), bots, config }
      return bots
    }
    if (cached && cached.config === config) return cached.bots
    return bots
  }

  /**
   * The projects the todo modal can bind: host `project.list` first, `orca repo list --json` as the
   * fallback. Hidden projects and the board's own Task Flow folder are filtered out, rows are slimmed
   * to `{ id, name, path?, kind? }` and sorted by name (case-insensitive). A failure on both routes
   * never throws: it keeps the last good cache or an empty list, so the snapshot still refreshes.
   */
  const loadProjects = async (fresh: boolean): Promise<ProjectOption[]> => {
    const cached = projectListCache
    if (!fresh && cached && now() - cached.at < PROJECT_LIST_TTL_MS) return cached.projects
    const boardFolder = boardFolderPath()
    const isBoardFolder = (path: unknown): boolean =>
      typeof path === 'string' && path.trim().length > 0 && sameFolderPath(path, boardFolder)
    const finish = (rows: readonly unknown[]): ProjectOption[] => {
      const byId = new Map<string, ProjectOption>()
      for (const row of rows) {
        const project = sanitizeTodoProject(row)
        if (!project || byId.has(project.id)) continue
        byId.set(project.id, project)
      }
      const projects = [...byId.values()].sort((left, right) => {
        const byName = left.name.toLowerCase().localeCompare(right.name.toLowerCase())
        if (byName !== 0) return byName
        const byPath = (left.path ?? '').localeCompare(right.path ?? '')
        if (byPath !== 0) return byPath
        return left.id.localeCompare(right.id)
      })
      projectListCache = { at: now(), projects }
      return projects
    }
    if (orca.host.has('project.list')) {
      try {
        const listed = await orca.host.call('project.list', {})
        const rows = Array.isArray(listed?.projects) ? listed.projects : []
        return finish(
          rows
            .filter((row) => row && typeof row === 'object' && row.hidden !== true && !isBoardFolder(row.path))
            .map((row) => ({ id: row.id, name: row.name, path: row.path, kind: row.kind })),
        )
      } catch (error) {
        orca.log(`task-flow: project.list 失败（项目列表降级到 orca repo list）：${String(error)}`)
      }
    }
    try {
      const repos = await getCli().repoList()
      // `null` is a failed probe, distinct from a real empty list: keep the last good cache instead
      // of overwriting it with an empty list for the next five minutes.
      if (repos === null) {
        orca.log('task-flow: orca repo list 失败（项目列表保留上次缓存）')
        return cached?.projects ?? []
      }
      return finish(
        repos
          .filter((repo) => repo && repo.hiddenAt == null && !isBoardFolder(repo.path))
          .map((repo) => ({ id: repo.id, name: repo.displayName, path: repo.path, kind: repo.kind })),
      )
    } catch (error) {
      orca.log(`task-flow: orca repo list 失败（项目列表保留上次缓存）：${String(error)}`)
      return cached?.projects ?? []
    }
  }

  const probePathsFor = (graph: GraphResult, worktrees: RawWorktree[]): string[] => {
    const paths: string[] = []
    const seen = new Set<string>()
    const push = (path: string): void => {
      const trimmed = path.trim()
      const key = normalizePathForCompare(trimmed)
      if (trimmed.length > 0 && key.length > 0 && !seen.has(key)) {
        seen.add(key)
        paths.push(trimmed)
      }
    }
    const treePaths = (tree: GraphResult['trees'][number]): void => {
      for (const node of tree.nodes) {
        for (const worktree of node.worktrees) {
          // A deleted historical sub-worktree is a ghost: `git status` there only fails every poll
          // and eats the 24-path budget. Probe it only while the checkout still exists on disk.
          if (!lastWorktreePaths.has(normalizePathForCompare(worktree.path)) && !existsSync(worktree.path)) {
            continue
          }
          push(worktree.path)
        }
      }
    }
    const focused = graph.focus.chatId
      ? graph.trees.find((tree) => tree.root.chatId === graph.focus.chatId)
      : undefined
    if (focused) treePaths(focused)
    // A worktree no relation tree covers can still be the leftover the watchdog reports, so it must
    // be probed too: an unprobed path would be reported as「干净」without anyone looking. It goes in
    // before the other trees, so the cap can never push every orphan candidate out.
    for (const worktree of worktrees) {
      if (worktree.isMainWorktree === true || worktree.botHome === true) continue
      push(worktree.path ?? '')
    }
    for (const tree of graph.trees) {
      if (tree === focused) continue
      treePaths(tree)
    }
    return paths.slice(0, MAX_PROBED_WORKTREES)
  }

  const probeAll = async (
    paths: string[],
    markFresh = true,
  ): Promise<Record<string, GitProbe>> => {
    const client = getCli()
    const probes: Record<string, GitProbe> = {}
    // Bound the fan-out: a card can own dozens of worktrees, and probing them all at once would spawn
    // that many `git` processes on one poll. A small pool keeps the host responsive.
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < paths.length) {
        const path = paths[next++]!
        const probe = await client.gitProbe(path)
        probes[path] = probe
        const key = normalizePathForCompare(path)
        gitProbeCache.set(key, probe)
        gitProbeAt.set(key, now())
        if (markFresh) gitProbeFreshAt.set(key, now())
        else gitProbeFreshAt.delete(key)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, paths.length) }, worker))
    return probes
  }

  /** Drops cached Git probes for paths whose checkout a cleanup action just touched. */
  const invalidateGitProbes = (paths: Iterable<string>): void => {
    for (const path of paths) {
      const key = normalizePathForCompare(path)
      gitProbeCache.delete(key)
      gitProbeFreshAt.delete(key)
      gitProbeAt.delete(key)
    }
  }

  /** Every worktree path a card's tree owns, for probe-cache invalidation after a cleanup action. */
  const treeWorktreePaths = (tree: SessionRelationTree): string[] =>
    [...new Set(tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))]

  /**
   * Everything the hook must treat as the orchestrator's own: its workers' terminals, the session
   * terminals of its own panes, and its chat ids in both the bare and `orca_session_id:` forms a
   * prompt header carries.
   */
  const orchestratorTerminalsOf = (graph: GraphResult): Set<string> => {
    const ids = new Set<string>(orchestratorOwnTerminals)
    for (const handle of graph.orchestrator.terminalIds) {
      const id = normalizeSessionId(handle)
      if (id) ids.add(id)
    }
    for (const chatId of graph.orchestrator.chatIds) {
      const id = normalizeSessionId(chatId)
      if (!id) continue
      ids.add(id)
      ids.add(`orca_session_id:${id}`)
    }
    return ids
  }

  /**
   * What both surfaces read for the health watchdog; counts are derived, never stored. The heavy
   * needs-you question payload is stripped here for the frontend (worker memory keeps it for relay).
   */
  const watchdogNowView = (): WatchdogView => {
    const view = watchdogView(lastWatchdogAlerts, {
      enabled: settings.watchdogEnabled,
      lastScanAt: lastWatchdogScanAt,
      state: stored.watchdog,
    })
    return {
      ...view,
      alerts: view.alerts.map((alert) => {
        const { needsYouQuestion: _question, ...rest } = alert
        return rest
      }),
    }
  }

  /**
   * The health scan over the data this refresh already collected: it issues no CLI call of its
   * own, so the board's cadence and the watchdog's cadence stay independent. The persisted history
   * is re-applied on top, and history for a finding that is gone is dropped here.
   */
  const scanForWatchdog = (
    graph: GraphResult,
    input: GraphInput,
    gitProbes: Record<string, GitProbe>,
    unknownItemBots: Set<string>,
  ): void => {
    if (!settings.watchdogEnabled) {
      lastWatchdogAlerts = []
      lastWatchdogScanAt = null
      return
    }
    // A round whose probes failed is not an answer: prune protects the alert kinds each failed probe
    // covers, so a transient CLI hiccup never erases persisted「忽略 24h」/「不再提醒」/ delegation
    // windows. Always prune through the per-kind guard instead of an all-or-nothing skip.
    const client = getCli()
    const reported = client.probeFailures()
    const worktreePsTruncatedForWatchdog =
      lastWorktreeProbeIncomplete || (input.worktrees as RawWorktreePsResult | undefined)?.truncated === true
    const probeFailures: WatchdogProbeFailures = {
      ...reported,
      botList: reported.botList === true || lastCliError !== null,
      worktreePs: reported.worktreePs === true || worktreePsTruncatedForWatchdog,
      botItemsBots: [...new Set([...(reported.botItemsBots ?? []), ...unknownItemBots])],
    }
    const found = scanWatchdog(
      collectWatchdogInput({
        orchestratorBot: settings.orchestratorBot,
        bots: input.bots,
        chatsByBot: input.chatsByBot,
        worktrees: input.worktrees,
        workers: input.workers,
        workerDetails: input.workerDetails,
        agents: input.agents,
        inbox: input.inbox,
        bindings: input.bindings,
        gitProbes,
        trees: graph.trees,
        cards: graph.cards,
        unknownItemBots,
        itemsByBot: input.itemsByBot,
        workByBot: input.workByBot,
        worktreePsFailed: probeFailures.worktreePs === true,
        worktreePsTruncated: worktreePsTruncatedForWatchdog,
        supplementProbeFailed: lastWorktreeProbeIncomplete,
        probeFailures,
        workerDetailsTruncated: lastWorkerDetailsTruncated,
      }),
      { now: now(), staleHours: settings.watchdogStaleHours },
    )
    stored = {
      ...stored,
      watchdog: pruneWatchdogState(stored.watchdog, found.map((alert) => alert.id), probeFailures),
    }
    lastWatchdogScanAt = now()
    lastWatchdogAlerts = applyWatchdogState(found, stored.watchdog, now())
  }

  const snapshotOf = (graph: GraphResult, input: GraphInput): Snapshot => {
    const tree = graph.focus.chatId
      ? (graph.trees.find((candidate) => candidate.root.chatId === graph.focus.chatId) ?? null)
      : null

    lastTrees = new Map(graph.trees.map((candidate) => [candidate.root.chatId, candidate]))
    lastChainChatIds = graph.trees.flatMap((candidate) => candidate.nodes.map((node) => node.chatId))
    lastOrchestratorChatIds = graph.orchestrator.chatIds
    lastOrchestratorTerminalIds = orchestratorTerminalsOf(graph)
    lastFlowNodes = new Map(graph.flowNodes.map((node) => [node.nodeId, node]))
    lastFlowNodeCard = graph.flowNodeCard

    return trimSnapshotForWire({
      generatedAt: graph.trees[0]?.generatedAt ?? now(),
      focus: manualHighlightNodeId
        ? { ...graph.focus, highlightedNodeId: manualHighlightNodeId }
        : graph.focus,
      tree,
      cards: graph.cards,
      sessions: graph.sessions,
      bots: input.bots.map((bot) => {
        const choices = sanitizeBotChoicesForWire(bot.choices)
        return {
          id: bot.id,
          name: bot.name,
          agent: bot.agent ?? null,
          ...(choices !== undefined ? { choices } : {}),
        }
      }),
      todos: stored.todos.map((todo) => (startingTodos.has(todo.id) ? { ...todo, starting: true } : todo)),
      projects: lastProjects,
      orchestratorConfigured: graph.orchestratorConfigured,
      cliError: lastCliError,
      settings,
      statusBar: graph.statusBar,
      watchdog: watchdogNowView(),
      mobileWeb: mobileWebView(),
      workerRouteHealth: lastWorkerRouteHealth,
      warnings: snapshotWarnings(),
    })
  }

  const buildSnapshot = async (fresh = false, watchdogScan = false): Promise<Snapshot | null> => {
    const epoch = storageEpoch
    const guard = (): void => assertScanEpoch(epoch)
    guard()
    warnings.length = 0
    // Every snapshot round retries failed shards / unfinished migration before reporting warnings,
    // so recovery automatically clears the persisted warning once all shards succeed.
    if (
      storageReady &&
      (pendingRetryShards.size > 0 || legacyMigrationPending || pendingLegacyDelete)
    ) {
      await persist([])
      guard()
    }
    const [{ input, chatsByBot, itemsUnknownBots, fullScan, activeOrchestratorTerminals }, projects] =
      await Promise.all([collectInput(fresh, true, watchdogScan, epoch), loadProjects(fresh)])
    guard()
    lastProjects = projects
    // Seed the first build with the Git probes already in memory. If a walk finds every probe path
    // already cached (the common warm poll), the first graph is complete and is reused as-is — no
    // second `buildGraph`, no `git` child process.
    const preloaded: Record<string, GitProbe> = {}
    if (!fresh) {
      for (const worktree of input.worktrees) {
        const rawPath = (worktree.path ?? '').trim()
        if (rawPath.length === 0) continue
        const cached = gitProbeCache.get(normalizePathForCompare(rawPath))
        if (cached) preloaded[rawPath] = cached
      }
    }
    const firstPass = buildGraphFn({ ...input, gitProbes: preloaded })
    const probePaths = probePathsFor(firstPass, input.worktrees)
    const watchdogGitTtlMs = Math.max(60_000, settings.watchdogIntervalMinutes * 60_000)
    const staleForWatchdog = (path: string): boolean => {
      const probedAt = gitProbeAt.get(normalizePathForCompare(path))
      return probedAt === undefined || now() - probedAt >= watchdogGitTtlMs
    }
    const missing = fresh
      ? probePaths
      : watchdogScan
        ? probePaths.filter(
            (path) =>
              !gitProbeCache.has(normalizePathForCompare(path)) || staleForWatchdog(path),
          )
        : probePaths.filter((path) => !gitProbeCache.has(normalizePathForCompare(path)))
    let graph = firstPass
    let probes = preloaded
    if (missing.length > 0) {
      const fetched = await probeAll(missing, !fresh)
      guard()
      probes = { ...preloaded, ...fetched }
      graph = buildGraphFn({ ...input, gitProbes: probes })
    }
    if (fullScan) {
      const activeOwnTerminals = new Set(activeOrchestratorTerminals)
      for (const handle of [...graph.orchestrator.chatIds, ...graph.orchestrator.terminalIds]) {
        const id = normalizeSessionId(handle)
        if (id) activeOwnTerminals.add(id)
      }
      pruneOrchestratorOwnTerminals(activeOwnTerminals)
    }
    guard()
    scanForWatchdog(graph, input, probes, itemsUnknownBots)
    guard()
    reconcileAgentWaitSettlements(chatsByBot)
    let snapshot = snapshotOf(graph, input)
    lastChatsByBot = chatsByBot
    lastItemsByBot = input.itemsByBot
    lastWorkByBot = input.workByBot
    lastAgents = input.agents
    lastInbox = input.inbox
    lastBindings = input.bindings
    lastItemsUnknownBots = itemsUnknownBots
    lastWorkers = input.workers
    lastWorkerDetails = input.workerDetails

    // A cleanup that finished in this very refresh must not be published one poll late.
    guard()
    const changed = await advanceCleanups(snapshot, !fresh, epoch)
    guard()
    if (changed) {
      // `advanceCleanups` re-probes the worktrees it decided on, so the rebuilt snapshot takes that
      // newest state from the cache instead of publishing the pre-cleanup probes.
      const latest = freshestProbes(probePaths, probes, gitProbeCache)
      graph = buildGraphFn({ ...input, gitProbes: latest, cardStates: stored.cards })
      scanForWatchdog(graph, input, latest, itemsUnknownBots)
      snapshot = snapshotOf(graph, input)
    }
    return snapshot
  }

  const updateStatusBar = async (snapshot: Snapshot): Promise<void> => {
    const { needsConfirm, blocked } = snapshot.statusBar
    const critical = snapshot.watchdog.counts.critical
    const warning = snapshot.watchdog.counts.warning
    // Only strong findings (critical / warning, i.e. `counts.total`) ever move the status bar; the
    // low-noise `info` drawer tier must never produce a red dot, warning tone or notification.
    const strong = critical + warning
    const parts: string[] = []
    if (needsConfirm > 0) parts.push(`待确认 ${needsConfirm}`)
    if (blocked > 0) parts.push(`阻塞 ${blocked}`)
    if (strong > 0) parts.push(`巡检 ${strong}`)
    const text = parts.length > 0 ? parts.join(' · ') : 'Task Flow'
    const tone =
      blocked > 0 || critical > 0
        ? 'danger'
        : needsConfirm > 0 || warning > 0
          ? 'warning'
          : 'neutral'
    const tooltip =
      parts.length > 0 ? `${parts.join('，')}（点击打开全宽看板）` : 'Task Flow：暂无待确认或阻塞'
    // A status bar repaint is a cross-process host call: skip it when nothing actually changed.
    const signature = `${text}\u0000${tone}\u0000${tooltip}`
    if (signature === lastStatusBarSignature) return
    lastStatusBarSignature = signature
    await orca.host.call('statusBar.update', { id: STATUS_BAR_ID, text, tone, tooltip }).catch(() => {})
  }

  const cleanupIo = (): CleanupIo => {
    const client = getCli()
    return {
      stopWorker: (dispatchId) =>
        workerMutationWithRequestId(
          'worker-stop',
          dispatchId,
          (requestId) => client.stopWorker(dispatchId, { requestId }),
          (ok) => ok,
        ),
      abandonWorker: (dispatchId) =>
        workerMutationWithRequestId(
          'worker-abandon',
          dispatchId,
          (requestId) => client.abandonWorker(dispatchId, { requestId }),
          (ok) => ok,
        ),
      releaseWorker: async (dispatchId) => {
        const result = await workerMutationWithRequestId(
          'worker-release',
          dispatchId,
          (requestId) => client.releaseWorker(dispatchId, { requestId }),
          (value) => value.ok,
          (value) => value.state === 'release_unknown',
        )
        if (!result.ok) {
          const reason = result.reason ?? result.error ?? null
          orca.log(
            `task-flow: 清理阶段释放 Worker ${dispatchId} 未完成（${result.state}${reason ? ` (${reason})` : ''}）`,
          )
        }
        return result.ok
      },
      sendHandoff: (input) => sendHandoffReliable(input),
      resolveNewChatId: (sent) => resolveNewChatId(client, sent),
      now,
    }
  }

  const botTargetOf = (nameOrId: string, snapshot: Snapshot): BotTarget | null => {
    const needle = nameOrId.trim()
    if (needle.length === 0) return null
    const bot =
      snapshot.bots.find((candidate) => candidate.id === needle) ??
      snapshot.bots.find((candidate) => candidate.name === needle) ??
      snapshot.bots.find((candidate) => candidate.name.toLowerCase() === needle.toLowerCase())
    return bot ? { botId: bot.id, botName: bot.name } : null
  }

  const firstLevelChat = (
    card: BoardCard,
    snapshot: Snapshot,
  ): { botId: string; botName: string; chatId: string; lastSaid: string | null } | null => {
    const tree = lastTrees.get(card.cardId)
    if (!tree) return null
    const shallowest = tree.nodes
      .filter((node) => node.depth === 1 && node.botId)
      .sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))[0]
    if (!shallowest?.botId) return null
    const chat = chatsBySession(lastChatsByBot).get(shallowest.chatId.toLowerCase())
    return {
      botId: shallowest.botId,
      botName: shallowest.botName ?? shallowest.botId,
      chatId: shallowest.chatId,
      // The reply that chat already had: a reused chat must produce a *new* one to count as reported.
      lastSaid: typeof chat?.lastSaid === 'string' ? chat.lastSaid : null,
    }
  }

  /**
   * The closeout chat a previous cleanup delegated and left behind (a `blocked` card keeps its
   * `cleanup.closeoutChatId`). A later cleanup must close it too, or the delegated bot's chat lingers
   * forever. The owning bot comes from the chat list; only when the chat is unknown does the configured
   * closeout bot stand in. A chat Orca already closed is skipped — there is nothing left to close, and
   * mailing it would only wake a dead chat.
   */
  const orphanCloseoutChats = (
    cardId: string,
    snapshot: Snapshot,
  ): { botId: string; botName: string; chatId: string }[] => {
    const closeoutChatId = cardState(cardId).cleanup?.closeoutChatId
    if (!closeoutChatId) return []
    const wanted = closeoutChatId.toLowerCase()
    for (const [botId, chats] of Object.entries(lastChatsByBot)) {
      const known = chats.find((candidate) => candidate.id.toLowerCase() === wanted)
      if (!known) continue
      if (known.closed === true) return []
      const bot = snapshot.bots.find((candidate) => candidate.id === botId)
      return [{ botId, botName: bot?.name ?? botId, chatId: closeoutChatId }]
    }
    const target = settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null
    return target ? [{ ...target, chatId: closeoutChatId }] : []
  }

  /** The bot that owns this orchestrator session: the configured one, else the card's own bot. */
  const orchestratorBotNameFor = (card: BoardCard, snapshot: Snapshot): string | null => {
    const fromSetting = settings.orchestratorBot.trim()
    if (fromSetting) return fromSetting
    if (card.orchestratorBotId) {
      const bot = snapshot.bots.find((candidate) => candidate.id === card.orchestratorBotId)
      if (bot) return bot.name
    }
    return lastTrees.get(card.cardId)?.root.botName ?? null
  }

  type UnbindSendOutcome =
    | { status: 'sent'; requestId?: string; messageId?: string; hostRequestId?: string }
    | { status: 'skipped' }
    | { status: 'aborted' }
    | { status: 'failed'; unknown: boolean; requestId?: string; message?: string }

  /** Shared host send gate for every unbind handoff (cleanup finish-line and stale-binding clear). */
  const sendUnbindMail = async (
    input: {
      bot: string
      chatId: string
      subject: string
      body: string
      payload: Record<string, unknown>
    },
    request: {
      requestId: string
      cycleId: string
      operationKey: string
      ensureCurrent?: () => Promise<boolean>
    },
  ): Promise<UnbindSendOutcome> => {
    const sent = await sendHandoffReliable(
      {
        bot: input.bot,
        chat: input.chatId,
        subject: input.subject,
        body: input.body,
        type: 'handoff',
        payload: JSON.stringify({ ...input.payload, requestId: request.requestId }),
      },
      {
        requestId: request.requestId,
        operation: 'unbind',
        fingerprint: shortFingerprint({
          kind: 'unbind',
          operationKey: request.operationKey,
          cycleId: request.cycleId,
        }),
        persistNotification: true,
        ...(request.ensureCurrent ? { beforeAttempt: request.ensureCurrent } : {}),
      },
    )
    if (sent.ok) {
      return {
        status: 'sent',
        requestId: sent.requestId ?? request.requestId,
        ...(sent.messageId ? { messageId: sent.messageId } : {}),
        ...(sent.hostRequestId ? { hostRequestId: sent.hostRequestId } : {}),
      }
    }
    if (mutationFailureCode(sent) === 'cycle_changed') {
      if (sent.hostAttempted === true) {
        return {
          status: 'failed',
          unknown: true,
          ...(sent.requestId ? { requestId: sent.requestId } : {}),
          message: sent.message,
        }
      }
      return { status: 'aborted' }
    }
    const unknown =
      isUnknownMutationFailure(sent) || mutationFailureCode(sent) === 'request_mismatch'
    return {
      status: 'failed',
      unknown,
      ...(sent.requestId ? { requestId: sent.requestId } : {}),
      message: sent.message,
    }
  }

  /** The finish-line自治 unbind: tell the secretary to silently drop every binding row for this session
   *  (and, for a non-Home session, to settle its own open Items). */
  const unbindOperationKeyFor = (cardId: string, sessionId: string | null | undefined): string =>
    cleanupUnbindOperationKey(cardId, sessionId)

  const sendUnbind = async (
    card: BoardCard,
    snapshot: Snapshot,
    request: {
      requestId: string
      cycleId: string
      operationKey: string
      ensureCurrent?: () => Promise<boolean>
    },
  ): Promise<UnbindSendOutcome> => {
    const bot = orchestratorBotNameFor(card, snapshot)
    if (!bot) return { status: 'failed', unknown: false, message: '找不到编排 Bot' }
    const sessionId = card.orchestratorChatId
    const client = getCli()
    const sessionKey = sessionId ? (normalizeSessionId(sessionId) ?? sessionId.trim().toLowerCase()) : ''
    // On-demand read-only probes: only skip the unbind mail when BOTH the binding table has no row
    // for this session AND the root chat has no open Item, and both reads succeeded. Any doubt or
    // probe failure falls back to sending so a real cleanup is never missed.
    let bindingsConfirmedAbsent = false
    if (sessionKey) {
      const botHomePath = lastBotHomePathByName.get(bot.trim().toLowerCase()) ?? null
      const actualBindingsPath = botHomePath
        ? `${botHomePath.replace(/\/+$/, '')}/memory/session-bindings.md`
        : null
      const configuredBindingsPath = settings.bindingFilePath.trim()
      // Only the target bot's own `memory/session-bindings.md` may prove absence. A global
      // `bindingFilePath` pointing at some other file must not suppress a real unbind mail.
      const isActualTargetFile =
        actualBindingsPath !== null &&
        (configuredBindingsPath.length === 0 ||
          normalizePathForCompare(configuredBindingsPath) === normalizePathForCompare(actualBindingsPath))
      if (isActualTargetFile && typeof client.readBindingsChecked === 'function') {
        try {
          const probe = await client.readBindingsChecked(actualBindingsPath)
          if (probe.ok) {
            bindingsConfirmedAbsent = !probe.rows.some(
              (row) =>
                (normalizeSessionId(row.sessionId) ?? row.sessionId.trim().toLowerCase()) === sessionKey,
            )
          }
        } catch {
          bindingsConfirmedAbsent = false
        }
      }
    }
    let itemsConfirmedAbsent = false
    if (bindingsConfirmedAbsent) {
      const botRecord = resolveBot(lastSnapshot?.bots ?? snapshot.bots, bot)
      if (botRecord) {
        try {
          const probe = await fetchItemsForChatVia(client, botRecord.id, sessionId)
          if (probe.ok && probe.unknown !== true) {
            itemsConfirmedAbsent = !probe.items.some(
              (item) => !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()),
            )
          }
        } catch {
          itemsConfirmedAbsent = false
        }
      }
    }
    if (bindingsConfirmedAbsent && itemsConfirmedAbsent) {
      orca.log(
        `task-flow: 跳过解绑通知（${sessionId} 在绑定表无记录且根会话无未关闭 Item；卡片 ${card.cardId}）`,
      )
      return { status: 'skipped' }
    }
    // Only a positively non-Home root chat may be told to settle its open Items: `root.home === false`.
    // A Home chat, or a card whose tree we cannot inspect (undefined), is conservatively left with the
    // delete-bindings-only instruction so a Home chat's Items are never touched.
    const settleOpenItems = lastTrees.get(card.cardId)?.root.home === false
    return await sendUnbindMail(
      {
        bot,
        chatId: sessionId,
        subject: `${UNBIND_MARKER} 清理全部绑定`,
        body: buildUnbindBody(sessionId, settleOpenItems),
        payload: { kind: 'unbind', sessionId, settleOpenItems },
      },
      request,
    )
  }

  /** Whether a chat is known to be closed in the latest chats or relation trees. */
  const chatIsClosed = (chatId: string): boolean => {
    const wanted = normalizeSessionId(chatId) ?? chatId.toLowerCase()
    for (const chats of Object.values(lastChatsByBot)) {
      const hit = chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
      if (hit) return hit.closed === true
    }
    for (const tree of lastTrees.values()) {
      for (const node of tree.nodes) {
        if ((normalizeSessionId(node.chatId) ?? node.chatId.toLowerCase()) === wanted) return node.closed
      }
    }
    return false
  }

  /** Whether a chat is known to be a Home chat in the latest chat read. */
  const chatIsHome = (chatId: string): boolean => {
    const wanted = normalizeSessionId(chatId) ?? chatId.toLowerCase()
    for (const chats of Object.values(lastChatsByBot)) {
      const hit = chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
      if (hit) return hit.home === true
    }
    return false
  }

  /** The bot that owns a chat: live chats first, then relation trees, then stored bindings. */
  const botIdForChat = (chatId: string): string | null => {
    const wanted = normalizeSessionId(chatId) ?? chatId.toLowerCase()
    for (const [botId, chats] of Object.entries(lastChatsByBot)) {
      if (chats.some((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)) return botId
    }
    for (const tree of lastTrees.values()) {
      const node = tree.nodes.find(
        (candidate) => (normalizeSessionId(candidate.chatId) ?? candidate.chatId.toLowerCase()) === wanted,
      )
      if (node?.botId) return node.botId
    }
    const binding = stored.bindings.find(
      (candidate) =>
        (normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()) === wanted,
    )
    if (binding) {
      const bot = resolveBot(lastSnapshot?.bots ?? [], binding.targetBot)
      if (bot) return bot.id
      if (binding.targetBot in lastChatsByBot) return binding.targetBot
    }
    return null
  }

  /** The bot name for a chat id, for MCP tools that receive only a chat id. */
  const botNameForChat = (chatId: string): string | null => {
    const botId = botIdForChat(chatId)
    if (!botId) return null
    const bot = lastSnapshot?.bots.find((candidate) => candidate.id === botId)
    return bot?.name ?? botId
  }

  /** Attempts `bot chats close` for the given chats, grouped by owning Bot. */
  const closeChatsForIds = async (
    chatIds: readonly string[],
    options?: { priority?: 'interactive' | 'background' },
  ): Promise<{ supported: boolean; results: Record<string, CloseChatOutcome>; error?: string }> => {
    const client = getCli()
    if (client.closeChatsSupported?.() === false) {
      return { supported: false, results: {} }
    }
    const results: Record<string, CloseChatOutcome> = {}
    const byBot = new Map<string, string[]>()
    for (const raw of chatIds) {
      const chatId = normalizeSessionId(raw) ?? raw
      const botId = botIdForChat(chatId)
      if (!botId) {
        // Unknown owner is an explicit refusal, never a silent fall-through to old Condition B.
        results[chatId] = {
          chatId,
          title: null,
          status: 'refused',
          reason: '无法确定该会话所属的 Bot',
        }
        continue
      }
      const list = byBot.get(botId) ?? []
      if (!list.includes(chatId)) list.push(chatId)
      byBot.set(botId, list)
    }
    for (const [botId, ids] of byBot) {
      const result = await client.closeChats(botId, ids, options)
      if (!result.supported) return { supported: false, results }
      if (!result.ok) {
        for (const id of ids) {
          results[id] = { chatId: id, title: null, status: 'refused', reason: result.error ?? '关闭会话失败' }
        }
        continue
      }
      const returnedIds = new Set<string>()
      for (const outcome of result.chats) {
        const id = normalizeSessionId(outcome.chatId) ?? outcome.chatId
        returnedIds.add(id)
        results[id] = { ...outcome, chatId: id }
      }
      for (const id of ids) {
        if (!returnedIds.has(id)) {
          results[id] = {
            chatId: id,
            title: null,
            status: 'refused',
            reason: 'orca bot chats close 未返回该会话的关闭结果',
          }
        }
      }
    }
    return { supported: true, results }
  }

  const noteCloseUnsupported = (): void => {
    noteWarning(CLOSE_UNSUPPORTED_WARNING)
  }

  /** Snapshot warnings, always carrying the one stable degradation hint when closeChats is absent. */
  const snapshotWarnings = (): string[] => {
    const list = [...warnings]
    for (const warning of agentWaitWarningByChat.values()) {
      if (!list.includes(warning)) list.push(warning)
    }
    const persistDetails: string[] = []
    if (lastPersistError) persistDetails.push(lastPersistError)
    if (lastLegacyCleanupError) persistDetails.push(lastLegacyCleanupError)
    if (!storageReady && !lastPersistError) {
      persistDetails.push('分片读取未完成（storage_unavailable）')
    }
    for (const detail of persistDetails) {
      const persistWarning = `${PERSIST_WARNING_PREFIX}：${detail}`
      if (!list.includes(persistWarning)) list.push(persistWarning)
    }
    if (getCli().closeChatsSupported?.() === false && !list.includes(CLOSE_UNSUPPORTED_WARNING)) {
      list.push(CLOSE_UNSUPPORTED_WARNING)
    }
    return list
  }

  /**
   * 0.6.0: after a reclaim and its unbind handoff, close the non-Home orchestrator root chat when
   * the setting is on and the root holds no open Item / live Worker / working Agent. A refusal is
   * only logged and kept as a light note; it never blocks the card's completion.
   */
  const closeOrchestratorRootAfterReclaim = async (
    card: BoardCard,
    snapshot: Snapshot,
  ): Promise<{ closed: boolean; note: string | null }> => {
    if (!settings.closeOrchestratorOnReclaim) return { closed: false, note: null }
    const client = getCli()
    if (client.closeChatsSupported?.() === false) return { closed: false, note: null }
    const tree = lastTrees.get(card.cardId)
    if (!tree || tree.root.home === true) return { closed: false, note: null }
    const rootId = normalizeSessionId(card.orchestratorChatId) ?? card.orchestratorChatId
    const rootNode = tree.nodes.find((node) => (normalizeSessionId(node.chatId) ?? node.chatId) === rootId)
    if (!rootNode) return { closed: false, note: null }
    const configured = settings.orchestratorBot.trim()
      ? resolveBot(snapshot.bots, settings.orchestratorBot)
      : null
    const botId = rootNode.botId ?? card.orchestratorBotId ?? configured?.id ?? null
    if (!botId) return { closed: false, note: null }
    // Unknown Items must never be read as zero: skip this pass and retry on a later scan.
    if (lastItemsUnknownBots.has(botId)) return { closed: false, note: null }
    const openItems = rootNode.items.filter(
      (item) => !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()),
    ).length
    if (openItems > 0) return { closed: false, note: null }
    if (rootNode.workers.some((worker) => worker.active)) return { closed: false, note: null }
    const rootChat = chatsBySession(lastChatsByBot).get(rootId.toLowerCase())
    const rootAgentBusy = lastAgents.some((agent) => {
      if ((normalizeSessionId(agent.orcaSessionId) ?? '') !== rootId) return false
      const state = (agent.state ?? '').trim().toLowerCase()
      return state === 'open' || agentIsRunningOrWaiting(agent.state)
    })
    if (rootAgentBusy) return { closed: false, note: null }
    if (
      rootNode.lastTurn?.state === 'open' ||
      rootChat?.lastTurn?.state === 'open'
    ) {
      return { closed: false, note: null }
    }
    const unreadToRoot = lastInbox.some(
      (message) =>
        message.read === 0 &&
        (normalizeSessionId(message.to_handle) ?? '') === rootId,
    )
    if (unreadToRoot) return { closed: false, note: null }
    // Never close in the same moment as the unbind handoff: wait for the next round so the root has
    // a chance to settle (no open Items / no unread / no working Agent). A definitively skipped
    // unbind (no binding row and no open Item) anchors the same wait on the cleanup update time.
    const cleanup = cardState(card.cardId).cleanup
    const settleAnchor =
      cleanup?.unboundSent === true ? cleanup.unboundAt : cleanup?.updatedAt
    if (settleAnchor !== undefined && now() - settleAnchor < ROOT_CLOSE_SETTLE_MS) {
      return { closed: false, note: null }
    }
    const result = await client.closeChats(botId, [rootId])
    if (!result.supported) {
      noteCloseUnsupported()
      return { closed: false, note: null }
    }
    if (!result.ok) {
      const errorText = sanitizeReasonText(result.error ?? '未知原因', rootId)
      orca.log(`task-flow: 自动关闭编排会话 ${rootId} 失败：${errorText}`)
      return { closed: false, note: `编排会话未能自动关闭：${errorText}` }
    }
    const outcome = result.chats.find(
      (chat) => (normalizeSessionId(chat.chatId) ?? chat.chatId) === rootId,
    )
    if (!outcome) return { closed: false, note: null }
    if (outcome.status === 'closed' || outcome.status === 'already-closed' || outcome.status === 'gone') {
      orca.log(`task-flow: 已自动关闭编排会话 ${rootId}`)
      return { closed: true, note: null }
    }
    const classified = classifyCloseRefusal(outcome.reason)
    orca.log(`task-flow: 编排会话 ${rootId} 未关闭：${outcome.reason ?? ''}`)
    return { closed: false, note: `编排会话未能自动关闭：${classified.message}` }
  }

  /** All persisted unbind records for a card, seeding the legacy singular marker when needed. */
  const unbindRecordsOf = (
    cardId: string,
    state: StoredCardState,
  ): Record<string, NonNullable<StoredCardState['unbindHandoff']>> => {
    const records: Record<string, NonNullable<StoredCardState['unbindHandoff']>> = {
      ...(state.unbindHandoffs ?? {}),
    }
    if (state.unbindHandoff) {
      const key = normalizeUnbindOperationKey(cardId, state.unbindHandoff.operationKey)
      if (!records[key]) records[key] = { ...state.unbindHandoff, operationKey: key }
    }
    return records
  }

  const writeUnbindRecords = async (
    cardId: string,
    records: Record<string, NonNullable<StoredCardState['unbindHandoff']>>,
    cleanupPatch?: Partial<NonNullable<StoredCardState['cleanup']>>,
  ): Promise<void> => {
    const latest = stored.cards[cardId] ?? {}
    const next: StoredCardState = {
      ...latest,
      ...(cleanupPatch && latest.cleanup ? { cleanup: { ...latest.cleanup, ...cleanupPatch } } : {}),
    }
    const values = Object.values(records)
    if (values.length > 0) {
      const newest = values.reduce((left, right) => (right.updatedAt >= left.updatedAt ? right : left))
      next.unbindHandoffs = records
      next.unbindHandoff = newest
      await setCardState(cardId, next)
      return
    }
    const { unbindHandoff: _single, unbindHandoffs: _map, ...rest } = next
    await setCardState(cardId, rest, { clearUnbindHandoff: true })
  }

  const recordOfUnbindOperation = (
    cardId: string,
    state: StoredCardState,
    operationKey: string,
  ): NonNullable<StoredCardState['unbindHandoff']> | undefined => {
    const records = unbindRecordsOf(cardId, state)
    return records[operationKey]
  }

  /**
   * The single `[task-flow:unbind]` transition gate. Operation keys distinguish whole-session and
   * single-target scopes; the reservation is persisted BEFORE the host call so concurrent entry,
   * cleanup rebuilds and stale reads cannot dispatch the same unbind twice. Definite non-delivery
   * failures release the reservation; unknown outcomes keep the original request/params/fingerprint.
   */
  const transitionUnbindOperation = async (params: {
    cardId: string
    operationKey: string
    mirrorCleanup: boolean
    validate?: (state: StoredCardState) => boolean
    send: (request: {
      requestId: string
      cycleId: string
      operationKey: string
      ensureCurrent: () => Promise<boolean>
    }) => Promise<UnbindSendOutcome>
  }): Promise<{ status: 'sent' | 'alreadySent' | 'failed' | 'skipped' }> => {
    const { cardId, operationKey } = params
    if (unbindingCards.has(cardId)) return { status: 'skipped' }
    const initial = cardState(cardId)
    const initialRecord = recordOfUnbindOperation(cardId, initial, operationKey)
    if (initialRecord?.state === 'sent') {
      if (params.mirrorCleanup) {
        const latest = cardState(cardId)
        if (latest.cleanup && latest.cleanup.unboundSent !== true) {
          await setCardState(cardId, {
            ...latest,
            cleanup: {
              ...latest.cleanup,
              unboundSent: true,
              unboundAt:
                latest.cleanup.unboundAt ?? initialRecord.sentAt ?? initialRecord.updatedAt,
            },
          })
        }
      }
      return { status: 'alreadySent' }
    }
    if (initialRecord?.state === 'skipped') return { status: 'skipped' }
    if (params.mirrorCleanup && initial.cleanup?.unboundSent === true && !initialRecord) {
      const records = unbindRecordsOf(cardId, initial)
      const nowAt = now()
      records[operationKey] = {
        operationKey,
        requestId: `legacy:${operationKey}`,
        state: 'sent',
        updatedAt: initial.cleanup.unboundAt ?? initial.cleanup.updatedAt ?? nowAt,
        ...(initial.cleanup.unboundAt !== undefined ? { sentAt: initial.cleanup.unboundAt } : {}),
      }
      await writeUnbindRecords(cardId, records)
      return { status: 'alreadySent' }
    }
    // Claim re-entry synchronously before the first await.
    unbindingCards.add(cardId)
    try {
      const state = cardState(cardId)
      if (params.validate && !params.validate(state)) return { status: 'skipped' }
      const records = unbindRecordsOf(cardId, state)
      const existing = records[operationKey]
      if (existing?.state === 'sent') {
        if (params.mirrorCleanup && state.cleanup && state.cleanup.unboundSent !== true) {
          await writeUnbindRecords(cardId, records, {
            unboundSent: true,
            unboundAt: state.cleanup.unboundAt ?? existing.sentAt ?? existing.updatedAt,
          })
        }
        return { status: 'alreadySent' }
      }
      const existingSending =
        existing?.state === 'sending' && existing.requestId.length > 0
      const originalExisting = existing ? { ...existing } : undefined
      const requestId = existingSending ? existing!.requestId : randomUUID()
      const cycleId =
        existingSending && existing!.cycleId && existing!.cycleId.length > 0
          ? existing!.cycleId
          : requestId
      const reservedAt = now()
      const reservedRecords = {
        ...records,
        [operationKey]: {
          operationKey,
          requestId,
          cycleId,
          state: 'sending' as const,
          updatedAt: reservedAt,
        },
      }
      await writeUnbindRecords(cardId, reservedRecords)
      const reserved = cardState(cardId)
      const reservedRecord = recordOfUnbindOperation(cardId, reserved, operationKey)
      if (
        !reservedRecord ||
        reservedRecord.requestId !== requestId ||
        reservedRecord.state !== 'sending'
      ) {
        return { status: 'skipped' }
      }
      if (params.validate && !params.validate(reserved)) {
        const latestRecords = unbindRecordsOf(cardId, reserved)
        const latestRecord = latestRecords[operationKey]
        if (latestRecord?.requestId === requestId) {
          if (existingSending && originalExisting) {
            // Only a reservation newly created this round may be revoked; an older unknown sending
            // reservation must keep its original cycle/request id for the next idempotent retry.
            latestRecords[operationKey] = originalExisting
          } else {
            delete latestRecords[operationKey]
          }
          await writeUnbindRecords(cardId, latestRecords)
        }
        return { status: 'skipped' }
      }
      const ensureCurrent = async (): Promise<boolean> => {
        const latest = cardState(cardId)
        const latestRecord = recordOfUnbindOperation(cardId, latest, operationKey)
        if (
          !latestRecord ||
          latestRecord.state !== 'sending' ||
          latestRecord.requestId !== requestId ||
          latestRecord.cycleId !== cycleId
        ) {
          return false
        }
        return !params.validate || params.validate(latest)
      }
      let outcome: UnbindSendOutcome
      try {
        outcome = await params.send({ requestId, cycleId, operationKey, ensureCurrent })
      } catch (error) {
        orca.log(
          `task-flow: 解绑通知发送异常（卡片 ${cardId}）：${error instanceof Error ? error.message : String(error)}`,
        )
        outcome = { status: 'failed', unknown: true, requestId }
      }
      if (outcome.status === 'aborted') {
        const latest = cardState(cardId)
        const latestRecords = unbindRecordsOf(cardId, latest)
        const latestRecord = latestRecords[operationKey]
        if (latestRecord?.requestId === requestId) {
          if (existingSending && originalExisting) {
            latestRecords[operationKey] = originalExisting
          } else {
            delete latestRecords[operationKey]
          }
          await writeUnbindRecords(cardId, latestRecords)
        }
        return { status: 'skipped' }
      }
      if (outcome.status === 'skipped') {
        const latest = cardState(cardId)
        const latestRecords = unbindRecordsOf(cardId, latest)
        const latestRecord = latestRecords[operationKey]
        if (latestRecord?.requestId === requestId) {
          // A confirmed skip (nothing to unbind) is persisted distinctly: it is NOT a sent handoff
          // and never proves a self-triggered root turn, but later polls need not re-probe.
          latestRecords[operationKey] = {
            ...latestRecord,
            state: 'skipped',
            updatedAt: now(),
          }
          await writeUnbindRecords(cardId, latestRecords)
        }
        return { status: 'skipped' }
      }
      if (outcome.status === 'failed') {
        const latest = cardState(cardId)
        const latestRecords = unbindRecordsOf(cardId, latest)
        const latestRecord = latestRecords[operationKey]
        if (latestRecord?.requestId === requestId) {
          if (outcome.unknown) {
            latestRecords[operationKey] = {
              ...latestRecord,
              requestId: outcome.requestId || requestId,
              cycleId,
              state: 'sending',
            }
            await writeUnbindRecords(cardId, latestRecords)
          } else {
            delete latestRecords[operationKey]
            await writeUnbindRecords(cardId, latestRecords)
          }
        }
        return { status: 'failed' }
      }
      const latest = cardState(cardId)
      const latestRecords = unbindRecordsOf(cardId, latest)
      const latestRecord = latestRecords[operationKey]
      if (!latestRecord || latestRecord.requestId !== requestId) {
        // A drag-out or fresh binding took the card while the mail was in flight; never resurrect it.
        return { status: 'skipped' }
      }
      // The host already confirmed delivery for this same reservation cycle; keep the sent receipt
      // even if cleanup state / pending list changed while the async send was in flight.
      const sentAt = now()
      const sentRecord = {
        operationKey,
        requestId: outcome.requestId || requestId,
        cycleId,
        state: 'sent' as const,
        updatedAt: sentAt,
        sentAt,
        ...(outcome.messageId ? { messageId: outcome.messageId } : {}),
      }
      latestRecords[operationKey] = sentRecord
      await writeUnbindRecords(
        cardId,
        latestRecords,
        params.mirrorCleanup ? { unboundSent: true, unboundAt: sentAt } : undefined,
      )
      return { status: 'sent' }
    } finally {
      unbindingCards.delete(cardId)
    }
  }

  /** Only temporary Agent/safety-red-line blocks may auto-recover or be retried. */
  const transientSafetyBlockedCleanup = (
    cleanup: NonNullable<StoredCardState['cleanup']>,
  ): boolean =>
    cleanup.blockedBySafety === true ||
    (cleanup.message ?? '').trim() === '仍有运行中或等待回复的 Agent'

  const cleanupArchiveIntent = (
    state: StoredCardState,
    cleanup: NonNullable<StoredCardState['cleanup']>,
  ): boolean =>
    cleanup.state === 'blocked' ||
    state.archivedAt !== undefined ||
    cleanup.archiveOnReclaim === true

  const cleanupAllowsUnbind = (state: StoredCardState): boolean => {
    const cleanup = state.cleanup
    if (!cleanup) return false
    // Only a cleanup that actually issued the close commands (cleaning) or finished reclaiming may
    // unbind: a delegated closeout (`closing_out`) with an empty list still has work pending.
    if (cleanup.state !== 'cleaning' && cleanup.state !== 'reclaimed') return false
    if ((cleanup.pendingChatIds?.length ?? 0) > 0) return false
    return true
  }

  const transitionUnbind = async (
    cardId: string,
    snapshot: Snapshot,
    options?: { pendingChatIds?: string[] },
  ): Promise<{ status: 'sent' | 'alreadySent' | 'failed' | 'skipped' }> => {
    if ((options?.pendingChatIds?.length ?? 0) > 0) return { status: 'skipped' }
    if (unbindingCards.has(cardId)) return { status: 'skipped' }
    const state = cardState(cardId)
    if (!state.cleanup || !cleanupAllowsUnbind(state)) return { status: 'skipped' }
    const card = snapshot.cards.find((candidate) => candidate.cardId === cardId)
    if (!card) return { status: 'skipped' }
    const operationKey = unbindOperationKeyFor(card.cardId, card.orchestratorChatId ?? card.cardId)
    return await transitionUnbindOperation({
      cardId,
      operationKey,
      mirrorCleanup: true,
      validate: cleanupAllowsUnbind,
      send: (request) => sendUnbind(card, snapshot, request),
    })
  }

  /**
   * The 收尾闭环「无下游剩余」联动：when a cleanup either sent every close command and left no
   * downstream behind (nothing to wait on), fire the one-time unbind so the secretary forgets the
   * session. All sends go through {@link transitionUnbind}.
   */
  const maybeUnbindAfterCleanup = async (
    cardId: string,
    snapshot: Snapshot,
    pendingChatIds: string[],
  ): Promise<void> => {
    const result = await transitionUnbind(cardId, snapshot, { pendingChatIds })
    if (result.status !== 'sent' && result.status !== 'alreadySent') return
    const latest = cardState(cardId)
    if (!latest.cleanup || latest.cleanup.state !== 'reclaimed') return
    if (latest.cleanup.orchestratorRootClosed || latest.cleanup.orchestratorCloseNote) return
    const card = snapshot.cards.find((candidate) => candidate.cardId === cardId)
    if (!card) return
    const outcome = await closeOrchestratorRootAfterReclaim(card, snapshot)
    if (!outcome.closed && !outcome.note) return
    const after = cardState(cardId)
    if (!after.cleanup || after.unbindHandoff?.state !== 'sent') return
    await setCardState(cardId, {
      ...after,
      cleanup: {
        ...after.cleanup,
        ...(outcome.closed ? { orchestratorRootClosed: true } : {}),
        ...(outcome.note ? { orchestratorCloseNote: outcome.note } : {}),
      },
    })
  }

  /**
   * A worktree the closeout already deleted is cleaned, not broken: a path gone from disk (ENOENT) is
   * a ghost reclaimed externally, so it must never be probed or sent to the closeout bot — even when
   * a stale `worktree ps` cache still lists it. A present path, or one whose presence cannot be
   * judged (EACCES), is kept so a real permission failure stays visible instead of being swallowed.
   */
  const pruneReclaimedWorktrees = (paths: string[]): string[] =>
    paths.filter((path) => pathPresence(path) !== 'absent')

  /** The paths a card's tree still really has, and the ghost paths it must not show or probe. */
  const liveWorktreePaths = (
    tree: SessionRelationTree,
  ): { live: string[]; ghosts: string[] } => {
    const paths = [...new Set(tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))]
    const live = pruneReclaimedWorktrees(paths)
    const kept = new Set(live)
    return { live, ghosts: paths.filter((path) => !kept.has(path)) }
  }

  /**
   * Child worktree paths another task is (or was) actively dispatching in. Such a worktree must never
   * be a closeout/deletion candidate: cleaning it would throw away another task's code (W1 reuse
   * guard). A path counts as reused when a live worker outside this tree runs in it, or when another
   * non-archived card's tree still links that same path.
   */
  const reusedWorktreePathsOf = (tree: SessionRelationTree): string[] => {
    const ownPaths = new Set(tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))
    const ownDispatches = new Set(tree.nodes.flatMap((node) => node.workers.map((worker) => worker.dispatchId)))
    const reused = new Set<string>()
    for (const worker of lastWorkers) {
      if (ownDispatches.has(worker.dispatchId)) continue
      // A finished, parked worker (stage.activity === 'done') is not live: it must never mark another
      // task's worktree as reused, or its own worktree would be wrongly excluded from cleanup.
      if (isFinishedParkedWorker(worker)) continue
      if (normalizeWorkerState(worker.state) !== 'working') continue
      const path = workspacePathOf(worker.workspace)
      if (path && ownPaths.has(path)) reused.add(path)
    }
    const ownChatIds = new Set(tree.nodes.map((node) => node.chatId))
    for (const other of lastTrees.values()) {
      if (other === tree) continue
      if (cardState(other.root.chatId).archivedAt !== undefined) continue
      for (const node of other.nodes) {
        if (ownChatIds.has(node.chatId)) continue
        for (const worktree of node.worktrees) {
          if (ownPaths.has(worktree.path)) reused.add(worktree.path)
        }
      }
    }
    return [...reused]
  }

  const inspectionFor = async (cardId: string): Promise<CloseoutInspection | null> => {
    const tree = lastTrees.get(cardId)
    if (!tree) return null
    // A worktree the closeout already deleted must never reach the modal or the closeout request:
    // probing it only invents a Git error and asks the closeout bot to clean a folder that is gone.
    const { live, ghosts } = liveWorktreePaths(tree)
    const at = now()
    const probes: Record<string, GitProbe> = {}
    const missing: string[] = []
    for (const path of live) {
      const key = normalizePathForCompare(path)
      const cached = gitProbeCache.get(key)
      const probedAt = gitProbeFreshAt.get(key)
      if (cached && probedAt !== undefined && at - probedAt <= GIT_PROBE_FRESH_WINDOW_MS) {
        probes[path] = cached
      } else {
        missing.push(path)
      }
    }
    if (missing.length > 0) Object.assign(probes, await probeAll(missing))
    return inspectCleanup({
      cardId,
      tree,
      gitProbes: probes,
      excludePaths: ghosts,
      excludeReusedPaths: reusedWorktreePathsOf(tree),
    })
  }

  const fetchItemsForChatVia = async (
    client: OrcaCli,
    botId: string,
    chatId: string,
  ): Promise<{ ok: boolean; items: RawItem[]; unknown?: boolean }> => {
    if (typeof client.botItemsForChat === 'function') {
      try {
        return await client.botItemsForChat(botId, chatId)
      } catch {
        return { ok: false, items: [], unknown: true }
      }
    }
    let raw: RawItem[]
    try {
      raw = await client.botItems(botId, { all: true })
    } catch {
      return { ok: false, items: [], unknown: true }
    }
    if (client.botItemsFailedBots?.().has(botId)) return { ok: false, items: [], unknown: true }
    return {
      ok: true,
      items: raw.filter((item) => normalizeSessionId(item.chat?.id) === chatId),
      unknown: false,
    }
  }

  const fetchUnreadForChatVia = async (
    client: OrcaCli,
    chatId: string,
  ): Promise<{ ok: boolean; messages: RawInboxMessage[]; unknown?: boolean }> => {
    if (typeof client.orchestrationInboxForChat === 'function') {
      return await client.orchestrationInboxForChat(chatId)
    }
    // Fallback for partial test doubles / old hosts: the last global inbox is still inbound-only when
    // counted through `unreadCountFromInbox`, but a failed inbox probe must stay fail-safe unknown.
    if (client.probeFailures?.().inbox === true) return { ok: false, messages: [], unknown: true }
    return { ok: true, messages: lastInbox, unknown: false }
  }

  /**
   * B1: recompute a single chat's LATEST close readiness at the moment the orphan stop-loss is about to
   * silently let an alert go. The 15s snapshot must never fan out per-chat inbox reads, but this rare
   * threshold check may: it re-reads the target's Items and inbound unread so a chat that quietly gained
   * an open Item / unread mail / active Worker / running Agent / needs-you is never silently archived.
   */
  const latestChatReadiness = async (chatId: string): Promise<ChatCloseReadiness | null> => {
    const wanted = normalizeSessionId(chatId) ?? chatId.trim().toLowerCase()
    if (!wanted) return null
    const client = getCli()
    const tree =
      [...lastTrees.values()].find((candidate) =>
        candidate.nodes.some((node) => (normalizeSessionId(node.chatId) ?? node.chatId) === wanted),
      ) ??
      ({ root: null, nodes: [], flowNodes: [], driftAlerts: [], generatedAt: now() } as unknown as SessionRelationTree)
    const botId = botIdForChat(wanted)
    const readinessMap = await chatCleanupFactsOf({
      tree,
      chatsByBot: lastChatsByBot,
      itemsByBot: lastItemsByBot,
      workers: lastWorkers,
      workerDetails: lastWorkerDetails,
      agents: lastAgents,
      unknownItemBots: lastItemsUnknownBots,
      extraChatIds: [wanted],
      targetChatIds: [wanted],
      ...(botId ? { resolveBotId: () => botId } : {}),
      fetchItemsForChat: (b, c) => fetchItemsForChatVia(client, b, c),
      fetchUnreadForChat: (c) => fetchUnreadForChatVia(client, c),
    })
    return readinessMap[wanted] ?? null
  }

  /** B1: a chat is safe to silently let go only when every safety red line is provably clear. */
  const readinessAllowsSilentPass = (readiness: ChatCloseReadiness | null): boolean => {
    if (!readiness) return false
    return (
      readiness.itemsUnknown === false &&
      readiness.openItemsCount === 0 &&
      readiness.pendingNeedsYouItemIds.length === 0 &&
      readiness.activeWorkerCount === 0 &&
      readiness.runningOrWaitingAgent === false &&
      readiness.lastTurn?.state !== 'open' &&
      readiness.unreadUnknown === false &&
      readiness.unreadCount === 0
    )
  }

  /**
   * P2-2/B3: the shared pre-close safety red lines (active Worker / running-waiting Agent / pending
   * needs-you / unknown item probe / unknown unread probe). Both moveCard→done and the mobile
   * executeCleanup endpoint call this so neither path can bypass the guard.
   */
  const cardSafetyReasonsFor = (tree: SessionRelationTree): string[] => {
    const downstream = tree.nodes.filter((node) => node.depth > 0)
    const downstreamChatIds = new Set(
      downstream.map((node) => normalizeSessionId(node.chatId)).filter((id): id is string => Boolean(id)),
    )
    const safetyReasons: string[] = []
    const activeWorkers = downstream
      .flatMap((node) => node.workers)
      .filter((worker) => worker.active || normalizeWorkerState(worker.state) === 'working').length
    if (activeWorkers > 0) safetyReasons.push(`仍有 ${activeWorkers} 个活跃 Worker`)
    if (
      lastAgents.some(
        (agent) =>
          downstreamChatIds.has(normalizeSessionId(agent.orcaSessionId) ?? '') &&
          agentIsRunningOrWaiting(agent.state),
      )
    ) {
      safetyReasons.push('仍有运行中或等待回复的 Agent')
    }
    const needsYouCount = downstream
      .flatMap((node) => node.items)
      .filter((item) => String(item.status ?? '').trim().toLowerCase().replace(/-/g, '_') === 'needs_you').length
    if (needsYouCount > 0) safetyReasons.push(`仍有 ${needsYouCount} 项待你拍板的事项`)
    const unknownItems = downstream.some(
      (node) =>
        node.itemsKnown === false ||
        Boolean(node.botId && lastItemsUnknownBots.has(node.botId)),
    )
    if (unknownItems) safetyReasons.push('开放 Item 探针失败，无法确认是否已结清')
    const unreadUnknown = getCli().probeFailures?.().inbox === true
    if (unreadUnknown) safetyReasons.push('未读邮件探针失败，无法确认是否清净')
    if (downstream.some((node) => node.lastTurn?.state === 'open')) {
      safetyReasons.push('仍有运行中或等待回复的 Agent')
    }
    return safetyReasons
  }

  /** Extracts the structured `senderPayload` of an inbox row (object, JSON string, or nested payload). */
  const senderPayloadOf = (message: RawInboxMessage): Record<string, unknown> | null => {
    const parse = (value: unknown): unknown => {
      if (typeof value !== 'string') return value
      try {
        return JSON.parse(value)
      } catch {
        return null
      }
    }
    const asUnbindPayload = (value: unknown): Record<string, unknown> | null => {
      const parsed = parse(value)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      const record = parsed as Record<string, unknown>
      if (record.senderPayload !== undefined) {
        const nested = asUnbindPayload(record.senderPayload)
        if (nested) return nested
      }
      return record.kind === 'unbind' ? record : null
    }
    const raw = message as unknown as Record<string, unknown>
    if (raw.senderPayload !== undefined) {
      const direct = asUnbindPayload(raw.senderPayload)
      if (direct) return direct
    }
    const parsed = parse(raw.payload)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      if (record.senderPayload !== undefined) {
        const nested = asUnbindPayload(record.senderPayload)
        if (nested) return nested
      }
      return asUnbindPayload(parsed)
    }
    return null
  }

  /**
   * The root chat whose current turn is provably the one our own `[task-flow:unbind]` receipt woke.
   * Fail-closed: requires a persisted host receipt (requestId + messageId + sentAt) matching the
   * latest inbound message (from_handle=plugin:task-flow, senderPayload.kind=unbind), the matching
   * plugin handoff as `lastAsked`, and no later inbound mail. Any gap or later message revokes it.
   */
  const rootUnbindTurnExempt = (
    tree: SessionRelationTree,
    card: BoardCard,
    _cleanup: NonNullable<StoredCardState['cleanup']>,
    state: StoredCardState,
  ): string | null => {
    const rawRootId = tree.root?.chatId ?? card.cardId
    const rootId = normalizeSessionId(rawRootId) ?? rawRootId.trim().toLowerCase()
    if (!rootId) return null
    const operationKey = unbindOperationKeyFor(card.cardId, card.orchestratorChatId ?? rootId)
    const handoff = recordOfUnbindOperation(card.cardId, state, operationKey)
    if (
      !handoff ||
      handoff.state !== 'sent' ||
      !handoff.requestId ||
      handoff.requestId.startsWith('legacy:') ||
      !handoff.messageId ||
      typeof handoff.sentAt !== 'number' ||
      !Number.isFinite(handoff.sentAt)
    ) {
      return null
    }
    let rootChat: RawChat | undefined
    for (const chats of Object.values(lastChatsByBot)) {
      const hit = chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === rootId)
      if (hit) {
        rootChat = hit
        break
      }
    }
    const lastAsked = rootChat?.lastAsked ?? ''
    if (lastAsked.trim().length === 0) return null
    // Bind the actual current turn envelope strictly: a pasted/quoted `From:`/`Subject:` anywhere
    // in the message body must never be read as this plugin's handoff header.
    const lastAskedLines = lastAsked.split('\n')
    const fromLine = lastAskedLines[0] ?? ''
    const subjectLine = lastAskedLines[1] ?? ''
    if (
      !/^──── From: PLUGIN:TASK-FLOW \(plugin:task-flow\) \(handoff\) ────$/.test(
        fromLine.trimEnd(),
      )
    ) {
      return null
    }
    if (!/^Subject: \[task-flow:unbind\](?:\s|$)/.test(subjectLine.trimEnd())) return null
    const inbound = lastInbox.filter(
      (message) => (normalizeSessionId(message.to_handle) ?? '') === rootId,
    )
    const receipt = inbound.find((message) => String(message.id) === handoff.messageId)
    if (!receipt) return null
    if ((receipt.from_handle ?? '').trim().toLowerCase() !== 'plugin:task-flow') return null
    const payload = senderPayloadOf(receipt)
    if (
      !payload ||
      payload.kind !== 'unbind' ||
      String(payload.requestId ?? '').trim() !== handoff.requestId
    ) {
      return null
    }
    if (payload.sessionId !== undefined) {
      const payloadSession = normalizeSessionId(String(payload.sessionId))
      if (payloadSession !== rootId) return null
    }
    const createdAt = Date.parse(receipt.created_at ?? '')
    if (!Number.isFinite(createdAt) || createdAt < handoff.sentAt - 5000) return null
    // Same-timestamp mail cannot prove ordering by id comparison: any other inbound message at or
    // after the receipt timestamp revokes the exemption (fail-closed).
    if (
      inbound.some((message) => {
        if (String(message.id) === String(receipt.id)) return false
        return mailCreatedAt(message) >= createdAt
      })
    ) {
      return null
    }
    return rootId
  }

  /** Cleanup-only bridge scan: shared graph stays clean, cleanup entries share this traversal. */
  const cleanupBridgeScanFor = (
    cardId: string,
    tree: SessionRelationTree | null | undefined,
    bots?: readonly RawBot[] | null,
    overrides?: {
      bindings?: readonly BindingRow[]
      discoveredEdges?: readonly StoredEdge[]
      chatsByBot?: Record<string, RawChat[]>
      trees?: ReadonlyMap<string, SessionRelationTree>
    },
  ): CleanupDescendantScanResult => {
    const scanBindings = overrides?.bindings ?? lastBindings
    const scanEdges = overrides?.discoveredEdges ?? stored.discoveredEdges ?? []
    const scanChatsByBot = overrides?.chatsByBot ?? lastChatsByBot
    const scanTrees = overrides?.trees ?? lastTrees
    const orchestrator = resolveBot([...(bots ?? lastSnapshot?.bots ?? [])], settings.orchestratorBot)
    const rootId = normalizeSessionId(cardId)
    const knownRootChatIds = new Set<string>()
    const addKnownRoot = (raw: string | null | undefined): void => {
      const id = normalizeSessionId(raw)
      if (id) knownRootChatIds.add(id)
    }
    addKnownRoot(cardId)
    for (const id of Object.keys(stored.cards)) addKnownRoot(id)
    const protectedChatIds = new Set<string>()
    if (orchestrator) {
      for (const chat of scanChatsByBot[orchestrator.id] ?? []) {
        const id = normalizeSessionId(chat.id)
        if (id) protectedChatIds.add(id)
      }
    }
    // Nodes reachable from the current root through shared tree + persisted bindings/edges are this
    // root's own bridge branch. A buildGraph tree rooted at one of them (e.g. a released/closed mid
    // 4d31) is only a fallback isolated tree and must not be treated as another real task tree.
    const currentTreeChildren = new Map<string, string[]>()
    if (tree) {
      for (const node of [tree.root, ...(tree.nodes ?? [])]) {
        const nodeId = normalizeSessionId(node?.chatId)
        if (!nodeId) continue
        const children = (node.children ?? [])
          .map((child) => normalizeSessionId(child.chatId))
          .filter((child): child is string => Boolean(child))
        if (children.length > 0) currentTreeChildren.set(nodeId, children)
      }
    }
    const bindingChildrenByOwner = new Map<string, string[]>()
    for (const binding of scanBindings) {
      const owner = normalizeSessionId(binding.sessionId)
      const target = normalizeSessionId(binding.targetChatId)
      if (!owner || !target || owner === target) continue
      const list = bindingChildrenByOwner.get(owner) ?? []
      list.push(target)
      bindingChildrenByOwner.set(owner, list)
    }
    const edgeChildrenByParent = new Map<string, string[]>()
    for (const edge of scanEdges) {
      const parent = normalizeSessionId(edge.parent)
      const child = normalizeSessionId(edge.child)
      if (!parent || !child || parent === child) continue
      const list = edgeChildrenByParent.get(parent) ?? []
      list.push(child)
      edgeChildrenByParent.set(parent, list)
    }
    const bridgeReachable = new Set<string>()
    if (rootId) {
      bridgeReachable.add(rootId)
      const queue = [rootId]
      while (queue.length > 0) {
        const current = queue.shift() as string
        const nexts = [
          ...(currentTreeChildren.get(current) ?? []),
          ...(bindingChildrenByOwner.get(current) ?? []),
          ...(edgeChildrenByParent.get(current) ?? []),
        ]
        for (const next of nexts) {
          if (!next || next === rootId || bridgeReachable.has(next)) continue
          bridgeReachable.add(next)
          queue.push(next)
        }
      }
    }
    const otherRootTrees = [...scanTrees.values()].filter((candidate) => {
      const candidateRootId = normalizeSessionId(candidate.root.chatId)
      if (
        candidate === tree ||
        candidateRootId === null ||
        candidateRootId === rootId ||
        (rootId !== null && bridgeReachable.has(candidateRootId))
      ) {
        return false
      }
      if (knownRootChatIds.has(candidateRootId)) return true
      // Unpersisted real task trees with descendants (e.g. [other, dc06]) still count as known
      // roots when this card has a shared tree; single-node orphan target trees stay closable.
      return Boolean(tree) && (candidate.nodes?.length ?? 0) > 1
    })
    return scanCleanupDescendants({
      rootChatId: cardId,
      tree: tree ?? null,
      otherRootTrees,
      knownRootChatIds,
      bindings: scanBindings,
      discoveredEdges: scanEdges,
      chatsByBot: scanChatsByBot,
      protectedChatIds,
    })
  }

  const cardSafetyFrom = (
    tree: SessionRelationTree,
    targetIds: string[],
    readiness: Record<string, ChatCloseReadiness>,
    exemptRootChatId: string | null = null,
    extraReasons: string[] = [],
  ): CardConvergenceSafety => {
    const treeChatIds = new Set(
      tree.nodes.map((node) => normalizeSessionId(node.chatId)).filter((id): id is string => Boolean(id)),
    )
    const treeActiveWorkers = tree.nodes
      .flatMap((node) => node.workers)
      .filter((worker) => worker.active || normalizeWorkerState(worker.state) === 'working').length
    const treeRunningAgents = lastAgents.some((agent) => {
      const chatId = normalizeSessionId(agent.orcaSessionId) ?? ''
      if (exemptRootChatId && chatId === exemptRootChatId) return false
      return treeChatIds.has(chatId) && agentIsRunningOrWaiting(agent.state)
    }) || tree.nodes.some((node) => {
      const chatId = normalizeSessionId(node.chatId) ?? ''
      if (exemptRootChatId && chatId === exemptRootChatId) return false
      return node.lastTurn?.state === 'open'
    })
    const treeNeedsYou = tree.nodes
      .flatMap((node) => node.items)
      .filter((item) => String(item.status ?? '').trim().toLowerCase().replace(/-/g, '_') === 'needs_you')
      .map((item) => String(item.number ?? item.title ?? 'needs-you'))
    let targetActiveWorkers = 0
    let runningOrWaitingAgent = treeRunningAgents
    const pendingNeedsYouItemIds: string[] = [...treeNeedsYou]
    let itemsUnknown = false
    let unreadUnknown = false
    for (const chatId of targetIds) {
      const fact = readiness[chatId]
      if (!fact) continue
      targetActiveWorkers += fact.activeWorkerCount
      if (
        (fact.runningOrWaitingAgent || fact.lastTurn?.state === 'open') &&
        chatId !== exemptRootChatId
      ) {
        runningOrWaitingAgent = true
      }
      for (const id of fact.pendingNeedsYouItemIds) {
        if (!pendingNeedsYouItemIds.includes(id)) pendingNeedsYouItemIds.push(id)
      }
      if (fact.itemsUnknown || fact.openItemsCount === null) itemsUnknown = true
      if (fact.unreadUnknown) unreadUnknown = true
    }
    return {
      activeWorkerCount: Math.max(treeActiveWorkers, targetActiveWorkers),
      runningOrWaitingAgent,
      pendingNeedsYouItemIds,
      itemsUnknown,
      unreadUnknown,
      ...(extraReasons.length > 0 ? { reasons: extraReasons } : {}),
    }
  }

  const advanceCleanups = async (
    snapshot: Snapshot,
    markProbesFresh = true,
    epoch?: number,
  ): Promise<boolean> => {
    const guard = (): void => {
      if (epoch !== undefined) assertScanEpoch(epoch)
    }
    guard()
    const closedMap = chatsClosedMap(lastChatsByBot)
    const byId = chatsBySession(lastChatsByBot)
    let changed = false
    let bindingsChanged = false
    /** Card updates collected across the loop, persisted once at the end (P2-1). */
    const pendingCards = new Map<
      string,
      {
        nextState: StoredCardState
        expectedCleanup: NonNullable<StoredCardState['cleanup']>
      }
    >()
    const reclaimedNeedingUnbind: string[] = []
    for (const card of snapshot.cards) {
      const state = cardState(card.cardId)
      if (!state.cleanup) continue
      if (state.cleanup.state === 'reclaimed') {
        let unbindResolved = state.cleanup.unboundSent === true
        if (!unbindResolved) {
          const transition = await transitionUnbind(card.cardId, snapshot)
          if (transition.status === 'sent' || transition.status === 'alreadySent') {
            // The transition persisted its marker; root close/residual resume on a later refresh.
            continue
          }
          // A persisted definitive skip (no binding row, no open Item, probe succeeded) needs no
          // handoff and must not permanently block root auto-close or re-mark the mail as sent.
          const skippedKey = unbindOperationKeyFor(
            card.cardId,
            card.orchestratorChatId ?? card.cardId,
          )
          unbindResolved =
            transition.status === 'skipped' &&
            recordOfUnbindOperation(card.cardId, cardState(card.cardId), skippedKey)?.state ===
              'skipped'
        }
        // Root auto-close is attempted on a later refresh, never in the same pass that sent unbind.
        if (
          settings.closeOrchestratorOnReclaim &&
          unbindResolved &&
          !state.cleanup.orchestratorRootClosed &&
          !state.cleanup.orchestratorCloseNote
        ) {
          const outcome = await closeOrchestratorRootAfterReclaim(card, snapshot)
          if (outcome.closed || outcome.note) {
            const latest = cardState(card.cardId)
            if (latest.cleanup && sameCleanup(latest.cleanup, state.cleanup)) {
              pendingCards.set(card.cardId, {
                nextState: {
                  ...latest,
                  cleanup: {
                    ...latest.cleanup,
                    ...(outcome.closed ? { orchestratorRootClosed: true } : {}),
                    ...(outcome.note ? { orchestratorCloseNote: outcome.note } : {}),
                  },
                },
                expectedCleanup: state.cleanup,
              })
            }
          }
        }
        // Residual downstream of a reclaimed card: re-check with read-only readiness, close at
        // background priority with a per-chat cooldown, and fix inbound-only unread (to_handle only).
        const reclaimedTree = lastTrees.get(card.cardId)
        const pending = state.cleanup.pendingChatIds ?? []
        if (reclaimedTree && pending.length > 0 && getCli().closeChatsSupported?.() !== false) {
          const at = now()
          const reclaimedScan = cleanupBridgeScanFor(card.cardId, reclaimedTree, snapshot.bots)
          const reclaimedRejected = new Set(reclaimedScan.rejectedChatIds)
          const reclaimedRootId = normalizeSessionId(card.cardId) ?? card.cardId.toLowerCase()
          const reclaimedUnverified = new Set<string>()
          const reclaimedStrictSettled = new Set<string>()
          const noteReclaimedRecord = (
            rawId: string,
            record: {
              chatId?: string
              state?: string
              requiresSettledTurn?: boolean
              lastReasonText?: string
            } | null | undefined,
          ): void => {
            const id = normalizeSessionId(record?.chatId || rawId) ?? (record?.chatId || rawId)
            if (!id) return
            if (record?.requiresSettledTurn === true) reclaimedStrictSettled.add(id)
            if (
              record?.state === 'blocked_safety' &&
              (record?.lastReasonText ?? '').includes('无法核验')
            ) {
              reclaimedUnverified.add(id)
            }
          }
          for (const [id, record] of Object.entries(reclaimedScan.targets)) {
            const rid = normalizeSessionId(record.chatId || id) ?? (record.chatId || id)
            if (
              rid &&
              record.state === 'blocked_safety' &&
              (record.lastReasonText ?? '').includes('无法核验')
            ) {
              reclaimedUnverified.add(rid)
            }
          }
          for (const [id, record] of Object.entries(reclaimedScan.bridgedTargets)) {
            const rid = normalizeSessionId(record.chatId || id) ?? (record.chatId || id)
            if (rid && record.requiresSettledTurn === true) reclaimedStrictSettled.add(rid)
          }
          for (const [id, record] of Object.entries(state.cleanup.targets ?? {})) {
            noteReclaimedRecord(id, record)
          }
          const isAllowedBackfill = (raw: string): boolean => {
            const id = normalizeSessionId(raw) ?? raw.toLowerCase()
            return id !== reclaimedRootId && !reclaimedRejected.has(id)
          }
          const backfillStrictGate = (raw: string): boolean => {
            const id = normalizeSessionId(raw) ?? raw.toLowerCase()
            if (reclaimedUnverified.has(id)) return false
            if (reclaimedStrictSettled.has(id)) {
              const fact = residualFacts[id]
              if (fact?.lastTurn?.state !== 'settled') return false
            }
            return true
          }
          const unreadBackfill = new Set<string>()
          for (const message of lastInbox) {
            if ((message.read ?? 1) !== 0) continue
            const id = normalizeSessionId(message.to_handle ?? '')
            if (id) unreadBackfill.add(id)
          }
          const boundBackfill = new Set<string>()
          for (const binding of lastBindings) {
            if ((binding.status ?? '').trim().toLowerCase() === 'released') continue
            for (const raw of [binding.targetChatId, binding.sessionId]) {
              const id = normalizeSessionId(raw ?? '')
              if (id) boundBackfill.add(id)
            }
          }
          const client = getCli()
          const residualReadiness = await chatCleanupFactsOf({
            tree: reclaimedTree,
            chatsByBot: lastChatsByBot,
            itemsByBot: lastItemsByBot,
            workers: lastWorkers,
            workerDetails: lastWorkerDetails,
            agents: lastAgents,
            unknownItemBots: lastItemsUnknownBots,
            extraChatIds: pending,
            targetChatIds: pending.map((raw) => normalizeSessionId(raw) ?? raw),
            resolveBotId: botIdForChat,
            fetchItemsForChat: (botId, chatId) => fetchItemsForChatVia(client, botId, chatId),
            inbox: lastInbox,
          })
          const lastActivityByChat = new Map<string, number | null>()
          const lastTurnByChat = new Map<string, RawChat['lastTurn']>()
          for (const chats of Object.values(lastChatsByBot)) {
            for (const chat of chats) {
              const id = normalizeSessionId(chat.id)
              if (id) {
                lastActivityByChat.set(id, chat.lastActivityAt ?? null)
                if (chat.lastTurn) lastTurnByChat.set(id, chat.lastTurn)
              }
            }
          }
          const residualFacts: Record<string, ChatCleanupFacts> = {}
          for (const [chatId, readiness] of Object.entries(residualReadiness)) {
            residualFacts[chatId] = {
              closed: readiness.closed,
              openItemsCount: readiness.itemsUnknown ? null : readiness.openItemsCount,
              activeWorkerCount: readiness.activeWorkerCount,
              hasWorkingAgent: readiness.runningOrWaitingAgent,
              lastActivityAt: lastActivityByChat.get(chatId) ?? null,
              ...(lastTurnByChat.has(chatId) ? { lastTurn: lastTurnByChat.get(chatId) } : {}),
            }
          }
          const residualCandidates = closeCandidatesFor({
            pendingChatIds: pending,
            chatsClosed: closedMap,
            chatFacts: residualFacts,
            startedAt: state.cleanup.startedAt,
            now: at,
          }).filter(
            (chatId) =>
              isAllowedBackfill(chatId) &&
              backfillStrictGate(chatId) &&
              !unreadBackfill.has(chatId) &&
              !boundBackfill.has(chatId) &&
              (reclaimedBackfillCooldown.get(chatId) ?? 0) <= at,
          )
          if (residualCandidates.length > 0) {
            const attempt = await closeChatsForIds(residualCandidates, { priority: 'background' })
            if (!attempt.supported) {
              noteCloseUnsupported()
            } else {
              const closedChatIds = Object.values(attempt.results)
                .filter((outcome) => outcome.status === 'closed' || outcome.status === 'already-closed' || outcome.status === 'gone')
                .map((outcome) => outcome.chatId)
                .filter(isAllowedBackfill)
              for (const chatId of residualCandidates) {
                if (closedChatIds.includes(chatId)) reclaimedBackfillCooldown.delete(chatId)
                else reclaimedBackfillCooldown.set(chatId, at + WATCHDOG_COOLDOWN_MS)
              }
              if (closedChatIds.length > 0) {
                guard()
                if (
                  markBindingsReleased({
                    chatIds: closedChatIds,
                    sessionId: card.cardId,
                    mode: 'both',
                  })
                ) {
                  bindingsChanged = true
                }
                const pendingEntry = pendingCards.get(card.cardId)
                const latestCard = pendingEntry?.nextState ?? cardState(card.cardId)
                if (latestCard.cleanup && sameCleanup(latestCard.cleanup, state.cleanup)) {
                  const remaining = (latestCard.cleanup.pendingChatIds ?? []).filter(
                    (raw) => !closedChatIds.includes(normalizeSessionId(raw) ?? raw),
                  )
                  pendingCards.set(card.cardId, {
                    nextState: {
                      ...latestCard,
                      cleanup: { ...latestCard.cleanup, pendingChatIds: remaining, updatedAt: now() },
                    },
                    expectedCleanup: state.cleanup,
                  })
                }
              }
            }
          }
        }
        continue
      }
      if (state.cleanup.state !== 'closing_out' && state.cleanup.state !== 'cleaning' && state.cleanup.state !== 'blocked') {
        continue
      }
      const tree = lastTrees.get(card.cardId)
      if (!tree) continue
      const bridgeScan = cleanupBridgeScanFor(card.cardId, tree, snapshot.bots)

      if (state.cleanup.state === 'closing_out') {
        const closeoutChatId = state.cleanup.closeoutChatId
        const closeoutChat = closeoutChatId ? byId.get(closeoutChatId.toLowerCase()) : undefined
        const closeoutReplyObserved = closeoutReplySeen(closeoutChat, state.cleanup, lastAgents)
        const { live: worktreePaths, ghosts } = liveWorktreePaths(tree)
        const probes =
          closeoutReplyObserved ? await probeAll(worktreePaths, markProbesFresh) : {}
        const superseded = (): boolean => !sameCleanup(cardState(card.cardId).cleanup, state.cleanup!)
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理`)
          continue
        }
        const advanced = advanceCleanup({
          state: state.cleanup,
          chatsClosed: closedMap,
          gitProbes: probes,
          worktreePaths,
          closeoutReplyObserved,
          now: now(),
        })
        if (advanced.changed) {
          const nextCleanupBase = {
            ...state.cleanup,
            state: advanced.state,
            message: advanced.message,
            updatedAt: now(),
            pendingChatIds: advanced.pendingChatIds,
          }
          delete nextCleanupBase.closeIssues
          if (advanced.issues.length > 0) nextCleanupBase.closeIssues = advanced.issues
          if (advanced.state === 'blocked' && advanced.blockedBySafety === true) {
            nextCleanupBase.blockedBySafety = true
          } else {
            delete nextCleanupBase.blockedBySafety
          }
          let nextState: StoredCardState = { ...state, cleanup: nextCleanupBase }
          if (advanced.actions.includes('continue_clean')) {
            const inspection = inspectCleanup({
              cardId: card.cardId,
              tree,
              gitProbes: probes,
              excludePaths: ghosts,
              excludeReusedPaths: reusedWorktreePathsOf(tree),
            })
            const closeoutTarget = settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null
            const result = await executeCleanup({
              request: { cardId: card.cardId, mode: 'auto_clean' },
              tree,
              inspection,
              closeoutBot: closeoutTarget,
              fallbackChat: firstLevelChat(card, snapshot),
              extraChats: orphanCloseoutChats(card.cardId, snapshot),
              previousOrphanCleanupSentAt: state.cleanup.orphanCleanupSentAt,
              residualTargets: bridgeScan.bridgedTargets,
              rejectedTargetIds: bridgeScan.rejectedChatIds,
              io: cleanupIo(),
            })
            invalidateGitProbes(treeWorktreePaths(tree))
            nextState = {
              ...state,
              cleanup: state.cleanup.archiveOnReclaim
                ? { ...result.state, archiveOnReclaim: true }
                : result.state,
            }
            if (superseded()) {
              orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理进度`)
              continue
            }
            orca.panels.post('taskflow.cleanupProgress', {
              cardId: card.cardId,
              cleanupState: result.cleanupState,
              message: result.message,
            })
          } else if (advanced.actions.includes('blocked')) {
            if (superseded()) continue
            orca.panels.post('taskflow.cleanupProgress', {
              cardId: card.cardId,
              cleanupState: advanced.state,
              message: advanced.message,
            })
          }
          if (JSON.stringify(nextState) !== JSON.stringify(state)) {
            if (superseded()) {
              orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次写入`)
              continue
            }
            pendingCards.set(card.cardId, { nextState, expectedCleanup: state.cleanup! })
          }
        }
        continue
      }

      // cleaning / blocked (legacy blocked cards are re-evaluated and converged, never terminal).
      const cleanup = state.cleanup
      if (cleanup.state === 'blocked' && transientSafetyBlockedCleanup(cleanup)) {
        // Auto recovery of a safety-blocked card must run the same full Git re-check as manual retry:
        // a worktree that became dirty meanwhile goes through closeout instead of jumping to cleaning.
        invalidateGitProbes(treeWorktreePaths(tree))
        const inspection = await inspectionFor(card.cardId)
        const supersededAfterProbe = (): boolean =>
          !sameCleanup(cardState(card.cardId).cleanup, cleanup)
        if (supersededAfterProbe()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理`)
          continue
        }
        if (inspection && inspectionHasWorktreeRisk(inspection)) {
          const archiveIntent = cleanupArchiveIntent(state, cleanup)
          const closeoutResult = await executeCleanup({
            request: {
              cardId: card.cardId,
              mode: 'delegate_closeout_then_clean',
              closeoutTier: closeoutTierForInspection(inspection, 'B'),
            },
            tree,
            inspection,
            closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
            fallbackChat: firstLevelChat(card, snapshot),
            extraChats: orphanCloseoutChats(card.cardId, snapshot),
            previousCloseoutChatId: cleanup.closeoutChatId,
            previousOrphanCleanupSentAt: cleanup.orphanCleanupSentAt,
            residualTargets: bridgeScan.bridgedTargets,
            rejectedTargetIds: bridgeScan.rejectedChatIds,
            io: cleanupIo(),
          })
          invalidateGitProbes(treeWorktreePaths(tree))
          if (supersededAfterProbe()) {
            orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理进度`)
            continue
          }
          const latest = cardState(card.cardId)
          if (!latest.cleanup || !sameCleanup(latest.cleanup, cleanup)) continue
          const nextState: StoredCardState = {
            ...latest,
            cleanup: archiveIntent
              ? { ...closeoutResult.state, archiveOnReclaim: true }
              : closeoutResult.state,
          }
          orca.panels.post('taskflow.cleanupProgress', {
            cardId: card.cardId,
            cleanupState: closeoutResult.cleanupState,
            message: closeoutResult.message,
          })
          pendingCards.set(card.cardId, { nextState, expectedCleanup: cleanup })
          continue
        }
      }
      const at = now()
      const rawPending = (cleanup.pendingChatIds ?? []).map((raw) => normalizeSessionId(raw) ?? raw)
      const existingTargets = cleanup.targets ?? {}
      const transientSafetyBlocked = transientSafetyBlockedCleanup(cleanup)
      const hasTrackedTargets = rawPending.length > 0 || Object.keys(existingTargets).length > 0
      if (cleanup.state === 'blocked' && !hasTrackedTargets && !transientSafetyBlocked) {
        // Dirty-worktree / closeout-timeout blocked cards carry no tracked targets: keep them terminal
        // until a person resolves the real blocker.
        continue
      }
      // Only expand residual descendants after the blocking-reason whitelist has passed. The
      // cleanup-only bridge scan walks shared tree + persisted bindings/edges without polluting the
      // shared graph consumed by watchdog/orphanReaper/participants.
      const activeCleanupPass = cleanup.state === 'cleaning' || transientSafetyBlocked
      const rejectedTargetIds = new Set(bridgeScan.rejectedChatIds)
      const cleanupRootId = normalizeSessionId(card.cardId)
      if (cleanupRootId) rejectedTargetIds.add(cleanupRootId)
      const residualDescendants = activeCleanupPass ? bridgeScan.targets : {}
      const scanUnverifiedReasons: Record<string, string> = activeCleanupPass
        ? Object.fromEntries(
            Object.entries(bridgeScan.targets)
              .filter(
                ([, record]) =>
                  record.state === 'blocked_safety' &&
                  (record.lastReasonText ?? '').includes('无法核验'),
              )
              .map(([chatId, record]) => [chatId, record.lastReasonText ?? '']),
          )
        : {}
      // Keep old unverified-path blockers sticky across full scans that reaped dirty edges, until
      // the scan positively verifies that chat/path again (paths presence + no unverified target).
      const carriedUnverifiedReasons: Record<string, string> = {}
      if (activeCleanupPass) {
        for (const [key, record] of Object.entries(existingTargets)) {
          if (!record || typeof record !== 'object') continue
          const id = normalizeSessionId(record.chatId || key) ?? (record.chatId || key)
          if (!id || rejectedTargetIds.has(id) || bridgeScan.paths[id]) continue
          if (record.state === 'blocked_safety' && (record.lastReasonText ?? '').includes('无法核验')) {
            carriedUnverifiedReasons[id] = record.lastReasonText ?? ''
          }
        }
      }
      const unverifiedBridgeReasons: Record<string, string> = {
        ...carriedUnverifiedReasons,
        ...scanUnverifiedReasons,
      }
      const bridgeSafetyReasons = activeCleanupPass
        ? [...new Set([...bridgeScan.safetyReasons, ...Object.values(carriedUnverifiedReasons)])]
        : []
      const targetIds = new Set<string>(
        rawPending.filter((id) => !rejectedTargetIds.has(id)),
      )
      for (const [key, record] of Object.entries(existingTargets)) {
        const id = normalizeSessionId(record?.chatId || key) ?? (record?.chatId || key)
        if (id && !rejectedTargetIds.has(id)) targetIds.add(id)
      }
      if (activeCleanupPass) {
        for (const id of Object.keys(residualDescendants)) {
          if (!rejectedTargetIds.has(id)) targetIds.add(id)
        }
      }
      const extraTargets =
        Object.keys(residualDescendants).length > 0 ? residualDescendants : undefined
      const bridgeTargetIds = Object.keys(bridgeScan.bridgedTargets)
      const dueIds: string[] = []
      for (const chatId of targetIds) {
        const record = existingTargets[chatId] ?? existingTargets[Object.keys(existingTargets).find(
          (key) => (normalizeSessionId(key) ?? key) === chatId,
        ) ?? '']
        if (record?.state === 'closed' || record?.state === 'quarantined') continue
        if (record?.state === 'retrying' && record.nextRetryAt !== undefined && at < record.nextRetryAt) {
          continue
        }
        dueIds.push(chatId)
      }

      const client = getCli()
      let closeSupported = client.closeChatsSupported?.() !== false
      const readiness = await chatCleanupFactsOf({
        tree,
        chatsByBot: lastChatsByBot,
        itemsByBot: lastItemsByBot,
        workers: lastWorkers,
        workerDetails: lastWorkerDetails,
        agents: lastAgents,
        unknownItemBots: lastItemsUnknownBots,
        extraChatIds: dueIds,
        targetChatIds: dueIds,
        resolveBotId: botIdForChat,
        fetchItemsForChat: (botId, chatId) => fetchItemsForChatVia(client, botId, chatId),
        fetchUnreadForChat: (chatId) => fetchUnreadForChatVia(client, chatId),
      })
      const unbindExemptRoot = rootUnbindTurnExempt(tree, card, cleanup, cardState(card.cardId))
      const cardSafety = cardSafetyFrom(
        tree,
        dueIds,
        readiness,
        unbindExemptRoot,
        bridgeSafetyReasons,
      )
      const chatFactsByChat: Record<string, ChatCleanupFacts> = {}
      const lastActivityByChat = new Map<string, number | null>()
      const lastTurnByChat = new Map<string, RawChat['lastTurn']>()
      for (const chats of Object.values(lastChatsByBot)) {
        for (const chat of chats) {
          const id = normalizeSessionId(chat.id)
          if (id) {
            lastActivityByChat.set(id, chat.lastActivityAt ?? null)
            if (chat.lastTurn) lastTurnByChat.set(id, chat.lastTurn)
          }
        }
      }
      for (const chatId of dueIds) {
        const fact = readiness[chatId]
        if (!fact) continue
        chatFactsByChat[chatId] = {
          closed: fact.closed,
          openItemsCount: fact.itemsUnknown ? null : fact.openItemsCount,
          activeWorkerCount: fact.activeWorkerCount,
          hasWorkingAgent: fact.runningOrWaitingAgent,
          lastActivityAt: lastActivityByChat.get(chatId) ?? null,
          ...(lastTurnByChat.has(chatId) ? { lastTurn: lastTurnByChat.get(chatId) } : {}),
        }
      }

      const superseded = (): boolean => !sameCleanup(cardState(card.cardId).cleanup, state.cleanup!)
      if (superseded()) {
        orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理`)
        continue
      }

      const pre = advanceCleanup({
        state: cleanup,
        chatsClosed: closedMap,
        readiness,
        cardSafety,
        ...(extraTargets ? { extraTargets } : {}),
        ...(bridgeTargetIds.length > 0 ? { bridgeTargetIds } : {}),
        ...(Object.keys(unverifiedBridgeReasons).length > 0 ? { unverifiedBridgeReasons } : {}),
        ...(rejectedTargetIds.size > 0 ? { rejectedTargetIds } : {}),
        chatFacts: chatFactsByChat,
        gitProbes: {},
        worktreePaths: [],
        closeoutReplyObserved: false,
        ...(closeSupported === false ? { closeSupported: false } : {}),
        now: at,
      })

      const allowedForCleanup = (raw: string): boolean => {
        const id = normalizeSessionId(raw) ?? raw.toLowerCase()
        return !rejectedTargetIds.has(id)
      }
      const closeChatIds = pre.closeChatIds.filter(allowedForCleanup)
      const sendCleanup = pre.sendCleanup.filter((directive) => allowedForCleanup(directive.chatId))
      let closeResults: Record<string, CloseChatOutcome> | undefined
      if (closeChatIds.length > 0 && closeSupported) {
        const attempt = await closeChatsForIds(closeChatIds, { priority: 'background' })
        if (!attempt.supported) {
          closeSupported = false
          noteCloseUnsupported()
        } else {
          closeResults = attempt.results
        }
      }

      const cleanupSent: Record<string, boolean> = {}
      for (const directive of sendCleanup) {
        const node = tree.nodes.find(
          (candidate) => (normalizeSessionId(candidate.chatId) ?? candidate.chatId) === directive.chatId,
        )
        const record = existingTargets[directive.chatId]
        const sessionTitle = node?.chatTitle ?? record?.title ?? ''
        const botName = node?.botName ?? record?.botName ?? ''
        const sent = await sendHandoffReliable({
          bot: botName || botNameForChat(directive.chatId) || directive.chatId,
          chat: directive.chatId,
          subject: `${CLEANUP_MARKER} 关闭残留 Item`,
          payload: JSON.stringify({ kind: 'cleanup_items', chatId: directive.chatId, itemIds: directive.itemIds }),
          body: buildMinimalCleanupBody(
            {
              chatId: directive.chatId,
              botId: node?.botId ?? null,
              botName: botName || null,
              title: sessionTitle || directive.chatId,
              depth: node?.depth ?? 1,
              closed: false,
              openItemCount: directive.itemIds.length,
              primaryItem: null,
            },
            directive.itemIds,
          ),
          type: 'handoff',
        })
        if (sent.ok) cleanupSent[directive.chatId] = true
        else orca.log(`task-flow: 向会话发送最小清理指令失败：${sanitizeReasonText(sent.message, directive.chatId)}`)
      }

      if (superseded()) {
        orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理`)
        continue
      }

      const advanced = advanceCleanup({
        state: cleanup,
        chatsClosed: closedMap,
        readiness,
        cardSafety,
        ...(extraTargets ? { extraTargets } : {}),
        ...(bridgeTargetIds.length > 0 ? { bridgeTargetIds } : {}),
        ...(Object.keys(unverifiedBridgeReasons).length > 0 ? { unverifiedBridgeReasons } : {}),
        ...(rejectedTargetIds.size > 0 ? { rejectedTargetIds } : {}),
        chatFacts: chatFactsByChat,
        cleanupSent,
        ...(closeResults ? { closeResults } : {}),
        ...(closeSupported === false ? { closeSupported: false } : {}),
        gitProbes: {},
        worktreePaths: [],
        closeoutReplyObserved: false,
        now: now(),
      })

      if (closeResults) {
        const closedChatIds = Object.values(closeResults)
          .filter((outcome) => outcome.status === 'closed' || outcome.status === 'already-closed' || outcome.status === 'gone')
          .map((outcome) => outcome.chatId)
          .filter(allowedForCleanup)
        guard()
        if (
          closedChatIds.length > 0 &&
          markBindingsReleased({
            chatIds: closedChatIds,
            sessionId: card.cardId,
            mode: 'both',
          })
        ) {
          bindingsChanged = true
        }
      }
      if (advanced.actions.includes('reclaim')) {
        const releasedChatIds = [
          ...(cleanup.pendingChatIds ?? []),
          ...advanced.pendingChatIds,
          ...(cleanup.closeoutChatId ? [cleanup.closeoutChatId] : []),
          ...tree.nodes.map((node) => node.chatId),
        ].filter(allowedForCleanup)
        guard()
        if (markBindingsReleased({ chatIds: releasedChatIds, sessionId: card.cardId, mode: 'any' })) {
          bindingsChanged = true
        }
      }

      if (!advanced.changed && !advanced.actions.includes('reclaim') && !advanced.actions.includes('blocked')) {
        continue
      }

      const nextCleanupBase: NonNullable<StoredCardState['cleanup']> = {
        ...cleanup,
        state: advanced.state,
        message: advanced.message,
        updatedAt: advanced.changed ? now() : cleanup.updatedAt,
        pendingChatIds: advanced.pendingChatIds,
        targets: advanced.targets,
      }
      delete nextCleanupBase.closeIssues
      if (advanced.issues.length > 0) nextCleanupBase.closeIssues = advanced.issues
      if (advanced.state === 'blocked' && advanced.blockedBySafety === true) {
        nextCleanupBase.blockedBySafety = true
      } else {
        delete nextCleanupBase.blockedBySafety
      }
      if (cleanup.state === 'blocked' || cleanup.archiveOnReclaim === true) {
        nextCleanupBase.archiveOnReclaim = true
      }
      let nextState: StoredCardState = {
        ...state,
        cleanup: nextCleanupBase,
        ...(advanced.archivedAt !== undefined ? { archivedAt: advanced.archivedAt } : {}),
      }

      if (advanced.changed && (advanced.actions.includes('reclaim') || advanced.actions.includes('blocked'))) {
        orca.panels.post('taskflow.cleanupProgress', {
          cardId: card.cardId,
          cleanupState: advanced.state,
          message: advanced.message,
        })
      }
      if (advanced.actions.includes('reclaim')) {
        if (!state.cleanup?.unboundSent) {
          // The actual send/reservation runs after this pass commits its reclaimed state, through the
          // single transition entry so a cleanup rebuild or stale read can never duplicate it.
        } else if (nextState.cleanup?.unboundSent) {
          const cardRef = snapshot.cards.find((candidate) => candidate.cardId === card.cardId) ?? card
          const outcome = await closeOrchestratorRootAfterReclaim(cardRef, snapshot)
          if (outcome.closed || outcome.note) {
            nextState = {
              ...nextState,
              cleanup: {
                ...(nextState.cleanup as NonNullable<StoredCardState['cleanup']>),
                ...(outcome.closed ? { orchestratorRootClosed: true } : {}),
                ...(outcome.note ? { orchestratorCloseNote: outcome.note } : {}),
              },
            }
          }
        }
      }

      if (JSON.stringify(nextState) !== JSON.stringify(state)) {
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次写入`)
          continue
        }
        pendingCards.set(card.cardId, {
          nextState,
          expectedCleanup: state.cleanup!,
        })
      }
    }
    if (pendingCards.size > 0) {
      let nextCards = stored.cards
      for (const [cardId, pending] of pendingCards) {
        const latestCard = cardState(cardId)
        if (!sameCleanup(latestCard.cleanup, pending.expectedCleanup)) {
          orca.log(`task-flow: 卡片 ${cardId} 的清理状态已被更新的操作接管，跳过本次写入`)
          continue
        }
        if (nextCards === stored.cards) nextCards = { ...stored.cards }
        // Never let a cleanup transition built from an older read erase a newer unbind reservation.
        const committed: StoredCardState = {
          ...pending.nextState,
          ...(latestCard.unbindHandoff ? { unbindHandoff: latestCard.unbindHandoff } : {}),
          ...(latestCard.unbindHandoffs ? { unbindHandoffs: latestCard.unbindHandoffs } : {}),
        }
        nextCards[cardId] = committed
        if (committed.cleanup?.state === 'reclaimed' && committed.cleanup.unboundSent !== true) {
          // Only cards whose reclaim commit actually succeeded are eligible for unbind.
          reclaimedNeedingUnbind.push(cardId)
        }
        changed = true
      }
      if (changed) {
        guard()
        stored = {
          ...stored,
          cards: nextCards,
        }
      }
    }
    if (changed || bindingsChanged) {
      guard()
      await persist([
        ...(changed ? (['cards'] as const) : []),
        ...(bindingsChanged ? (['bindings'] as const) : []),
      ])
    }
    for (const cardId of reclaimedNeedingUnbind) {
      const transition = await transitionUnbind(cardId, snapshot)
      if (transition.status === 'sent' || transition.status === 'alreadySent') changed = true
    }
    return changed || bindingsChanged
  }

  /**
   * The one snapshot push path shared by `publish` and `publishWatchdog`. Writing `lastSnapshot`
   * always invalidates `lastSnapshotSignature`, so a heartbeat is strictly 1:1 with the newest
   * snapshot even while the board is inactive; `lastPublishedSignature` records only the content
   * actually posted to the board, for push dedup. The signature is computed once before any size
   * serialization, so an unchanged 15s tick costs no full JSON round-trip.
   */
  const pushSnapshot = async (
    next: Snapshot,
    oversizedMessage: (bytes: number, after: number) => string,
  ): Promise<void> => {
    lastSnapshot = next
    lastSnapshotAt = now()
    lastSnapshotSignature = null
    await updateStatusBar(next)
    if (!boardActive()) return
    let signature = snapshotSignature(next)
    if (signature === lastPublishedSignature) {
      lastSnapshotSignature = signature
      return
    }
    // Guard the host's 256 KiB post cap: even the slim snapshot is measured, and a pathological one is
    // trimmed further with a log line instead of silently being dropped on the wire.
    let payload = next
    const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
    if (bytes > SNAPSHOT_SAFE_BYTES) {
      payload = hardTrimSnapshot(next)
      const after = Buffer.byteLength(JSON.stringify(payload), 'utf8')
      orca.log(oversizedMessage(bytes, after))
      signature = snapshotSignature(payload)
    }
    if (signature === lastPublishedSignature) {
      if (payload === next) lastSnapshotSignature = signature
      return
    }
    lastPublishedSignature = signature
    if (payload === next) lastSnapshotSignature = signature
    orca.panels.post('taskflow.snapshot', payload)
  }

  const publish = async (snapshot: Snapshot): Promise<void> => {
    await pushSnapshot(
      snapshot,
      (bytes, after) =>
        `task-flow: snapshot 过大（${bytes} 字节 > ${SNAPSHOT_SAFE_BYTES}），已裁剪到 ${after} 字节再推送`,
    )
  }

  /**
   * Read-only snapshot shown while storage is unavailable: fixed warning, never a CLI/deep scan and
   * never a mutation of the state that is still being loaded/recovered.
   */
  const storageUnavailableSnapshot = (): Snapshot => ({
    generatedAt: now(),
    focus: {
      mode: 'none',
      chatId: null,
      botId: null,
      botName: null,
      botChatOptions: [],
      note: '本地存储尚未就绪',
      highlightedNodeId: null,
    },
    tree: null,
    cards: [],
    sessions: [],
    bots: [],
    todos: [],
    orchestratorConfigured: Boolean(settings.orchestratorBot.trim()),
    cliError: lastCliError,
    settings,
    statusBar: { needsConfirm: 0, blocked: 0 },
    watchdog: watchdogNowView(),
    mobileWeb: mobileWebView(),
    workerRouteHealth: lastWorkerRouteHealth,
    warnings: snapshotWarnings(),
  })

  /** Hold one background refresh until the minimum gap elapses; coalesces every trigger into it. */
  const scheduleGapRefresh = (remaining: number): void => {
    if (gapTimer) return
    gapTimer = setTimeout(() => {
      gapTimer = null
      if (!disposed) void refresh()
    }, remaining)
  }

  const refresh = async (
    fresh = false,
    options?: { bypassGap?: boolean; watchdogScan?: boolean },
  ): Promise<Snapshot | null> => {
    // Event-triggered refreshes share the same initialization gate as panel writes and persist:
    // they can never publish an empty board before storage has been read (or migrated). Once the
    // initial load has settled, keep refresh synchronous up to `inFlight` assignment so a queued fresh
    // run starts in the same turn (the existing queue contract relies on that).
    if (disposed) return lastSnapshot
    if (!storageReady || !loadPromiseResolved) return storageUnavailableSnapshot()
    const refreshEpoch = storageEpoch
    const watchdogScan = options?.watchdogScan === true
    // A manual/fresh refresh (and an explicit user write / watchdog scan) must never wait on the
    // background cooldown, and it supersedes any deferred background run.
    if (fresh || options?.bypassGap || watchdogScan) {
      if (gapTimer) {
        clearTimeout(gapTimer)
        gapTimer = null
      }
    } else if (!inFlight && lastRefreshFinishedAt > 0) {
      // A background trigger that arrives just after a run finished must wait out the same minimum
      // gap, not start a back-to-back pass: the cooldown applies to every non-fresh trigger, not only
      // to one that queued behind an in-flight refresh.
      const remaining = minRefreshGapMs - (now() - lastRefreshFinishedAt)
      if (remaining > 0) {
        scheduleGapRefresh(remaining)
        return lastSnapshot
      }
    }
    if (inFlight) {
      // Every caller that arrives mid-refresh queues exactly one more run behind it, so no refresh
      // intent is lost when the running pass already collected its input (an event, a todo write or a
      // drag would otherwise wait a whole poll). A caller that asked for fresh data or a watchdog
      // consistency scan marks that queued run and must never receive the cached snapshot of the run
      // in flight.
      refreshQueued = true
      if (fresh) refreshQueuedFresh = true
      if (options?.bypassGap || watchdogScan) refreshQueuedBypassGap = true
      if (watchdogScan) refreshQueuedWatchdogScan = true
      const wantsFreshRun = fresh && !inFlightFresh
      const wantsWatchdogRun = watchdogScan && !inFlightWatchdogScan
      if (!wantsFreshRun && !wantsWatchdogRun) return await inFlight
      await inFlight
      // The run we awaited starts the queued refresh synchronously in its own `finally`, so `inFlight`
      // is now that fresh/watchdog run — await it instead of starting a third one. If it could not
      // start (the worker was disposed meanwhile), the last published snapshot is all there is.
      return inFlight ? await inFlight : lastSnapshot
    }
    inFlightFresh = fresh
    inFlightWatchdogScan = watchdogScan
    inFlight = (async () => {
      try {
        // A manual/first-run fresh refresh must re-probe the binary: a person who just installed or
        // fixed `orca` otherwise keeps the broken client (and its `cliError`) until a restart.
        if (fresh && !deps.cli && (lastCliError !== null || settings.orcaCli === '')) {
          cli = null
        }
        const snapshot = await buildSnapshot(fresh, watchdogScan)
        if (disposed || !storageReady || refreshEpoch !== storageEpoch) return lastSnapshot
        if (snapshot) await publish(snapshot)
        return snapshot
      } catch (error) {
        if (error instanceof StorageEpochChangedError) return lastSnapshot
        orca.log(`task-flow: 刷新失败：${error instanceof Error ? error.message : String(error)}`)
        return lastSnapshot
      }
    })()
    try {
      return await inFlight
    } finally {
      inFlight = null
      inFlightFresh = false
      inFlightWatchdogScan = false
      lastRefreshFinishedAt = now()
      if (refreshQueued && !disposed) {
        refreshQueued = false
        const queuedFresh = refreshQueuedFresh
        const queuedWatchdogScan = refreshQueuedWatchdogScan
        const queuedBypassGap = refreshQueuedBypassGap
        refreshQueuedFresh = false
        refreshQueuedWatchdogScan = false
        refreshQueuedBypassGap = false
        if (queuedFresh) {
          // A person's manual refresh never waits on the cooldown.
          void refresh(true)
        } else if (queuedWatchdogScan) {
          // A watchdog scan must always land its fullScan / stale Git re-probe without the cooldown.
          void refresh(false, { bypassGap: true, watchdogScan: true })
        } else if (queuedBypassGap) {
          // An explicit user write queued behind the running pass must land at once, not 5s later.
          void refresh(false, { bypassGap: true })
        } else {
          // Never fire a background refresh back-to-back: hold it until the gap has elapsed.
          const remaining = minRefreshGapMs - (now() - lastRefreshFinishedAt)
          if (remaining > 0) {
            scheduleGapRefresh(remaining)
          } else {
            void refresh()
          }
        }
      }
    }
  }

  const schedule = (delayMs: number): void => {
    if (timer) clearTimeout(timer)
    if (disposed) return
    timer = setTimeout(() => {
      void refresh().finally(() => schedule(boardActive() ? settings.refreshSeconds * 1000 : IDLE_REFRESH_MS))
    }, Math.max(1000, delayMs))
  }

  const refreshSoon = (): void => {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      void refresh()
    }, eventDebounceMs)
  }

  /**
   * A settings change invalidates what those settings decide: every Bot face (the orchestrator may have
   * moved, or a new Bot appeared), and every cached Git probe when the `orca` CLI path itself changed.
   */
  const forgetSettingsCaches = (previous: SettingsView, next: SettingsView): void => {
    botFaceCache.clear()
    if (previous.orcaCli !== next.orcaCli) {
      gitProbeCache.clear()
      gitProbeFreshAt.clear()
      gitProbeAt.clear()
      // 探针绑定了旧的 getCli()；切换 CLI 路径后必须重建探针并清掉它的 Agent/模型缓存。
      workerRoutesGateway.reset()
    }
  }

  const loadSettings = async (): Promise<void> => {
    const raw = await orca.settings.get().catch(() => ({}) as Record<string, unknown>)
    const next = coerceSettings(raw as Record<string, unknown>)
    forgetOrchestratorTerminals(next.orchestratorBot)
    settings = next
  }

  const readDataShard = async (
    shard: StorageShard,
  ): Promise<
    | { shard: StorageShard; ok: true; value: unknown }
    | { shard: StorageShard; ok: false; error: unknown }
  > => {
    const result = await readStorageValue(STORAGE_SHARD_KEYS[shard])
    return result.ok
      ? { shard, ok: true, value: result.value }
      : { shard, ok: false, error: result.error }
  }

  const notifyStorageWarningChanged = (): void => {
    if (!startupFinished || disposed) return
    void refresh(false, { bypassGap: true })
  }

  const scheduleLegacyResidualCleanup = (): void => {
    if (disposed || legacyResidualTimer) return
    const delays = legacyCleanupBackoffMs
    const delayMs =
      delays.length > 0 ? (delays[Math.min(legacyResidualAttempt, delays.length - 1)] ?? 60_000) : 60_000
    legacyResidualAttempt += 1
    legacyResidualTimer = setTimeout(() => {
      legacyResidualTimer = null
      void runLegacyResidualCleanup()
    }, Math.max(1, delayMs))
    ;(legacyResidualTimer as { unref?: () => void }).unref?.()
  }

  /**
   * v2 startup is already authoritative once meta + all five shards read successfully. Residual
   * legacy-key probing/deleting is therefore an independent backoff task: a failed probe/delete only
   * keeps a redacted warning and retries later, never blocking ready or reloading v2 shards.
   */
  const runLegacyResidualCleanup = async (): Promise<void> => {
    if (disposed) return
    legacyResidualPending = true
    const probe = await readStorageValue(LEGACY_STORAGE_KEY)
    if (disposed) return
    if (!probe.ok) {
      const category = storageErrorCategory(probe.error)
      lastLegacyCleanupError = `legacy 分片删除未完成（${category}）`
      orca.log(`task-flow: 旧版单一存储键残留检查未完成（${category}），将退避重试`)
      scheduleLegacyResidualCleanup()
      notifyStorageWarningChanged()
      return
    }
    if (probe.value !== undefined && probe.value !== null) {
      const deleted = await requestLegacyDelete()
      if (disposed) return
      if (!deleted.ok) {
        const category = storageErrorCategory(deleted.error)
        lastLegacyCleanupError = `legacy 分片删除未完成（${category}）`
        orca.log(`task-flow: 旧版单一存储键删除未完成（${category}），将退避重试`)
        scheduleLegacyResidualCleanup()
        notifyStorageWarningChanged()
        return
      }
    }
    legacyResidualPending = false
    legacyResidualAttempt = 0
    lastLegacyCleanupError = null
    notifyStorageWarningChanged()
  }

  /**
   * One complete read attempt. Any throw/rejected probe (including `{ ok: false }`) aborts before
   * touching in-memory state, opening writes or committing meta; a successful read applies all
   * shards atomically. Missing keys (`undefined` / `null`) are a real empty answer, never an error.
   */
  const loadStoredAttempt = async (): Promise<boolean> => {
    if (loadAttempt) return loadAttempt
    const promise = (async (): Promise<boolean> => {
      const metaRead = await readStorageValue(STORAGE_SHARD_KEYS.meta)
      if (disposed) return false
      if (!metaRead.ok) {
        recordLoadFailure('meta', metaRead.error)
        return false
      }
      const metaRecord =
        metaRead.value && typeof metaRead.value === 'object' && !Array.isArray(metaRead.value)
          ? (metaRead.value as Record<string, unknown>)
          : null
      if (metaRecord && metaRecord.schemaVersion === 2) {
        const shardResults = await Promise.all(DATA_SHARDS.map((shard) => readDataShard(shard)))
        if (disposed) return false
        const failed = shardResults.find(
          (row): row is Extract<(typeof shardResults)[number], { ok: false }> => !row.ok,
        )
        if (failed) {
          recordLoadFailure(failed.shard, failed.error)
          return false
        }
        const valueOf = (shard: StorageShard): unknown => {
          const row = shardResults.find((candidate) => candidate.shard === shard)
          return row && row.ok ? row.value : undefined
        }
        let metaMigratedAt: number | undefined
        if (
          typeof metaRecord.migratedFromLegacyAt === 'number' &&
          Number.isFinite(metaRecord.migratedFromLegacyAt)
        ) {
          metaMigratedAt = metaRecord.migratedFromLegacyAt
        }
        const cardsRaw = valueOf('cards')
        let cardsValue: unknown = cardsRaw
        let todosValue: unknown
        let pendingRequestsValue: unknown
        if (
          cardsRaw &&
          typeof cardsRaw === 'object' &&
          !Array.isArray(cardsRaw) &&
          'cards' in (cardsRaw as Record<string, unknown>)
        ) {
          const envelope = cardsRaw as Record<string, unknown>
          cardsValue = envelope.cards
          todosValue = envelope.todos
          pendingRequestsValue = envelope.pendingRequests
        }
        stored = {
          cards: sanitizeCardStates(cardsValue),
          watchdog:
            valueOf('watchdog') &&
            typeof valueOf('watchdog') === 'object' &&
            !Array.isArray(valueOf('watchdog'))
              ? (valueOf('watchdog') as WatchdogState)
              : {},
          todos: sanitizeTodos(todosValue),
          bindings: trimBindings(sanitizeBindings(valueOf('bindings'))),
          decisions: trimDecisions(sanitizeDecisions(valueOf('decisions')), now()),
          discoveredEdges: trimDiscoveredEdges(sanitizeDiscoveredEdges(valueOf('edges')), now()),
          ...(sanitizePendingMutationRequests(pendingRequestsValue).length > 0
            ? { pendingRequests: sanitizePendingMutationRequests(pendingRequestsValue) }
            : {}),
          ...(metaRecord.onboardingOpened === true ? { onboardingOpened: true } : {}),
        }
        pendingMutationRequests.clear()
        for (const row of stored.pendingRequests ?? []) {
          pendingMutationRequests.set(pendingMutationKey(row.operation, row.fingerprint), row)
        }
        migratedFromLegacyAt = metaMigratedAt
        metaWritten = true
        legacyMigrationPending = false
        migrationPendingShards.clear()
        pendingRetryShards.clear()
        pendingLegacyDelete = false
        legacyResidualPending = false
        legacyResidualAttempt = 0
        lastPersistedWatchdogJson = JSON.stringify(stored.watchdog)
        lastPersistError = null
        lastLegacyCleanupError = null
        markStorageReady()
        if (metaMigratedAt !== undefined) {
          legacyResidualPending = true
          void runLegacyResidualCleanup()
        }
        return true
      }

      // Meta is genuinely absent (not a read error): inspect the legacy single-key store.
      const legacyRead = await readStorageValue(LEGACY_STORAGE_KEY)
      if (disposed) return false
      if (!legacyRead.ok) {
        recordLoadFailure('legacy', legacyRead.error)
        return false
      }
      const raw = legacyRead.value
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const cards = (raw as { cards?: unknown }).cards
        const watchdog = (raw as { watchdog?: unknown }).watchdog
        const todos = (raw as { todos?: unknown }).todos
        const bindings = (raw as { bindings?: unknown }).bindings
        const decisions = (raw as { decisions?: unknown }).decisions
        const discoveredEdges = (raw as { discoveredEdges?: unknown }).discoveredEdges
        const pendingRequests = (raw as { pendingRequests?: unknown }).pendingRequests
        const onboardingOpened = (raw as { onboardingOpened?: unknown }).onboardingOpened
        stored = {
          cards: sanitizeCardStates(cards),
          watchdog:
            watchdog && typeof watchdog === 'object' && !Array.isArray(watchdog)
              ? (watchdog as WatchdogState)
              : {},
          todos: sanitizeTodos(todos),
          bindings: trimBindings(sanitizeBindings(bindings)),
          decisions: trimDecisions(sanitizeDecisions(decisions), now()),
          discoveredEdges: trimDiscoveredEdges(sanitizeDiscoveredEdges(discoveredEdges), now()),
          ...(sanitizePendingMutationRequests(pendingRequests).length > 0
            ? { pendingRequests: sanitizePendingMutationRequests(pendingRequests) }
            : {}),
          ...(onboardingOpened === true ? { onboardingOpened: true } : {}),
        }
        pendingMutationRequests.clear()
        for (const row of stored.pendingRequests ?? []) {
          pendingMutationRequests.set(pendingMutationKey(row.operation, row.fingerprint), row)
        }
        lastPersistedWatchdogJson = JSON.stringify(stored.watchdog)
        // Lossless first-upgrade migration: write + verify every data shard first, only then commit
        // meta.v2, and delete the legacy key LAST. Any failure leaves the legacy key untouched.
        metaWritten = false
        pendingLegacyDelete = false
        legacyResidualPending = false
        legacyMigrationPending = true
        migratedFromLegacyAt = now()
        migrationPendingShards.clear()
        for (const shard of DATA_SHARDS) migrationPendingShards.add(shard)
        pendingRetryShards.clear()
        lastPersistError = null
        lastLegacyCleanupError = null
        markStorageReady()
        await persist(DATA_SHARDS, { bypassLoadGate: true })
        return !disposed
      }

      // Both meta and legacy are genuinely absent: a fresh install.
      stored = { cards: {}, watchdog: {}, todos: [], bindings: [], decisions: [], discoveredEdges: [] }
      metaWritten = false
      migratedFromLegacyAt = undefined
      legacyMigrationPending = false
      pendingLegacyDelete = false
      legacyResidualPending = false
      migrationPendingShards.clear()
      pendingRetryShards.clear()
      lastPersistError = null
      lastLegacyCleanupError = null
      lastPersistedWatchdogJson = JSON.stringify(stored.watchdog)
      markStorageReady()
      return !disposed
    })()
    loadAttempt = promise
    try {
      return await promise
    } finally {
      if (loadAttempt === promise) loadAttempt = null
    }
  }

  const scheduleLoadRetry = (): void => {
    if (disposed || storageReady || loadRetryTimer) return
    loadRetryTimer = setTimeout(() => {
      loadRetryTimer = null
      void retryLoadStored()
    }, LOAD_RETRY_MS)
    ;(loadRetryTimer as { unref?: () => void }).unref?.()
  }

  const loadStored = async (): Promise<boolean> => {
    const ok = await loadStoredAttempt()
    if (!ok && !disposed) scheduleLoadRetry()
    return ok
  }

  const retryLoadStored = async (): Promise<void> => {
    if (disposed || storageReady) return
    const ok = await loadStored()
    if (ok && !disposed && startupFinished) void refresh(true, { bypassGap: true })
  }

  /**
   * `allowStale` (the default, for a UI read) answers instantly from the last snapshot and renews it
   * in the background when it is older than the cadence. An internal write or a cleanup pre-check must
   * pass `allowStale: false` so it never decides on an expired tree: that path awaits a real rebuild.
   */
  const currentSnapshot = async (options?: { allowStale?: boolean }): Promise<Snapshot> => {
    lastBoardRequestAt = now()
    const allowStale = options?.allowStale ?? true
    // Stale-While-Revalidate: a board that already has a snapshot is answered instantly (0ms, no
    // 3.5s skeleton wait); if that snapshot is older than the refresh cadence it is silently renewed
    // in the background, and the next pull sees the fresh data.
    if (allowStale && lastSnapshot) {
      if (now() - lastSnapshotAt > settings.refreshSeconds * 1000) {
        void refresh()
      }
      return lastSnapshot
    }
    const snapshot = await refresh(false, { bypassGap: true })
    if (snapshot) return snapshot
    return {
      generatedAt: now(),
      focus: {
        mode: 'none',
        chatId: null,
        botId: null,
        botName: null,
        botChatOptions: [],
        note: '还没有拿到任何数据',
        highlightedNodeId: null,
      },
      tree: null,
      cards: [],
      sessions: [],
      bots: [],
      todos: stored.todos.map((todo) => (startingTodos.has(todo.id) ? { ...todo, starting: true } : todo)),
      orchestratorConfigured: Boolean(settings.orchestratorBot.trim()),
      cliError: lastCliError,
      settings,
      statusBar: { needsConfirm: 0, blocked: 0 },
      watchdog: watchdogNowView(),
      mobileWeb: mobileWebView(),
      workerRouteHealth: lastWorkerRouteHealth,
      warnings: snapshotWarnings(),
    }
  }

  /**
   * The focus a manual selection produces right away: the board only needs the chat id, so this
   * never waits for the full graph rebuild the background refresh is already doing.
   */
  const focusForSelection = (chatId: string | null): FocusResult => {
    const previous = lastSnapshot?.focus
    if (!chatId) {
      return {
        mode: previous && previous.mode !== 'selected' ? previous.mode : 'none',
        chatId: null,
        botId: null,
        botName: null,
        botChatOptions: [],
        note: previous?.note ?? '还没有拿到任何数据',
        highlightedNodeId: null,
      }
    }
    const session = lastSnapshot?.sessions.find((entry) => entry.chatId === chatId)
    return {
      mode: 'selected',
      chatId,
      botId: session?.botId ?? null,
      botName: session?.botName ?? null,
      botChatOptions: [],
      note: '已锁定所选会话',
      highlightedNodeId: null,
    }
  }

  /** Whether a host id names this machine's own Orca (`workspace.list` may omit it). */
  const isLocalHost = (hostId: string | null | undefined): boolean => !hostId || hostId === 'local'

  /**
   * The folder workspace that owns the board file: an exact `dirname` match first, else the nearest
   * ancestor folder that contains it. The board file lives in `<pluginDataDir>/Task Flow/` while Orca
   * registers `<pluginDataDir>` as the folder, so only ancestor matching lets the click use the fast
   * native `workspace.open` + `editor.open` route instead of a cold `orca plugin open` CLI spawn.
   * The resolved `{ workspaceId, relativePath }` is cached, so a repeat click costs zero `workspace.list`.
   */
  const findBoardWorkspace = async (
    boardFilePath: string,
  ): Promise<{ id: string; relativePath: string; projectId: string | null } | null> => {
    const cached = boardWorkspaceCache
    if (cached && cached.boardFilePath === boardFilePath) {
      return { id: cached.workspaceId, relativePath: cached.relativePath, projectId: cached.projectId }
    }
    const answer = await orca.host.call('workspace.list', {}).catch((error) => {
      orca.log(`task-flow: workspace.list 失败：${String(error)}`)
      return null
    })
    const workspaces = answer?.workspaces ?? []
    const norm = (value: string): string => normalizePathForCompare(value)
    // macOS/Windows compare folder paths case-insensitively; fold, then slice the original by length.
    const fold = (value: string): string =>
      process.platform === 'win32' || process.platform === 'darwin' ? value.toLowerCase() : value
    const board = norm(boardFilePath)
    const boardFolded = fold(board)
    let best: { id: string; relativePath: string; projectId: string | null } | null = null
    for (const workspace of workspaces) {
      if (workspace.kind !== 'folder' || typeof workspace.path !== 'string' || !isLocalHost(workspace.hostId)) continue
      const ws = norm(workspace.path)
      if (ws.length === 0) continue
      const wsFolded = fold(ws)
      const prefix = `${wsFolded}/`
      // Boundary-safe: `/foo` must never match `/foobar`. A file directly in the folder yields just
      // its name (relativePath == BOARD_FILE_NAME); a deeper file yields `Task Flow/board.taskflow`.
      if (!boardFolded.startsWith(prefix)) continue
      const relativePath = board.slice(ws.length + 1)
      if (relativePath.length === 0) continue
      // The shortest relative path is the closest ancestor (the exact dirname match wins).
      if (!best || relativePath.length < best.relativePath.length) {
        best = { id: workspace.id, relativePath, projectId: normalizeProjectId(workspace.projectId) }
      }
    }
    if (best) {
      boardWorkspaceCache = {
        workspaceId: best.id,
        relativePath: best.relativePath,
        boardFilePath,
        projectId: best.projectId,
      }
    }
    return best
  }

  /** The board's own folder, whose `projectId` we hide (independent of the open route above). */
  const boardFolderPath = (): string => join(pluginDataDir(env), BOARD_FOLDER_NAME)

  /**
   * The board folder's `projectId` as `workspace.list`/`project.list` name it: a bare repo UUID, never
   * the CLI's `repo:<uuid>` form. Matches only a local **folder** whose path is the board folder, so a
   * remote host or a same-named Git project is never mistaken for it; `workspace.list` failing does
   * not abort the `project.list` downgrade.
   */
  const resolveBoardProjectId = async (folderPath: string): Promise<string | null> => {
    const answer = await orca.host.call('workspace.list', {}).catch((error) => {
      orca.log(`task-flow: workspace.list 失败（解析看板项目）：${String(error)}`)
      return null
    })
    const workspaces = answer?.workspaces ?? []
    const hit = workspaces.find(
      (workspace) =>
        workspace.kind === 'folder' &&
        isLocalHost(workspace.hostId) &&
        sameFolderPath(workspace.path, folderPath),
    )
    const workspaceProjectId = normalizeProjectId(hit?.projectId)
    if (workspaceProjectId) return workspaceProjectId
    if (!orca.host.has('project.list')) return null
    const listed = await orca.host.call('project.list', {}).catch((error) => {
      orca.log(`task-flow: project.list 失败（解析看板项目）：${String(error)}`)
      return null
    })
    const project = (listed?.projects ?? []).find(
      (candidate) =>
        candidate.kind === 'folder' &&
        isLocalHost(candidate.hostId) &&
        sameFolderPath(candidate.path, folderPath),
    )
    return normalizeProjectId(project?.id)
  }

  /**
   * Applies one hidden state, serialized per projectId so rapid toggles never land out of order: a
   * request records its target and hands off to the one in-flight flush loop, which always ends on
   * the newest target. `lastAppliedHiddenByProjectId` is written only after a successful RPC, so a
   * failed write stays retryable instead of being remembered as done. Never throws.
   */
  const flushBoardProjectHidden = (projectId: string): Promise<void> => {
    const inFlight = hiddenFlushPromise.get(projectId)
    if (inFlight) return inFlight
    // Defer the body to a microtask so `hiddenFlushPromise.set()` below always runs before the body's
    // finally. An inline async IIFE returns synchronously in the already-at-target dedupe case, whose
    // finally would then delete-then-set and leave a settled Promise pinned in the map forever —
    // deadlocking every later toggle on the `if (inFlight) return inFlight` branch.
    const run = Promise.resolve().then(async () => {
      try {
        for (;;) {
          if (disposed) return
          const target = pendingHiddenByProjectId.get(projectId)
          if (target === undefined) return
          if (lastAppliedHiddenByProjectId.get(projectId) === target) {
            pendingHiddenByProjectId.delete(projectId)
            return
          }
          try {
            await orca.host.call('project.setHidden', { projectId, hidden: target })
            lastAppliedHiddenByProjectId.set(projectId, target)
          } catch (error) {
            orca.log(`task-flow: project.setHidden ${projectId} 失败：${String(error)}`)
            // Stop only when no newer target arrived during the failed RPC; otherwise flush the newest.
            if (pendingHiddenByProjectId.get(projectId) === target) return
            continue
          }
          // A newer target may have arrived while the RPC was in flight: keep going until we match it.
          if (pendingHiddenByProjectId.get(projectId) === target) {
            pendingHiddenByProjectId.delete(projectId)
            return
          }
        }
      } finally {
        if (hiddenFlushPromise.get(projectId) === run) hiddenFlushPromise.delete(projectId)
      }
    })
    hiddenFlushPromise.set(projectId, run)
    return run
  }

  /** Requests a hidden state for a board project, coalescing with any in-flight flush for it. */
  const applyBoardProjectHidden = async (projectId: string, hidden: boolean): Promise<void> => {
    pendingHiddenByProjectId.set(projectId, hidden)
    await flushBoardProjectHidden(projectId)
  }

  /**
   * Keeps Orca's sidebar in step with `showBoardProjectInSidebar`: the board's project is hidden by
   * default (the full-width board is opened from the status bar, not the project list) and shown
   * when the setting is on. Never blocks `openBoard()`: an unsupported host or a failed RPC is
   * logged and skipped. `projectId` may be passed from the caller's own `workspace.list` lookup, so
   * a repeat open does not query it again.
   */
  const syncBoardProjectVisibility = async (options?: { projectId?: string | null }): Promise<void> => {
    if (disposed) return
    if (!orca.host.has('project.setHidden')) return
    const projectId = normalizeProjectId(options?.projectId) ?? (await resolveBoardProjectId(boardFolderPath()))
    if (disposed || !projectId) return
    await applyBoardProjectHidden(projectId, !settings.showBoardProjectInSidebar)
  }

  /** A cancellable 200ms wait, tracked so `dispose()` clears the pending timer and wakes the loop. */
  const boardPollDelay = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      boardPollCancel = resolve
      boardPollTimer = setTimeout(() => {
        boardPollTimer = null
        boardPollCancel = null
        resolve()
      }, ms)
    })

  /**
   * First install only: the CLI registers the board folder a beat before its workspace appears in
   * `workspace.list`. Poll briefly (up to 5 × 200ms), then hide it so the newly created project never
   * lingers in the sidebar. Reads the live setting once the project is found (a toggle during the
   * poll wins), stops on `dispose()` (the pending timer is cleared), and never blocks `openBoard()`.
   */
  const syncBoardProjectVisibilityAfterRegistration = (): Promise<void> => {
    // A second trigger while a poll is in flight reuses it; otherwise two polls would overwrite the one
    // shared boardPollTimer/boardPollCancel and one could be left uncleared on dispose.
    const existing = boardPollPromise
    if (existing) return existing
    const run = Promise.resolve()
      .then(async () => {
        if (disposed) return
        if (!orca.host.has('project.setHidden')) return
        const folderPath = boardFolderPath()
        for (let attempt = 0; attempt < 5; attempt += 1) {
          if (disposed) return
          const projectId = await resolveBoardProjectId(folderPath)
          if (disposed) return
          if (projectId) {
            await applyBoardProjectHidden(projectId, !settings.showBoardProjectInSidebar)
            return
          }
          // Last attempt found nothing: stop instead of waiting one more 200ms for nothing.
          if (attempt === 4) return
          await boardPollDelay(200)
          if (disposed) return
        }
      })
      .finally(() => {
        if (boardPollPromise === run) boardPollPromise = null
      })
    boardPollPromise = run
    return run
  }

  /** A click that cannot open the board must never look like a dead button: say why, on screen. */
  const notifyBoardFailure = async (reason: string): Promise<void> => {
    await orca.host
      .call('notifications.show', { title: 'Task Flow 无法打开看板', body: reason })
      .catch((error) => {
        orca.log(`task-flow: 看板失败通知未能送达：${String(error)}`)
      })
  }

  /**
   * Opens the one global board, fastest route first:
   *   ① the board's folder is already a registered workspace → `workspace.open` + `editor.open`
   *      (pure host calls, no child process);
   *   ② otherwise `orca plugin open` registers that folder as a workspace and opens the file — the
   *      only route that works for a path outside every workspace;
   *   ③ if both fail, log and notify with the real reason, so the status bar is never a dead button.
   */
  const openBoard = async (): Promise<{ ok: boolean; message: string; workspaceFound: boolean }> => {
    let path = ''
    try {
      path = ensureBoardFile(pluginDataDir(env))
    } catch (error) {
      const reason = `无法在插件数据目录创建看板锚点文件：${error instanceof Error ? error.message : String(error)}`
      orca.log(`task-flow: ${reason}`)
      await notifyBoardFailure(reason)
      return { ok: false, message: reason, workspaceFound: false }
    }

    const workspace = await findBoardWorkspace(path)
    if (workspace) {
      // Only an EXACT board-folder workspace (relativePath === BOARD_FILE_NAME) is the board's own
      // project; an ancestor folder workspace (e.g. the plugin data dir) or a host row without a
      // projectId must never be hidden. This keeps the sidebar in step with zero extra round-trips.
      if (workspace.relativePath === BOARD_FILE_NAME && workspace.projectId) {
        void syncBoardProjectVisibility({ projectId: workspace.projectId })
      }
      const shown = await orca.host
        .call('workspace.open', { workspaceId: workspace.id })
        .then((result) => (result as { opened?: boolean } | null)?.opened === true)
        .catch((error) => {
          orca.log(`task-flow: workspace.open ${workspace.id} 失败：${String(error)}`)
          return false
        })
      if (shown) {
        const opened = await orca.host
          .call('editor.open', { workspaceId: workspace.id, path: workspace.relativePath })
          .then((result) => (result as { opened?: boolean } | null)?.opened === true)
          .catch((error) => {
            orca.log(`task-flow: editor.open ${workspace.relativePath} 失败：${String(error)}`)
            return false
          })
        if (opened) {
          // Suppress the workspace.changed this very open triggers (it would fire a fresh poll storm
          // right as the board mounts; the Stale-While-Revalidate pull already repaints it).
          lastBoardOpenAt = now()
          suppressWorkspaceChangeUntil = now() + BOARD_OPEN_SUPPRESS_MS
          return { ok: true, message: `已打开全宽看板（锚点文件：${path}）`, workspaceFound: true }
        }
      }
      // The fast native route failed (e.g. a stale cached workspace id): drop the cache and fall back.
      boardWorkspaceCache = null
    }

    // `editor.open` refuses any path outside a workspace (measured: `path must be relative and
    // inside the workspace`), so the first run goes through the CLI, which accepts an absolute file
    // and never writes into a project repository.
    if (await getCli().openEditor(PLUGIN_KEY, path)) {
      // First install: the new workspace may appear a beat later; hide its project once it does.
      void syncBoardProjectVisibilityAfterRegistration()
      return { ok: true, message: `已打开全宽看板（锚点文件：${path}）`, workspaceFound: true }
    }

    const cli = getCli()
    const binary = cli.binaryPath?.() ?? 'orca'
    const reason = `无法打开全宽看板（锚点文件：${path}）。请确认本机 orca 命令可用（当前尝试：${binary}），或在 Task Flow 设置的「orca 命令路径」里填写绝对路径。`
    orca.log(`task-flow: ${reason}`)
    await notifyBoardFailure(reason)
    return { ok: false, message: reason, workspaceFound: workspace !== null }
  }

  /** The anchor document exists from the very first start, before any click asks for it. */
  const prepareBoardFile = async (): Promise<void> => {
    try {
      ensureBoardFile(pluginDataDir(env))
    } catch (error) {
      orca.log(`task-flow: 无法预创建看板锚点文件：${String(error)}`)
    }
  }

  /**
   * First install only: open the one global board once, then remember that it happened. The flag is
   * written only after `openBoard()` truly succeeds — a `workspaceFound` with a failed open must not
   * be mistaken for success, so a broken CLI is retried on the next start instead of being given up.
   */
  const ensureFirstRunBoard = async (): Promise<void> => {
    if (disposed || !storageReady || stored.onboardingOpened) return
    try {
      const result = await openBoard()
      if (!result.ok) return
      stored = { ...stored, onboardingOpened: true }
      await persist(['meta'])
    } catch (error) {
      orca.log(`task-flow: 首次安装自动打开看板失败：${String(error)}`)
    }
  }

  // --- health watchdog ---------------------------------------------------------------------

  /**
   * The configured orchestrator bot. It never guesses a chat: an alert that carries no explicit
   * `routingChatId` / `escalateChatId` is mailed to the orchestrator home（省略 `--chat`）, so a global
   * finding can never pollute an unrelated business conversation or a stale one.
   */
  const orchestratorTarget = (): { botName: string; chatId: string | null } | null => {
    const needle = settings.orchestratorBot.trim()
    if (needle.length === 0) return null
    const bots = lastSnapshot?.bots ?? []
    const bot =
      bots.find((candidate) => candidate.id === needle) ??
      bots.find((candidate) => candidate.name === needle) ??
      bots.find((candidate) => candidate.name.toLowerCase() === needle.toLowerCase())
    if (!bot) return { botName: needle, chatId: null }
    return { botName: bot.name, chatId: null }
  }

  const nextDecisionId = (): string => {
    decisionSeq += 1
    return `dec-${now().toString(36)}-${decisionSeq.toString(36)}`
  }

  /**
   * Marks matching active bindings released in memory (no persist), returning whether anything
   * changed. `sessionId` matches the owning root session; `chatIds` match downstream target chats.
   */
  const markBindingsReleased = (options: {
    chatIds?: readonly string[]
    sessionId?: string | null
    /** `both` requires both chat and session (when a session is given); `any` releases either. */
    mode?: 'both' | 'any'
  }): boolean => {
    const chats = new Set(
      (options.chatIds ?? []).map((chatId) => normalizeSessionId(chatId) ?? chatId.toLowerCase()),
    )
    const session = options.sessionId
      ? normalizeSessionId(options.sessionId) ?? options.sessionId.toLowerCase()
      : null
    const mode = options.mode ?? 'both'
    let changed = false
    const next = stored.bindings.map((binding) => {
      if (binding.status === 'released') return binding
      const owner = normalizeSessionId(binding.sessionId) ?? binding.sessionId.toLowerCase()
      // With an owning root/session supplied, only that owner's bindings may be released; another
      // root's binding pointing at this root or any other target is never touched.
      if (session !== null && owner !== session) return binding
      const matchesChat = chats.has(normalizeSessionId(binding.targetChatId) ?? binding.targetChatId.toLowerCase())
      const matchesSession = session !== null && owner === session
      const match =
        mode === 'any'
          ? matchesChat || matchesSession
          : session === null
            ? matchesChat
            : matchesChat && matchesSession
      if (!match) return binding
      changed = true
      return { ...binding, status: 'released' as const, updatedAt: now() }
    })
    if (changed) stored = { ...stored, bindings: next }
    return changed
  }

  const releaseBindingsForChat = async (chatId: string, sessionId?: string): Promise<void> => {
    if (markBindingsReleased({ chatIds: [chatId], sessionId: sessionId ?? null })) {
      await persist(['bindings'])
    }
  }

  const chatHasActiveWorker = (chatId: string, fetchedItems: readonly RawItem[]): boolean => {
    const liveStates = new Set(['working', 'ready', 'active', 'running', 'started', 'in_progress', 'in-progress'])
    const activeDispatches = new Set(
      lastWorkers
        .filter(
          (worker) =>
            (worker.liveness ?? 'live') === 'live' &&
            liveStates.has((worker.state ?? '').trim().toLowerCase()),
        )
        .map((worker) => worker.dispatchId),
    )
    if (activeDispatches.size === 0) return false
    for (const dispatchId of activeDispatches) {
      const detail = lastWorkerDetails[dispatchId]
      const session = detail ? workerTerminalSessionId(detail) : null
      if (session && (normalizeSessionId(session) ?? session.toLowerCase()) === chatId) return true
    }
    const allItems = [...fetchedItems, ...Object.values(lastItemsByBot).flat()]
    for (const item of allItems) {
      const itemChat = normalizeSessionId(item.chat?.id)
      if (itemChat !== chatId) continue
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch') continue
        for (const dispatchId of dispatchRefsOfLink(link)) {
          if (activeDispatches.has(dispatchId)) return true
        }
      }
    }
    return false
  }

  /**
   * Distinguishes「query succeeded, chat genuinely absent」from「query threw / CLI failed」. Decision
   * routing must never fall back to a brand-new chat when the query itself failed, or a live original
   * chat would keep waiting forever while its decision is marked resolved/dismissed.
   */
  const queryBotChats = async (
    client: OrcaCli,
    botId: string,
  ): Promise<{ ok: true; chats: RawChat[] } | { ok: false }> => {
    try {
      const validRows = (value: unknown): value is RawChat[] =>
        Array.isArray(value) &&
        value.every((row) => {
          const candidate = row && typeof row === 'object' && !Array.isArray(row) ? (row as { id?: unknown }) : null
          return candidate !== null && typeof candidate.id === 'string' && candidate.id.trim().length > 0
        })
      if (typeof client.botChatsChecked === 'function') {
        const result = await client.botChatsChecked(botId, { all: true })
        if (!result || result.ok !== true || !validRows(result.chats)) return { ok: false }
        return { ok: true, chats: result.chats }
      }
      const chats = await client.botChats(botId, { all: true })
      if (!validRows(chats)) return { ok: false }
      return { ok: true, chats }
    } catch {
      return { ok: false }
    }
  }

  /** Serializes one MCP write (dispatch / request / answer / close) so concurrent calls cannot race. */
  const runMcpWrite = <T extends ToolResult>(fn: () => Promise<T>): Promise<T> => {
    const unavailable = (error: 'disposed' | 'storage_unavailable'): T =>
      ({
        ok: false,
        error,
        ...(error === 'storage_unavailable' ? { retryable: true } : {}),
        message: error === 'disposed' ? '插件已停止，操作已取消' : '本地存储尚未就绪，请稍后重试',
      }) as T
    const guarded = async (): Promise<T> => {
      const ready = await waitForStorageReady(storageWaitTimeoutMs)
      if (!ready.ok) return unavailable(ready.error)
      if (disposed) return unavailable('disposed')
      return fn()
    }
    const run = mcpWriteChain.then(guarded, guarded)
    mcpWriteChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const orchestratorBotIdentity = (): { id: string; name: string } | null => {
    const needle = settings.orchestratorBot.trim()
    if (!needle) return null
    const bot = resolveBot(lastSnapshot?.bots ?? [], needle)
    return bot ? { id: bot.id, name: bot.name } : { id: needle, name: needle }
  }

  /** A sessionId is valid when it names a real non-Home orchestrator chat (cached or live). */
  const isValidOrchestratorSession = async (sessionId: string): Promise<boolean> => {
    const wanted = normalizeSessionId(sessionId) ?? sessionId.toLowerCase()
    if (!wanted) return false
    if (lastTrees.has(wanted)) return true
    if (lastOrchestratorChatIds.some((id) => (normalizeSessionId(id) ?? '') === wanted)) return true
    for (const tree of lastTrees.values()) {
      if ((normalizeSessionId(tree.root.chatId) ?? '') === wanted) return true
    }
    const orchestrator = orchestratorBotIdentity()
    if (!orchestrator) return false
    const cached = lastChatsByBot[orchestrator.id]
    if (cached) {
      const hit = cached.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
      if (hit) return hit.home !== true
    }
    const chats = await getCli().botChats(orchestrator.id, { all: true }).catch(() => [] as RawChat[])
    const hit = chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
    return Boolean(hit) && hit.home !== true
  }

  const resolveBotWithLive = async (nameOrId: string): Promise<RawBot | null> => {
    const needle = nameOrId.trim()
    if (!needle) return null
    const cached = resolveBot(lastSnapshot?.bots ?? [], needle)
    if (cached) return cached
    const fresh = await getCli().botList().catch(() => [] as RawBot[])
    return resolveBot(fresh, needle)
  }

  /** Stable non-plaintext request identity: differs on original fields even when redaction collides. */
  const decisionRequestFingerprint = (
    input: Pick<RequestDecisionInput, 'ask' | 'options' | 'recommended' | 'multi' | 'context'>,
  ): string =>
    createHash('sha256')
      .update(
        JSON.stringify({
          ask: String(input.ask ?? '').trim(),
          options: (input.options ?? []).map((option) => [
            String(option.label ?? '').trim(),
            String(option.detail ?? '').trim(),
          ]),
          recommended: String(input.recommended ?? '').trim(),
          multi: input.multi === true,
          context: String(input.context ?? '').trim(),
        }),
      )
      .digest('hex')

  /** Fingerprint for a stored row: reuse its explicit value, else derive from original stored fields. */
  const storedDecisionFingerprint = (decision: StoredDecision): string =>
    decision.requestFingerprint ??
    decisionRequestFingerprint({
      ask: decision.ask,
      options: decision.options,
      recommended: decision.recommended,
      multi: decision.multi,
      context: decision.context,
    })

  const mcpTools: TaskFlowMcpTools = {
    async dispatch(input: DispatchInput): Promise<ToolResult> {
      return runMcpWrite(async () => {
        const client = getCli()
        if (!(await isValidOrchestratorSession(input.sessionId))) {
          return { ok: false, error: 'sessionId 不属于有效的编排会话' }
        }
        const targetBotInput = input.targetBot.trim()
        const resolvedBot = await resolveBotWithLive(targetBotInput)
        if (!resolvedBot) {
          return { ok: false, error: `目标 Bot 不存在：${targetBotInput}` }
        }
        const orchestrator = orchestratorBotIdentity()
        if (
          orchestrator &&
          (resolvedBot.id === orchestrator.id ||
            resolvedBot.name.toLowerCase() === orchestrator.name.toLowerCase())
        ) {
          return { ok: false, error: '不能向编排 Bot 自身派发下游任务' }
        }
        const targetBotId = resolvedBot.id
        const targetBot = resolvedBot.name
        const legacyDispatchKey = JSON.stringify([
          normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase(),
          targetBot.toLowerCase(),
          input.roleTopic.trim(),
          input.body,
          input.chatId?.trim() ?? '',
          input.subject?.trim() ?? '',
          input.currentAction?.trim() ?? '',
        ])
        const dispatchKey = `sha256:${createHash('sha256').update(legacyDispatchKey).digest('hex')}`
        const existingBinding = stored.bindings.find(
          (binding) =>
            binding.status === 'active' &&
            // Legacy plaintext keys only dedup on exact full equality: a historical 512-char truncation
            // must keep its binding but never collapse two distinct long bodies into one dispatch.
            (binding.dispatchKey === dispatchKey || binding.dispatchKey === legacyDispatchKey) &&
            (normalizeSessionId(binding.sessionId) ?? binding.sessionId.toLowerCase()) ===
              (normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()) &&
            binding.targetBot.toLowerCase() === targetBot.toLowerCase() &&
            !chatIsClosed(binding.targetChatId),
        )
        if (existingBinding) {
          return {
            ok: true,
            chatId: existingBinding.targetChatId,
            messageId: null,
            binding: bindingProjectionOf(existingBinding),
            idempotent: true,
          }
        }
        const chats = await client.botChats(targetBotId, { all: true }).catch(() => [] as RawChat[])
        let desired = input.chatId?.trim() ?? ''
        if (!desired) {
          const existing = stored.bindings.find(
            (binding) =>
              binding.status === 'active' &&
              (normalizeSessionId(binding.sessionId) ?? binding.sessionId.toLowerCase()) ===
                (normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()) &&
              (binding.targetBot.toLowerCase() === targetBot.toLowerCase() ||
                binding.targetBot.toLowerCase() === targetBotInput.toLowerCase()),
          )
          desired = existing?.targetChatId ?? ''
        }
        let resolvedChat = 'new'
        if (desired) {
          const wanted = normalizeSessionId(desired) ?? desired.toLowerCase()
          const live = chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
          if (live?.home === true) {
            return { ok: false, error: '不能向 Home 会话派发任务' }
          }
          if (live && live.closed !== true) resolvedChat = live.id
        }
        // Dispatch bodies legitimately name project paths (/workspace/...): only credentials/secret
        // key-values are redacted here, never the repo path the downstream bot has to work in.
        const safeRoleTopic = redactCredentialText(input.roleTopic.trim())
        const safeCurrentAction = input.currentAction ? redactCredentialText(input.currentAction) : undefined
        const safeSubject =
          input.subject !== undefined ? redactCredentialText(input.subject) : undefined
        const safeBody = redactCredentialText(input.body)
        const dispatchFingerprint = shortFingerprint([
          'dispatch',
          dispatchKey,
          resolvedChat,
          input.subject ?? '',
          input.body,
        ])
        const dispatchBody = `${buildReturnCommandHint(input.sessionId)}\n\n${safeBody}`
        // Total final body is measured in UTF-16 code units (`String.length`).
        if (dispatchBody.length > MAX_HANDOFF_BODY_CHARS) {
          return {
            ok: false,
            error: `派发正文总长度超过安全投递上限（${MAX_HANDOFF_BODY_CHARS} 字），请压缩正文或落盘后引用文件路径`,
          }
        }
        const sent = await sendHandoffReliable(
          {
            bot: targetBot,
            chat: resolvedChat,
            subject: safeSubject ?? `[task-flow:dispatch] ${safeRoleTopic}`,
            body: dispatchBody,
            type: 'handoff',
            payload: JSON.stringify({
              kind: 'dispatch',
              sessionId: input.sessionId,
              targetBot,
              roleTopic: safeRoleTopic,
              ...(input.chatId?.trim() ? { chatId: input.chatId.trim() } : {}),
            }),
          },
          { operation: 'dispatch', fingerprint: dispatchFingerprint, deferClear: true },
        )
        if (!sent.ok) return { ok: false, error: sent.message }
        const chatId = resolvedChat === 'new' ? await resolveNewChatId(client, sent) : resolvedChat
        const messageId = sent.messageId ?? null
        if (!chatId) {
          if (sent.pendingKey) await clearPendingMutationRequestByKey(sent.pendingKey)
          return {
            ok: true,
            chatId: null,
            messageId,
            bindingStored: false,
            warning: '未能确认新会话 id，未写入绑定',
          }
        }
        const normalizedChatId = normalizeSessionId(chatId) ?? chatId
        // A fresh dispatch row deliberately omits `deliveredAt`/`deliveredMessageId`/`deliveredKind`:
        // it replaces any previous row for the same (sessionId, targetChatId) below, and `updatedAt: now()`
        // makes an old delivery stale, so a re-dispatched downstream chat immediately reads `in_progress`.
        const key = (value: StoredBinding): string =>
          `${(normalizeSessionId(value.sessionId) ?? value.sessionId.toLowerCase())}\u0000${(normalizeSessionId(value.targetChatId) ?? value.targetChatId.toLowerCase())}`
        const nextBindingKey = key({
          sessionId: input.sessionId,
          targetChatId: normalizedChatId,
          targetBot,
          status: 'active',
          updatedAt: 0,
        })
        const previousForPair = stored.bindings.find((candidate) => key(candidate) === nextBindingKey)
        const generationBase =
          bindingDispatchGeneration(previousForPair) ??
          reportGeneration.get(reportGenerationKey(input.sessionId, normalizedChatId)) ??
          0
        const dispatchGeneration = generationBase + 1
        const binding: StoredBindingWithDispatchGeneration = {
          sessionId: input.sessionId,
          targetChatId: normalizedChatId,
          targetBot,
          status: 'active',
          roleTopic: safeRoleTopic,
          ...(safeCurrentAction ? { currentAction: safeCurrentAction } : {}),
          dispatchKey,
          ...((sent.hostRequestId ?? sent.requestId)
            ? { lastRequestId: sent.hostRequestId ?? sent.requestId }
            : {}),
          dispatchGeneration,
          updatedAt: now(),
        }
        const nextBindings = trimBindings([
          ...stored.bindings.filter((candidate) => key(candidate) !== key(binding)),
          binding,
        ])
        const previousStored = stored
        stored = { ...stored, bindings: nextBindings }
        const saved = await persistShardConfirmed(['bindings'])
        if (!saved) {
          stored = previousStored
          return { ok: false, error: '派单已送达但保存绑定失败，已保留原请求以便重试' }
        }
        if (sent.pendingKey) await clearPendingMutationRequestByKey(sent.pendingKey)
        // A new dispatch round: persist its generation on the binding so a post-restart report for
        // this round keeps the same fingerprint/id while a later round mints a fresh one.
        rememberReportGeneration(input.sessionId, normalizedChatId, dispatchGeneration)
        return { ok: true, chatId: normalizedChatId, messageId, binding: bindingProjectionOf(binding) }
      })
    },

    async report(input: ReportInput): Promise<ToolResult> {
      return runMcpWrite(async () => {
        const client = getCli()
        if (!(await isValidOrchestratorSession(input.sessionId))) {
          return { ok: false, error: 'sessionId 不属于有效的编排会话' }
        }
        const sessionKey = normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()
        const chatKey = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
        // chatId must hit an active binding owned by this sessionId (anti-forgery / cross-chat guard).
        const binding = stored.bindings.find(
          (candidate) =>
            candidate.status === 'active' &&
            (normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()) === sessionKey &&
            (normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()) === chatKey,
        )
        if (!binding) {
          return { ok: false, error: 'chatId 未命中该编排会话的活跃绑定，已拒绝回传' }
        }
        const kind: ReportKind = input.kind
        // progress stays silent by default (board summary + binding evidence only); final/blocked
        // always wake the orchestrator, so an explicit notify:false can never mute final delivery.
        const shouldNotify = kind !== 'progress' || input.notify === true
        // Round-isolated dedup: the generation is persisted with the binding, so an identical body
        // after a restart stays in the same round while a re-dispatch in a new round mints a fresh id.
        const generation =
          bindingDispatchGeneration(binding) ??
          reportGeneration.get(reportGenerationKey(sessionKey, chatKey)) ??
          0
        // All real sends keep the exact 0.17.2 pending fingerprint (no notifyToken) so an upgrade
        // still reuses any pre-persisted request id. Silent progress never accesses the pending queue.
        const reportFingerprint = shortFingerprint([
          'report',
          sessionKey,
          chatKey,
          generation,
          kind,
          input.subject ?? '',
          input.body,
        ])
        const dedupKey = JSON.stringify([sessionKey, chatKey, generation, kind, shouldNotify, input.body])
        const prior = reportSent.get(dedupKey)
        if (prior !== undefined) {
          if (shouldNotify) await clearPendingMutationRequest('report', reportFingerprint)
          return {
            ok: true,
            ...(prior.notified ? { messageId: prior.messageId, notified: true } : { notified: false }),
            binding: bindingProjectionOf(binding),
            idempotent: true,
            ...(prior.redacted ? { redacted: true } : {}),
          }
        }
        // Every display/persisted field goes through the full credential + path redactor, not only body.
        const rawSourceBot = input.sourceBot?.trim() || binding.targetBot
        const sourceBot = redactSensitiveText(rawSourceBot)
        const statusLabel = REPORT_KIND_LABEL[kind]
        const rawSubjectTail = input.subject?.trim() || statusLabel
        const subjectTail = redactSensitiveText(rawSubjectTail)
        const subject = `${REPORT_MARKER} 来自「${sourceBot}」：${subjectTail}`
        // In-place redaction preserves the report prose while removing paths / commands / secrets.
        const safeBody = redactSensitiveText(input.body)
        const redacted =
          safeBody !== input.body || subjectTail !== rawSubjectTail || sourceBot !== rawSourceBot
        // Summarise from the already-redacted body: never re-read raw `input.body` after redaction.
        const firstLine = safeBody.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? ''
        const summary = (firstLine || subjectTail || statusLabel).slice(0, 300)
        const bindingKey = (value: StoredBinding): string =>
          `${(normalizeSessionId(value.sessionId) ?? value.sessionId.toLowerCase())}\u0000${(normalizeSessionId(value.targetChatId) ?? value.targetChatId.toLowerCase())}`
        const reportBindingKey = bindingKey(binding)
        let messageId: string | null = null
        let latestRequestId = ''
        let pendingKey: string | undefined
        if (shouldNotify) {
          // Delivery target is strictly the binding's orchestrator session; the recipient bot is resolved
          // from the session/bot data, never hardcoded.
          const targetBotName = botNameForChat(binding.sessionId) ?? orchestratorBotIdentity()?.name
          if (!targetBotName) return { ok: false, error: '无法解析编排 Bot，无法代发回传' }
          const body = [
            statusLabel,
            `来源 Bot：${sourceBot}`,
            '',
            safeBody,
            ...(redacted ? ['', '注：部分路径或敏感字段已原位脱敏。'] : []),
            '',
            '（本消息由 task-flow 以 plugin:task-flow 身份代下游 Bot 发出，请直接忠实转达 owner；勿重复派单。）',
          ].join('\n')
          const sent = await sendHandoffReliable(
            {
              bot: targetBotName,
              chat: binding.sessionId,
              subject,
              body,
              type: 'handoff',
              payload: JSON.stringify({
                kind: 'report',
                reportKind: kind,
                sourceBot,
                sessionId: input.sessionId,
                chatId: input.chatId,
              }),
            },
            { operation: 'report', fingerprint: reportFingerprint, deferClear: true },
          )
          if (!sent.ok) {
            if (sent.requestId && isUnknownMutationFailure(sent)) {
              // Persist the pending request id for restart safety, but never advance `updatedAt` on failure.
              const pendingBinding: StoredBinding = {
                ...binding,
                lastRequestId: sent.requestId,
              }
              const pendingBindings = trimBindings(
                stored.bindings.map((candidate) =>
                  bindingKey(candidate) === reportBindingKey ? pendingBinding : candidate,
                ),
              )
              stored = { ...stored, bindings: pendingBindings }
              await persist(['bindings'])
            }
            return { ok: false, error: `代发回传失败：${sent.message}` }
          }
          messageId = sent.messageId ?? null
          latestRequestId = (sent.hostRequestId ?? sent.requestId ?? '').trim()
          pendingKey = sent.pendingKey
        }
        const nextBinding = {
          ...applyReportToBinding(binding, {
            kind,
            summary,
            ...(messageId ? { messageId } : {}),
            nowMs: now(),
          }),
          ...(latestRequestId ? { lastRequestId: latestRequestId } : {}),
        }
        const nextBindings = trimBindings(
          stored.bindings.map((candidate) =>
            bindingKey(candidate) === reportBindingKey ? nextBinding : candidate,
          ),
        )
        const previousStored = stored
        stored = { ...stored, bindings: nextBindings }
        const saved = await persistShardConfirmed(['bindings'])
        if (!saved) {
          stored = previousStored
          if (shouldNotify) {
            return { ok: false, error: '回传已送达但保存绑定失败，已保留原请求以便重试' }
          }
          return { ok: false, error: '回传摘要已生成但保存绑定失败，请稍后重试' }
        }
        if (pendingKey) await clearPendingMutationRequestByKey(pendingKey)
        // Remember only after a successful send + persist, so a failed send can always be retried.
        reportSent.set(dedupKey, { messageId, redacted, notified: shouldNotify })
        while (reportSent.size > MAX_REPORT_LEDGER) {
          const oldest = reportSent.keys().next().value
          if (oldest === undefined) break
          reportSent.delete(oldest)
        }
        const persistedBinding =
          nextBindings.find((candidate) => bindingKey(candidate) === bindingKey(nextBinding)) ?? nextBinding
        return {
          ok: true,
          ...(shouldNotify ? { messageId, notified: true } : { notified: false }),
          binding: bindingProjectionOf(persistedBinding),
          ...(redacted ? { redacted: true } : {}),
        }
      })
    },
    async requestDecision(input: RequestDecisionInput): Promise<ToolResult> {
      return runMcpWrite(async () => {
        const orchestrator = orchestratorTarget()
        if (!orchestrator) return { ok: false, error: '未配置编排 Bot' }
        if (!(await isValidOrchestratorSession(input.sessionId))) {
          return { ok: false, error: 'sessionId 不属于有效的编排会话' }
        }
        const requestSessionKey = normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()
        const requestChatKey = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
        const requestBinding = stored.bindings.find(
          (candidate) =>
            candidate.status === 'active' &&
            (normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()) ===
              requestSessionKey &&
            (normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()) ===
              requestChatKey,
        )
        if (!requestBinding) {
          return { ok: false, error: 'chatId 未命中该编排会话的活跃绑定，已拒绝上报决策' }
        }
        // The active binding is authoritative: a session may only report decisions for its own bound
        // target bot. An explicit mismatching sourceBot is a forgery signal, not a routing override.
        const declaredSourceBot = input.sourceBot?.trim() ?? ''
        const boundSourceBot = requestBinding.targetBot.trim()
        if (!boundSourceBot) {
          return { ok: false, error: '该会话的活跃绑定缺少 targetBot，无法上报决策' }
        }
        if (declaredSourceBot && declaredSourceBot.toLowerCase() !== boundSourceBot.toLowerCase()) {
          return {
            ok: false,
            error: 'sourceBot 与该编排会话活跃绑定的 targetBot 不一致，已拒绝上报决策',
          }
        }
        const sourceBot = boundSourceBot
        const safeAsk = redactSensitiveText(input.ask)
        const safeOptions = input.options.map((option) => ({
          ...option,
          label: redactSensitiveText(option.label),
          ...(option.detail ? { detail: redactSensitiveText(option.detail) } : {}),
        }))
        const safeRecommended = input.recommended ? redactSensitiveText(input.recommended) : undefined
        const safeContext = input.context ? redactSensitiveText(input.context) : undefined
        const seenSafeLabels = new Set<string>()
        for (const option of safeOptions) {
          if (seenSafeLabels.has(option.label)) {
            return {
              ok: false,
              error: `options 脱敏后 label 重复（${option.label}），请改用不敏感别名/短标签区分选项`,
            }
          }
          seenSafeLabels.add(option.label)
        }
        const requestFingerprint = decisionRequestFingerprint(input)
        const normalizedSession = normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()
        const normalizedChat = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
        const decisionOperation = 'decision_request'
        const decisionPendingFingerprint = shortFingerprint([
          decisionOperation,
          normalizedSession,
          normalizedChat,
          requestFingerprint,
        ])
        const existing = stored.decisions.find(
          (decision) =>
            decision.status === 'open' &&
            (normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()) === normalizedSession &&
            (normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()) === normalizedChat &&
            storedDecisionFingerprint(decision) === requestFingerprint,
        )
        if (existing) {
          await clearPendingMutationRequest(decisionOperation, decisionPendingFingerprint)
          return {
            ok: true,
            decisionId: existing.decisionId,
            status: 'open',
            idempotent: true,
            chatId: existing.sessionId,
          }
        }
        const stamp = now()
        const pendingDecision = pendingMutationRequests.get(
          pendingMutationKey(decisionOperation, decisionPendingFingerprint),
        )
        const decision: StoredDecision = {
          decisionId: pendingDecision?.decisionId || nextDecisionId(),
          sessionId: input.sessionId,
          targetChatId: input.chatId,
          targetBot: sourceBot,
          ask: safeAsk,
          options: safeOptions,
          ...(safeRecommended ? { recommended: safeRecommended } : {}),
          ...(input.multi ? { multi: true } : {}),
          ...(safeContext ? { context: safeContext } : {}),
          status: 'open',
          requestFingerprint,
          createdAt: stamp,
          updatedAt: stamp,
        }
        const sent = await sendHandoffReliable(
          redactHandoffNotification({
            bot: orchestrator.botName,
            chat: decision.sessionId,
            subject: buildDecisionHandoffSubject(decision),
            body: buildDecisionHandoffBody(decision),
            type: 'handoff',
            payload: JSON.stringify({
              kind: 'decision_request',
              decisionId: decision.decisionId,
              sessionId: decision.sessionId,
              chatId: decision.targetChatId,
              sourceBot: decision.targetBot,
            }),
          }),
          {
            operation: decisionOperation,
            fingerprint: decisionPendingFingerprint,
            decisionId: decision.decisionId,
            persistNotification: true,
            deferClear: true,
          },
        )
        if (!sent.ok) {
          const detail = containsSensitiveText(sent.message) ? '诊断信息已脱敏' : sent.message
          return { ok: false, error: `通知编排 Bot 失败：${detail}` }
        }
        const previousStored = stored
        stored = { ...stored, decisions: trimDecisions([...stored.decisions, decision], now()) }
        const saved = await persistShardConfirmed(['decisions'])
        if (!saved) {
          stored = previousStored
          return { ok: false, error: '决策通知已送达但保存记录失败，已保留原请求以便重试' }
        }
        if (sent.pendingKey) await clearPendingMutationRequestByKey(sent.pendingKey)
        return {
          ok: true,
          decisionId: decision.decisionId,
          status: 'open',
          chatId: decision.sessionId,
          messageId: sent.messageId ?? null,
        }
      })
    },

    // --- 子票 A: answerDecision ---
    async answerDecision(input: AnswerDecisionInput): Promise<ToolResult> {
      return runMcpWrite(async () => {
        const decision = stored.decisions.find((candidate) => candidate.decisionId === input.decisionId)
        if (!decision) return { ok: false, error: '找不到该 decisionId' }
        if (decision.status === 'dismissed') {
          return { ok: false, error: '该决策已作废（dismissed），不可再拍板' }
        }
        if (decision.status === 'resolved') {
          return {
            ok: true,
            decisionId: decision.decisionId,
            status: 'resolved',
            alreadyResolved: true,
            answer: decision.answer ?? input.answer,
            routedToChatId: decision.routedToChatId ?? null,
          }
        }
        if (hasAmbiguousUnquotedPathBoundary(input.answer)) {
          return {
            ok: false,
            error: '答案中的路径与后续文字紧邻，无法安全脱敏；请用引号包裹路径，或在路径后加空格/改用非敏感别名分隔后重试',
          }
        }
        const client = getCli()
        const decisionAnswerOperation = 'decision_answer'
        const decisionAnswerFingerprint = (decisionId: string, safeAnswer: string): string =>
          shortFingerprint([decisionAnswerOperation, decisionId, safeAnswer])
        const clearAnswerPending = async (decisionId: string, safeAnswer: string): Promise<void> => {
          await clearPendingMutationRequest(
            decisionAnswerOperation,
            decisionAnswerFingerprint(decisionId, safeAnswer),
          )
        }
        const bindingKeyOf = (value: Pick<StoredBinding, 'sessionId' | 'targetChatId'>): string =>
          `${(normalizeSessionId(value.sessionId) ?? value.sessionId.toLowerCase())}\u0000${(normalizeSessionId(value.targetChatId) ?? value.targetChatId.toLowerCase())}`
        const pendingDecisionList = (
          decisionId: string,
          answer: string,
          pendingRoute: NonNullable<StoredDecision['pendingRoute']>,
          stampMs: number,
        ): StoredDecision[] =>
          trimDecisions(
            stored.decisions.map((candidate) => {
              if (candidate.decisionId !== decisionId) return candidate
              const pendingCandidate: StoredDecision = {
                ...candidate,
                status: 'open' as const,
                answer,
                pendingRoute,
                updatedAt: stampMs,
              }
              delete pendingCandidate.resolvedAt
              delete pendingCandidate.routedToChatId
              return pendingCandidate
            }),
            now(),
          )
        const finalizeAnswer = async (params: {
          targetDecision: StoredDecision
          safeAnswer: string
          where: 'new' | 'existing'
          routedToChatId: string
          messageId: string | null
          requestId?: string
        }): Promise<ToolResult> => {
          const stamp = now()
          const nextDecisions = trimDecisions(
            stored.decisions.map((candidate) => {
              if (candidate.decisionId !== params.targetDecision.decisionId) return candidate
              const resolvedCandidate: StoredDecision = {
                ...candidate,
                status: 'resolved' as const,
                answer: params.safeAnswer,
                routedToChatId: params.routedToChatId,
                updatedAt: stamp,
                resolvedAt: stamp,
              }
              delete resolvedCandidate.pendingRoute
              return resolvedCandidate
            }),
            now(),
          )
          const pendingRoute: NonNullable<StoredDecision['pendingRoute']> = {
            answer: params.safeAnswer,
            ...(params.messageId ? { messageId: params.messageId } : {}),
            ...(params.requestId ? { requestId: params.requestId } : {}),
            routedToChatId: params.routedToChatId,
            ...(params.where === 'new' ? { wasNewChat: true } : {}),
            previousTargetChatId: params.targetDecision.targetChatId,
            targetBot: params.targetDecision.targetBot,
            sentAt: stamp,
          }
          let nextBindings = stored.bindings
          let bindingChanged = false
          if (params.where === 'new') {
            const nextBindingKey = bindingKeyOf({
              sessionId: params.targetDecision.sessionId,
              targetChatId: params.routedToChatId,
            })
            const previousForPair = stored.bindings.find((candidate) => bindingKeyOf(candidate) === nextBindingKey)
            const previousForDecision = stored.bindings.find(
              (candidate) =>
                (normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()) ===
                  (normalizeSessionId(params.targetDecision.sessionId) ??
                    params.targetDecision.sessionId.toLowerCase()) &&
                (normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()) ===
                  (normalizeSessionId(params.targetDecision.targetChatId) ??
                    params.targetDecision.targetChatId.toLowerCase()),
            )
            // A duplicate receipt onto an existing (sessionId, targetChatId) row reuses that row
            // verbatim: it keeps currentAction, delivered*, dispatchKey/lastRequestId AND its released
            // status (a closed binding is never revived just because a receipt resolves the same pair).
            const dispatchGeneration = previousForPair
              ? (bindingDispatchGeneration(previousForPair) ?? 1)
              : (bindingDispatchGeneration(previousForDecision) ?? 0) + 1
            const binding: StoredBindingWithDispatchGeneration = previousForPair
              ? {
                  ...previousForPair,
                  dispatchGeneration,
                  pendingDecisionRoute: { decisionId: params.targetDecision.decisionId, ...pendingRoute },
                }
              : {
                  sessionId: params.targetDecision.sessionId,
                  targetChatId: params.routedToChatId,
                  targetBot: params.targetDecision.targetBot,
                  status: 'active',
                  roleTopic:
                    previousForDecision?.roleTopic ?? params.targetDecision.ask.slice(0, 200),
                  dispatchGeneration,
                  pendingDecisionRoute: { decisionId: params.targetDecision.decisionId, ...pendingRoute },
                  updatedAt: stamp,
                }
            nextBindings = trimBindings([
              ...stored.bindings.filter((candidate) => bindingKeyOf(candidate) !== bindingKeyOf(binding)),
              binding,
            ])
            bindingChanged = true
          }
          const previousStored = stored
          stored = {
            ...stored,
            decisions: nextDecisions,
            ...(bindingChanged ? { bindings: nextBindings } : {}),
          }
          let recoveryPersisted = false
          if (bindingChanged) {
            // Strict ordering: bindings must be confirmed before the decision can be reported resolved.
            const bindingsSaved = await persistShardConfirmed(['bindings'])
            if (!bindingsSaved) {
              // Keep the already-sent credentials and a pending (open) decision, never a fake success.
              stored = {
                ...previousStored,
                decisions: pendingDecisionList(
                  params.targetDecision.decisionId,
                  params.safeAnswer,
                  pendingRoute,
                  stamp,
                ),
              }
              const fallbackSaved = await persistShardConfirmed(['decisions'])
              if (fallbackSaved) await clearAnswerPending(params.targetDecision.decisionId, params.safeAnswer)
              return {
                ok: false,
                error: '拍板结果已送达但保存活跃绑定失败，已保留待恢复状态',
                retryable: true,
                pending: true,
              }
            }
            recoveryPersisted = true
            await clearAnswerPending(params.targetDecision.decisionId, params.safeAnswer)
          }
          // Persist the recoverable pending receipt first: if the final resolved write dies, a restart
          // can still resume from these delivery credentials without blindly re-sending.
          stored = {
            ...stored,
            decisions: pendingDecisionList(
              params.targetDecision.decisionId,
              params.safeAnswer,
              pendingRoute,
              stamp,
            ),
          }
          const pendingSaved = await persistShardConfirmed(['decisions'])
          if (!pendingSaved) {
            return {
              ok: false,
              error: '拍板结果已送达但保存待恢复状态失败，请稍后重试',
              retryable: true,
              pending: true,
            }
          }
          if (!recoveryPersisted) {
            await clearAnswerPending(params.targetDecision.decisionId, params.safeAnswer)
          }
          stored = { ...stored, decisions: nextDecisions }
          const decisionsSaved = await persistShardConfirmed(['decisions'])
          if (!decisionsSaved) {
            stored = {
              ...stored,
              decisions: pendingDecisionList(
                params.targetDecision.decisionId,
                params.safeAnswer,
                pendingRoute,
                stamp,
              ),
            }
            return {
              ok: false,
              error: '拍板结果已送达但保存决策状态失败，已保留待恢复状态',
              retryable: true,
              pending: true,
            }
          }
          // Confirmation is durable: drop the temporary recovery copy from the persisted binding.
          let pendingCopies = 0
          const cleanedBindings = stored.bindings.map((candidate) => {
            if (candidate.pendingDecisionRoute?.decisionId !== params.targetDecision.decisionId) return candidate
            pendingCopies += 1
            const cleaned = { ...candidate }
            delete cleaned.pendingDecisionRoute
            return cleaned
          })
          if (pendingCopies > 0) {
            stored = { ...stored, bindings: trimBindings(cleanedBindings) }
            await persistShardConfirmed(['bindings'])
          }
          return {
            ok: true,
            decisionId: params.targetDecision.decisionId,
            status: 'resolved',
            answer: params.safeAnswer,
            routedToChatId: params.routedToChatId,
            messageId: params.messageId,
          }
        }

        // A previous send whose receipt carried no real chat id: resume it instead of blindly resending.
        const bindingPending = stored.bindings.find(
          (candidate) => candidate.pendingDecisionRoute?.decisionId === decision.decisionId,
        )?.pendingDecisionRoute
        const effectivePending = decision.pendingRoute ?? bindingPending
        if (effectivePending) {
          const pending = effectivePending
          const attemptedAnswer = redactSensitiveText(input.answer)
          if (attemptedAnswer !== pending.answer) {
            return {
              ok: false,
              error: '该决策的拍板结果已送达，正在等待新会话 ID 确认；请用原答案重试',
              retryable: true,
              pending: true,
            }
          }
          const pendingChat = realChatIdOf(pending.routedToChatId)
          if (pendingChat) {
            return await finalizeAnswer({
              targetDecision: decision,
              safeAnswer: pending.answer,
              where: pending.wasNewChat ? 'new' : 'existing',
              routedToChatId: pendingChat,
              messageId: pending.messageId ?? null,
              requestId: pending.requestId,
            })
          }
          const resolvedFromReceipt = await resolveNewChatId(client, {
            ok: true,
            message: '',
            ...(pending.messageId ? { messageId: pending.messageId } : {}),
            ...(pending.requestId ? { requestId: pending.requestId } : {}),
          })
          if (!resolvedFromReceipt) {
            if (!pending.messageId) {
              return {
                ok: false,
                decisionId: decision.decisionId,
                status: 'needs_manual',
                needsManual: true,
                pending: true,
                retryable: false,
                error: '拍板结果已送达，但回执缺少新会话 ID 且无法按原请求自动回查；请人工核对新会话并补写活跃绑定',
                answer: pending.answer,
                routedToChatId: null,
                messageId: null,
              }
            }
            return {
              ok: true,
              decisionId: decision.decisionId,
              status: 'pending',
              pending: true,
              alreadyResolved: false,
              answer: pending.answer,
              routedToChatId: null,
              messageId: pending.messageId ?? null,
              retryable: true,
            }
          }
          return await finalizeAnswer({
            targetDecision: decision,
            safeAnswer: pending.answer,
            where: 'new',
            routedToChatId: resolvedFromReceipt,
            messageId: pending.messageId ?? null,
            requestId: pending.requestId,
          })
        }

        const bot = await resolveBotWithLive(decision.targetBot)
        const botName = bot?.name ?? decision.targetBot
        const botId = bot?.id ?? decision.targetBot
        const queried = await queryBotChats(client, botId)
        if (!queried.ok) {
          return { ok: false, error: '查询下游会话失败，已保留待确认状态' }
        }
        const chats = queried.chats
        const wanted = normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()
        const live = chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
        const targetChat = live && live.closed !== true && live.home !== true ? live.id : 'new'
        const safeAsk = redactSensitiveText(decision.ask)
        const safeAnswer = redactSensitiveText(input.answer)
        const safeContext = decision.context ? redactSensitiveText(decision.context) : undefined
        const optionLines = decision.options.map((option) => {
          const label = redactSensitiveText(option.label)
          const detail = option.detail ? redactSensitiveText(option.detail) : ''
          return `- ${label}${detail ? `（${detail}）` : ''}`
        })
        const body = [
          buildReturnCommandHint(decision.sessionId),
          '',
          `${DECISION_MARKER} owner 已拍板 ${decision.decisionId}`,
          '',
          `问题：${safeAsk}`,
          ...(optionLines.length > 0 ? ['选项：', ...optionLines] : []),
          `owner 的决定：${safeAnswer}`,
          ...(targetChat === 'new'
            ? [`原下游会话 ${decision.targetChatId} 已关闭或不存在，本会话为新建承接会话；背景：${safeContext ?? '（无）'}`]
            : []),
        ].join('\n')
        const answerHandoff = redactHandoffNotification({
          bot: botName,
          chat: targetChat,
          subject: `${DECISION_MARKER} 拍板结果：${safeAsk.slice(0, 60)}`,
          body,
          type: 'handoff',
          payload: JSON.stringify({
            kind: 'decision_answer',
            decisionId: decision.decisionId,
            sessionId: decision.sessionId,
            targetChatId: decision.targetChatId,
          }),
        })
        // Measure the final post-redaction body (UTF-16 code units, `String.length`) so replacement
        // text can never push the actual outbound payload past the safe delivery limit.
        if (answerHandoff.body.length > MAX_HANDOFF_BODY_CHARS) {
          return {
            ok: false,
            error: `拍板结果正文总长度超过安全投递上限（${MAX_HANDOFF_BODY_CHARS} 字），请压缩正文或落盘后引用文件路径`,
          }
        }
        const answerFingerprint = decisionAnswerFingerprint(decision.decisionId, safeAnswer)
        const sent = await sendHandoffReliable(answerHandoff, {
          operation: decisionAnswerOperation,
          fingerprint: answerFingerprint,
          deferClear: true,
        })
        if (!sent.ok) {
          const detail = containsSensitiveText(sent.message) ? '诊断信息已脱敏' : sent.message
          return { ok: false, error: `路由拍板结果失败：${detail}` }
        }
        if (targetChat === 'new') {
          const routedToChatId = await resolveNewChatId(client, sent)
          if (!routedToChatId) {
            // The send succeeded but the host did not expose a real chat id. Never persist literal 'new'
            // or mark the decision resolved: keep the pending delivery credentials for a receipt retry.
            const stamp = now()
            const pendingRoute: NonNullable<StoredDecision['pendingRoute']> = {
              answer: safeAnswer,
              ...(sent.messageId ? { messageId: sent.messageId } : {}),
              ...(sent.requestId ? { requestId: sent.requestId } : {}),
              wasNewChat: true,
              previousTargetChatId: decision.targetChatId,
              targetBot: decision.targetBot,
              sentAt: stamp,
            }
            stored = {
              ...stored,
              decisions: pendingDecisionList(decision.decisionId, safeAnswer, pendingRoute, stamp),
            }
            const saved = await persistShardConfirmed(['decisions'])
            if (!saved) {
              // Keep the in-memory pending route and the original request id (deferClear kept it in
              // storage too): a same-process retry resumes this receipt instead of opening a chat twice.
              return {
                ok: false,
                error: '拍板结果已送达但保存待确认状态失败，已保留待恢复状态，请稍后重试',
                retryable: true,
                pending: true,
              }
            }
            await clearAnswerPending(decision.decisionId, safeAnswer)
            if (!sent.messageId) {
              return {
                ok: false,
                decisionId: decision.decisionId,
                status: 'needs_manual',
                needsManual: true,
                pending: true,
                retryable: false,
                error: '拍板结果已送达，但回执缺少新会话 ID 且无法按原请求自动回查；请人工核对新会话并补写活跃绑定',
                answer: safeAnswer,
                routedToChatId: null,
                messageId: null,
              }
            }
            return {
              ok: true,
              decisionId: decision.decisionId,
              status: 'pending',
              pending: true,
              alreadyResolved: false,
              answer: safeAnswer,
              routedToChatId: null,
              messageId: sent.messageId ?? null,
              retryable: true,
            }
          }
          return await finalizeAnswer({
            targetDecision: decision,
            safeAnswer,
            where: 'new',
            routedToChatId,
            messageId: sent.messageId ?? null,
            requestId: sent.requestId,
          })
        }
        return await finalizeAnswer({
          targetDecision: decision,
          safeAnswer,
          where: 'existing',
          routedToChatId: targetChat,
          messageId: sent.messageId ?? null,
          requestId: sent.requestId,
        })
      })
    },

    async listDecisions(input: ListDecisionsInput): Promise<ToolResult> {
      if (disposed) return { ok: false, error: 'disposed', message: '插件已停止，操作已取消' }
      if (!storageReady || !loadPromiseResolved) {
        const ready = await waitForStorageReady(
          Math.min(storageWaitTimeoutMs, READ_STORAGE_WAIT_TIMEOUT_MS),
        )
        if (!ready.ok || !storageReady) {
          return {
            ok: false,
            error: ready.ok ? 'storage_unavailable' : ready.error,
            retryable: true,
            message:
              ready.ok || ready.error !== 'disposed'
                ? '本地存储尚未就绪，请稍后重试'
                : '插件已停止，操作已取消',
          }
        }
      }
      if (!(await isValidOrchestratorSession(input.sessionId))) {
        return { ok: false, error: 'sessionId 不属于有效的编排会话' }
      }
      const wanted = normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()
      const decisions = stored.decisions
        .filter(
          (decision) =>
            decision.status === 'open' &&
            (normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()) === wanted,
        )
        .map((decision) => ({
          decisionId: decision.decisionId,
          ask: decision.ask,
          options: decision.options.map((option) => ({ ...option })),
          ...(decision.recommended !== undefined ? { recommended: decision.recommended } : {}),
          ...(decision.multi === true ? { multi: true } : {}),
          ...(decision.context ? { context: truncateByCodePoints(decision.context, 400) } : {}),
          sourceBot: decision.targetBot,
          sourceChatId: decision.targetChatId,
          createdAt: decision.createdAt,
        }))
      return { ok: true, sessionId: input.sessionId, decisions }
    },

    async dismissDecision(input: DismissDecisionInput): Promise<ToolResult> {
      return runMcpWrite(async () => {
        const decision = stored.decisions.find((candidate) => candidate.decisionId === input.decisionId)
        if (!decision) return { ok: false, error: '找不到该 decisionId' }
        if (input.sessionId) {
          const provided = normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()
          const owner = normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()
          if (provided !== owner) {
            return { ok: false, error: 'sessionId 与该决策归属不一致，已拒绝作废' }
          }
          if (!(await isValidOrchestratorSession(input.sessionId))) {
            return { ok: false, error: 'sessionId 不属于有效的编排会话' }
          }
        }
        if (decision.status === 'dismissed') {
          return {
            ok: true,
            decisionId: decision.decisionId,
            status: 'dismissed',
            alreadyDismissed: true,
            idempotent: true,
            notified: decision.dismissNotified === true,
            dismissReason: decision.dismissReason ?? null,
          }
        }
        if (decision.status === 'resolved') {
          return { ok: false, error: '该决策已拍板（resolved），不可作废' }
        }
        const safeReason = sanitizeDismissReasonText(input.reason) || '已被 owner 新消息替代'
        const notifyDownstream = input.notifyDownstream !== false
        let messageId: string | null = null
        if (notifyDownstream) {
          const client = getCli()
          const bot = await resolveBotWithLive(decision.targetBot)
          const botName = bot?.name ?? decision.targetBot
          const botId = bot?.id ?? decision.targetBot
          const queried = await queryBotChats(client, botId)
          if (!queried.ok) {
            return { ok: false, error: '查询下游会话失败，已保留待确认状态' }
          }
          const chats = queried.chats
          const wanted = normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()
          const live = chats.find(
            (chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted,
          )
          const targetChat = live && live.closed !== true && live.home !== true ? live.id : 'new'
          const safeAsk = redactSensitiveText(decision.ask)
          const body = [
            `${DECISION_MARKER} 决策已作废/由 owner 新消息替代`,
            `decisionId：${decision.decisionId}`,
            `问题：${safeAsk}`,
            `原因：${safeReason}`,
            '',
            '该待确认决策已作废，无需再等待 owner 拍板；请按 owner 最新消息/指示处理。',
            ...(targetChat === 'new'
              ? [`原下游会话 ${decision.targetChatId} 已关闭或不存在，本会话为新建通知会话。`]
              : []),
          ].join('\n')
          const sent = await sendHandoffReliable(redactHandoffNotification({
            bot: botName,
            chat: targetChat,
            subject: `${DECISION_MARKER} 决策已作废：${redactSensitiveText(decision.ask).slice(0, 60)}`,
            body,
            type: 'handoff',
            payload: JSON.stringify({
              kind: 'decision_dismiss',
              decisionId: decision.decisionId,
              sessionId: decision.sessionId,
              targetChatId: decision.targetChatId,
            }),
          }))
          if (!sent.ok) {
            const detail = containsSensitiveText(sent.message) ? '诊断信息已脱敏' : sent.message
            return { ok: false, error: `通知下游失败：${detail}` }
          }
          messageId = sent.messageId ?? null
        }
        const stamp = now()
        const next = stored.decisions.map((candidate) =>
          candidate.decisionId === decision.decisionId
            ? {
                ...candidate,
                status: 'dismissed' as const,
                dismissReason: safeReason,
                dismissedAt: stamp,
                dismissNotified: notifyDownstream,
                updatedAt: stamp,
              }
            : candidate,
        )
        stored = { ...stored, decisions: trimDecisions(next, now()) }
        await persist(['decisions'])
        return {
          ok: true,
          decisionId: decision.decisionId,
          status: 'dismissed',
          dismissReason: safeReason,
          notified: notifyDownstream,
          dismissNotified: notifyDownstream,
          ...(messageId !== null ? { messageId } : {}),
        }
      })
    },

    // --- 子票 C: closeDownstream ---
    async closeDownstream(input: CloseDownstreamInput): Promise<ToolResult> {
      return runMcpWrite(async () => {
        const client = getCli()
        const wanted = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
        const wantedSession = input.sessionId
          ? normalizeSessionId(input.sessionId) ?? input.sessionId.toLowerCase()
          : null
        const binding = stored.bindings.find(
          (candidate) =>
            (normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()) === wanted &&
            (wantedSession === null ||
              (normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()) === wantedSession),
        )
        const botName = input.bot?.trim() || binding?.targetBot || botNameForChat(input.chatId)
        if (!botName) return { ok: false, error: '找不到该会话所属的 Bot' }
        const bot = resolveBot(lastSnapshot?.bots ?? [], botName)
        const botId = bot?.id ?? botName
        const orchestrator = orchestratorBotIdentity()
        const rootIds = new Set<string>([
          ...[...lastTrees.values()].map((tree) => normalizeSessionId(tree.root.chatId) ?? ''),
          ...lastOrchestratorChatIds.map((id) => normalizeSessionId(id) ?? ''),
        ])
        if (rootIds.has(wanted)) {
          return { ok: false, reason: 'protected', error: '受保护的编排根会话不能自动关闭' }
        }
        if (
          orchestrator &&
          (botId === orchestrator.id || botName.toLowerCase() === orchestrator.name.toLowerCase())
        ) {
          return { ok: false, reason: 'protected', error: '不能自动关闭编排 Bot 自身的会话' }
        }
        const chats = await client.botChats(botId, { all: true }).catch(() => [] as RawChat[])
        const chat = chats.find((candidate) => (normalizeSessionId(candidate.id) ?? candidate.id.toLowerCase()) === wanted)
        if (!chat) return { ok: false, error: '找不到目标会话' }
        if (chat.home === true) {
          return { ok: false, reason: 'protected', error: '不能自动关闭 Home 会话' }
        }
        if (chat.closed === true) {
          await releaseBindingsForChat(input.chatId, input.sessionId)
          return { ok: true, status: 'already-closed', chatId: input.chatId }
        }
        const fetchedItems = await fetchItemsForChatVia(client, botId, wanted).catch(() => ({
          ok: false,
          items: [] as RawItem[],
          unknown: true,
        }))
        if (!fetchedItems.ok || fetchedItems.unknown) {
          return { ok: false, reason: 'items_unknown', error: '无法核实该会话的 Item 状态，已拒绝自动关闭' }
        }
        const items = fetchedItems.items
        const probeTree = [...lastTrees.values()].find((candidate) =>
          candidate.nodes.some((node) => (normalizeSessionId(node.chatId) ?? node.chatId) === wanted),
        ) ?? ({ root: null, nodes: [], flowNodes: [], driftAlerts: [], generatedAt: now() } as unknown as SessionRelationTree)
        const chatsByBot: Record<string, RawChat[]> = { ...lastChatsByBot }
        const existingChats = chatsByBot[botId] ?? []
        chatsByBot[botId] = existingChats.some(
          (candidate) => (normalizeSessionId(candidate.id) ?? candidate.id.toLowerCase()) === wanted,
        )
          ? existingChats
          : [...existingChats, chat]
        const readinessMap = await chatCleanupFactsOf({
          tree: probeTree,
          chatsByBot,
          itemsByBot: { ...lastItemsByBot, [botId]: items },
          workers: lastWorkers,
          workerDetails: lastWorkerDetails,
          agents: lastAgents,
          unknownItemBots: new Set<string>(),
          extraChatIds: [wanted],
          targetChatIds: [wanted],
          resolveBotId: () => botId,
          fetchItemsForChat: async () => ({ ok: true, items, unknown: false }),
          fetchUnreadForChat: (chatId) => fetchUnreadForChatVia(client, chatId),
        })
        const readiness = readinessMap[wanted] ?? buildReadiness({
          chatId: wanted,
          closed: false,
          items: null,
          itemsUnknown: true,
          activeWorkerCount: 0,
          agentStates: [],
          unreadCount: null,
          unreadUnknown: true,
        })
        if (readiness.itemsUnknown || readiness.openItemsCount === null) {
          return { ok: false, reason: 'items_unknown', error: '无法核实该会话的 Item 状态，已拒绝自动关闭' }
        }
        if (readiness.pendingNeedsYouItemIds.length > 0) {
          return {
            ok: false,
            reason: 'needs_you',
            error: `仍有 ${readiness.pendingNeedsYouItemIds.length} 项待你拍板的事项，已拒绝自动关闭`,
          }
        }
        if (readiness.openItemsCount > 0) {
          return {
            ok: false,
            reason: 'open_items',
            error: `仍有 ${readiness.openItemsCount} 个未关闭 Item`,
          }
        }
        if (readiness.activeWorkerCount > 0) {
          return {
            ok: false,
            reason: 'busy',
            error: `仍有 ${readiness.activeWorkerCount} 个活跃 Worker`,
          }
        }
        if (readiness.runningOrWaitingAgent) {
          return { ok: false, reason: 'busy', error: '会话仍有运行中或等待回复的 Agent' }
        }
        if (readiness.unreadUnknown || readiness.unreadCount === null) {
          return { ok: false, reason: 'unread_unknown', error: '无法核实该会话的未读状态，已拒绝自动关闭' }
        }
        if (readiness.unreadCount > 0) {
          return { ok: false, reason: 'busy', error: '会话仍有未读邮件' }
        }
        const result = await client.closeChats(botId, [input.chatId])
        if (!result.supported) {
          noteCloseUnsupported()
          return { ok: false, unsupported: true, error: '当前 Orca 版本不支持自动关闭会话' }
        }
        if (!result.ok) return { ok: false, error: result.error ?? '关闭会话失败' }
        const outcome = result.chats.find(
          (candidate) => (normalizeSessionId(candidate.chatId) ?? candidate.chatId.toLowerCase()) === wanted,
        )
        if (!outcome) {
          return { ok: false, refused: true, reason: 'missing_outcome', message: 'Orca 未返回该会话的关闭结果' }
        }
        if (outcome.status === 'closed' || outcome.status === 'already-closed' || outcome.status === 'gone') {
          await releaseBindingsForChat(input.chatId, input.sessionId)
          return { ok: true, status: outcome.status, chatId: input.chatId }
        }
        const classified = classifyCloseRefusal(outcome.reason, readiness)
        return {
          ok: false,
          refused: true,
          retryable: classified.retryable,
          category: classified.category,
          // P0-3: never carry a raw path / CLI command line onward in the refusal reason.
          reason:
            outcome.reason && !leaksInternalPathOrCommand(outcome.reason) ? outcome.reason : '',
          message: classified.reasonText,
        }
      })
    },
    async resolveWorkerRoute(input: WorkerRouteResolveInput): Promise<ToolResult> {
      try {
        return (await workerRoutesGateway.resolveWorkerRoute({
          profile: String(input?.profile ?? ''),
          ...(typeof input?.worktree === 'string' ? { worktree: input.worktree } : {}),
        })) as unknown as ToolResult
      } catch {
        // Closed, path-free failure: the MCP layer must never echo a raw exception message.
        return { ok: false, error: 'Worker 路由查询失败' }
      }
    },
    async listWorkerRoutes(input: WorkerRouteListInput): Promise<ToolResult> {
      try {
        return (await workerRoutesGateway.listWorkerRoutes(
          typeof input?.worktree === 'string' ? { worktree: input.worktree } : undefined,
        )) as unknown as ToolResult
      } catch {
        return { ok: false, error: 'Worker 路由查询失败' }
      }
    },
  }

  const publishWatchdog = async (snapshot: Snapshot | null): Promise<void> => {
    const base = snapshot ?? lastSnapshot
    if (!base) return
    const next: Snapshot = {
      ...base,
      watchdog: watchdogNowView(),
    }
    // The watchdog push goes through the same content signature as `publish`, so a pure「巡检时间」
    // tick does not repaint the board and the next regular push is not re-sent just because this path
    // bypassed the dedup. Updating the shared signature here keeps the two paths in lockstep.
    await pushSnapshot(next, () => `task-flow: watchdog snapshot 过大，已裁剪后再推送`)
  }

  /**
   * Runs one planned action. `delivered` is what the outcome is judged on: a local failure (the CLI
   * refused the mail, the release did not go through) must never be booked as an attempt.
   */
  const runWatchdogAction = async (
    action: WatchdogAction,
  ): Promise<{
    delivered: boolean
    message: string | null
    newChatId?: string | null
    /** A settled non-success answer (retained terminal): never retried into a fake breaker. */
    retained?: boolean
    /** Why the terminal was retained, persisted so automatic release converges. */
    retainedReason?: string
    /** A light, non-locking backoff (looking tab): retried after one cooldown, shown as info. */
    deferred?: boolean
    deferredReason?: string
    /** Hard refusal of an auto_close_chat (looking / temporary busy never set this). */
    hardRefusalSignature?: string
    /** Structured delivery failure code/object, when the CLI reported one. */
    errorCode?: string
    errorObject?: CliErrorEnvelope
  }> => {
    const client = getCli()
    switch (action.kind) {
      case 'release_worker': {
        const result = await workerMutationWithRequestId(
          'worker-release',
          action.dispatchId,
          (requestId) => client.releaseWorker(action.dispatchId, { requestId }),
          (value) => value.ok,
          (value) => value.state === 'release_unknown',
        )
        if (
          result.state === 'released' ||
          result.state === 'already_released' ||
          result.state === 'release_pending'
        ) {
          const message =
            result.state === 'released'
              ? `已释放终态 Worker ${action.dispatchId}`
              : result.state === 'already_released'
                ? `Worker ${action.dispatchId} 已处于释放状态`
                : `Worker ${action.dispatchId} 释放进行中`
          return { delivered: true, message }
        }
        if (result.state === 'retained') {
          // Orca exits 0 for a retained terminal: it settled on「did not release」. Never book that as
          // a successful attempt (which would burn the 2-strike breaker for nothing); surface why.
          const reason = result.reason ?? result.processAction ?? null
          return {
            delivered: false,
            retained: true,
            retainedReason: result.reason ?? 'retained',
            message: `Worker ${action.dispatchId} 终端被 Orca 保留（retained${reason ? ` (${reason})` : ''}），未释放`,
          }
        }
        const error = result.error ?? result.reason ?? result.processAction ?? result.state
        return { delivered: false, message: `释放 Worker ${action.dispatchId} 失败（${result.state}）：${error}` }
      }
      case 'auto_delegate': {
        // A1: a standard orchestration task, so the orchestrator opens a real「推进中」card.
        const sent = await sendHandoffReliable({
          bot: action.bot,
          chat: 'new',
          subject: action.subject,
          body: action.body,
          type: action.type,
          payload: JSON.stringify({ kind: 'watchdog', alertId: action.alertId, action: action.kind }),
        })
        if (!sent.ok) {
          return {
            delivered: false,
            message: sent.message,
            ...(sent.errorCode !== undefined ? { errorCode: sent.errorCode } : {}),
            ...(sent.errorObject !== undefined ? { errorObject: sent.errorObject } : {}),
          }
        }
        const newChatId = await resolveNewChatId(client, sent)
        return {
          delivered: true,
          message: `已自动交给编排 Bot ${action.bot} 新建会话处理`,
          newChatId: newChatId || null,
        }
      }
      case 'send_handoff': {
        const sent = await sendHandoffReliable({
          bot: action.bot,
          ...(action.chat ? { chat: action.chat } : {}),
          subject: action.subject,
          body: action.body,
          type: action.type,
          payload: JSON.stringify({ kind: 'watchdog', alertId: action.alertId, action: action.kind }),
        })
        const orchestrator = orchestratorTarget()
        const isOrchestrator =
          orchestrator !== null &&
          (action.bot === orchestrator.botName ||
            action.bot.toLowerCase() === orchestrator.botName.toLowerCase())
        return sent.ok
          ? { delivered: true, message: `已通知${isOrchestrator ? '编排 Bot' : '下游 Bot'} ${action.bot}` }
          : {
              delivered: false,
              message: sent.message,
              ...(sent.errorCode !== undefined ? { errorCode: sent.errorCode } : {}),
              ...(sent.errorObject !== undefined ? { errorObject: sent.errorObject } : {}),
            }
      }
      case 'notify': {
        // Fail open: a missing notification permission must never break a scan.
        await orca.host
          .call('notifications.show', { title: action.title, body: action.body })
          .catch(() => null)
        return { delivered: true, message: '已提醒 owner' }
      }
      case 'auto_close_chat': {
        if (!action.chatId || !action.bot) {
          return { delivered: false, message: '自动关闭会话缺少目标会话或 Bot，已跳过' }
        }
        const wantedChat = normalizeSessionId(action.chatId) ?? action.chatId.toLowerCase()
        const latestChat = Object.values(lastChatsByBot)
          .flat()
          .find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wantedChat)
        const liveProbeFailures = client.probeFailures?.()
        if (
          lastWorktreeProbeIncomplete ||
          lastWorkerDetailsTruncated ||
          liveProbeFailures?.worktreePs === true ||
          liveProbeFailures?.workerList === true ||
          latestChat?.lastTurn?.state === 'open'
        ) {
          return {
            delivered: false,
            deferred: true,
            deferredReason: 'temporary',
            message: '活跃探针不完整或目标回合仍在推进，已暂停自动关闭该会话',
          }
        }
        // Background priority: the Orphan Reaper must never steal an interactive CLI slot from the board.
        const result = await client.closeChats(action.botId ?? action.bot, [action.chatId], { priority: 'background' })
        if (!result.supported) {
          noteCloseUnsupported()
          return { delivered: false, message: '当前 Orca 版本不支持自动关闭会话，已保留该会话' }
        }
        if (!result.ok) {
          return { delivered: false, message: `自动关闭会话 ${action.chatId} 失败：${result.error ?? '未知原因'}` }
        }
        const wanted = normalizeSessionId(action.chatId) ?? action.chatId.toLowerCase()
        const outcome = result.chats.find(
          (candidate) => (normalizeSessionId(candidate.chatId) ?? candidate.chatId.toLowerCase()) === wanted,
        )
        if (!outcome) return { delivered: false, message: `自动关闭会话 ${action.chatId} 没有返回结果` }
        if (outcome.status === 'closed' || outcome.status === 'already-closed' || outcome.status === 'gone') {
          if (markBindingsReleased({ chatIds: [action.chatId], mode: 'both' })) await persist(['bindings'])
          return { delivered: true, message: `已自动关闭孤儿下游会话 ${action.chatId}` }
        }
        const classified = classifyCloseRefusal(outcome.reason)
        if (classified.category === 'looking' || classified.category === 'temporary') {
          // A viewed tab / transient busy is not a permanent lock: back off one cooldown and retry later.
          return {
            delivered: false,
            deferred: true,
            deferredReason: classified.category,
            message: classified.reasonText,
          }
        }
        return {
          delivered: false,
          hardRefusalSignature: `${classified.category}:${classified.reasonText}`,
          message: classified.reasonText,
        }
      }
      case 'relay_needs_you': {
        const orchestrator = orchestratorTarget()
        if (!orchestrator) return { delivered: false, message: '未配置编排 Bot' }
        const chatId = action.chatId.trim()
        const sessionId = action.sessionId.trim()
        const actionBot = action.bot.trim()
        if (!chatId || !actionBot) {
          orca.log(`task-flow: relay_needs_you 缺少下游会话或 Bot，已跳过（${action.alertId}）`)
          return { delivered: false, message: '缺少下游会话或 Bot，未发送降级纠偏' }
        }
        if (!sessionId || chatIsClosed(sessionId) || chatIsHome(sessionId)) {
          orca.log(`task-flow: relay_needs_you 的编排会话不可用，已跳过（${action.alertId}）`)
          return { delivered: false, message: '编排会话未关闭或未定位，未通知编排 Bot' }
        }
        const parsed = parseQuestionForDecision(action.question, action.itemTitle)
        const relayFingerprint = decisionRequestFingerprint(parsed)
        const normalizedSession = normalizeSessionId(sessionId) ?? sessionId.toLowerCase()
        const normalizedChat = normalizeSessionId(chatId) ?? chatId.toLowerCase()
        let decision = stored.decisions.find(
          (candidate) =>
            candidate.status === 'open' &&
            (normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()) === normalizedSession &&
            (normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()) === normalizedChat &&
            storedDecisionFingerprint(candidate) === relayFingerprint,
        )
        if (!decision) {
          const stamp = now()
          const relayOperation = 'relay_needs_you'
          const relayPendingFingerprint = shortFingerprint([
            relayOperation,
            normalizedSession,
            normalizedChat,
            relayFingerprint,
          ])
          const pendingRelay = pendingMutationRequests.get(
            pendingMutationKey(relayOperation, relayPendingFingerprint),
          )
          decision = {
            decisionId: pendingRelay?.decisionId || nextDecisionId(),
            sessionId,
            targetChatId: chatId,
            targetBot: action.botName?.trim() || actionBot,
            ask: parsed.ask,
            options: parsed.options,
            ...(parsed.recommended ? { recommended: parsed.recommended } : {}),
            ...(parsed.multi ? { multi: true } : {}),
            ...(parsed.context ? { context: parsed.context } : {}),
            status: 'open',
            requestFingerprint: relayFingerprint,
            createdAt: stamp,
            updatedAt: stamp,
          }
          const sent = await sendHandoffReliable(
            redactHandoffNotification({
              bot: orchestrator.botName,
              chat: sessionId,
              subject: buildDecisionHandoffSubject(decision),
              body: buildDecisionHandoffBody(decision),
              type: 'handoff',
              payload: JSON.stringify({
                kind: 'decision_request',
                decisionId: decision.decisionId,
                sessionId: decision.sessionId,
                chatId: decision.targetChatId,
                sourceBot: decision.targetBot,
              }),
            }),
            {
              operation: relayOperation,
              fingerprint: relayPendingFingerprint,
              decisionId: decision.decisionId,
              persistNotification: true,
              deferClear: true,
            },
          )
          if (!sent.ok) {
            return {
              delivered: false,
              message: `通知编排 Bot 失败：${sent.message}`,
              ...(sent.errorCode !== undefined ? { errorCode: sent.errorCode } : {}),
              ...(sent.errorObject !== undefined ? { errorObject: sent.errorObject } : {}),
            }
          }
          const previousStored = stored
          stored = { ...stored, decisions: trimDecisions([...stored.decisions, decision], now()) }
          const saved = await persistShardConfirmed(['decisions'])
          if (!saved) {
            stored = previousStored
            return {
              delivered: false,
              message: '通知编排 Bot 已送达但保存待确认记录失败，已保留原请求以便重试',
            }
          }
          if (sent.pendingKey) await clearPendingMutationRequestByKey(sent.pendingKey)
        }
        const itemNumber = action.itemNumber
        const correction =
          itemNumber !== undefined && itemNumber !== null
            ? `请立即执行单命令：orca bot item set ${itemNumber} --status planned`
            : '请立即把本会话的 needs-you Item 改回 planned'
        const downgradeBody = [
          `${DOWNGRADE_MARKER} 纠正 needs-you`,
          `本会话的 needs-you Item「${action.itemTitle}」不应留在下游：${correction}，并改用 MCP 工具 taskflow_request_decision 上报 owner 决策（由编排 Bot 在编排会话创建标准待确认卡片）。`,
          '这是一条单命令纠偏，执行后静默结束本轮。',
        ].join('\n')
        const sentDown = await sendHandoffReliable({
          bot: actionBot,
          chat: chatId,
          subject: `${DOWNGRADE_MARKER} 请改用 taskflow_request_decision`,
          body: downgradeBody,
          type: 'handoff',
          payload: JSON.stringify({ kind: 'watchdog', alertId: action.alertId, action: action.kind }),
        })
        if (!sentDown.ok) {
          return {
            delivered: false,
            message: `发送降级纠偏失败：${sentDown.message}`,
            ...(sentDown.errorCode !== undefined ? { errorCode: sentDown.errorCode } : {}),
            ...(sentDown.errorObject !== undefined ? { errorObject: sentDown.errorObject } : {}),
          }
        }
        return { delivered: true, message: `已通知编排 Bot 并向下游 ${actionBot} 发送降级纠偏` }
      }
      case 'release_binding': {
        // A stale binding points at a chat the plugin owns a row for: releasing it is a local storage
        // operation, so the finding is handled silently without mailing anyone. A legacy markdown row
        // is masked by writing a `released` tombstone under the same (sessionId, targetChatId) key.
        const targetId = normalizeSessionId(action.targetChatId) ?? action.targetChatId.trim().toLowerCase()
        if (!targetId) {
          return { delivered: false, message: '失效绑定缺少目标会话，已跳过' }
        }
        const matchesTarget = (chatId: string): boolean =>
          (normalizeSessionId(chatId) ?? chatId.trim().toLowerCase()) === targetId
        const exists = stored.bindings.some((binding) => matchesTarget(binding.targetChatId))
        if (exists) {
          const changed = markBindingsReleased({ chatIds: [action.targetChatId], mode: 'both' })
          if (changed) await persist(['bindings'])
        } else if (action.sessionId) {
          const session = normalizeSessionId(action.sessionId) ?? action.sessionId.trim()
          stored = {
            ...stored,
            bindings: trimBindings([
              ...stored.bindings,
              {
                sessionId: session,
                targetChatId: action.targetChatId,
                targetBot: action.targetBot || 'unknown',
                status: 'released',
                updatedAt: now(),
              },
            ]),
          }
          await persist(['bindings'])
        }
        return { delivered: true, message: `已静默解除指向已关闭会话 ${action.targetChatId} 的失效绑定` }
      }
      case 'relay_reply': {
        // Formal handoff (not `status`, which silently records on an Item without waking the bot):
        // the orchestrator must wake up and relay this arrived reply to the owner.
        const sent = await sendHandoffReliable({
          bot: action.bot,
          ...(action.chat ? { chat: action.chat } : {}),
          subject: action.subject,
          body: action.body,
          type: 'handoff',
          payload: JSON.stringify({ kind: 'watchdog', alertId: action.alertId, action: action.kind }),
        })
        return sent.ok
          ? { delivered: true, message: `已静默转达下游回信给编排 Bot ${action.bot}` }
          : {
              delivered: false,
              message: sent.message,
              ...(sent.errorCode !== undefined ? { errorCode: sent.errorCode } : {}),
              ...(sent.errorObject !== undefined ? { errorObject: sent.errorObject } : {}),
            }
      }
      case 'log': {
        // A silently-handled finding with no CLI action (e.g. a reclaimable Worker left to Orca
        // autoReleaseAt): one `orca.log` line, never a visible surface. `message: null` avoids a dupe log.
        orca.log(`task-flow: ${action.message}（告警 ${action.alertId}）`)
        return { delivered: true, message: null }
      }
      default:
        return { delivered: true, message: null }
    }
  }

  /**
   * One serialized watchdog pass: refresh (which rescans from the data it already collected), plan,
   * execute the planned actions, persist the history and publish the new view. Concurrent callers
   * are refused, so a scan can never mail the same nudge twice.
   */
  const runWatchdogCycle = async (
    onlyAlertId?: string,
    options?: { fresh?: boolean },
  ): Promise<{ ok: boolean; message: string; watchdog: WatchdogView }> => {
    if (disposed) {
      return { ok: false, message: '插件已停止，巡检不再执行', watchdog: watchdogNowView() }
    }
    if (!storageReady) {
      return { ok: false, message: '本地存储尚未就绪，巡检暂不执行', watchdog: watchdogNowView() }
    }
    if (!settings.watchdogEnabled) {
      return { ok: false, message: '健康巡检已关闭，请先在配置里启用', watchdog: watchdogNowView() }
    }
    if (watchdogRunning) {
      return { ok: false, message: '健康巡检正在执行中', watchdog: watchdogNowView() }
    }
    watchdogRunning = true
    try {
      // A manual retry keeps the original fresh semantics (re-read static metadata, Bot faces and
      // every Git probe). The scheduled period reuses static TTL caches, but still runs a full
      // consistency scan (closed chats, memory pruning) and re-probes only stale Git state.
      const fresh = options?.fresh !== false
      const snapshot = await refresh(fresh, fresh ? undefined : { bypassGap: true, watchdogScan: true })
      if (disposed) {
        return { ok: false, message: '插件已停止，巡检不再执行', watchdog: watchdogNowView() }
      }
      if (!snapshot) {
        return { ok: false, message: '健康巡检失败：拿不到快照', watchdog: watchdogNowView() }
      }
      const alerts = onlyAlertId
        ? lastWatchdogAlerts.filter((alert) => alert.id === onlyAlertId)
        : lastWatchdogAlerts
      if (onlyAlertId && alerts.length === 0) {
        return { ok: false, message: '这条告警已经消失', watchdog: watchdogNowView() }
      }
      // What the drawer/pill shows before this pass runs, so the closing message can say precisely
      // how many visible findings were auto-handled and hidden.
      const visibleBefore = new Set(
        watchdogView(alerts, { enabled: true, lastScanAt: null, state: stored.watchdog }).alerts.map(
          (alert) => alert.id,
        ),
      )

      const baseline = stored.watchdog
      const state: WatchdogState = { ...stored.watchdog }
      if (onlyAlertId) {
        // A manual retry is an explicit instruction: it bypasses both the cooldown and the ignore.
        const entry = state[onlyAlertId]
        if (entry) {
          state[onlyAlertId] = {
            signature: entry.signature,
            attempts: entry.attempts,
            ...(entry.kind !== undefined ? { kind: entry.kind } : {}),
            ...(entry.escalatedAt !== undefined ? { escalatedAt: entry.escalatedAt } : {}),
            // A1 history is never reset by a manual retry: a fingerprint auto-delegated once must not
            // be auto-delegated again just because someone pressed a button.
            ...(entry.seenCycles !== undefined ? { seenCycles: entry.seenCycles } : {}),
            ...(entry.autoDelegated !== undefined ? { autoDelegated: entry.autoDelegated } : {}),
            ...(entry.autoDelegatedAt !== undefined ? { autoDelegatedAt: entry.autoDelegatedAt } : {}),
          }
        }
      }

      const plan = planWatchdogActions({
        now: now(),
        alerts,
        state,
        autoDispatch: onlyAlertId ? true : settings.watchdogAutoDispatch,
        // A manual single-alert retry is an explicit「do it now」: it never auto-delegates, and it is
        // not a cycle either, so it cannot push a finding over the 2-cycle debounce.
        autoDelegate: onlyAlertId ? false : settings.watchdogAutoDelegate,
        countCycle: onlyAlertId === undefined,
        orchestrator: orchestratorTarget(),
        isChatClosed: (chatId) => chatIsClosed(chatId),
      })

      const failures = new Map<
        string,
        { message: string; kind: WatchdogAction['kind']; errorCode?: string; errorObject?: CliErrorEnvelope }
      >()
      /** Hard-refusal signatures recorded for auto_close_chat (same reason streak → legacy pause). */
      const hardRefusals = new Map<string, string>()
      /** A-class targets whose silent action genuinely landed this cycle: clears their failure streak. */
      const deliveredAlerts = new Set<string>()
      /** Structured permanent unreachable failures: counted apart from the 2-strike breaker. */
      const unreachableAlerts = new Set<string>()
      /** Settled non-successes (a retained terminal): converged, never retried into a fake breaker. */
      const retainedAlerts = new Map<string, { message: string; reason: string }>()
      /** Light non-locking backoffs (a viewed tab): shown as an info hint and retried after cooldown. */
      const deferredAlerts = new Map<string, { message: string; reason: string }>()
      // The Orphan Reaper may queue up to REAPER_MAX_PER_ROUND closes: cap a round at 60s wall-clock so a
      // slow CLI never blocks the whole cycle; the remainder simply continues on the next round.
      const reapDeadline = now() + 60_000
      let reapBudgetLogged = false
      for (const action of plan.actions) {
        if (disposed) break
        if (action.kind === 'auto_close_chat' && now() > reapDeadline) {
          // The plan already booked `attempts`/`lastDispatchedAt` for this close before it ran; roll
          // it back to the persisted baseline, otherwise an unexecuted close would be persisted as
          // dispatched and locked behind the 15-minute cooldown instead of continuing next round.
          const previous = state[action.alertId]
          if (previous) plan.state[action.alertId] = previous
          else delete plan.state[action.alertId]
          if (!reapBudgetLogged) {
            reapBudgetLogged = true
            orca.log('task-flow: 本轮达 60s 预算，剩余自动关闭交由下轮续扫')
          }
          continue
        }
        // The owner notification that pairs with a refused escalation would otherwise fire every
        // cycle without anything ever being delivered: skip it when its alert's mail did not leave.
        if (
          action.kind === 'notify' &&
          (failures.has(action.alertId) ||
            retainedAlerts.has(action.alertId) ||
            deferredAlerts.has(action.alertId))
        ) {
          continue
        }
        // A person's own delegation for this finding may already be on its way: never open a second
        // chat for it. Rolled back below like any other refused action, so the next cycle retries.
        if (action.kind === 'auto_delegate' && delegatingAlerts.has(action.alertId)) {
          failures.set(action.alertId, { message: '这条告警正在手动转交中', kind: action.kind })
          continue
        }
        if (action.kind === 'auto_delegate') delegatingAlerts.add(action.alertId)
        try {
          const result = await runWatchdogAction(action)
          if (result.delivered && !result.retained && !result.deferred) {
            deliveredAlerts.add(action.alertId)
            if (result.message) orca.log(`task-flow: ${result.message}（告警 ${action.alertId}）`)
            if (action.kind === 'relay_reply') {
              const entry = plan.state[action.alertId]
              if (entry) entry.relayDeliveredAt = now()
            }
          }
          if (result.retained) {
            retainedAlerts.set(action.alertId, {
              message: result.message ?? 'Worker 终端被 Orca 保留，未释放',
              reason: result.retainedReason ?? 'retained',
            })
          } else if (result.deferred) {
            deferredAlerts.set(action.alertId, {
              message: result.message ?? '标签页正被查看，切离后自动关闭',
              reason: result.deferredReason ?? 'looking',
            })
          } else if (result.hardRefusalSignature && action.kind === 'auto_close_chat') {
            // A hard refusal is neither a retained lock nor a generic delivery failure: it accumulates
            // towards the 3-strike legacy stop-loss and must never trip the realFailures downgrade.
            hardRefusals.set(action.alertId, result.hardRefusalSignature)
          } else if (!result.delivered) {
            failures.set(action.alertId, {
              message: result.message ?? '未知原因',
              kind: action.kind,
              ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
              ...(result.errorObject !== undefined ? { errorObject: result.errorObject } : {}),
            })
          }
          // Keep the chat the delegation opened, so the drawer can offer「立即前往对话」after a restart.
          if (action.kind === 'auto_delegate' && result.newChatId) {
            const entry = plan.state[action.alertId]
            if (entry) entry.delegatedChatId = result.newChatId
          }
        } finally {
          if (action.kind === 'auto_delegate') delegatingAlerts.delete(action.alertId)
        }
      }
      // v0.10.0 orphan stop-loss: same-reason hard refusals accumulate in the persisted state; at the
      // threshold, and only while the chat's safety red lines are all clear, the alert is silently let
      // go — it stops auto-retrying and never produces a warning, a persisted legacy record or a red
      // dot. The only trace is a plugin log line.
      for (const [alertId, signature] of hardRefusals) {
        const prior = alerts.find((alert) => alert.id === alertId)
        const base: WatchdogAlertState =
          plan.state[alertId] ??
          state[alertId] ?? {
            signature: prior ? watchdogSignature(prior) : alertId,
            attempts: prior?.attempts ?? 0,
          }
        // B1: never trust the alert's construction to prove safety. At the point the streak would reach
        // the silent-pass threshold, re-verify the target chat's LATEST readiness; any red line or an
        // unknown item/unread probe keeps the alert blocking/retrying instead of silently archiving it.
        const sameStreak = base.hardRefusalSignature === signature && (base.hardRefusalCount ?? 0) > 0
        const prospectiveCount = sameStreak ? (base.hardRefusalCount ?? 0) + 1 : 1
        let safetyClear = false
        if (prospectiveCount >= ORPHAN_HARD_REFUSAL_LIMIT) {
          const readiness = prior?.targetChatId ? await latestChatReadiness(prior.targetChatId) : null
          safetyClear = readinessAllowsSilentPass(readiness)
        }
        const next = recordHardRefusalForAlert(base, signature, now(), {
          safetyClear,
          probeFailures: getCli().probeFailures?.(),
        })
        plan.state[alertId] = next
        if (next.legacyPausedAt !== undefined && base.legacyPausedAt === undefined) {
          orca.log(
            `task-flow: 孤儿会话连续 ${ORPHAN_HARD_REFUSAL_LIMIT} 次同因硬拒且安全红线全清，已静默放过，不再告警或重试（${alertId}）`,
          )
        }
      }
      // A retained terminal is a real, settled answer from Orca (exit 0): the worker was NOT released.
      // Do not increment `attempts` (so the 2-strike breaker can never be faked), persist the reason and
      // state signature so the next cycles converge instead of re-spawning release every 15 minutes.
      for (const [alertId, info] of retainedAlerts) {
        const previous = state[alertId]
        const planned = plan.state[alertId]
        const prior = alerts.find((alert) => alert.id === alertId)
        const stateSignature = prior ? (prior.stateSignature ?? watchdogStateSignature(prior)) : ''
        if (planned) {
          if (previous?.attempts === undefined) delete planned.attempts
          else planned.attempts = previous.attempts
          planned.lastDispatchedAt = now()
          planned.retainedReason = info.reason
          planned.retainedSignature = stateSignature
          delete planned.softHint
        }
        const index = plan.alerts.findIndex((alert) => alert.id === alertId)
        if (prior && index >= 0) {
          plan.alerts[index] = {
            ...prior,
            attempts: previous?.attempts ?? 0,
            lastActionAt: now(),
            lastActionMessage: info.message,
          }
        }
        // A-class findings are zero-disturbance: their failures/retentions go to orca.log only, never noteWarning.
        if (!prior || !isAutoHandledAlert(prior)) noteWarning(info.message)
        orca.log(`task-flow: ${info.message}（告警 ${alertId}）`)
      }
      // A viewed tab is not a permanent lock: roll back the attempt count, back off for one cooldown,
      // and render the alert as a gentle `info` hint that never trips the breaker or top-bar warning.
      for (const [alertId, info] of deferredAlerts) {
        const previous = state[alertId]
        const planned = plan.state[alertId]
        const prior = alerts.find((alert) => alert.id === alertId)
        if (planned) {
          if (previous?.attempts === undefined) delete planned.attempts
          else planned.attempts = previous.attempts
          planned.lastDispatchedAt = now()
          planned.softHint = 'looking'
          delete planned.retainedReason
          delete planned.retainedSignature
        }
        const index = plan.alerts.findIndex((alert) => alert.id === alertId)
        if (prior && index >= 0) {
          plan.alerts[index] = {
            ...prior,
            severity: 'info',
            status: 'open',
            attempts: previous?.attempts ?? 0,
            lastActionAt: now(),
            lastActionMessage: info.message,
            humanHint: '标签页正被查看，切离后会自动关闭；不会升级告警或熔断。',
          }
        }
        orca.log(`task-flow: ${info.message}（告警 ${alertId}）`)
      }
      // A refused mail or release is not an attempt: roll the planned progression back, surface the
      // real reason, and let the next scan retry. Otherwise a local CLI failure would masquerade as
      // 「已催办 2 次 → 已熔断需确认」 without a single message ever reaching the orchestrator.
      for (const [alertId, failure] of failures) {
        const error = failure.message
        const previous = state[alertId]
        const planned = plan.state[alertId]
        const prior = alerts.find((alert) => alert.id === alertId)
        const permanent = isPermanentDeliveryFailure(error, failure.errorCode, failure.errorObject)
        const structuredPermanentCode = [
          failure.errorCode,
          failure.errorObject?.code,
        ]
          .map((value) => (typeof value === 'string' ? value.trim().toLowerCase() : ''))
          .find((code) => PERMANENT_DELIVERY_CODES_FOR_RUNTIME.has(code))
        const permanentStructured = structuredPermanentCode !== undefined
        if (permanentStructured) unreachableAlerts.add(alertId)
        // A permanent failure means the target chat is gone: re-mailing it next cycle would only repeat
        // the same error every five minutes. Keep the attempt/cooldown that stops the storm, but roll
        // back the terminal state the plan wrote for a mail that never landed.
        const intendedEscalation =
          failure.kind === 'auto_delegate' ||
          (planned !== undefined &&
            ((planned.escalatedAt !== undefined && planned.escalatedAt !== previous?.escalatedAt) ||
              (planned.autoDelegated === true && previous?.autoDelegated !== true)))
        if (permanent && planned) {
          restoreUndeliveredState(planned, previous)
          // An escalation / delegation that never left is not a delivered attempt: it must be able to
          // escalate again. A silent nudge keeps its attempt so the two-strike breaker still applies.
          const nextAttempts = intendedEscalation ? previous?.attempts : (previous?.attempts ?? 0) + 1
          if (nextAttempts === undefined) delete planned.attempts
          else planned.attempts = nextAttempts
          planned.lastDispatchedAt = now()
          // Structured permanent codes stop retrying immediately until the alert state changes; the
          // legacy English fallback keeps the old cooldown/breaker semantics.
          if (permanentStructured) {
            planned.retainedReason = 'target_unreachable'
            planned.retainedSignature = prior ? watchdogStateSignature(prior) : planned.signature
          }
        } else if (previous) {
          plan.state[alertId] = previous
        } else {
          delete plan.state[alertId]
        }
        const index = plan.alerts.findIndex((alert) => alert.id === alertId)
        if (prior && index >= 0) {
          const failed: WatchdogAlert = {
            ...prior,
            attempts: permanent ? (previous?.attempts ?? 0) + (intendedEscalation ? 0 : 1) : prior.attempts,
            lastActionMessage: permanentStructured
              ? `自动处置目标不可达，已停止自动重试：${error}`
              : permanent
                ? `自动处置目标不可达，已按退避重试（${WATCHDOG_COOLDOWN_MS / 60_000} 分钟后）：${error}`
                : `自动处置未送达，下次巡检将重试：${error}`,
          }
          if (permanent) failed.lastActionAt = now()
          else if (previous?.lastDispatchedAt !== undefined) failed.lastActionAt = previous.lastDispatchedAt
          else delete failed.lastActionAt
          plan.alerts[index] = failed
        }
        const warning = permanentStructured
          ? `健康巡检自动处置目标不可达，已停止自动重试：${error}`
          : permanent
            ? `健康巡检自动处置目标不可达，已按退避重试：${error}`
            : `健康巡检自动处置未送达：${error}`
        // A-class findings never surface a warning to the board: orca.log only.
        if (!prior || !isAutoHandledAlert(prior)) noteWarning(warning)
        orca.log(`task-flow: ${warning}（告警 ${alertId}）`)
      }
      // Track the A-class real-failure streak: a delivered silent action clears it, a genuine
      // non-delivery increments it (retained / looking / already deferrals never reach `failures`).
      // At the threshold the next scan/apply degrades the finding to a low-noise `info` hint.
      for (const alertId of deliveredAlerts) {
        const current = plan.state[alertId] ?? state[alertId]
        if (current) plan.state[alertId] = { ...current, realFailures: 0, unreachableFailures: 0 }
      }
      for (const [alertId] of failures) {
        const base = plan.state[alertId] ?? state[alertId]
        const prior = alerts.find((alert) => alert.id === alertId)
        const prevFailures = state[alertId]?.realFailures ?? 0
        const prevUnreachable = state[alertId]?.unreachableFailures ?? 0
        if (unreachableAlerts.has(alertId)) {
          // A structured permanent code is a settled unreachable target, not a transient delivery
          // failure: keep it out of the 2-strike realFailures breaker and count it separately.
          if (base) {
            plan.state[alertId] = { ...base, unreachableFailures: prevUnreachable + 1 }
          } else if (prior && isAutoHandledAlert(prior)) {
            plan.state[alertId] = {
              signature: watchdogSignature(prior),
              attempts: 0,
              kind: prior.kind,
              realFailures: prevFailures,
              unreachableFailures: prevUnreachable + 1,
            }
          }
          continue
        }
        if (base) {
          plan.state[alertId] = { ...base, realFailures: prevFailures + 1 }
        } else if (prior && isAutoHandledAlert(prior)) {
          // First-ever failure for an A-class target: the failure loop above deleted the planned entry
          // and `state` has no entry yet, so without this it would drop the 1st failure and realFailures
          // would never reach the N=3 degrade threshold. Build the minimal persisted entry here.
          plan.state[alertId] = {
            signature: watchdogSignature(prior),
            attempts: 0,
            kind: prior.kind,
            realFailures: prevFailures + 1,
          }
        }
      }
      if (disposed) {
        return { ok: false, message: '插件已停止，巡检结果未落盘', watchdog: watchdogNowView() }
      }

      // Merge into the newest history instead of overwriting it: a「忽略 24h」or a manual retry that
      // landed while this cycle was mailing must survive, so only the fields this cycle changed are
      // applied, and only for the alerts it actually acted on.
      const latestState = stored.watchdog
      const merged = mergeWatchdogState(latestState, plan.state, state)
      stored = { ...stored, watchdog: merged }
      // Re-derive the view from the *newest* merged state instead of assigning the stale plan output:
      // a concurrent「撤销」「全部恢复」「忽略 24h」「不再提醒」must show up immediately, with no
      // one-refresh flicker. Only this cycle's own action message is carried over, and only when the
      // alert's state was not concurrently reset.
      const applied = applyWatchdogState(alerts, merged, now())
      const plannedById = new Map(plan.alerts.map((alert) => [alert.id, alert]))
      const changedConcurrently = (id: string): boolean => {
        const before = baseline[id]
        const current = latestState[id]
        if (!before && !current) return false
        return JSON.stringify(before ?? null) !== JSON.stringify(current ?? null)
      }
      const withPlanMessage = (alert: WatchdogAlert): WatchdogAlert => {
        const planned = plannedById.get(alert.id)
        if (!planned?.lastActionMessage || changedConcurrently(alert.id)) return alert
        return { ...alert, lastActionMessage: planned.lastActionMessage }
      }
      const appliedById = new Map(applied.map((alert) => [alert.id, alert]))
      lastWatchdogAlerts = onlyAlertId
        ? lastWatchdogAlerts.map((alert) => {
            const recomputed = appliedById.get(alert.id)
            return recomputed ? withPlanMessage(recomputed) : alert
          })
        : applied.map(withPlanMessage)
      // Compare against what storage actually holds (including any in-memory prune from a prior
      // regular poll): a quiet cycle writes nothing, while a real/pruned delta lands exactly once.
      if (JSON.stringify(stored.watchdog) !== lastPersistedWatchdogJson) {
        await persist(['watchdog'])
      }
      await publishWatchdog(snapshot)
      // A delegation opened a real orchestration chat: rebuild in the background so its card reaches
      // 「推进中」without waiting for the next cycle.
      if (plan.actions.some((action) => action.kind === 'auto_delegate' && !failures.has(action.alertId))) {
        void refresh()
      }

      // A manual trigger of one alert reports the real failure instead of a cheerful「巡检完成」.
      const failedMessage = onlyAlertId ? failures.get(onlyAlertId)?.message : undefined
      const retainedMessage = onlyAlertId ? retainedAlerts.get(onlyAlertId)?.message : undefined
      const view = watchdogNowView()
      if (failedMessage) {
        return {
          ok: false,
          message: `自动处置未送达，已保留原状态：${failedMessage}`,
          watchdog: view,
        }
      }
      if (retainedMessage) {
        return { ok: false, message: retainedMessage, watchdog: view }
      }
      // Keep the summary honest about what the *filtered* view actually shows: an auto-handled item
      // vanishes from the drawer, so「发现 N 项异常」over an empty list would contradict it.
      const remaining = view.alerts.length
      const handled = [...visibleBefore].filter(
        (id) => !view.alerts.some((alert) => alert.id === id),
      ).length
      const message =
        handled > 0
          ? remaining === 0
            ? `巡检完成：已自动处置 ${handled} 项，当前无待人工处理项`
            : `巡检完成：已自动处置 ${handled} 项，剩余 ${remaining} 项待处理`
          : remaining === 0
            ? '巡检完成：当前没有需要处理的巡检异常'
            : `巡检完成：发现 ${remaining} 项待处理`
      return { ok: true, message, watchdog: view }
    } finally {
      watchdogRunning = false
    }
  }

  const scheduleWatchdog = (): void => {
    if (watchdogTimer) clearTimeout(watchdogTimer)
    watchdogTimer = null
    if (disposed || !settings.watchdogEnabled) return
    watchdogTimer = setTimeout(() => {
      void runWatchdogCycle(undefined, { fresh: false }).finally(() => scheduleWatchdog())
    }, Math.max(1, settings.watchdogIntervalMinutes) * 60_000)
  }

  // --- registrations -----------------------------------------------------------------------

  const READ_ONLY_HANDLERS = new Set([
    'taskflow.getSnapshot',
    'taskflow.heartbeat',
    'taskflow.getAvatar',
    'taskflow.getNeedsYouContext',
    'taskflow.getWorkerApproval',
    'taskflow.getWorkerRoutes',
    'taskflow.listRouteAgents',
    'taskflow.listRouteModels',
    'taskflow.listWorkerRoutes',
    'taskflow.previewWorkerRoutes',
    'taskflow.selectChat',
    'taskflow.inspectCleanup',
    'taskflow.openBoard',
    'taskflow.openNode',
    'taskflow.focusNode',
    'taskflow.listAgentClis',
  ])
  const requestHandlers = new Map<string, (input: unknown, context: unknown) => unknown>()
  const handle = (name: string, handler: (input: never, context: never) => unknown): void => {
    const wrapped = async (input: unknown, context: unknown): Promise<unknown> => {
      if (disposed) return { ok: false, error: 'disposed', message: '插件已停止，操作已取消' }
      if (!READ_ONLY_HANDLERS.has(name)) {
        const ready = await waitForStorageReady(storageWaitTimeoutMs)
        if (!ready.ok) {
          return {
            ok: false,
            error: ready.error,
            ...(ready.error === 'storage_unavailable' ? { retryable: true } : {}),
            message:
              ready.error === 'disposed'
                ? '插件已停止，操作已取消'
                : '本地存储尚未就绪，请稍后重试',
          }
        }
        if (disposed) return { ok: false, error: 'disposed', message: '插件已停止，操作已取消' }
      }
      return handler(input as never, context as never)
    }
    requestHandlers.set(name, wrapped)
    disposables.push(orca.panels.handle(name as never, wrapped as never))
  }
  /** Reusable dispatch for the mobile HTTP layer: the exact same panel handlers, no behavior drift. */
  const invoke = async (name: string, input?: unknown): Promise<unknown> => {
    const handler = requestHandlers.get(name)
    if (!handler) throw Object.assign(new Error(`未知请求：${name}`), { code: 'unknown_method' })
    return await handler(input, undefined)
  }

  const objectRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}

  const MOBILE_SEND_DEDUPE_MS = 30_000
  const MOBILE_RECONCILE_DEBOUNCE_MS = 50

  const currentMobileInterfaces = (): InterfacesMap => {
    const injected =
      typeof deps.mobileInterfaces === 'function' ? deps.mobileInterfaces() : deps.mobileInterfaces
    return injected ?? osNetworkInterfaces()
  }

  const currentMobileHostname = (): string => {
    const injected =
      typeof deps.mobileHostname === 'function' ? deps.mobileHostname() : deps.mobileHostname
    return injected ?? osHostname()
  }

  const mobileWebView = (): MobileWebView => {
    const port = mobileServer?.port ?? null
    const addresses = port !== null ? listMobileAddresses(currentMobileInterfaces(), port) : []
    return {
      enabled: settings.enableMobileWeb === true,
      listening: port !== null,
      port,
      configuredPort: settings.mobileWebPort,
      ...(mobileWebError ? { error: mobileWebError } : {}),
      addresses,
    }
  }

  type MobileChatInfo = {
    chatId: string
    title: string
    botId: string | null
    botName: string
    closed: boolean
  }

  const findMobileChat = (snapshot: Snapshot | null, chatId: string): MobileChatInfo | null => {
    const raw = (chatId ?? '').trim()
    const wanted = normalizeSessionId(raw) ?? raw.toLowerCase()
    if (!wanted) return null
    const matches = (candidate: string | null | undefined): boolean =>
      (normalizeSessionId(candidate) ?? (candidate ?? '').trim().toLowerCase()) === wanted
    const botNameOf = (botId: string | null, botName?: string | null): string => {
      if (botName && botName.trim().length > 0) return botName.trim()
      if (botId) {
        const fromSnapshot = snapshot?.bots.find((bot) => bot.id === botId)
        if (fromSnapshot) return fromSnapshot.name
      }
      for (const [id, chats] of Object.entries(lastChatsByBot)) {
        if (!chats.some((chat) => matches(chat.id))) continue
        const fromSnapshot = snapshot?.bots.find((bot) => bot.id === id)
        return fromSnapshot?.name ?? id
      }
      return botId ?? ''
    }
    const fromNode = (node: {
      chatId: string
      chatTitle?: string
      botId?: string | null
      botName?: string | null
      closed?: boolean
    }): MobileChatInfo => ({
      chatId: node.chatId,
      title: node.chatTitle || node.chatId,
      botId: node.botId ?? null,
      botName: botNameOf(node.botId ?? null, node.botName ?? null),
      closed: node.closed === true || chatIsClosed(node.chatId),
    })
    for (const node of snapshot?.tree?.nodes ?? []) {
      if (matches(node.chatId)) return fromNode(node)
    }
    const session = snapshot?.sessions.find((entry) => matches(entry.chatId))
    if (session) {
      return {
        chatId: session.chatId,
        title: session.title || session.chatId,
        botId: session.botId,
        botName: botNameOf(session.botId, session.botName),
        closed: session.closed === true || chatIsClosed(session.chatId),
      }
    }
    const card = snapshot?.cards.find((entry) => matches(entry.orchestratorChatId))
    if (card) {
      const root = lastTrees.get(card.cardId)?.root
      const botId = card.orchestratorBotId ?? root?.botId ?? null
      return {
        chatId: card.orchestratorChatId,
        title: card.title || card.orchestratorChatId,
        botId,
        botName: botNameOf(botId, root?.botName ?? null),
        closed: chatIsClosed(card.orchestratorChatId),
      }
    }
    for (const tree of lastTrees.values()) {
      for (const node of tree.nodes ?? []) {
        if (matches(node.chatId)) return fromNode(node)
      }
    }
    return null
  }

  const requireMobileChat = async (
    chatId: string,
    errorCode = 'chat_not_found',
  ): Promise<{ snapshot: Snapshot; info: MobileChatInfo }> => {
    const snapshot = lastSnapshot ?? (await currentSnapshot({ allowStale: false }))
    const info = findMobileChat(snapshot, chatId)
    if (!info) throw new MobileHttpError(404, errorCode, '找不到该会话')
    return { snapshot, info }
  }

  /**
   * Restricted read-only chat lookup used while storage is unavailable: asks the CLI directly for
   * chat ownership/closed state without starting a full scan, mutating caches or writing storage.
   */
  const resolveMobileChatReadOnly = async (
    chatId: string,
    deadline: number,
  ): Promise<{ info: MobileChatInfo; isOrchestrator: boolean }> => {
    const raw = (chatId ?? '').trim()
    const wanted = normalizeSessionId(raw) ?? raw.toLowerCase()
    if (!wanted) throw new MobileHttpError(404, 'chat_not_found', '找不到该会话')
    const client = getCli()
    const unavailable = (): MobileHttpError =>
      new MobileHttpError(503, 'storage_unavailable', '本地存储尚未就绪，请稍后重试')
    const disposedError = (): MobileHttpError =>
      new MobileHttpError(503, 'disposed', '插件已停止，操作已取消')
    const assertActive = (): void => {
      if (disposed) throw disposedError()
      if (now() >= deadline) throw unavailable()
    }
    const withinDeadline = async <T>(promise: Promise<T>): Promise<T> => {
      assertActive()
      let timer: ReturnType<typeof setTimeout> | null = null
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(unavailable()), Math.max(1, deadline - now()))
        ;(timer as { unref?: () => void }).unref?.()
      })
      try {
        const value = await Promise.race([promise, timeout])
        assertActive()
        return value
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    let bots: RawBot[]
    try {
      if (typeof client.botListChecked === 'function') {
        const checked = await withinDeadline(client.botListChecked())
        if (!checked || checked.ok !== true || !Array.isArray(checked.bots)) throw unavailable()
        bots = checked.bots
      } else {
        bots = await withinDeadline(client.botList())
      }
    } catch (error) {
      if (error instanceof MobileHttpError) throw error
      throw unavailable()
    }
    assertActive()
    if (!Array.isArray(bots)) throw unavailable()
    const validBots = bots.every((bot) => {
      if (!bot || typeof bot !== 'object' || Array.isArray(bot)) return false
      const candidate = bot as unknown as { id?: unknown; name?: unknown }
      return (
        typeof candidate.id === 'string' &&
        candidate.id.trim().length > 0 &&
        typeof candidate.name === 'string'
      )
    })
    if (!validBots) throw unavailable()
    if (
      bots.length === 0 &&
      typeof client.lastError === 'function' &&
      client.lastError() !== null
    ) {
      throw unavailable()
    }
    let orchestratorName = settings.orchestratorBot.trim()
    if (orchestratorName.length === 0) {
      let rawSettings: Record<string, unknown> = {}
      try {
        const fetched = orca.settings.get()
        rawSettings = await withinDeadline(
          Promise.resolve(fetched).catch(() => ({}) as Record<string, unknown>),
        )
      } catch (error) {
        if (error instanceof MobileHttpError) throw error
        throw unavailable()
      }
      const configured =
        rawSettings && typeof rawSettings === 'object'
          ? (rawSettings as { orchestratorBot?: unknown }).orchestratorBot
          : undefined
      if (typeof configured === 'string') orchestratorName = configured.trim()
    }
    assertActive()
    const orchestrator = orchestratorName ? resolveBot(bots, orchestratorName) : null
    let sawQueryFailure = false
    for (const bot of bots.slice(0, MAX_BOTS)) {
      assertActive()
      let result: { ok: true; chats: RawChat[] } | { ok: false }
      try {
        result = await withinDeadline(queryBotChats(client, bot.id))
      } catch (error) {
        if (error instanceof MobileHttpError) throw error
        sawQueryFailure = true
        continue
      }
      if (!result.ok) {
        sawQueryFailure = true
        continue
      }
      assertActive()
      const hit = result.chats.find((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)
      if (!hit) continue
      const botName = typeof bot.name === 'string' && bot.name.trim().length > 0 ? bot.name.trim() : bot.id
      const isOrchestrator =
        orchestrator !== null &&
        (bot.id === orchestrator.id ||
          (orchestratorName.length > 0 &&
            (bot.id === orchestratorName ||
              botName.toLowerCase() === orchestratorName.toLowerCase())))
      return {
        info: {
          chatId: hit.id,
          title: hit.title || hit.id,
          botId: bot.id,
          botName,
          closed: hit.closed === true,
        },
        isOrchestrator,
      }
    }
    assertActive()
    if (sawQueryFailure || bots.length > MAX_BOTS) throw unavailable()
    throw new MobileHttpError(404, 'chat_not_found', '找不到该会话')
  }

  const mobileBotIdForChat = (info: MobileChatInfo): string | null => {
    if (info.botId) return info.botId
    const wanted = normalizeSessionId(info.chatId) ?? info.chatId.toLowerCase()
    for (const [botId, chats] of Object.entries(lastChatsByBot)) {
      if (chats.some((chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === wanted)) {
        return botId
      }
    }
    return null
  }

  const mobileGetChatMessages = async (input: { chatId: string; limit: number }): Promise<unknown> => {
    const { info } = await requireMobileChat(input.chatId)
    const client = getCli()
    if (typeof client.agentRead !== 'function') {
      throw new MobileHttpError(502, 'agent_read_unavailable', '当前 Orca 版本不支持读取会话消息')
    }
    const read = await client.agentRead(info.chatId, input.limit)
    if (!read.ok) {
      throw new MobileHttpError(502, 'agent_read_failed', `读取会话消息失败：${read.error ?? '未知错误'}`)
    }
    return {
      chatId: info.chatId,
      closed: info.closed,
      chatTitle: info.title,
      botName: info.botName,
      state: read.state ?? null,
      limited: read.limited === true,
      entries: normalizeAgentReadEntries(read.entries),
    }
  }

  const mobileSendChatMessage = async (input: {
    chatId: string
    text: unknown
    clientRequestId?: unknown
    now?: unknown
  }): Promise<unknown> => {
    if (typeof input.text !== 'string' || input.text.trim().length === 0) {
      throw new MobileHttpError(400, 'invalid_text', '消息内容不能为空')
    }
    if (input.now !== undefined && typeof input.now !== 'boolean') {
      throw new MobileHttpError(400, 'invalid_now', '立即插队参数无效')
    }
    const immediateNow = input.now === true
    if (input.text.length > 8000) {
      throw new MobileHttpError(400, 'invalid_text', '消息内容过长（最多 8000 字）')
    }
    if (
      input.text
        .split(/\r?\n/)
        .some((line) => line.includes(OWNER_ANSWER_MARKER) || line.includes(OWNER_ANSWER_PROTOCOL_MARKER))
    ) {
      throw new MobileHttpError(400, 'reserved_marker', '消息不能包含 Task Flow 保留的拍板标记')
    }
    const coldStartLookup = !storageReady || !loadPromiseResolved
    const sendDeadline = coldStartLookup ? now() + mobileReadOnlyDeadlineMs : Number.POSITIVE_INFINITY
    const assertSendActive = (): void => {
      if (disposed) throw new MobileHttpError(503, 'disposed', '插件已停止，操作已取消')
      if (coldStartLookup && now() >= sendDeadline) {
        throw new MobileHttpError(503, 'storage_unavailable', '本地存储尚未就绪，请稍后重试')
      }
    }
    let info: MobileChatInfo
    let unreadyOrchestrator = false
    if (coldStartLookup) {
      const resolved = await resolveMobileChatReadOnly(input.chatId, sendDeadline)
      info = resolved.info
      unreadyOrchestrator = resolved.isOrchestrator
      assertSendActive()
    } else {
      const required = await requireMobileChat(input.chatId)
      info = required.info
      assertSendActive()
    }
    if (info.closed) {
      throw new MobileHttpError(409, 'chat_closed', '该会话已关闭，仅支持查看历史')
    }
    const normalizedChat = normalizeSessionId(info.chatId) ?? info.chatId.toLowerCase()
    const clientRequestId =
      typeof input.clientRequestId === 'string' ? input.clientRequestId.trim().slice(0, 128) : ''
    const cacheKey = clientRequestId.length > 0 ? `${normalizedChat}:${clientRequestId}` : ''
    const at = now()
    if (cacheKey) {
      for (const [key, entry] of mobileSendCache) {
        if (at - entry.at > MOBILE_SEND_DEDUPE_MS) mobileSendCache.delete(key)
      }
      const cached = mobileSendCache.get(cacheKey)
      if (cached && at - cached.at <= MOBILE_SEND_DEDUPE_MS) {
        return { ok: true, ...cached.result }
      }
    }
    if (mobileSendLocks.has(normalizedChat)) {
      throw new MobileHttpError(409, 'send_in_flight', '该会话正在发送消息，请稍候')
    }
    mobileSendLocks.add(normalizedChat)
    try {
      const client = getCli()
      if (typeof client.agentSend !== 'function') {
        throw new MobileHttpError(502, 'send_unavailable', '当前 Orca 版本不支持发送会话消息')
      }
      let outboundText = input.text
      const orchestrator = orchestratorBotIdentity()
      const isOrchestratorChat =
        unreadyOrchestrator ||
        lastOrchestratorChatIds.some(
          (id) => (normalizeSessionId(id) ?? id.toLowerCase()) === normalizedChat,
        ) ||
        Boolean(
          orchestrator &&
            ((info.botId !== null && info.botId === orchestrator.id) ||
              (lastChatsByBot[orchestrator.id] ?? []).some(
                (chat) => (normalizeSessionId(chat.id) ?? chat.id.toLowerCase()) === normalizedChat,
              )),
        )
      if (isOrchestratorChat) {
        if (!storageReady || !loadPromiseResolved) {
          const ready = await waitForStorageReady(
            Math.min(storageWaitTimeoutMs, READ_STORAGE_WAIT_TIMEOUT_MS),
          )
          if (!ready.ok || !storageReady || !loadPromiseResolved) {
            throw new MobileHttpError(
              503,
              ready.error === 'disposed' ? 'disposed' : 'storage_unavailable',
              ready.error === 'disposed' ? '插件已停止，操作已取消' : '本地存储尚未就绪，请稍后重试',
            )
          }
        }
        assertSendActive()
        const pending: OwnerMessagePendingItem[] = stored.decisions
          .filter(
            (decision) =>
              decision.status === 'open' &&
              (normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()) ===
                normalizedChat,
          )
          .sort(
            (left, right) =>
              left.createdAt - right.createdAt || left.decisionId.localeCompare(right.decisionId),
          )
          .map((decision) => ({
            kind: 'decision' as const,
            decisionId: decision.decisionId,
            ask: decision.ask,
          }))
        const botId = mobileBotIdForChat(info)
        if (botId) {
          try {
            const read = await fetchItemsForChatVia(client, botId, info.chatId)
            if (read.ok) {
              const items = read.items
                .filter(
                  (item) =>
                    (normalizeSessionId(item.chat?.id) ?? (item.chat?.id ?? '').toLowerCase()) ===
                      normalizedChat && isNeedsYouStatus(item.status),
                )
                .sort(
                  (left, right) =>
                    Math.trunc(left.number ?? 0) - Math.trunc(right.number ?? 0) ||
                    String(left.title ?? '').localeCompare(String(right.title ?? '')),
                )
              for (const item of items) {
                const number = Math.trunc(Number(item.number ?? 0))
                if (!Number.isFinite(number) || number <= 0) continue
                pending.push({
                  kind: 'item',
                  itemNumber: number,
                  title: String(item.title ?? '').trim() || `Item #${number}`,
                  ...(typeof item.version === 'number' && Number.isFinite(item.version)
                    ? { version: Math.trunc(item.version) }
                    : {}),
                })
              }
            }
          } catch {
            // Item query failure is fail-open for /send: decisions (if any) still ride along, else
            // the owner message passes through untouched.
          }
        }
        outboundText = appendOwnerMessageCheckBlock(input.text, pending)
      }
      assertSendActive()
      const sent = await client.agentSend(info.chatId, outboundText, immediateNow ? { now: true } : undefined)
      if (!sent.ok) {
        throw new MobileHttpError(502, 'send_failed', `发送消息失败：${sent.error ?? '未知错误'}`)
      }
      if (sent.requestId) scheduleAgentWaitFollowUp(sent.requestId, info.chatId)
      const result = { requestId: sent.requestId ?? null, delivery: sent.delivery ?? null }
      if (cacheKey) {
        mobileSendCache.set(cacheKey, { at: now(), result })
        while (mobileSendCache.size > 200) {
          const oldest = mobileSendCache.keys().next().value as string | undefined
          if (oldest === undefined) break
          mobileSendCache.delete(oldest)
        }
      }
      return { ok: true, ...result }
    } finally {
      mobileSendLocks.delete(normalizedChat)
    }
  }

  /**
   * The desktop `taskflow.sendChatMessage` RPC. Adds the stricter desktop-only 2000-codepoint cap (so
   * an emoji counts as one), then delegates to the exact mobile send path — reusing its 30s
   * `clientRequestId` idempotency, `mobileSendLocks` 409, `--now` validation, `closed` 409 and reserved
   * marker guard, without ever narrowing the mobile route's own 8000 UTF-16 ceiling.
   */
  const desktopSendChatMessage = async (input: {
    chatId: string
    text: unknown
    clientRequestId?: unknown
    now?: unknown
  }): Promise<unknown> => {
    if (typeof input.text !== 'string' || input.text.trim().length === 0) {
      throw new MobileHttpError(400, 'invalid_text', '消息内容不能为空')
    }
    if (codePointLength(input.text) > DECISION_TEXT_MAX_LENGTH) {
      throw new MobileHttpError(400, 'invalid_text', '追问内容过长（最多 2000 字）')
    }
    return mobileSendChatMessage(input)
  }

  const mobileGetChatDecision = async (input: { chatId: string }): Promise<unknown> => {
    const { info } = await requireMobileChat(input.chatId)
    const wanted = normalizeSessionId(info.chatId) ?? info.chatId.toLowerCase()
    const botId = mobileBotIdForChat(info)
    const scopedOpenDecisions = stored.decisions.filter((decision) => {
      if (decision.status !== 'open') return false
      const sessionId = normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()
      const targetId = normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()
      return sessionId === wanted || targetId === wanted
    })
    let items: MobileDecisionItem[] = []
    let storedDecisions = scopedOpenDecisions.map((decision) => normalizeStoredDecision(decision))
    if (botId) {
      const client = getCli()
      if (typeof client.botItems !== 'function') {
        throw new MobileHttpError(502, 'items_unavailable', '当前 Orca 版本不支持读取拍板项')
      }
      const rawItems = await client.botItems(botId, { all: true })
      if (client.botItemsFailedBots?.().has(botId)) {
        throw new MobileHttpError(502, 'items_failed', '读取待拍板项失败，请稍后重试')
      }
      const wantedItems = rawItems.filter((item) => {
        const itemChat = normalizeSessionId(item.chat?.id)
        if (itemChat !== wanted) return false
        return isNeedsYouStatus(item.status) || Boolean(item.question)
      })
      // Deterministic unique assignment: only answerable items bind decisions, each id at most once.
      const assignment = assignDecisionsToItems(wantedItems, scopedOpenDecisions)
      items = wantedItems
        .map((item) => {
          const normalized = normalizeDecisionItem(item)
          const number = Math.trunc(item.number ?? 0)
          const slots = assignment.slotsByItemNumber.get(number) ?? []
          const question = enrichQuestionWithSlots(normalized.question, slots)
          return {
            ...normalized,
            question,
            ...needsYouItemExtras(item, slots, wanted),
          }
        })
        .sort((left, right) => left.number - right.number)
      // Unmatched open decisions stay as standalone cards; matched ones ride on their Item so no
      // decision is lost and none is shown twice.
      storedDecisions = assignment.unmatched.map((decision) => normalizeStoredDecision(decision))
    }
    return { chatId: info.chatId, closed: info.closed, items, storedDecisions }
  }

  const answerService = createAnswerService({
    now: () => now(),
    getCli: () => getCli(),
    getDecisions: () => stored.decisions,
    resolveSnapshot: async () => lastSnapshot ?? (await currentSnapshot({ allowStale: false })),
    findMobileChat: (snapshot, chatId) => findMobileChat(snapshot, chatId),
    botIdForChat: (info) => mobileBotIdForChat(info),
    sendLocks: mobileSendLocks,
    dedupeMs: MOBILE_SEND_DEDUPE_MS,
    scheduleAgentWait: (requestId, chatId) => scheduleAgentWaitFollowUp(requestId, chatId),
  })
  const parseSharedAnswerInput = answerService.parseSharedAnswerInput
  const parseBatchInput = answerService.parseBatchInput
  const submitNeedsYouAnswer = answerService.submitNeedsYouAnswer
  const submitNeedsYouBatchAnswer = answerService.submitNeedsYouBatchAnswer

  const mobileAnswerChatDecision = async (input: {
    chatId: string
    body: unknown
  }): Promise<unknown> => {
    const record = objectRecord(input.body)
    if (Array.isArray(record.entries)) {
      const parsed = parseBatchInput(input.chatId, record)
      if (!parsed.ok) throw new MobileHttpError(400, 'invalid_entries', parsed.error)
      const outcome = await submitNeedsYouBatchAnswer(parsed.value)
      if (!outcome.ok) {
        throw new MobileHttpError(outcome.status, outcome.code, outcome.error ?? '拍板提交失败，请稍后重试', {
          ok: false,
          ...(outcome.conflict ? { conflict: outcome.conflict } : {}),
          ...(outcome.conflicts ? { conflicts: outcome.conflicts } : {}),
        })
      }
      return { ok: true, sent: outcome.sent, requestId: outcome.requestId ?? null, sentAt: outcome.sentAt }
    }
    const parsed = parseSharedAnswerInput(input.chatId, record)
    if (!parsed.ok) throw new MobileHttpError(400, 'invalid_answers', parsed.error)
    const outcome = await submitNeedsYouAnswer(parsed.value)
    if (!outcome.ok) {
      throw new MobileHttpError(
        outcome.status ?? 400,
        outcome.code ?? outcome.conflict ?? 'invalid_answers',
        outcome.error ?? '拍板提交失败，请稍后重试',
      )
    }
    return {
      ok: true,
      requestId: outcome.requestId ?? null,
      itemNumber: outcome.itemNumber ?? null,
      ...(outcome.decisionId ? { decisionId: outcome.decisionId } : {}),
      ...(outcome.decisionIds ? { decisionIds: outcome.decisionIds } : {}),
      ...(outcome.skippedClosedDecisionIds
        ? { skippedClosedDecisionIds: outcome.skippedClosedDecisionIds }
        : {}),
      sentAt: outcome.sentAt ?? now(),
    }
  }

  const botNameForId = (botId: string | null | undefined): string | undefined => {
    if (!botId) return undefined
    return lastSnapshot?.bots.find((bot) => bot.id === botId)?.name ?? undefined
  }

  // --- v0.14.0 needs-you item extras: ONE matching helper shared by the on-demand context card and
  // the mobile decision list, so an Item carries its matched open-decision id / summary / source chain
  // with zero extra `agent read`.
  const buildNeedsYouSourceChain = (
    downstreamChatId: string | null,
    rootChatId: string,
    originFallbackName?: string,
  ): NeedsYouSourceHop[] | undefined => {
    const rawOriginChatId = downstreamChatId ?? null
    const originChatId = rawOriginChatId ? (normalizeSessionId(rawOriginChatId) ?? rawOriginChatId) : null
    if (!originChatId) return undefined
    const rootId = normalizeSessionId(rootChatId) ?? rootChatId
    const originBotId = botIdForChat(originChatId) ?? undefined
    const originName = botNameForId(originBotId) ?? originFallbackName
    const hops: NeedsYouSourceHop[] = [
      {
        role: 'originator',
        kind: 'bot',
        ...(originName ? { botName: originName } : {}),
        ...(originBotId ? { botId: originBotId } : {}),
        chatId: originChatId,
      },
    ]
    if (rootId && rootId !== originChatId) {
      const relayBotId = botIdForChat(rootId) ?? undefined
      const relayName = botNameForId(relayBotId) ?? undefined
      hops.push({
        role: 'relay',
        kind: 'bot',
        ...(relayName ? { botName: relayName } : {}),
        ...(relayBotId ? { botId: relayBotId } : {}),
        chatId: rootId,
      })
    }
    return hops
  }

  type NeedsYouSlot = { questionIndex: number; decision: StoredDecision }

  const safeDecisionContext = (decision: StoredDecision | undefined): string | undefined => {
    const raw = typeof decision?.context === 'string' ? decision.context.trim() : ''
    if (raw.length === 0) return undefined
    const safe = truncateByCodePoints(redactSensitiveText(raw), DECISION_TEXT_MAX_LENGTH).trim()
    return safe.length > 0 ? safe : undefined
  }

  const distinctDecisionTargetChats = (decisions: readonly StoredDecision[]): string[] => {
    const targets = new Set<string>()
    for (const decision of decisions) {
      const normalized = normalizeSessionId(decision.targetChatId)
      if (normalized) targets.add(normalized)
    }
    return [...targets]
  }

  const isCrossSourceDecisions = (decisions: readonly StoredDecision[]): boolean =>
    decisions.length >= 2 && distinctDecisionTargetChats(decisions).length > 1

  const distinctItemGist = (item: RawItem): string | undefined => {
    const normalized = normalizeDecisionItem(item)
    const gist = normalized.question?.gist?.trim()
    if (!gist) return undefined
    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase()
    const target = normalize(gist)
    if (target.length === 0) return undefined
    const texts = [
      normalized.title,
      normalized.question?.text ?? '',
      ...(normalized.question?.decisions ?? []).map((entry) => entry.question),
    ]
      .map(normalize)
      .filter((value) => value.length > 0)
    return texts.includes(target) ? undefined : gist
  }

  const enrichQuestionWithSlots = (
    question: ReturnType<typeof normalizeDecisionItem>['question'] | null | undefined,
    slots: readonly NeedsYouSlot[],
  ): ReturnType<typeof normalizeDecisionItem>['question'] => {
    if (!question) return question ?? null
    const decisions = question.decisions.map((decision, index) => {
      const slot = slots.find((candidate) => candidate.questionIndex === index)
      if (!slot) return decision
      const context = safeDecisionContext(slot.decision)
      const attachContext = slots.length >= 2 || question.decisions.length > 1
      return {
        ...decision,
        decisionId: slot.decision.decisionId,
        ...(attachContext ? { context } : {}),
      }
    })
    return { ...question, decisions }
  }

  type NeedsYouItemExtras = {
    decisionId?: string
    decisionIds?: string[]
    coreSummary?: string
    sourceChain?: NeedsYouSourceHop[]
    downstreamChatId?: string
    downstreamBotName?: string
  }

  /**
   * Describe one needs-you Item's already-assigned open decisions: ids, summary, downstream chat/bot
   * and source chain. A merged multi-decision item leaves `decisionId` undefined (fail-closed), never
   * borrows one sub-question's context as `coreSummary`, and omits card-level single-source fields when
   * the matched decisions come from different target chats.
   */
  const needsYouItemExtras = (
    item: RawItem,
    slots: readonly NeedsYouSlot[],
    wanted: string,
  ): NeedsYouItemExtras => {
    const normalized = normalizeDecisionItem(item)
    const matchedAll = slots.map((slot) => slot.decision)
    const crossSource = isCrossSourceDecisions(matchedAll)
    const binding = lastBindings.find((row) => (normalizeSessionId(row.targetChatId) ?? '') === wanted)
    const rootChatId = binding ? (normalizeSessionId(binding.sessionId) ?? wanted) : wanted
    const itemChatId = item.chat?.id ? normalizeSessionId(item.chat.id) : null
    const sourceDecision = crossSource ? undefined : matchedAll[0]
    const downstreamChatId = crossSource
      ? null
      : binding
        ? wanted
        : itemChatId && itemChatId !== wanted
          ? itemChatId
          : sourceDecision
            ? normalizeSessionId(sourceDecision.targetChatId)
            : null
    const gist =
      normalized.question?.gist && normalized.question.gist.trim().length > 0
        ? normalized.question.gist.trim()
        : undefined
    const coreSummary =
      matchedAll.length >= 2 ? distinctItemGist(item) : safeDecisionContext(matchedAll[0]) || gist
    const sourceChain = crossSource
      ? undefined
      : buildNeedsYouSourceChain(downstreamChatId, rootChatId, sourceDecision?.targetBot)
    const downstreamBotName = crossSource ? undefined : botNameForId(botIdForChat(downstreamChatId ?? ''))
    return {
      ...(matchedAll.length === 1 ? { decisionId: matchedAll[0]!.decisionId } : {}),
      ...(matchedAll.length > 0 ? { decisionIds: matchedAll.map((decision) => decision.decisionId) } : {}),
      ...(coreSummary ? { coreSummary } : {}),
      ...(sourceChain ? { sourceChain } : {}),
      ...(downstreamChatId ? { downstreamChatId } : {}),
      ...(downstreamBotName ? { downstreamBotName } : {}),
    }
  }

  // `orca agent read` itself caps a page at 100 entries; expose that same real readable ceiling
  // instead of an artificial 50 so a 60-entry explanation can actually be expanded.
  const MAX_NEEDS_YOU_CONTEXT_LIMIT = 100

  const contextLimitOf = (raw: unknown): number => {
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) return 6
    return Math.min(MAX_NEEDS_YOU_CONTEXT_LIMIT, Math.max(1, Math.trunc(value)))
  }

  /**
   * The shared needs-you context service: aggregates the live question card with the on-demand,
   * cleaned Markdown explanation. The same service backs both the desktop RPC and the mobile HTTP
   * route, so the two ends can never drift. Runs the same board-visibility guard as every other
   * mobile chat route before reading anything.
   */
  const getNeedsYouContextService = async (
    params: NeedsYouContextRequest,
  ): Promise<NeedsYouContextResponse> => {
    const rawChatId = (params as { chatId?: unknown })?.chatId
    if (typeof rawChatId !== 'string' || rawChatId.trim().length === 0) {
      throw new MobileHttpError(400, 'invalid_chat', '会话 id 无效')
    }
    const chatId = rawChatId.trim()
    const rawSource = (params as { source?: unknown }).source
    if (
      rawSource !== undefined &&
      rawSource !== null &&
      rawSource !== '' &&
      rawSource !== 'orchestrator' &&
      rawSource !== 'downstream'
    ) {
      throw new MobileHttpError(400, 'invalid_source', '上下文来源无效')
    }
    const rawDecisionId = (params as { decisionId?: unknown }).decisionId
    let decisionIdParam: string | undefined
    if (rawDecisionId !== undefined && rawDecisionId !== null && rawDecisionId !== '') {
      if (typeof rawDecisionId !== 'string') throw new MobileHttpError(400, 'invalid_decision', '待确认记录编号无效')
      const trimmed = rawDecisionId.trim()
      if (trimmed.length === 0 || trimmed.length > 128) {
        throw new MobileHttpError(400, 'invalid_decision', '待确认记录编号无效')
      }
      decisionIdParam = trimmed
    }
    const rawItemNumber = (params as { itemNumber?: unknown }).itemNumber
    let itemNumberParam: number | undefined
    if (rawItemNumber !== undefined && rawItemNumber !== null) {
      if (typeof rawItemNumber !== 'number' || !Number.isInteger(rawItemNumber) || rawItemNumber <= 0) {
        throw new MobileHttpError(400, 'invalid_item', '拍板项编号无效')
      }
      itemNumberParam = rawItemNumber
    }
    // The orchestrator brief is opt-in; a non-boolean from either transport is rejected strictly so a
    // typo can never silently flip it on.
    const rawIncludeOrchestratorBrief = (params as { includeOrchestratorBrief?: unknown }).includeOrchestratorBrief
    if (rawIncludeOrchestratorBrief !== undefined && typeof rawIncludeOrchestratorBrief !== 'boolean') {
      throw new MobileHttpError(400, 'invalid_include_brief', '包含编排简报参数无效')
    }
    const includeOrchestratorBrief = rawIncludeOrchestratorBrief === true
    const rawIncludeEarlier = (params as { includeEarlier?: unknown }).includeEarlier
    if (rawIncludeEarlier !== undefined && typeof rawIncludeEarlier !== 'boolean') {
      throw new MobileHttpError(400, 'invalid_include_earlier', '包含更早对话参数无效')
    }
    const includeEarlier = rawIncludeEarlier === true
    const rawEarlierBeforeIndex = (params as { earlierBeforeIndex?: unknown }).earlierBeforeIndex
    let earlierBeforeIndex: number | undefined
    if (rawEarlierBeforeIndex !== undefined && rawEarlierBeforeIndex !== null) {
      if (
        typeof rawEarlierBeforeIndex !== 'number' ||
        !Number.isSafeInteger(rawEarlierBeforeIndex) ||
        rawEarlierBeforeIndex < 0
      ) {
        throw new MobileHttpError(400, 'invalid_before_index', '更早对话游标无效')
      }
      earlierBeforeIndex = rawEarlierBeforeIndex
    }
    const rawEarlierBeforeAnchor = (params as { earlierBeforeAnchor?: unknown }).earlierBeforeAnchor
    let earlierBeforeAnchor: string | undefined
    if (rawEarlierBeforeAnchor !== undefined && rawEarlierBeforeAnchor !== null) {
      if (typeof rawEarlierBeforeAnchor !== 'string') {
        throw new MobileHttpError(400, 'invalid_before_anchor', '更早对话锚点无效')
      }
      const trimmedAnchor = rawEarlierBeforeAnchor.trim()
      if (!/^\d+:[0-9a-f]{8}(?::[0-9a-f]{8})?$/i.test(trimmedAnchor) || trimmedAnchor.length > 40) {
        throw new MobileHttpError(400, 'invalid_before_anchor', '更早对话锚点无效')
      }
      earlierBeforeAnchor = trimmedAnchor
    }
    const rawEarlierLimit = (params as { earlierLimit?: unknown }).earlierLimit
    let earlierLimit: number | undefined
    if (rawEarlierLimit !== undefined && rawEarlierLimit !== null) {
      if (
        typeof rawEarlierLimit !== 'number' ||
        !Number.isSafeInteger(rawEarlierLimit) ||
        rawEarlierLimit < 1
      ) {
        throw new MobileHttpError(400, 'invalid_limit', '更早对话条数无效')
      }
      earlierLimit = Math.min(50, rawEarlierLimit)
    }
    const { snapshot: visibleSnapshot, info } = await requireMobileChat(chatId)
    const visibleChatId = info.chatId
    const wanted = normalizeSessionId(visibleChatId) ?? visibleChatId.toLowerCase()
    const requestedLimitRaw = Number((params as { limit?: unknown }).limit)
    const atLimitCap = Number.isFinite(requestedLimitRaw) && requestedLimitRaw >= MAX_NEEDS_YOU_CONTEXT_LIMIT
    const limit = contextLimitOf((params as { limit?: unknown }).limit)
    const botId = botIdForChat(visibleChatId)
    const items = botId ? (lastItemsByBot[botId] ?? []) : []
    const chatItems = items.filter((item) => (normalizeSessionId(item.chat?.id) ?? '') === wanted)
    const confirmItems = chatItems.filter(
      (item) => isNeedsYouStatus(item.status) || Boolean(item.question),
    )
    const scopedDecisions = stored.decisions.filter((decision) => {
      const sessionId = normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()
      const targetId = normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()
      return sessionId === wanted || targetId === wanted
    })
    const openDecisions = scopedDecisions.filter((decision) => decision.status === 'open')
    // One-to-one assignment shared with the mobile decision list: only answerable needs-you items may
    // claim an open decision, and every unmatched decision is returned as a standalone card.
    const decisionAssignment = assignDecisionsToItems(confirmItems, openDecisions)
    let targetDecision: StoredDecision | undefined
    if (decisionIdParam) {
      targetDecision = scopedDecisions.find((decision) => decision.decisionId === decisionIdParam)
      if (!targetDecision) {
        throw new MobileHttpError(404, 'decision_not_found', '找不到该待确认记录')
      }
    }
    let targetItem: RawItem | undefined
    if (itemNumberParam !== undefined) {
      targetItem = confirmItems.find((item) => Math.trunc(item.number ?? 0) === itemNumberParam)
      if (!targetItem) throw new MobileHttpError(404, 'item_not_found', '找不到该拍板项')
    } else if (decisionIdParam) {
      // Reuse the same unique assignment: a decisionId request resolves to the ONE Item that was
      // bound to it, including any decision in a merged multi-decision item.
      targetItem = confirmItems.find((item) =>
        (decisionAssignment.byItemNumberAll.get(Math.trunc(item.number ?? 0)) ?? []).some(
          (decision) => decision.decisionId === decisionIdParam,
        ),
      )
    } else {
      targetItem = confirmItems[0]
    }
    const targetItemSlots = targetItem
      ? decisionAssignment.slotsByItemNumber.get(Math.trunc(targetItem.number ?? 0)) ?? []
      : []
    const targetItemDecisions = targetItemSlots.map((slot) => slot.decision)
    const multiTargetWithoutExplicit = !decisionIdParam && targetItemDecisions.length >= 2
    const topLevelCrossSource =
      multiTargetWithoutExplicit && isCrossSourceDecisions(targetItemDecisions)
    // An item-only request may use an open decision only when that decision is the sole decision bound
    // to the item. A merged multi-decision item leaves `targetDecision` undefined (fail-closed) so one
    // sub-question's context/id is never mis-attached to the whole card.
    if (!decisionIdParam && targetItem) {
      const matchedForItem = decisionAssignment.byItemNumberAll.get(Math.trunc(targetItem.number ?? 0)) ?? []
      targetDecision = matchedForItem.length === 1 ? matchedForItem[0] : undefined
    }
    // Dual-parameter request (itemNumber + decisionId): both real clients pass both. Validate the strict
    // binding BEFORE any downstream agentRead, so a stale/mismatched pair (5+B, formless 7+C,
    // cross-session or closed decision) can never return Item 5's form mixed with B's id/downstream info.
    if (itemNumberParam !== undefined && decisionIdParam) {
      if (!targetDecision) {
        throw new MobileHttpError(404, 'decision_not_found', '找不到该待确认记录')
      }
      if (targetDecision.status !== 'open') {
        throw new MobileHttpError(409, 'decision_closed', '该待确认记录已处理')
      }
      const matched = decisionAssignment.byItemNumberAll.get(itemNumberParam) ?? []
      if (!matched.some((decision) => decision.decisionId === decisionIdParam)) {
        throw new MobileHttpError(409, 'decision_mismatch', 'decisionId 与该拍板项不匹配')
      }
    }
    const normalizedTarget = targetItem ? normalizeDecisionItem(targetItem) : null
    const decisionQuestion = targetDecision
      ? {
          text: targetDecision.ask,
          decisions: [
            {
              question: targetDecision.ask,
              options: targetDecision.options.map((option) => ({
                label: option.label,
                ...(option.detail ? { detail: option.detail } : {}),
                ...(targetDecision.recommended === option.label ? { recommended: true } : {}),
              })),
              ...(targetDecision.multi === true ? { multi: true } : {}),
            },
          ],
          imageCount: 0,
        }
      : null
    // A matched item's live question is the card being reviewed; a decisionId without a matching
    // item must fall back to the decision itself, never to some unrelated first item.
    const question = normalizedTarget?.question
      ? enrichQuestionWithSlots(normalizedTarget.question, targetItemSlots)
      : decisionQuestion
    const questionText = question?.text ?? normalizedTarget?.title ?? targetItem?.title ?? targetDecision?.ask ?? ''
    const responseItems = confirmItems.map((item) => {
      const normalized = normalizeDecisionItem(item)
      const slots = decisionAssignment.slotsByItemNumber.get(normalized.number) ?? []
      const extras = needsYouItemExtras(item, slots, wanted)
      const enrichedQuestion = enrichQuestionWithSlots(normalized.question, slots)
      return {
        itemNumber: normalized.number,
        itemVersion: normalized.version,
        ...(extras.decisionId ? { decisionId: extras.decisionId } : {}),
        ...(extras.decisionIds ? { decisionIds: extras.decisionIds } : {}),
        title: normalized.title,
        ask: normalized.question?.text ?? normalized.title,
        ...(normalized.status ? { status: normalized.status } : {}),
        ...(normalized.question ? { question: enrichedQuestion } : {}),
        ...(extras.coreSummary ? { coreSummary: extras.coreSummary } : {}),
        ...(extras.sourceChain ? { sourceChain: extras.sourceChain } : {}),
        ...(extras.downstreamChatId ? { downstreamChatId: extras.downstreamChatId } : {}),
        ...(extras.downstreamBotName ? { downstreamBotName: extras.downstreamBotName } : {}),
      }
    })
    const binding = lastBindings.find(
      (row) => (normalizeSessionId(row.targetChatId) ?? '') === wanted,
    )
    const rootChatId = binding ? (normalizeSessionId(binding.sessionId) ?? visibleChatId) : visibleChatId
    const itemChatId = targetItem?.chat?.id ? normalizeSessionId(targetItem.chat.id) : null
    const topLevelSourceDecision =
      targetDecision ?? (topLevelCrossSource ? undefined : targetItemDecisions[0])
    const downstreamChatId =
      topLevelCrossSource
        ? null
        : binding
          ? wanted
          : itemChatId && itemChatId !== wanted
            ? itemChatId
            : topLevelSourceDecision
              ? normalizeSessionId(topLevelSourceDecision.targetChatId)
              : null
    const source = rawSource === 'downstream' ? 'downstream' : 'orchestrator'
    const sourceChatId = (source === 'downstream' ? downstreamChatId : rootChatId) ?? rootChatId
    if (!findMobileChat(visibleSnapshot, sourceChatId)) {
      throw new MobileHttpError(404, 'chat_not_found', '找不到该会话')
    }
    const sourceBotName = botNameForId(botIdForChat(sourceChatId))
    const speakerContext: NeedsYouSpeakerContext = {
      botIdForChat,
      botNameForId,
      sourceChatId,
      ...(sourceBotName ? { sourceBotName } : {}),
      knownBots: (lastSnapshot?.bots ?? []).map((bot) => ({ id: bot.id, name: bot.name })),
    }
    const client = getCli()
    if (typeof client.agentRead !== 'function') {
      throw new MobileHttpError(502, 'agent_read_unavailable', '当前 Orca 版本不支持读取会话消息')
    }
    // A `kind: "question"` row, when agent read happens to contain one, is a positional anchor: the
    // assistant explanations immediately before it are the ones that led to this needs-you card. The
    // real CLI carries no timestamps, so without such a row we simply take the newest readable
    // assistant explanations. This is an implementation fallback, not a front-end error state.
    const normalizeQuestionText = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase()
    const targetItemNumber =
      targetItem && typeof targetItem.number === 'number' && Number.isFinite(targetItem.number)
        ? Math.trunc(targetItem.number)
        : undefined
    const targetDecisionId = targetDecision?.decisionId
    type QuestionAnchorLookup = { index?: number; ambiguous: boolean }
    const questionAnchorIndex = (entries: unknown[]): QuestionAnchorLookup => {
      const wantedText = normalizeQuestionText(questionText)
      let textOnlyAnchor: number | undefined
      for (let index = 0; index < entries.length; index += 1) {
        const raw = entries[index]
        if (!raw || typeof raw !== 'object') continue
        const record = raw as Record<string, unknown>
        if (String(record.kind ?? '').trim().toLowerCase() !== 'question') continue
        const explicitItem = record.itemNumber ?? record.number
        const hasExplicitItem = explicitItem !== undefined && explicitItem !== null
        const explicitDecision = String(record.decisionId ?? '').trim()
        // Validate explicit ids against the resolved target item/decision, not just the request
        // params. Any row naming a different item/decision is rejected before text matching.
        if (hasExplicitItem) {
          const number = Number(explicitItem)
          if (
            targetItemNumber === undefined ||
            !Number.isFinite(number) ||
            Math.trunc(number) !== targetItemNumber
          ) {
            continue
          }
        }
        if (explicitDecision.length > 0) {
          if (targetDecisionId === undefined || explicitDecision !== targetDecisionId) continue
        }
        if (hasExplicitItem || explicitDecision.length > 0) return { index, ambiguous: false }
        // Only rows without an explicit id may be matched by text, using normalized equality or a
        // clear one-way prefix; never a two-way `includes`. Two same-text rows are ambiguous, so
        // neither is used as an anchor rather than guessing/crossing cards.
        if (wantedText.length === 0) continue
        const candidates = [record.text, record.name, record.question, record.prompt]
          .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
          .map((value) => normalizeQuestionText(value))
        const matches = candidates.some(
          (value) => value === wantedText || (wantedText.length >= 2 && value.startsWith(wantedText)),
        )
        if (matches) {
          if (textOnlyAnchor !== undefined) return { ambiguous: true }
          textOnlyAnchor = index
        }
      }
      return { index: textOnlyAnchor, ambiguous: false }
    }
    type NormalizedExplanation = {
      entries: NeedsYouExplanationEntry[]
      hasMore: boolean
      anchorEmpty: boolean
      anchorAmbiguous: boolean
    }
    const normalizedExplanation = (rawEntries: unknown[]): NormalizedExplanation => {
      const lookup = questionAnchorIndex(rawEntries)
      if (lookup.ambiguous) {
        // An ambiguous text-only question must not silently fall through to the newest messages,
        // which may be after the question. Return an explicit empty state instead.
        return { entries: [], hasMore: false, anchorEmpty: false, anchorAmbiguous: true }
      }
      const anchored = needsYouExplanationEntries(rawEntries, limit, {
        ...(lookup.index !== undefined ? { beforeIndex: lookup.index } : {}),
        speakerContext,
      })
      // If a matching question anchor exists but there are no assistant explanations before it,
      // return an empty explanation. Never fall back past the anchor into post-answer messages.
      return {
        ...anchored,
        anchorEmpty: lookup.index !== undefined && anchored.entries.length === 0,
        anchorAmbiguous: false,
      }
    }
    // When the caller asks for the structured orchestrator brief, back the explanation and the brief
    // with ONE agentRead window: first read 60, then (if the CLI truncates and we still lack a real
    // owner boundary / reply burst) widen once to the 100 cap. Never a second parallel read.
    const wantBrief = source === 'orchestrator' && includeOrchestratorBrief
    const resolveBotName = botNameForId(botIdForChat(rootChatId))
    let readLimited = false
    const briefOf = (entries: unknown[]): OrchestratorBrief =>
      extractOrchestratorBrief(entries, speakerContext, {
        includeEarlier,
        ...(earlierBeforeIndex !== undefined ? { earlierBeforeIndex } : {}),
        ...(earlierBeforeAnchor !== undefined ? { earlierBeforeAnchor } : {}),
        ...(earlierLimit !== undefined ? { earlierLimit } : {}),
        ...(resolveBotName ? { botName: resolveBotName } : {}),
        closed: info.closed === true,
        windowLimited: readLimited,
      })
    const briefLoadFailure = (message: string): OrchestratorBrief => ({
      ...(resolveBotName ? { botName: resolveBotName } : {}),
      latestBurst: [],
      waitingForReply: false,
      hasMoreEarlier: false,
      windowLimited: false,
      closed: info.closed === true,
      loadError: message,
    })
    let fetchLimit = wantBrief ? 60 : Math.min(100, Math.max(limit * 4, 40))
    let read = await client.agentRead(sourceChatId, fetchLimit)
    let briefReadError: string | undefined
    // Scene A (open answerable forms) degrades the brief to an inline loadError instead of failing
    // the whole context call with 502; scene B (delivery summary) keeps the strict 502 semantics.
    // Mirror the drawer/mobile card filter: open needs-you Items (or missing status, legacy) and
    // standalone open stored decisions count; done/cancelled items with historical questions do not.
    const normalizedAnswerStatus = (status: unknown): string =>
      String(status ?? '').trim().toLowerCase().replace(/-/g, '_')
    const hasOpenAnswerableForm =
      responseItems.some((item) => {
        const status = normalizedAnswerStatus(item.status)
        return status.length === 0 || status === 'needs_you'
      }) ||
      decisionAssignment.unmatched.some((decision) => {
        const status = normalizedAnswerStatus(decision.status)
        if (status.length > 0 && status !== 'open') return false
        const id = typeof decision.decisionId === 'string' ? decision.decisionId.trim() : ''
        const ask = typeof decision.ask === 'string' ? decision.ask.trim() : ''
        return id.length > 0 && ask.length > 0
      }) ||
      (responseItems.length === 0 &&
        decisionAssignment.unmatched.length === 0 &&
        ((typeof question?.text === 'string' && question.text.trim().length > 0) ||
          (question?.decisions?.length ?? 0) > 0 ||
          Boolean(
            (normalizedTarget && normalizedTarget.number > 0) ||
              decisionIdParam ||
              targetDecision,
          )))
    const graceBriefFailure = wantBrief && hasOpenAnswerableForm
    if (!read?.ok) {
      const message = `读取会话消息失败：${read?.error ?? '未知错误'}`
      if (graceBriefFailure) briefReadError = message
      else throw new MobileHttpError(502, 'agent_read_failed', message)
    }
    readLimited = briefReadError === undefined && read?.limited === true
    let normalized = normalizedExplanation(briefReadError ? [] : read!.entries)
    let brief: OrchestratorBrief | undefined = wantBrief
      ? briefReadError
        ? briefLoadFailure(briefReadError)
        : briefOf(read!.entries)
      : undefined
    // Tool/system rows can eat most of the fetched page; if we still lack explanation entries (or a
    // readable brief) and the CLI reports more history, widen the read once to the CLI maximum.
    const briefNeedsWiden =
      wantBrief &&
      briefReadError === undefined &&
      (!hasRealOwnerBoundary(read!.entries, speakerContext) || brief!.latestBurst.length === 0)
    if (
      briefReadError === undefined &&
      readLimited &&
      fetchLimit < 100 &&
      (normalized.entries.length < limit || briefNeedsWiden)
    ) {
      fetchLimit = 100
      const widened = await client.agentRead(sourceChatId, fetchLimit)
      if (!widened?.ok) {
        const message = `读取会话消息失败：${widened?.error ?? '未知错误'}`
        if (graceBriefFailure) {
          briefReadError = message
          if (brief) brief = { ...brief, loadError: message }
        } else {
          throw new MobileHttpError(502, 'agent_read_failed', message)
        }
      } else {
        read = widened
        readLimited = read.limited === true
        normalized = normalizedExplanation(read.entries)
        if (wantBrief) brief = briefOf(read.entries)
      }
    }
    const entries = normalized.entries
    // `hasMore` is truthful only up to the CLI's real readable ceiling: below 100 there can be earlier
    // dialogue; once the caller asks for the full ceiling, no accessible page remains.
    const hasMore = atLimitCap ? false : normalized.hasMore || readLimited
    const fallbackParts: string[] = []
    if (targetDecision?.context?.trim()) fallbackParts.push(targetDecision.context.trim())
    if (briefReadError) fallbackParts.push('读取会话消息失败，无法展示最新说明')
    if (normalized.anchorEmpty) {
      fallbackParts.push('该提问之前的可读解释为空')
    }
    if (normalized.anchorAmbiguous) {
      fallbackParts.push('同名提问存在歧义，无法确定解释范围')
    }
    if (readLimited && fetchLimit >= 100 && entries.length < limit) {
      fallbackParts.push('更早的对话已达读取上限，无法继续展开')
    }
    const fallbackContext = fallbackParts.length > 0 ? fallbackParts.join('；') : undefined
    // Core summary: prefer the stored decision's context when a single decision is targeted, then a
    // question gist that differs from the question text once whitespace is normalised. A merged
    // multi-decision item never borrows one sub-question's context.
    const normalizeSummary = (value: string): string => value.replace(/\s+/g, ' ').trim()
    let coreSummary: string | undefined
    if (!multiTargetWithoutExplicit && targetDecision?.context?.trim()) {
      coreSummary = targetDecision.context.trim()
    } else {
      const gist =
        question && 'gist' in question && typeof question.gist === 'string' ? question.gist.trim() : ''
      if (multiTargetWithoutExplicit) {
        if (targetItem && gist.length > 0 && distinctItemGist(targetItem)) coreSummary = gist
      } else if (gist.length > 0 && normalizeSummary(gist) !== normalizeSummary(questionText)) {
        coreSummary = gist
      }
    }
    // Source chain: the downstream originator and the root relay bot, deduped to one hop when they
    // are the same chat. Omitted when there is no resolvable originator (single-party direct raise)
    // or when a merged item's decisions come from multiple different target chats.
    const buildSourceChain = (): NeedsYouSourceHop[] | undefined => {
      if (topLevelCrossSource) return undefined
      const rawOriginChatId =
        downstreamChatId ?? targetDecision?.targetChatId ?? targetItemDecisions[0]?.targetChatId ?? null
      const originChatId = rawOriginChatId
        ? (normalizeSessionId(rawOriginChatId) ?? rawOriginChatId)
        : null
      if (!originChatId) return undefined
      const rootId = normalizeSessionId(rootChatId) ?? rootChatId
      const originBotId = botIdForChat(originChatId) ?? undefined
      const originName =
        botNameForId(originBotId) ?? targetDecision?.targetBot ?? targetItemDecisions[0]?.targetBot ?? undefined
      const hops: NeedsYouSourceHop[] = [
        {
          role: 'originator',
          kind: 'bot',
          ...(originName ? { botName: originName } : {}),
          ...(originBotId ? { botId: originBotId } : {}),
          chatId: originChatId,
        },
      ]
      if (rootId && rootId !== originChatId) {
        const relayBotId = botIdForChat(rootId) ?? undefined
        const relayName = botNameForId(relayBotId) ?? undefined
        hops.push({
          role: 'relay',
          kind: 'bot',
          ...(relayName ? { botName: relayName } : {}),
          ...(relayBotId ? { botId: relayBotId } : {}),
          chatId: rootId,
        })
      }
      return hops
    }
    const sourceChain = buildSourceChain()
    return {
      chatId: visibleChatId,
      closed: info.closed,
      ...(normalizedTarget && normalizedTarget.number > 0 ? { itemNumber: normalizedTarget.number } : {}),
      ...(normalizedTarget && normalizedTarget.version > 0 ? { itemVersion: normalizedTarget.version } : {}),
      ...(decisionIdParam || targetDecision ? { decisionId: decisionIdParam ?? targetDecision?.decisionId } : {}),
      ...(responseItems.length > 0 ? { items: responseItems } : {}),
      storedDecisions: decisionAssignment.unmatched.map((decision) => normalizeStoredDecision(decision)),
      ...(brief ? { orchestratorBrief: brief } : {}),
      question: {
        text: questionText,
        ...(question && 'gist' in question && typeof question.gist === 'string' && question.gist.length > 0
          ? { gist: question.gist }
          : {}),
        decisions: question?.decisions ?? [],
        imageCount: question?.imageCount ?? 0,
      },
      explanation: {
        source,
        sourceChatId,
        ...(botNameForId(botIdForChat(sourceChatId)) ? { sourceBotName: botNameForId(botIdForChat(sourceChatId)) } : {}),
        entries,
        hasMore,
        ...(fallbackContext ? { fallbackContext } : {}),
        ...(coreSummary ? { coreSummary } : {}),
        ...(sourceChain ? { sourceChain } : {}),
      },
      ...(downstreamChatId ? { downstreamChatId } : {}),
      ...(botNameForId(botIdForChat(downstreamChatId ?? '')) ? { downstreamBotName: botNameForId(botIdForChat(downstreamChatId ?? '')) } : {}),
    }
  }

  const TRANSCRIPT_RATE_WINDOW_MS = 10_000
  const TRANSCRIPT_RATE_MAX = 20
  const TRANSCRIPT_MAX_IN_FLIGHT = 2
  const transcriptRequestTimes: number[] = []
  let transcriptInFlight = 0

  /**
   * Owner chats for a worker without `workerDetail`: only bindings/worktrees that can be tied to
   * this dispatch's own workspace/work-row are trusted. Never fall back to every active binding.
   */
  const workerOwnerChatsWithoutDetail = (
    snapshot: Snapshot,
    dispatchId: string,
    rawWorker: RawWorker | undefined,
    workRow: RawWork | undefined,
  ): string[] => {
    const refs = new Set<string>()
    const addRef = (value: string | null | undefined): void => {
      if (typeof value === 'string' && value.trim().length >= 3) refs.add(value.trim().toLowerCase())
    }
    addRef(dispatchId)
    addRef(rawWorker?.taskId)
    addRef(workRow?.id)
    addRef(rawWorker?.workspace)
    addRef(workRow?.workspace)
    const workspaceParts = [rawWorker?.workspace, workRow?.workspace]
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .flatMap((value) => value.split('::').map((part) => part.trim()))
      .filter((part) => part.length >= 3)
    for (const part of workspaceParts) addRef(part)
    const chats: string[] = []
    for (const binding of lastBindings) {
      const status = String(binding.status ?? '').trim().toLowerCase()
      if (status === 'released' || status === 'closed' || status === 'archived') continue
      const haystack = [
        binding.targetChatId,
        binding.targetAddress,
        binding.note,
        binding.subject,
        binding.currentAction,
        binding.roleTopic,
      ]
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
        .join(' ')
        .toLowerCase()
      if (![...refs].some((ref) => haystack.includes(ref))) continue
      const chatId = normalizeSessionId(binding.targetChatId)
      if (chatId) chats.push(chatId)
    }
    for (const node of snapshot.tree?.nodes ?? []) {
      for (const worktree of node.worktrees) {
        const path = normalizePathForCompare(worktree.path)
        if (!path || !workspaceParts.some((part) => normalizePathForCompare(part) === path)) continue
        const chatId = normalizeSessionId(worktree.chatId)
        if (chatId) chats.push(chatId)
      }
    }
    return [...new Set(chats)]
  }

  const isKnownBoardWorker = (snapshot: Snapshot | null, dispatchId: string): boolean => {
    if (!snapshot) return false
    // The allowed set is only what this board currently renders. Worker caches stay un-trimmed (a
    // just-finished worker leaves the 15s card quickly), but admit them only when cross-checked
    // against a current board chat/worktree — never the whole `lastChatsByBot` of a visible bot.
    const visibleChats = new Map<string, string | null>()
    const normalizeBotForChat = (botId: string | null | undefined): string | null =>
      typeof botId === 'string' && botId.trim().length > 0 ? botId.trim().toLowerCase() : null
    const addChat = (chatId: string | null | undefined, botId: string | null | undefined): void => {
      const normalized = normalizeSessionId(chatId)
      if (normalized) visibleChats.set(normalized, normalizeBotForChat(botId))
    }
    const visibleWorktrees = new Set<string>()
    const boardRootChats = new Set<string>()
    const visibleWorktreeChats = new Set<string>()
    for (const card of snapshot.cards) {
      const rootChat = normalizeSessionId(card.orchestratorChatId)
      if (rootChat) boardRootChats.add(rootChat)
      addChat(card.orchestratorChatId, card.orchestratorBotId)
      for (const participant of card.participants) addChat(participant.chatId, participant.botId)
      for (const worker of card.workers) addChat(worker.chatId, null)
      for (const node of card.embeddedNodes) {
        addChat(node.focusTarget?.chatId, node.focusTarget?.botId)
        if (node.worktreePath) visibleWorktrees.add(normalizePathForCompare(node.worktreePath))
      }
    }
    for (const node of snapshot.tree?.nodes ?? []) {
      if (node.depth === 0) {
        const rootChat = normalizeSessionId(node.chatId)
        if (rootChat) boardRootChats.add(rootChat)
      }
      addChat(node.chatId, node.botId)
      for (const worker of node.workers) addChat(worker.chatId, node.botId)
      for (const worktree of node.worktrees) {
        if (worktree.chatId) {
          addChat(worktree.chatId, node.botId)
          const worktreeChat = normalizeSessionId(worktree.chatId)
          if (worktreeChat) visibleWorktreeChats.add(worktreeChat)
        }
        if (worktree.path) visibleWorktrees.add(normalizePathForCompare(worktree.path))
      }
    }
    // Only a live binding whose session is a current board root (or whose target is a visible
    // worktree chat) may bridge a closed/orphan chat into the whitelist. Released/closed/stale or
    // cross-board bindings must never widen it.
    for (const binding of lastBindings) {
      const status = String(binding.status ?? '').trim().toLowerCase()
      if (status === 'released' || status === 'closed' || status === 'archived') continue
      const sessionId = normalizeSessionId(binding.sessionId)
      const targetId = normalizeSessionId(binding.targetChatId)
      const rootedOnBoard = Boolean(sessionId && boardRootChats.has(sessionId))
      const rootedOnWorktree = Boolean(
        (sessionId && visibleWorktreeChats.has(sessionId)) ||
          (targetId && visibleWorktreeChats.has(targetId)),
      )
      if (!rootedOnBoard && !rootedOnWorktree) continue
      if (sessionId && rootedOnBoard && targetId) addChat(targetId, null)
      else if (targetId && rootedOnWorktree && sessionId) addChat(sessionId, null)
    }
    const rawWorker = lastWorkers.find((worker) => worker.dispatchId === dispatchId)
    const detail = lastWorkerDetails[dispatchId]
    const workEntry = Object.entries(lastWorkByBot).find(([, rows]) =>
      rows.some((row) => row.dispatchId === dispatchId),
    )
    const workRow = workEntry?.[1].find((row) => row.dispatchId === dispatchId)
    if (!rawWorker && !detail && !workRow) return false
    const detailOwnerChat = normalizeSessionId(workerTerminalSessionId(detail))
    const ownerChatCandidates = (
      detailOwnerChat
        ? [detailOwnerChat]
        : workerOwnerChatsWithoutDetail(snapshot, dispatchId, rawWorker, workRow)
    ).filter((value): value is string => Boolean(value))
    if (ownerChatCandidates.some((chatId) => visibleChats.has(chatId))) return true
    const workspace =
      rawWorker?.workspace ??
      workRow?.workspace ??
      detail?.worker?.worktreeId ??
      detail?.terminalResource?.worktreeId ??
      detail?.worker?.startOptions?.resolvedWorktreeId ??
      null
    if (workspace) {
      const workspaceParts = workspace
        .split('::')
        .map((part) => part.trim())
        .filter(Boolean)
      // Worktree membership is by normalized path (or a chat id), never a generic branch name.
      if (workspaceParts.some((part) => visibleWorktrees.has(normalizePathForCompare(part)))) {
        return true
      }
      if (workspaceParts.some((part) => visibleChats.has(normalizeSessionId(part) ?? ''))) return true
    }
    // A worker still attached to a live card/tree node is visible even if caches lag.
    for (const card of snapshot.cards) {
      if (card.workers.some((worker) => worker.dispatchId === dispatchId)) return true
      if (card.embeddedNodes.some((node) => node.kind === 'worker' && node.nodeId === `worker:${dispatchId}`)) {
        return true
      }
    }
    for (const node of snapshot.tree?.nodes ?? []) {
      if (node.workers.some((worker) => worker.dispatchId === dispatchId)) return true
    }
    return false
  }

  // Approval ids live only in this process memory (never Snapshot / storage). The maps only help a
  // deny action verify which Worker owns a currently pending approval and never persist anything.
  const APPROVAL_CACHE_TTL_MS = 5_000
  const APPROVAL_INDEX_LIMIT = 120
  const APPROVAL_CACHE_LIMIT = 120
  const DENIED_APPROVAL_LIMIT = 200
  const approvalDispatchIndex = new Map<string, { dispatchId: string; at: number }>()
  const workerApprovalCache = new Map<string, { approvalId: string | null; at: number }>()
  const deniedApprovalIds = new Map<string, number>()
  const denyApprovalInFlight = new Set<string>()
  const isDeniedApproval = (approvalId: string): boolean => deniedApprovalIds.has(approvalId)
  const markDeniedApproval = (approvalId: string): void => {
    deniedApprovalIds.delete(approvalId)
    deniedApprovalIds.set(approvalId, now())
    while (deniedApprovalIds.size > DENIED_APPROVAL_LIMIT) {
      const oldest = deniedApprovalIds.keys().next().value as string | undefined
      if (oldest === undefined) break
      deniedApprovalIds.delete(oldest)
    }
  }
  const pruneApprovalCaches = (): void => {
    const current = now()
    for (const [approvalId, entry] of approvalDispatchIndex) {
      if (current - entry.at > APPROVAL_CACHE_TTL_MS) approvalDispatchIndex.delete(approvalId)
    }
    for (const [dispatchId, entry] of workerApprovalCache) {
      if (current - entry.at > APPROVAL_CACHE_TTL_MS) workerApprovalCache.delete(dispatchId)
    }
  }
  const lookupApprovalDispatchIndex = (approvalId: string): string | null => {
    const entry = approvalDispatchIndex.get(approvalId)
    if (!entry) return null
    if (now() - entry.at > APPROVAL_CACHE_TTL_MS) {
      approvalDispatchIndex.delete(approvalId)
      return null
    }
    return entry.dispatchId
  }
  const rememberApprovalMapping = (dispatchId: string, approvalId: string | null, _source?: string): string | null => {
    pruneApprovalCaches()
    const previous = workerApprovalCache.get(dispatchId)?.approvalId ?? null
    const effectiveApprovalId = approvalId && !isDeniedApproval(approvalId) ? approvalId : null
    if (previous && previous !== effectiveApprovalId) approvalDispatchIndex.delete(previous)
    workerApprovalCache.delete(dispatchId)
    workerApprovalCache.set(dispatchId, { approvalId: effectiveApprovalId, at: now() })
    while (workerApprovalCache.size > APPROVAL_CACHE_LIMIT) {
      const oldest = workerApprovalCache.keys().next().value as string | undefined
      if (oldest === undefined) break
      workerApprovalCache.delete(oldest)
    }
    if (effectiveApprovalId) {
      // Two-way invalidation: a new pending id retires every reverse-index row for the old id on this
      // dispatch (including rows left behind after a cache eviction).
      for (const [candidate, entry] of [...approvalDispatchIndex]) {
        if (entry.dispatchId === dispatchId && candidate !== effectiveApprovalId) {
          approvalDispatchIndex.delete(candidate)
        }
      }
      approvalDispatchIndex.delete(effectiveApprovalId)
      approvalDispatchIndex.set(effectiveApprovalId, { dispatchId, at: now() })
      while (approvalDispatchIndex.size > APPROVAL_INDEX_LIMIT) {
        const oldest = approvalDispatchIndex.keys().next().value as string | undefined
        if (oldest === undefined) break
        approvalDispatchIndex.delete(oldest)
      }
    } else {
      for (const [candidate, entry] of [...approvalDispatchIndex]) {
        if (entry.dispatchId === dispatchId) approvalDispatchIndex.delete(candidate)
      }
    }
    return effectiveApprovalId
  }
  const forgetApproval = (dispatchId: string, approvalId: string): void => {
    markDeniedApproval(approvalId)
    approvalDispatchIndex.delete(approvalId)
    // Invalidate both the dispatch cache and any reverse index entry; the tombstone above prevents
    // a stale open inbox/transcript record from resurrecting the just-denied approval.
    workerApprovalCache.delete(dispatchId)
  }
  type StructuredApproval = {
    approvalId: string
    state: 'open' | 'closed'
    dispatchId: string | null
  }
  type ApprovalCollection = { entries: StructuredApproval[]; invalid: boolean; incomplete?: boolean }
  const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  const approvalOwnerValuesOfRecord = (record: Record<string, unknown>): string[] => {
    const values: string[] = []
    const push = (value: unknown): void => {
      if (typeof value === 'string' && value.trim().length > 0) values.push(value.trim())
    }
    push(record.dispatchId)
    push(record.dispatch_id)
    const worker = isPlainRecord(record.worker) ? record.worker : null
    push(worker?.dispatchId)
    push(worker?.dispatch_id)
    const dispatch = isPlainRecord(record.dispatch) ? record.dispatch : null
    push(dispatch?.id)
    push(record.dispatch)
    return values
  }
  const recordOwnershipOf = (
    record: Record<string, unknown>,
    dispatchId: string,
  ): 'match' | 'mismatch' | 'missing' => {
    const values = approvalOwnerValuesOfRecord(record)
    if (values.length === 0) return 'missing'
    return values.some((value) => value !== dispatchId) ? 'mismatch' : 'match'
  }
  const MAX_APPROVAL_CONTAINER_DEPTH = 3
  const approvalContainerRecords = (
    record: Record<string, unknown>,
    tracker: { depthExceeded: boolean } = { depthExceeded: false },
    depth = 0,
  ): Record<string, unknown>[] => {
    if (depth > MAX_APPROVAL_CONTAINER_DEPTH) {
      tracker.depthExceeded = true
      return []
    }
    const out: Record<string, unknown>[] = []
    const push = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (!isPlainRecord(item)) continue
          out.push(item)
          out.push(...approvalContainerRecords(item, tracker, depth + 1))
        }
      } else if (isPlainRecord(value)) {
        out.push(value)
        out.push(...approvalContainerRecords(value, tracker, depth + 1))
      }
    }
    for (const key of ['approval', 'pendingApproval', 'approvalRequest', 'permissionRequest']) {
      push(record[key])
    }
    for (const key of ['pendingApprovals', 'approvals']) {
      if (Array.isArray(record[key])) push(record[key])
    }
    return out
  }
  const approvalRecordHasEvidence = (
    record: Record<string, unknown>,
    tracker?: { depthExceeded: boolean },
  ): boolean => {
    const inspected = inspectApprovalRecord(record)
    if (inspected.approvalId || inspected.state === 'open') return true
    return approvalContainerRecords(record, tracker).some((container) => {
      const nested = inspectApprovalRecord(container)
      return Boolean(nested.approvalId) || nested.state === 'open'
    })
  }
  const collectApprovalRecords = (
    sources: { record: Record<string, unknown>; inheritedOwner: boolean }[],
    dispatchId: string,
  ): ApprovalCollection => {
    const entries: StructuredApproval[] = []
    let invalid = false
    const tracker = { depthExceeded: false }
    const pushRecord = (record: Record<string, unknown>, inheritedOwner: boolean): void => {
      const inspected = inspectApprovalRecord(record)
      const owner = recordOwnershipOf(record, dispatchId)
      if (owner === 'mismatch') {
        if (approvalRecordHasEvidence(record, tracker)) invalid = true
        return
      }
      if (inspected.state === 'unknown' || !inspected.approvalId) return
      if (inspected.state === 'closed') {
        entries.push({
          approvalId: inspected.approvalId,
          state: 'closed',
          dispatchId: owner === 'match' ? dispatchId : null,
        })
        return
      }
      const owned = owner === 'match' || inheritedOwner
      if (!owned) return
      entries.push({ approvalId: inspected.approvalId, state: inspected.state, dispatchId })
    }
    for (const source of sources) {
      const sourceOwner = recordOwnershipOf(source.record, dispatchId)
      if (sourceOwner === 'mismatch') {
        if (approvalRecordHasEvidence(source.record, tracker)) invalid = true
        continue
      }
      pushRecord(source.record, source.inheritedOwner)
      const sourceOwned = source.inheritedOwner || sourceOwner === 'match'
      for (const container of approvalContainerRecords(source.record, tracker)) {
        pushRecord(container, sourceOwned)
      }
    }
    return { entries, invalid: invalid || tracker.depthExceeded }
  }
  const mergeApprovalCollections = (collections: ApprovalCollection[]): ApprovalCollection => ({
    entries: collections.flatMap((collection) => collection.entries),
    invalid: collections.some((collection) => collection.invalid),
  })
  const parseStructuredPayload = (value: unknown): Record<string, unknown> | null => {
    if (isPlainRecord(value)) return value
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    if (!trimmed.startsWith('{') || trimmed.length > 120_000) return null
    try {
      const parsed = JSON.parse(trimmed) as unknown
      return isPlainRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  const escalationApprovalInfo = (message: RawInboxMessage): StructuredApproval | null => {
    if (!message || message.type !== 'escalation') return null
    const payload = parseStructuredPayload(message.payload)
    if (!payload) return null
    const nestedApproval = isPlainRecord(payload.approval) ? payload.approval : null
    const record = nestedApproval ?? (Object.prototype.hasOwnProperty.call(payload, 'approvalId') ? payload : null)
    if (!record) return null
    const inspected = inspectApprovalRecord(record)
    if (inspected.state === 'unknown' || !inspected.approvalId) return null
    const owners = [...new Set([
      ...approvalOwnerValuesOfRecord(record),
      ...(nestedApproval ? approvalOwnerValuesOfRecord(payload) : []),
    ])]
    if (owners.length > 1) return null
    return { approvalId: inspected.approvalId, state: inspected.state, dispatchId: owners[0] ?? null }
  }
  const escalationEntriesOf = (inbox: RawInboxMessage[]): StructuredApproval[] =>
    inbox
      .map((message) => escalationApprovalInfo(message))
      .filter((entry): entry is StructuredApproval => Boolean(entry))
  const pickOpenApprovalId = (entries: StructuredApproval[], dispatchId?: string): string | null => {
    const scoped = dispatchId ? entries.filter((entry) => entry.dispatchId === dispatchId) : entries
    // Closed evidence vetoes the same approvalId even when the close record did not repeat dispatchId.
    const closedIds = new Set(entries.filter((entry) => entry.state === 'closed').map((entry) => entry.approvalId))
    for (let index = scoped.length - 1; index >= 0; index -= 1) {
      const entry = scoped[index]
      if (!entry || entry.state !== 'open') continue
      if (closedIds.has(entry.approvalId) || isDeniedApproval(entry.approvalId)) continue
      if (dispatchId && entry.dispatchId !== dispatchId) continue
      return entry.approvalId
    }
    return null
  }
  const workerShowApprovalEntries = (detail: RawWorkerShow | null | undefined, dispatchId: string): ApprovalCollection => {
    if (!isPlainRecord(detail)) return { entries: [], invalid: true }
    const record = detail as unknown as Record<string, unknown>
    const detailOwner = recordOwnershipOf(record, dispatchId)
    if (detailOwner === 'mismatch') return { entries: [], invalid: true }
    const observation = isPlainRecord(record.observation) ? record.observation : null
    if (isPlainRecord(observation) && recordOwnershipOf(observation, dispatchId) === 'mismatch') {
      return { entries: [], invalid: true }
    }
    if (observation && (observation.exactWorker === false || observation.addressable === false)) {
      return { entries: [], invalid: true }
    }
    const worker = isPlainRecord(record.worker) ? record.worker : null
    if (worker && recordOwnershipOf(worker, dispatchId) === 'mismatch') return { entries: [], invalid: true }
    const agentWait = observation && isPlainRecord(observation.agentWait) ? observation.agentWait : null
    const outerOwned =
      detailOwner === 'match' ||
      (observation ? recordOwnershipOf(observation, dispatchId) === 'match' : false) ||
      (worker ? recordOwnershipOf(worker, dispatchId) === 'match' : false)
    const sources: { record: Record<string, unknown>; inheritedOwner: boolean }[] = [
      { record, inheritedOwner: outerOwned },
    ]
    if (observation) sources.push({ record: observation, inheritedOwner: outerOwned })
    if (worker) sources.push({ record: worker, inheritedOwner: outerOwned })
    if (agentWait) {
      if (recordOwnershipOf(agentWait, dispatchId) === 'mismatch') return { entries: [], invalid: true }
      const agentWaitOwned = outerOwned || recordOwnershipOf(agentWait, dispatchId) === 'match'
      sources.push({ record: agentWait, inheritedOwner: agentWaitOwned })
      const nestedWait = isPlainRecord(agentWait.agentWait) ? agentWait.agentWait : null
      if (nestedWait) {
        if (recordOwnershipOf(nestedWait, dispatchId) === 'mismatch') return { entries: [], invalid: true }
        sources.push({ record: nestedWait, inheritedOwner: agentWaitOwned })
      }
    }
    return collectApprovalRecords(sources, dispatchId)
  }
  const workerReadEvidenceIncomplete = (read: WorkerReadResult): boolean =>
    read.approvalEvidenceIncomplete === true ||
    read.truncated === true ||
    (typeof read.nextCursor === 'string' && read.nextCursor.trim().length > 0)
  const workerReadApprovalEntries = (
    read: WorkerReadResult | null | undefined,
    dispatchId: string,
  ): ApprovalCollection => {
    if (!isPlainRecord(read)) return { entries: [], invalid: false, incomplete: false }
    const normalized = read as unknown as Record<string, unknown>
    const evidence = (read as WorkerReadResult).approvalEvidence
    const incomplete = workerReadEvidenceIncomplete(read as WorkerReadResult)
    const tracker = { depthExceeded: false }
    const root = evidence ? evidence.root ?? {} : normalized
    const rootOwner = recordOwnershipOf(root, dispatchId)
    if (rootOwner === 'mismatch') return { entries: [], invalid: true, incomplete }
    const entries: StructuredApproval[] = []
    let invalid = false
    const pushDirect = (record: Record<string, unknown>, inheritedOwner: boolean): void => {
      const inspected = inspectApprovalRecord(record)
      const owner = recordOwnershipOf(record, dispatchId)
      if (owner === 'mismatch') {
        if (approvalRecordHasEvidence(record, tracker)) invalid = true
        return
      }
      if (inspected.state === 'unknown' || !inspected.approvalId) return
      if (inspected.state === 'closed') {
        entries.push({
          approvalId: inspected.approvalId,
          state: 'closed',
          dispatchId: owner === 'match' ? dispatchId : null,
        })
        return
      }
      if (owner !== 'match' && !inheritedOwner) return
      entries.push({ approvalId: inspected.approvalId, state: inspected.state, dispatchId })
    }
    pushDirect(root, rootOwner === 'match')
    for (const container of approvalContainerRecords(root, tracker)) pushDirect(container, true)
    const rawEntries: unknown[] = evidence
      ? evidence.entries
      : Array.isArray(read.entries)
        ? read.entries
        : []
    for (let index = rawEntries.length - 1; index >= 0; index -= 1) {
      const entry = rawEntries[index]
      if (!isPlainRecord(entry)) continue
      const item = entry as Record<string, unknown>
      const owner = recordOwnershipOf(item, dispatchId)
      if (owner === 'mismatch') {
        if (approvalRecordHasEvidence(item, tracker)) invalid = true
        continue
      }
      const inheritedOwner = owner === 'match' || rootOwner !== 'mismatch'
      pushDirect(item, inheritedOwner)
      for (const container of approvalContainerRecords(item, tracker)) pushDirect(container, inheritedOwner)
      if (!evidence && parsedTranscriptEntries.has(entry)) {
        const parsed = normalizeApprovalId(item.approvalId)
        if (parsed && owner !== 'mismatch' && inheritedOwner) {
          entries.push({ approvalId: parsed, state: 'open', dispatchId })
        }
      }
    }
    return { entries, invalid, incomplete: incomplete || tracker.depthExceeded }
  }
  const workerShowLiveState = (detail: RawWorkerShow | null | undefined): 'waiting' | 'blocked' | 'working' | 'settled' | null => {
    if (!isPlainRecord(detail)) return null
    const record = detail as unknown as Record<string, unknown>
    const dispatch = isPlainRecord(record.dispatch) ? record.dispatch : null
    const worker = isPlainRecord(record.worker) ? record.worker : null
    const rawStates = [dispatch?.status, worker?.state]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map((value) => value.trim().toLowerCase())
    if (rawStates.length === 0) return null
    const settled = new Set(['succeeded', 'failed', 'stopped', 'abandoned', 'completed', 'done', 'cancelled', 'canceled', 'error'])
    if (rawStates.some((state) => settled.has(state))) return 'settled'
    if (rawStates.some((state) => state === 'waiting')) return 'waiting'
    if (rawStates.some((state) => state === 'blocked' || state === 'permission')) return 'blocked'
    return 'working'
  }
  const workerReadLiveState = (read: WorkerReadResult | null | undefined): 'waiting' | 'blocked' | 'working' | 'settled' | null => {
    const raw = read && typeof read.state === 'string' ? read.state.trim().toLowerCase() : ''
    if (!raw) return null
    if (raw === 'waiting') return 'waiting'
    if (raw === 'blocked' || raw === 'permission') return 'blocked'
    if (raw === 'working' || raw === 'running' || raw === 'ready' || raw === 'active' || raw === 'in_progress') return 'working'
    if (raw === 'succeeded' || raw === 'failed' || raw === 'stopped' || raw === 'abandoned' || raw === 'done' || raw === 'completed') return 'settled'
    return 'working'
  }
  const readFreshApprovalSources = async (
    dispatchId?: string,
  ): Promise<{
    detail: RawWorkerShow | null
    detailOk: boolean
    inbox: RawInboxMessage[]
    inboxOk: boolean
  }> => {
    const client = getCli()
    let detail: RawWorkerShow | null = null
    let detailOk = false
    if (dispatchId && typeof client.orchestrationWorkerShow === 'function') {
      try {
        const freshDetail = await client.orchestrationWorkerShow(dispatchId)
        if (isPlainRecord(freshDetail)) {
          detail = freshDetail as unknown as RawWorkerShow
          detailOk = true
        }
      } catch {
        detail = null
        detailOk = false
      }
    }
    let inbox: RawInboxMessage[] = []
    let inboxOk = true
    if (typeof client.orchestrationInbox === 'function') {
      try {
        const freshInbox = await client.orchestrationInbox(60)
        if (Array.isArray(freshInbox)) inbox = freshInbox as RawInboxMessage[]
        else inboxOk = false
        // A CLI parse failure returns an empty array while flipping probeFailures().inbox.
        if (client.probeFailures?.().inbox === true) inboxOk = false
      } catch {
        inbox = []
        inboxOk = false
      }
    }
    return { detail, detailOk, inbox, inboxOk }
  }
  const lookupWorkerApproval = async (dispatchId: string, force = false): Promise<string | null> => {
    pruneApprovalCaches()
    const id = dispatchId.trim()
    const cached = workerApprovalCache.get(id)
    if (!force && cached && now() - cached.at <= APPROVAL_CACHE_TTL_MS) return cached.approvalId
    const fresh = await readFreshApprovalSources(id)
    const collected: StructuredApproval[] = []
    if (fresh.detail) {
      const fromDetail = workerShowApprovalEntries(fresh.detail, id)
      if (fromDetail.invalid) return rememberApprovalMapping(id, null)
      collected.push(...fromDetail.entries)
    }
    if (fresh.inboxOk) {
      collected.push(...escalationEntriesOf(fresh.inbox).filter((entry) => entry.dispatchId === id))
    }
    let fromInboxOrDetail = pickOpenApprovalId(collected, id)
    if (fromInboxOrDetail) return rememberApprovalMapping(id, fromInboxOrDetail)
    let read: WorkerReadResult | null = null
    try {
      read = await workerReadFn({ dispatchId: id, limit: 20 })
    } catch {
      read = null
    }
    if (read && read.ok) {
      const fromRead = workerReadApprovalEntries(read, id)
      if (fromRead.invalid || fromRead.incomplete) return rememberApprovalMapping(id, null)
      collected.push(...fromRead.entries)
      fromInboxOrDetail = pickOpenApprovalId(collected, id)
      if (fromInboxOrDetail) return rememberApprovalMapping(id, fromInboxOrDetail)
    }
    return rememberApprovalMapping(id, null)
  }
  const resolveDispatchForApproval = async (approvalId: string): Promise<string | null> => {
    if (isDeniedApproval(approvalId)) return null
    const indexed = lookupApprovalDispatchIndex(approvalId)
    if (indexed) return indexed
    const fresh = await readFreshApprovalSources()
    if (fresh.inboxOk) {
      const entries = escalationEntriesOf(fresh.inbox)
      if (entries.some((entry) => entry.approvalId === approvalId && entry.state === 'closed')) return null
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index]
        if (!entry || entry.approvalId !== approvalId || entry.state !== 'open') continue
        if (entry.dispatchId) return entry.dispatchId
      }
    }
    const candidates = [
      ...lastWorkers.map((worker) => worker.dispatchId),
      ...Object.keys(lastWorkerDetails),
    ]
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .filter((id, index, all) => all.indexOf(id) === index)
      .slice(0, 12)
    for (const dispatchId of candidates) {
      const found = await lookupWorkerApproval(dispatchId, true)
      if (found === approvalId) return dispatchId
    }
    return null
  }
  const verifyPendingApproval = async (
    dispatchId: string,
    approvalId: string,
  ): Promise<'ok' | 'rejected' | 'incomplete'> => {
    if (isDeniedApproval(approvalId)) return 'rejected'
    // A failed inbox probe can return [] while hiding a closed/foreign approval; fail closed before
    // reading any further source so the deny CLI is never invoked on unprovable state.
    if (getCli().probeFailures?.().inbox === true) return 'rejected'
    // Deny is a mutation: read fresh local sources only. Never reuse or write shared lastInbox /
    // lastWorkerDetails, and reject whenever live state, ownership or pending proof is missing.
    const fresh = await readFreshApprovalSources(dispatchId)
    if (!fresh.detailOk || !fresh.detail) return 'rejected'
    if (!fresh.inboxOk) return 'rejected'
    const showState = workerShowLiveState(fresh.detail)
    if (showState === 'settled' || showState === 'working') return 'rejected'
    const detailCollection = workerShowApprovalEntries(fresh.detail, dispatchId)
    if (detailCollection.invalid) return 'rejected'
    let read: WorkerReadResult | null = null
    try {
      read = await workerReadFn({ dispatchId, limit: 20 })
    } catch {
      read = null
    }
    if (!read || read.ok !== true) return 'rejected'
    if (workerReadEvidenceIncomplete(read)) return 'incomplete'
    const readState = workerReadLiveState(read)
    if (readState === 'settled' || readState === 'working') return 'rejected'
    if (!showState && !readState) return 'rejected'
    const readCollection = workerReadApprovalEntries(read, dispatchId)
    if (readCollection.invalid) return 'rejected'
    if (readCollection.incomplete) return 'incomplete'
    const inboxCollection: ApprovalCollection = {
      entries: escalationEntriesOf(fresh.inbox)
        .filter((entry) => entry.dispatchId === dispatchId && entry.state === 'open')
        .map((entry) => ({ ...entry, state: 'open' as const })),
      invalid: false,
    }
    const inboxClosedForId = escalationEntriesOf(fresh.inbox).some(
      (entry) => entry.approvalId === approvalId && entry.state === 'closed',
    )
    if (inboxClosedForId) return 'rejected'
    const allEntries = [
      ...detailCollection.entries,
      ...readCollection.entries,
      ...inboxCollection.entries,
    ]
    if (allEntries.some((entry) => entry.approvalId === approvalId && entry.state === 'closed')) return 'rejected'
    const openIds = new Set(allEntries.filter((entry) => entry.state === 'open').map((entry) => entry.approvalId))
    if (!openIds.has(approvalId)) return 'rejected'
    if ([...openIds].some((id) => id !== approvalId)) return 'rejected'
    return 'ok'
  }
  const getWorkerApprovalService = async (dispatchIdRaw: unknown): Promise<WorkerApprovalResponse & { status?: number }> => {
    const dispatchId = typeof dispatchIdRaw === 'string' ? dispatchIdRaw.trim() : ''
    if (!/^[A-Za-z0-9._-]{2,160}$/.test(dispatchId)) {
      return { ok: false, status: 400, error: 'invalid_dispatch', message: 'Worker 标识无效' }
    }
    const snapshot = lastSnapshot ?? (await currentSnapshot({ allowStale: false }))
    if (!isKnownBoardWorker(snapshot, dispatchId)) {
      return { ok: false, status: 404, error: 'worker_not_found', message: '找不到该 Worker 或当前看板无权查看' }
    }
    const approvalId = await lookupWorkerApproval(dispatchId)
    return { ok: true, dispatchId, approvalId: approvalId ?? null }
  }
  const denyWorkerApprovalService = async (rawInput: unknown): Promise<DenyWorkerApprovalResponse & { status?: number }> => {
    const parsed = parseApprovalDenyInput(rawInput)
    if (!parsed.ok) {
      return { ok: false, status: 400, error: 'invalid_approval_deny', message: parsed.error }
    }
    const input = parsed.value
    if (isDeniedApproval(input.approvalId)) {
      return {
        ok: false,
        status: 409,
        error: 'approval_not_open',
        message: '该权限请求已失效或不属于该 Worker，请刷新后重试',
      }
    }
    let dispatchId = input.dispatchId ?? null
    if (!dispatchId) {
      dispatchId = await resolveDispatchForApproval(input.approvalId)
      if (!dispatchId) {
        return { ok: false, status: 404, error: 'approval_not_found', message: '找不到该权限请求，请刷新后重试' }
      }
    }
    const snapshot = lastSnapshot ?? (await currentSnapshot({ allowStale: false }))
    if (!isKnownBoardWorker(snapshot, dispatchId)) {
      return { ok: false, status: 404, error: 'worker_not_found', message: '找不到该 Worker 或当前看板无权查看' }
    }
    const flightKey = `${dispatchId}:${input.approvalId}`
    if (denyApprovalInFlight.has(flightKey)) {
      return { ok: false, status: 409, error: 'deny_in_flight', message: '该权限请求正在处理中，请稍候' }
    }
    // Hold the in-flight lock across async verification AND the CLI call so two concurrent requests
    // can never both verify then invoke the deny CLI sequentially.
    denyApprovalInFlight.add(flightKey)
    try {
      if (isDeniedApproval(input.approvalId)) {
        return {
          ok: false,
          status: 409,
          error: 'approval_not_open',
          message: '该权限请求已失效或不属于该 Worker，请刷新后重试',
        }
      }
      const verified = await verifyPendingApproval(dispatchId, input.approvalId)
      if (verified !== 'ok') {
        return {
          ok: false,
          status: 409,
          error: 'approval_not_open',
          message:
            verified === 'incomplete'
              ? '审批证据不完整或已截断，请前往 Orca 窗口处理'
              : '该权限请求已失效或不属于该 Worker，请刷新后重试',
        }
      }
      const client = getCli()
      if (typeof client.orchestrationDeny !== 'function') {
        return { ok: false, status: 502, error: 'deny_unavailable', message: '当前 Orca 版本不支持拒绝权限请求' }
      }
      try {
        const result = await client.orchestrationDeny({
          dispatchId,
          promptId: input.approvalId,
          reason: input.reason,
        })
        if (!result.ok) {
          const safeError = sanitizeTranscriptText(result.error ?? '未知错误').text.trim() || '未知错误'
          return {
            ok: false,
            status: 502,
            error: 'deny_failed',
            message: `拒绝权限请求失败：${safeError}`,
          }
        }
        forgetApproval(dispatchId, input.approvalId)
        return {
          ok: true,
          dispatchId,
          approvalId: input.approvalId,
          message: '已拒绝本次权限请求并带原因续跑，Worker 未停止',
        }
      } catch (error) {
        const safeError = sanitizeTranscriptText(error instanceof Error ? error.message : String(error)).text.trim() || '未知错误'
        return { ok: false, status: 502, error: 'deny_failed', message: `拒绝权限请求失败：${safeError}` }
      }
    } finally {
      denyApprovalInFlight.delete(flightKey)
    }
  }

  /** The read-only mobile worker transcript service, backed by `orca orchestration worker-read`. */
  const workerTranscriptFor = async (
    dispatchId: string,
    limit: number,
  ): Promise<WorkerTranscriptResponse> => {
    const id = (dispatchId ?? '').trim()
    if (!/^[A-Za-z0-9._-]{2,160}$/.test(id)) {
      throw new MobileHttpError(400, 'invalid_dispatch', 'Worker 标识无效')
    }
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.trunc(limit)) : 20
    let counted = false
    try {
      const snapshot = lastSnapshot ?? (await currentSnapshot({ allowStale: false }))
      if (!isKnownBoardWorker(snapshot, id)) {
        throw new MobileHttpError(404, 'worker_not_found', '找不到该 Worker 或当前看板无权查看')
      }
      // Rate limiting happens only after the dispatch is known: an unknown id must not burn quota.
      const stamp = now()
      while (
        transcriptRequestTimes.length > 0 &&
        stamp - (transcriptRequestTimes[0] as number) > TRANSCRIPT_RATE_WINDOW_MS
      ) {
        transcriptRequestTimes.shift()
      }
      if (transcriptRequestTimes.length >= TRANSCRIPT_RATE_MAX) {
        throw new MobileHttpError(429, 'transcript_rate_limited', '请求过于频繁，请稍后再试')
      }
      if (transcriptInFlight >= TRANSCRIPT_MAX_IN_FLIGHT) {
        throw new MobileHttpError(429, 'transcript_busy', 'Worker 进展读取繁忙，请稍后再试')
      }
      transcriptRequestTimes.push(stamp)
      transcriptInFlight += 1
      counted = true
      const rawWorker = lastWorkers.find((worker) => worker.dispatchId === id)
      const detail = lastWorkerDetails[id]
      const work = Object.values(lastWorkByBot)
        .flatMap((rows) => rows)
        .find((row) => row.dispatchId === id)
      // Same owner candidates as the board-visibility check: a raw worker terminal is a
      // `structworker_…` handle, not a chat id, so a detail-less completed worker must be tied to a
      // binding/worktree via its own dispatch/workspace/work-row; otherwise there is no owner.
      const snapshotForOwner = lastSnapshot ?? (await currentSnapshot({ allowStale: false }))
      const workRowForOwner = work
      const detailOwnerChat = normalizeSessionId(workerTerminalSessionId(detail))
      const ownerChatCandidates = (
        detailOwnerChat
          ? [detailOwnerChat]
          : snapshotForOwner
            ? workerOwnerChatsWithoutDetail(snapshotForOwner, id, rawWorker, workRowForOwner)
            : []
      ).filter((value): value is string => Boolean(value))
      const ownerChatId = ownerChatCandidates[0] ?? undefined
      const ownerBotId = ownerChatId ? botIdForChat(ownerChatId) : null
      let read: WorkerReadResult | null = null
      try {
        read = await workerReadFn({ dispatchId: id, limit: safeLimit })
      } catch (error) {
        read = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (!read || read.ok !== true) {
        throw new MobileHttpError(
          502,
          'worker_read_failed',
          `读取 Worker 进展失败：${read?.error?.trim() || '未知错误，请稍后重试'}`,
        )
      }
      const rawEntries = Array.isArray(read.entries) ? read.entries : []
      const entries: WorkerTranscriptResponse['entries'] = []
      let totalChars = 0
      let truncated = read.truncated === true || Boolean(read.nextCursor)
      for (const raw of rawEntries) {
        const normalized =
          raw && typeof raw === 'object' && parsedTranscriptEntries.has(raw)
            ? { entry: raw as ParsedTranscriptEntry, truncated: false }
            : normalizeLegacyTranscriptEntry(raw)
        if (normalized.truncated) truncated = true
        const entry = normalized.entry
        if (!entry) continue
        const length = entry.kind === 'tool' ? (entry.label?.length ?? 0) : (entry.text?.length ?? 0)
        if (totalChars + length > MAX_TRANSCRIPT_TOTAL_CHARS) {
          truncated = true
          break
        }
        totalChars += length
        if (entry.approvalId) rememberApprovalMapping(id, entry.approvalId, 'worker-read')
        entries.push(entry)
      }
      const limitedEntries = entries.slice(0, safeLimit)
      if (entries.length > safeLimit) truncated = true
      const state = read.state
        ? normalizeWorkerState(read.state)
        : normalizeWorkerState(rawWorker?.state ?? detail?.dispatch?.status)
      const rawTitle = read.title ?? work?.title?.trim() ?? ''
      const sanitizedTitle = rawTitle ? sanitizeTranscriptText(rawTitle) : null
      let title = sanitizedTitle?.text ?? ''
      if (title.length > MAX_TRANSCRIPT_TITLE_CHARS) {
        title = title.slice(0, MAX_TRANSCRIPT_TITLE_CHARS)
        truncated = true
      }
      if (sanitizedTitle?.truncated) truncated = true
      const model = workerModelOf(detail)
      return {
        dispatchId: id,
        ...(title.length > 0 ? { title } : {}),
        ...(ownerBotId && botNameForId(ownerBotId) ? { ownerBotName: botNameForId(ownerBotId) } : {}),
        ...(ownerChatId ? { ownerChatId } : {}),
        status: {
          state,
          active: state === 'working' || state === 'waiting',
          ...(rawWorker?.startedAt ? { elapsedMs: Math.max(0, now() - rawWorker.startedAt) } : {}),
          ...(rawWorker?.agent ? { agent: rawWorker.agent } : {}),
          ...(model ? { model } : {}),
        },
        entries: limitedEntries,
        truncated,
      }
    } finally {
      if (counted) transcriptInFlight -= 1
    }
  }

  /** Raw bot-avatar bytes for the mobile `GET /api/avatar/:botId` endpoint (validated, no traversal). */
  const avatarBytesFor = (botIdRaw: string, ifNoneMatch: string | null, _fingerprintQuery?: string | null): {
    status: number
    contentType?: string
    etag?: string
    cacheControl?: string
    body?: Uint8Array
  } => {
    const botId = (botIdRaw ?? '').trim()
    if (botId.length === 0 || botId.includes('..') || /[\\/\0]/.test(botId) || !/^[A-Za-z0-9._-]{1,128}$/.test(botId)) {
      throw new MobileHttpError(400, 'invalid_bot_id', 'Bot 标识无效')
    }
    const known = (lastSnapshot?.bots ?? []).some((bot) => bot.id === botId)
    if (!known) throw new MobileHttpError(404, 'bot_not_found', '找不到该 Bot')
    const cached = avatarDataCache.get(botId)
    const parsedAvatar = parseImageAvatarDataUrl(cached?.dataUrl)
    if (!parsedAvatar) {
      throw new MobileHttpError(404, 'avatar_not_found', '该 Bot 没有可用的原始头像')
    }
    const { contentType, bytes } = parsedAvatar
    const fingerprint = (cached?.fingerprint ?? '').trim() || avatarFingerprint(cached?.dataUrl ?? '')
    if (fingerprint.length === 0) {
      throw new MobileHttpError(404, 'avatar_not_found', '该 Bot 没有可用的原始头像')
    }
    const etag = `"${fingerprint}"`
    const cacheControl = 'public, max-age=31536000, immutable'
    // `?v=<fp>` is only a cache-busting URL parameter; it must never by itself produce an empty 304.
    // Only a real If-None-Match condition (exact/weak ETag list or `*`) may answer 304.
    const ifNoneMatchTokens = (ifNoneMatch ?? '')
      .split(',')
      .map((part) => part.trim().replace(/^W\//i, '').replace(/^"|"$/g, ''))
      .filter((part) => part.length > 0)
    if (
      ifNoneMatchTokens.includes('*') ||
      ifNoneMatchTokens.includes(fingerprint)
    ) {
      return { status: 304, etag, cacheControl }
    }
    return { status: 200, contentType, etag, cacheControl, body: bytes }
  }

  /** The desktop needs-you submission, backed by the exact same shared CAS/idempotency service. */
  const answerNeedsYouDesktop = async (input: AnswerNeedsYouRequest): Promise<AnswerNeedsYouResponse> => {
    const parsed = parseSharedAnswerInput(input?.chatId, (input ?? {}) as unknown as Record<string, unknown>)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const outcome = await submitNeedsYouAnswer(parsed.value)
    if (outcome.ok) return { ok: true }
    return {
      ok: false,
      ...(outcome.conflict ? { conflict: outcome.conflict } : {}),
      error: outcome.error ?? '拍板提交失败，请稍后重试',
    }
  }

  /** The desktop batch submission, backed by the exact same shared CAS/idempotency service. */
  const answerNeedsYouBatchDesktop = async (
    input: AnswerNeedsYouBatchRequest,
  ): Promise<AnswerNeedsYouBatchResponse> => {
    const parsed = parseBatchInput(input?.chatId, (input ?? {}) as unknown as Record<string, unknown>)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const outcome = await submitNeedsYouBatchAnswer(parsed.value)
    if (outcome.ok) return { ok: true, sent: outcome.sent }
    return {
      ok: false,
      ...(outcome.conflict ? { conflict: outcome.conflict } : {}),
      ...(outcome.conflicts ? { conflicts: outcome.conflicts } : {}),
      error: outcome.error ?? '拍板提交失败，请稍后重试',
    }
  }

  const mobileWebHandlers = (): MobileWebHandlers => ({
    getSnapshot: (input) => mobileSnapshot(input),
    heartbeat: () => invoke('taskflow.heartbeat', undefined),
    getAvatar: (input) => invoke('taskflow.getAvatar', input),
    getAvatarBytes: (input) => avatarBytesFor(input.botId, input.ifNoneMatch, input.fingerprint),
    getWorkerTranscript: (input) => workerTranscriptFor(input.dispatchId, input.limit),
    getWorkerApproval: async (input) => {
      const result = await getWorkerApprovalService(input.dispatchId)
      if (!result.ok) {
        throw new MobileHttpError(
          result.status ?? 404,
          result.error ?? 'worker_not_found',
          result.message ?? '找不到该 Worker 或当前看板无权查看',
        )
      }
      return result
    },
    denyWorkerApproval: async (input) => {
      const body =
        input.body && typeof input.body === 'object' && !Array.isArray(input.body)
          ? (input.body as Record<string, unknown>)
          : {}
      const result = await denyWorkerApprovalService({
        ...body,
        ...(input.dispatchId ? { dispatchId: input.dispatchId } : {}),
      })
      if (!result.ok) {
        throw new MobileHttpError(
          result.status ?? 502,
          result.error ?? 'deny_failed',
          result.message ?? '拒绝权限请求失败',
        )
      }
      return result
    },
    getNeedsYouContext: (input) => getNeedsYouContextService(input),
    getChatMessages: (input) => mobileGetChatMessages(input),
    sendChatMessage: (input) => mobileSendChatMessage(input),
    getChatDecision: (input) => mobileGetChatDecision(input),
    answerChatDecision: (input) => mobileAnswerChatDecision(input),
    createTodo: (body) => invoke('taskflow.createTodo', body),
    updateTodo: ({ id, body }) => invoke('taskflow.updateTodo', { ...objectRecord(body), id }),
    deleteTodo: ({ id }) => invoke('taskflow.deleteTodo', { id }),
    startTodo: ({ id }) => invoke('taskflow.startTodo', { id }),
    moveCard: ({ cardId, toLane }) => invoke('taskflow.moveCard', { cardId, toLane }),
    inspectCleanup: ({ cardId }) => invoke('taskflow.inspectCleanup', { cardId }),
    executeCleanup: ({ cardId, body }) => {
      // B3/P2-2: the mobile `POST /api/card/:cardId/cleanup` endpoint reuses moveCard's pre-close safety
      // red lines so a direct phone trigger can never bypass the desktop「拖到已完成」guard. On any hit,
      // return blocked with plain Chinese reasons and execute nothing (defense in depth).
      const tree = lastTrees.get(cardId)
      const bridgeSafetyReasons = tree ? cleanupBridgeScanFor(cardId, tree, lastSnapshot?.bots).safetyReasons : []
      const safetyReasons = [...(tree ? cardSafetyReasonsFor(tree) : []), ...bridgeSafetyReasons]
      if (safetyReasons.length > 0) {
        return {
          cardId,
          cleanupState: 'blocked',
          blocked: true,
          message: safetyReasons.join('；'),
          reasons: safetyReasons,
        }
      }
      return invoke('taskflow.executeCleanup', { ...objectRecord(body), cardId })
    },
    retryCloseChats: ({ cardId }) => invoke('taskflow.retryCloseChats', { cardId }),
    archiveCard: ({ cardId, archived }) => invoke('taskflow.archiveCard', { cardId, archived }),
    getWatchdog: () => watchdogNowView(),
    runWatchdogNow: () => invoke('taskflow.runWatchdogNow', undefined),
    triggerWatchdogAction: ({ alertId }) => invoke('taskflow.triggerWatchdogAction', { alertId }),
    delegateWatchdog: ({ alertId }) => invoke('taskflow.delegateWatchdogToOrchestrator', { alertId }),
    ignoreWatchdogAlert: (body) => invoke('taskflow.ignoreWatchdogAlert', body),
    restoreWatchdogIgnored: ({ alertId }) =>
      invoke('taskflow.restoreWatchdogIgnored', { alertId }),
    getSettings: () => settings,
    saveSettings: (body) => invoke('taskflow.saveSettings', body),
    listAgentClis: (input) => invoke('taskflow.listAgentClis', input),
    runAgentCliAction: (body) => invoke('taskflow.runAgentCliAction', body),
    cancelAgentCliAction: (body) => invoke('taskflow.cancelAgentCliAction', body),
    openBoard: () => invoke('taskflow.openBoard', undefined),
    openNode: (body) => invoke('taskflow.openNode', body),
    focusNode: (body) => invoke('taskflow.focusNode', body),
    selectChat: (body) => invoke('taskflow.selectChat', { chatId: objectRecord(body).chatId ?? null }),
  })

  const closeMobileServer = async (): Promise<void> => {
    const server = mobileServer
    mobileServer = null
    if (!server) return
    try {
      await server.close()
    } catch (error) {
      orca.log(`task-flow: 关闭手机网页版看板失败：${String(error)}`)
    }
  }

  const notifyMobileWeb = async (title: string, body: string): Promise<void> => {
    await orca.host
      .call('notifications.show', { title, body })
      .catch((error) => {
        orca.log(`task-flow: 手机网页版看板通知未能送达：${String(error)}`)
      })
  }

  /** Serialized listener reconciliation: start/rebind/stop only when settings actually moved. */
  const reconcileMobileWeb = async (): Promise<void> => {
    if (disposed) return
    const desired = {
      enabled: settings.enableMobileWeb === true,
      port: settings.mobileWebPort,
    }
    const previous = mobileWebApplied
    const settled =
      previous !== null && previous.enabled === desired.enabled && previous.port === desired.port
    // A failed start leaves `previous === desired` with no listener; never let that short-circuit
    // block a later save/onDidChange retry from binding the port again.
    if (settled && !(desired.enabled && !mobileServer)) {
      if (!desired.enabled && mobileServer) await closeMobileServer()
      return
    }
    if (!desired.enabled) {
      const wasEnabled = previous?.enabled === true
      const hadState = previous !== null || mobileServer !== null || mobileWebError !== undefined
      await closeMobileServer()
      mobileWebError = undefined
      mobileWebApplied = { ...desired }
      if (wasEnabled) {
        await notifyMobileWeb('手机网页版看板已关闭', '已停止监听并释放端口')
        if (!disposed) void refresh(false, { bypassGap: true })
      } else if (hadState && previous !== null) {
        if (!disposed) void refresh(false, { bypassGap: true })
      }
      return
    }
    const wasEnabled = previous?.enabled === true
    if (mobileServer) await closeMobileServer()
    mobileWebError = undefined
    try {
      const server = await startMobileWebServer({
        port: desired.port,
        handlers: mobileWebHandlers(),
        version: TASK_FLOW_VERSION,
        interfaces: () => currentMobileInterfaces(),
        hostname: () => currentMobileHostname(),
        ...(deps.mobileStaticRoot ? { staticRoot: deps.mobileStaticRoot } : {}),
        ...(deps.mobileResolveRemoteAddress
          ? { resolveRemoteAddress: deps.mobileResolveRemoteAddress }
          : {}),
        logger: deps.mobileLogger ?? ((message) => orca.log(message)),
      })
      if (disposed) {
        await server.close()
        return
      }
      mobileServer = server
      mobileWebApplied = { ...desired }
      if (!wasEnabled) {
        const addresses = listMobileAddresses(currentMobileInterfaces(), server.port)
        if (addresses.length > 0) {
          await notifyMobileWeb('手机网页版看板已开启', `访问地址：${addresses[0]!.url}`)
        } else {
          await notifyMobileWeb('手机网页版看板已开启', '未检测到可用局域网或 Tailscale 地址，请检查网络')
        }
      }
    } catch (error) {
      mobileServer = null
      mobileWebError = error instanceof Error ? error.message : String(error)
      mobileWebApplied = { ...desired }
      orca.log(`task-flow: 手机网页版看板未启动（${mobileWebError}）`)
    }
    if (!disposed) void refresh(false, { bypassGap: true })
  }

  const enqueueMobileWebReconcile = (): Promise<void> => {
    mobileReconcileChain = mobileReconcileChain
      .then(() => reconcileMobileWeb())
      .catch((error) => {
        orca.log(`task-flow: 手机网页版看板协调失败：${String(error)}`)
      })
    return mobileReconcileChain
  }

  const scheduleMobileWebReconcile = (): void => {
    if (disposed) return
    if (mobileReconcileTimer) clearTimeout(mobileReconcileTimer)
    mobileReconcileTimer = setTimeout(() => {
      mobileReconcileTimer = null
      void enqueueMobileWebReconcile()
    }, MOBILE_RECONCILE_DEBOUNCE_MS)
    ;(mobileReconcileTimer as { unref?: () => void }).unref?.()
  }

  const flushMobileWebReconcile = async (): Promise<void> => {
    if (mobileReconcileTimer) {
      clearTimeout(mobileReconcileTimer)
      mobileReconcileTimer = null
    }
    await enqueueMobileWebReconcile()
  }

  disposables.push(
    orca.commands.register('taskFlow.openBoard', async () => (await openBoard()).message),
    orca.commands.register('taskFlow.refresh', async () => {
      // A person's manual refresh is one of the few places that re-probes Git.
      const snapshot = await refresh(true)
      // A manual refresh also invalidates the route-health verification cache (fire-and-forget).
      void workerRoutesGateway.invalidateHealth()
      return snapshot
        ? `已刷新：待确认 ${snapshot.statusBar.needsConfirm} · 阻塞 ${snapshot.statusBar.blocked}`
        : '刷新失败，请查看 orca plugin logs'
    }),
  )

  handle('taskflow.getSnapshot', (async (input: { selectedChatId?: string; refresh?: boolean } | undefined) => {
    lastBoardRequestAt = now()
    const nextSelection = input?.selectedChatId
    if (nextSelection !== undefined && (nextSelection || null) !== selectedChatId) {
      selectedChatId = nextSelection || null
      await refresh(false, { bypassGap: true })
    }
    if (input?.refresh) await refresh(true)
    if (input?.refresh) void workerRoutesGateway.invalidateHealth()
    return currentSnapshot()
  }))

  // A lightweight keepalive from a visible board: it only refreshes `boardActive()` (so a background
  // poll does not idle down) without paying for a full snapshot pull or a repaint. It also reports the
  // content signature of what the worker last published, so a board whose pushes have gone quiet can
  // tell「no business change」from「we are behind」and only pull in the second case.
  handle('taskflow.heartbeat', (async () => {
    lastBoardRequestAt = now()
    // `lastSnapshotSignature` is strictly 1:1 with `lastSnapshot`; it is computed once lazily when a
    // snapshot push did not already do so (e.g. an inactive-board update), never re-serialized per beat.
    if (lastSnapshotSignature === null && lastSnapshot) {
      lastSnapshotSignature = snapshotSignature(lastSnapshot)
    }
    return {
      ok: true as const,
      signature: lastSnapshotSignature,
      generatedAt: lastSnapshot ? String(lastSnapshot.generatedAt) : '',
    }
  }))

  // The avatar bytes stay in worker memory; the board pulls them only when a card needs one,
  // so a huge base64 never rides inside a 256 KiB-capped `taskflow.snapshot` post.
  handle('taskflow.getAvatar', (async (input: { botId: string }) => {
    const botId = (input?.botId ?? '').trim()
    const cached = botId ? avatarDataCache.get(botId) : undefined
    return { dataUrl: cached?.dataUrl ?? null, fingerprint: cached?.fingerprint ?? null }
  }))

  // On-demand needs-you context: never part of the 15s snapshot; the card pulls it when opened.
  handle('taskflow.getNeedsYouContext', (async (input: NeedsYouContextRequest) =>
    getNeedsYouContextService(input)))
  // Desktop 追问：same send pipeline as mobile, plus the tighter desktop-only 2000-codepoint cap.
  handle('taskflow.sendChatMessage', (async (input: {
    chatId: string
    text: unknown
    clientRequestId?: unknown
    now?: unknown
  }) => desktopSendChatMessage(input)))
  // needs-you 拍板 submit, sharing the mobile CAS/idempotency semantics.
  handle('taskflow.answerNeedsYou', (async (input: AnswerNeedsYouRequest) => answerNeedsYouDesktop(input)))
  handle('taskflow.answerNeedsYouBatch', (async (input: AnswerNeedsYouBatchRequest) =>
    answerNeedsYouBatchDesktop(input)))
  // 权限请求：按需读取 approvalId（只存内存 / 不落盘、不进 Snapshot）与显式拒绝。
  handle('taskflow.getWorkerApproval', (async (input: { dispatchId?: unknown } | undefined) =>
    getWorkerApprovalService(input?.dispatchId)))
  handle('taskflow.denyWorkerApproval', (async (input: unknown) => denyWorkerApprovalService(input)))

  // --- Worker 集中路由：五个桌面回环 RPC（仅桌面面板可达；手机 HTTP 无对应写路由） ---
  handle('taskflow.getWorkerRoutes', (async () => workerRoutesGateway.getWorkerRoutes()))
  handle('taskflow.listRouteAgents', (async (input: { refresh?: boolean } | undefined) =>
    workerRoutesGateway.listRouteAgents(input)))
  handle('taskflow.listRouteModels', (async (input: ListRouteModelsInput) =>
    workerRoutesGateway.listRouteModels(input)))
  handle('taskflow.listWorkerRoutes', (async (input: { worktree?: unknown } | undefined) =>
    workerRoutesGateway.listWorkerRoutes(
      input && Object.prototype.hasOwnProperty.call(input, 'worktree')
        ? { worktree: input.worktree as string }
        : undefined,
    )))
  handle('taskflow.previewWorkerRoutes', (async (input: PreviewWorkerRoutesInput) =>
    workerRoutesGateway.previewWorkerRoutes(input)))
  handle('taskflow.saveWorkerRoutes', (async (input: SaveWorkerRoutesInput) =>
    workerRoutesGateway.saveWorkerRoutes(input)))

  handle('taskflow.selectChat', (async (input: { chatId: string | null }) => {
    lastBoardRequestAt = now()
    const next = input.chatId || null
    if (next !== selectedChatId) {
      selectedChatId = next
      manualHighlightNodeId = null
      // Answer at once: the selection is known here, so the caller never waits for a full rebuild.
      void refresh(false, { bypassGap: true })
    }
    return { ok: true as const, focus: focusForSelection(next) }
  }))

  handle('taskflow.saveSettings', (async (input: Partial<SettingsView>) => {
    const previous = settings
    const next = coerceSettings({ ...settings, ...input })
    const changed: string[] = []
    for (const key of Object.keys(next) as (keyof SettingsView)[]) {
      if (next[key] === settings[key]) continue
      await orca.settings.set(key, next[key] as never)
      changed.push(key)
    }
    forgetOrchestratorTerminals(next.orchestratorBot)
    settings = next
    if (changed.length > 0) forgetSettingsCaches(previous, next)
    // A sidebar-visibility toggle must show up at once; the cache dedupes a concurrent onDidChange sync.
    if (changed.includes('showBoardProjectInSidebar')) await syncBoardProjectVisibility()
    scheduleWatchdog()
    const mobileTouched =
      changed.includes('enableMobileWeb') ||
      changed.includes('mobileWebPort') ||
      Boolean(input && ('enableMobileWeb' in input || 'mobileWebPort' in input))
    if (mobileTouched) await flushMobileWebReconcile()
    else scheduleMobileWebReconcile()
    // A saved configuration is an explicit instruction: rebuild with fresh faces and Git state.
    const snapshot = await refresh(true)
    return {
      ok: true as const,
      settings,
      warnings: [
        ...new Set([...(snapshot?.warnings ?? snapshotWarnings()), ...changed.map((key) => `已更新设置 ${key}`)]),
      ],
    }
  }))

  handle('taskflow.moveCard', (async (input: { cardId: string; toLane: LaneId }) => {
    const snapshot = await currentSnapshot({ allowStale: false })
    const card = snapshot.cards.find((candidate) => candidate.cardId === input.cardId)
    if (!card) {
      throw Object.assign(new Error('找不到这张卡片'), { code: 'invalid_params' })
    }
    if (input.toLane !== 'done') {
      const state = cardState(card.cardId)
      if (
        state.archivedAt !== undefined ||
        state.cleanup ||
        state.unbindHandoff !== undefined
      ) {
        // Dragging a reclaimed or blocked card back out of「已完成」really undoes it: the stored
        // cleanup/archive flags and unbind marker go away, so a fresh binding cycle can unbind again.
        const {
          archivedAt: _archived,
          cleanup: _cleanup,
          unbindHandoff: _unbindHandoff,
          unbindHandoffs: _unbindHandoffs,
          ...rest
        } = state
        await setCardState(card.cardId, rest, { clearUnbindHandoff: true })
      }
      await refresh(false, { bypassGap: true })
      return { ok: true as const, lane: card.lane, requiresInspection: false }
    }

    const inspection = await inspectionFor(card.cardId)
    if (!inspection) {
      throw Object.assign(new Error('缺少该卡片的关联树，无法预检'), { code: 'action_failed' })
    }
    const tree = lastTrees.get(card.cardId)
    if (!tree) return { ok: true as const, lane: card.lane, requiresInspection: true, inspection }
    // v0.10.0 safety redline: active Worker / running-waiting Agent / pending needs-you / open Item /
    // unknown item probe must never auto-archive the card; require an explicit inspection instead.
    const bridgeScan = cleanupBridgeScanFor(card.cardId, tree, snapshot.bots)
    const safetyReasons = [...cardSafetyReasonsFor(tree), ...bridgeScan.safetyReasons]
    if (safetyReasons.length > 0) {
      return {
        ok: true as const,
        lane: card.lane,
        requiresInspection: true,
        inspection: {
          ...inspection,
          isClean: false,
          reasons: [...inspection.reasons, ...safetyReasons],
        },
      }
    }
    // Two-stage auto trigger (reuses `delegate_closeout_then_clean`): a card with residual work
    // (dirty / unpushed / unmerged child worktree, unpushed commits, or a clean child worktree still
    // worth tidying) goes straight into the two-stage closeout with an auto-computed A/B tier — no
    // more「choose a tier / confirm」dialog. A clean card skips stage 1 and runs `auto_clean` at once.
    const request: { cardId: string; mode: 'auto_clean' | 'delegate_closeout_then_clean'; closeoutTier?: 'A' | 'B' } =
      inspectionNeedsCloseout(inspection)
        ? { cardId: card.cardId, mode: 'delegate_closeout_then_clean', closeoutTier: closeoutTierForInspection(inspection, 'B') }
        : { cardId: card.cardId, mode: 'auto_clean' }
    const result = await executeCleanup({
      request,
      tree,
      inspection,
      closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
      fallbackChat: firstLevelChat(card, snapshot),
      extraChats: orphanCloseoutChats(card.cardId, snapshot),
      previousCloseoutChatId: cardState(card.cardId).cleanup?.closeoutChatId,
      previousOrphanCleanupSentAt: cardState(card.cardId).cleanup?.orphanCleanupSentAt,
      residualTargets: bridgeScan.bridgedTargets,
      rejectedTargetIds: bridgeScan.rejectedChatIds,
      io: cleanupIo(),
    })
    invalidateGitProbes(treeWorktreePaths(tree))
    await setCardState(card.cardId, { ...cardState(card.cardId), cleanup: result.state })
    await maybeUnbindAfterCleanup(card.cardId, snapshot, result.pendingChatIds)
    await refresh(false, { bypassGap: true })
    return { ok: true as const, lane: 'done' as const, requiresInspection: false, inspection }
  }))

  handle('taskflow.inspectCleanup', (async (input: { cardId: string }) => {
    await currentSnapshot({ allowStale: false })
    const inspection = await inspectionFor(input.cardId)
    if (!inspection) {
      throw Object.assign(new Error('找不到这张卡片的关联树'), { code: 'invalid_params' })
    }
    return inspection
  }))

  handle('taskflow.retryCloseChats', (async (input: { cardId: string }) => {
    const cardId = (input?.cardId ?? '').trim()
    if (retryingCloseCards.has(cardId)) {
      return {
        ok: false,
        message: '该卡片正在重试关闭会话，请稍候',
        cleanupState: cardState(cardId).cleanup?.state ?? ('idle' as const),
      }
    }
    const snapshot = lastSnapshot ?? (await currentSnapshot({ allowStale: false }))
    const card = snapshot.cards.find((candidate) => candidate.cardId === cardId)
    const state = cardState(cardId)
    const cleanup = state.cleanup
    if (!card || !cleanup) {
      return {
        ok: false,
        message: '找不到这张卡片的清理状态',
        cleanupState: cleanup?.state ?? ('idle' as const),
      }
    }
    if (getCli().closeChatsSupported?.() === false) {
      return {
        ok: false,
        message: '当前 Orca 版本不支持自动关闭会话，无法重试关闭',
        cleanupState: cleanup.state,
        ...(cleanup.message ? { cleanupMessage: cleanup.message } : {}),
      }
    }
    const transientSafetyBlocked = transientSafetyBlockedCleanup(cleanup)
    const hasQuarantined = Object.values(cleanup.targets ?? {}).some(
      (record) => record?.state === 'quarantined',
    )
    const allowed =
      cleanup.state === 'cleaning' ||
      cleanup.state === 'blocked' ||
      cleanup.state === 'reclaimed' ||
      hasQuarantined
    if (!allowed) {
      return {
        ok: false,
        message: '当前没有需要重试关闭的会话',
        cleanupState: cleanup.state,
        ...(cleanup.message ? { cleanupMessage: cleanup.message } : {}),
      }
    }
    if (cleanup.state === 'blocked' && !transientSafetyBlocked) {
      // Dirty-Git / closeout-timeout blocked cards are never retried into `cleaning`: the complete
      // closeout re-check stays in force and a person must resolve the real blocker first.
      return {
        ok: false,
        message: cleanup.message ?? '当前没有需要重试关闭的会话',
        cleanupState: cleanup.state,
        ...(cleanup.message ? { cleanupMessage: cleanup.message } : {}),
      }
    }
    // Retry also rescans the cleanup-only descendant view (shared tree + persisted bindings/edges):
    // descendants behind an already-closed/released downstream root, or a legacy `blocked` row with
    // empty pending/targets, must be closed, not lost forever. Existing records keep their retry
    // state/nextRetryAt untouched, but rejected/foreign/protected old targets are filtered first.
    const retryTree = lastTrees.get(cardId)
    const retryBridgeScan = cleanupBridgeScanFor(cardId, retryTree, snapshot.bots)
    const retryRejected = new Set(retryBridgeScan.rejectedChatIds)
    const retryRootId = normalizeSessionId(cardId)
    if (retryRootId) retryRejected.add(retryRootId)
    const normalizedTargets: Record<string, CleanupTargetRecord> = {}
    for (const [key, record] of Object.entries(cleanup.targets ?? {})) {
      if (!record || typeof record !== 'object') continue
      const rawId = typeof record.chatId === 'string' && record.chatId.trim() ? record.chatId : key
      const id = normalizeSessionId(rawId) ?? rawId.trim().toLowerCase()
      if (!id || retryRejected.has(id)) continue
      normalizedTargets[id] = { ...record, chatId: id }
    }
    for (const [id, seed] of Object.entries(retryBridgeScan.targets)) {
      if (retryRejected.has(id)) continue
      const existing = normalizedTargets[id]
      if (existing) {
        if (retryBridgeScan.bridgedTargets[id]?.requiresSettledTurn === true) {
          existing.requiresSettledTurn = true
        }
        continue
      }
      normalizedTargets[id] = { ...seed, chatId: id }
    }
    const targetIds = new Set<string>()
    for (const raw of cleanup.pendingChatIds ?? []) {
      const id = normalizeSessionId(raw) ?? raw.trim().toLowerCase()
      if (id && !retryRejected.has(id)) targetIds.add(id)
    }
    for (const id of Object.keys(normalizedTargets)) targetIds.add(id)
    const hasAnyQuarantined = Object.values(normalizedTargets).some(
      (record) => record.state === 'quarantined',
    )
    if (
      targetIds.size === 0 &&
      !hasAnyQuarantined &&
      !(cleanup.state === 'blocked' && transientSafetyBlocked)
    ) {
      return { ok: false, message: '没有待关闭的下游会话', cleanupState: cleanup.state }
    }
    const archiveIntent = cleanupArchiveIntent(state, cleanup)
    retryingCloseCards.add(cardId)
    try {
      if (cleanup.state === 'blocked' && transientSafetyBlocked && retryTree) {
        // A safety-blocked retry keeps the full closeout re-check: if the worktree became dirty or
        // unsafe meanwhile, re-probe Git and go through the closeout path instead of jumping to cleaning.
        invalidateGitProbes(treeWorktreePaths(retryTree))
        const inspection = await inspectionFor(cardId)
        const latestAfterProbe = cardState(cardId)
        if (!latestAfterProbe.cleanup || !sameCleanup(latestAfterProbe.cleanup, cleanup)) {
          return {
            ok: false,
            message: '卡片状态已更新，请重试',
            cleanupState: latestAfterProbe.cleanup?.state ?? cleanup.state,
            ...(latestAfterProbe.cleanup?.message
              ? { cleanupMessage: latestAfterProbe.cleanup.message }
              : {}),
          }
        }
        if (inspection && inspectionHasWorktreeRisk(inspection)) {
          const closeoutResult = await executeCleanup({
            request: {
              cardId,
              mode: 'delegate_closeout_then_clean',
              closeoutTier: closeoutTierForInspection(inspection, 'B'),
            },
            tree: retryTree,
            inspection,
            closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
            fallbackChat: firstLevelChat(card, snapshot),
            extraChats: orphanCloseoutChats(cardId, snapshot),
            previousCloseoutChatId: cleanup.closeoutChatId,
            previousOrphanCleanupSentAt: cleanup.orphanCleanupSentAt,
            residualTargets: retryBridgeScan.bridgedTargets,
            rejectedTargetIds: retryBridgeScan.rejectedChatIds,
            io: cleanupIo(),
          })
          invalidateGitProbes(treeWorktreePaths(retryTree))
          const latestAfterCloseout = cardState(cardId)
          if (!latestAfterCloseout.cleanup || !sameCleanup(latestAfterCloseout.cleanup, cleanup)) {
            return {
              ok: false,
              message: '卡片状态已更新，请重试',
              cleanupState: latestAfterCloseout.cleanup?.state ?? cleanup.state,
              ...(latestAfterCloseout.cleanup?.message
                ? { cleanupMessage: latestAfterCloseout.cleanup.message }
                : {}),
            }
          }
          const nextCloseout: StoredCardState = {
            ...latestAfterCloseout,
            cleanup: archiveIntent
              ? { ...closeoutResult.state, archiveOnReclaim: true }
              : closeoutResult.state,
          }
          await setCardState(cardId, nextCloseout)
          await refresh(false, { bypassGap: true })
          const afterCloseout = cardState(cardId).cleanup
          const nextState = afterCloseout?.state ?? closeoutResult.cleanupState
          const message = afterCloseout?.message ?? closeoutResult.message
          return {
            ok: nextState !== 'blocked',
            message,
            cleanupState: nextState,
            cleanupMessage: message,
          }
        }
      }
      const nowAt = now()
      const targets: Record<string, CleanupTargetRecord> = { ...normalizedTargets }
      for (const chatId of targetIds) {
        const record = targets[chatId] ?? { chatId, state: 'pending' as const }
        if (record.state === 'closed') continue
        // A target that already received minimal-cleanup instructions keeps its send count/time/
        // fingerprint regardless of state (probe failure may have moved it to blocked_safety and an
        // unknown state must never read as zero); one-click retry only resets genuine close-refusal
        // counters. Legacy 0.17.2 waiting_items rows only have attempts/nextRetryAt and keep those too.
        const hasMinimalCleanupSend =
          record.cleanupSentAt !== undefined || record.cleanupItemFingerprint !== undefined
        const legacyWaitingItems =
          record.state === 'waiting_items' && (record.attempts ?? 0) > 0
        const preserveMinimalCleanup = hasMinimalCleanupSend || legacyWaitingItems
        const nextRecord: CleanupTargetRecord = {
          ...record,
          chatId,
          state: preserveMinimalCleanup ? record.state : 'pending',
          attempts: preserveMinimalCleanup ? record.attempts : 0,
          ...(record.botName ? { botName: record.botName } : {}),
          ...(record.title ? { title: record.title } : {}),
        }
        if (!preserveMinimalCleanup || record.nextRetryAt === undefined) delete nextRecord.nextRetryAt
        delete nextRecord.quarantinedAt
        delete nextRecord.lastReasonKind
        delete nextRecord.lastReasonText
        if (!preserveMinimalCleanup) {
          delete nextRecord.openItemIds
          delete nextRecord.cleanupItemFingerprint
          delete nextRecord.cleanupSentAt
        }
        targets[chatId] = nextRecord
      }
      const pendingChatIds = Object.values(targets)
        .filter((record) => record.state !== 'closed')
        .map((record) => record.chatId)
      // Git probes are async: re-read before commit so a drag-out or concurrent scope update can
      // never be overwritten by a stale card snapshot, and latest unbind markers stay intact.
      const latestBeforeCommit = cardState(cardId)
      if (!latestBeforeCommit.cleanup || !sameCleanup(latestBeforeCommit.cleanup, cleanup)) {
        return {
          ok: false,
          message: '卡片状态已更新，请重试',
          cleanupState: latestBeforeCommit.cleanup?.state ?? cleanup.state,
          ...(latestBeforeCommit.cleanup?.message
            ? { cleanupMessage: latestBeforeCommit.cleanup.message }
            : {}),
        }
      }
      const nextCleanup: NonNullable<StoredCardState['cleanup']> = {
        ...cleanup,
        state: 'cleaning',
        updatedAt: nowAt,
        pendingChatIds,
        targets,
        ...(archiveIntent || latestBeforeCommit.cleanup.archiveOnReclaim === true
          ? { archiveOnReclaim: true }
          : {}),
      }
      delete nextCleanup.closeIssues
      delete nextCleanup.blockedBySafety
      await setCardState(cardId, { ...latestBeforeCommit, cleanup: nextCleanup })
      await refresh(false, { bypassGap: true })
      const after = cardState(cardId).cleanup
      const nextState = after?.state ?? cleanup.state
      const message = after?.message ?? cleanup.message ?? ''
      return {
        ok: nextState !== 'blocked',
        message,
        cleanupState: nextState,
        cleanupMessage: message,
      }
    } finally {
      retryingCloseCards.delete(cardId)
    }
  }))

  handle('taskflow.executeCleanup', (async (input: { cardId: string; mode: string; closeoutTier?: CloseoutTier }) => {
    const snapshot = await currentSnapshot({ allowStale: false })
    const card = snapshot.cards.find((candidate) => candidate.cardId === input.cardId)
    const tree = lastTrees.get(input.cardId)
    if (!card || !tree) {
      throw Object.assign(new Error('找不到这张卡片的关联树'), { code: 'invalid_params' })
    }
    const inspection = (await inspectionFor(input.cardId)) ?? inspectCleanup({ cardId: input.cardId, tree, gitProbes: {} })
    const requestedMode: 'auto_clean' | 'delegate_closeout_then_clean' | 'keep_changes_close_sessions' =
      input.mode === 'delegate_closeout_then_clean'
        ? 'delegate_closeout_then_clean'
        : input.mode === 'keep_changes_close_sessions'
          ? 'keep_changes_close_sessions'
          : 'auto_clean'
    // C3: the default `auto_clean` never silently archives real worktree risk. With dirty / unpushed /
    // unmerged residual it is upgraded to the two-stage closeout; an explicit mode is honoured as chosen.
    const mode =
      requestedMode === 'auto_clean' && inspectionHasWorktreeRisk(inspection)
        ? ('delegate_closeout_then_clean' as const)
        : requestedMode
    const requestedTier: CloseoutTier =
      input.closeoutTier === 'A' ? 'A' : 'B'
    const bridgeScan = cleanupBridgeScanFor(input.cardId, tree, snapshot.bots)
    const result = await executeCleanup({
      request: {
        cardId: input.cardId,
        mode,
        ...(mode === 'delegate_closeout_then_clean'
          ? { closeoutTier: closeoutTierForInspection(inspection, requestedTier) }
          : {}),
      },
      tree,
      inspection,
      closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
      fallbackChat: firstLevelChat(card, snapshot),
      extraChats: orphanCloseoutChats(input.cardId, snapshot),
      previousCloseoutChatId: cardState(input.cardId).cleanup?.closeoutChatId,
      previousOrphanCleanupSentAt: cardState(input.cardId).cleanup?.orphanCleanupSentAt,
      residualTargets: bridgeScan.bridgedTargets,
      rejectedTargetIds: bridgeScan.rejectedChatIds,
      io: cleanupIo(),
    })
    invalidateGitProbes(treeWorktreePaths(tree))
    await setCardState(input.cardId, { ...cardState(input.cardId), cleanup: result.state })
    await maybeUnbindAfterCleanup(input.cardId, snapshot, result.pendingChatIds)
    orca.panels.post('taskflow.cleanupProgress', {
      cardId: input.cardId,
      cleanupState: result.cleanupState,
      message: result.message,
    })
    return {
      cardId: input.cardId,
      cleanupState: result.cleanupState,
      message: [result.message, ...result.warnings].join('；'),
      pendingChatIds: result.pendingChatIds,
      ...(result.closeoutChatId ? { closeoutChatId: result.closeoutChatId } : {}),
    }
  }))

  handle('taskflow.openBoard', (async () => {
    try {
      const result = await openBoard()
      return { ok: result.ok, message: result.message }
    } catch (error) {
      return {
        ok: false as const,
        message: `打开看板失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }))

  handle('taskflow.openNode', (async (input: { chatId?: string; botId?: string }) => {
    if (!input.chatId) return { ok: false as const, message: '没有可打开的会话 id' }
    // The same cascade a card click uses: the cached node's own focus target first (its exact
    // terminal handle for a worker, its bot for a chat), so a jump never guesses which bot owns it.
    const wanted = normalizeSessionId(input.chatId)
    const cached = wanted
      ? [...lastFlowNodes.values()].find(
          (candidate) => normalizeSessionId(candidate.focusTarget.chatId) === wanted,
        )
      : undefined
    // Fallback order owner pinned: an explicit botId first, then the live chat read (`botIdForChat`, so
    // an already silently-let-go (静默放过) chat still resolves to its real Bot), then the last graph tree, then
    // the configured orchestrator. Without a bot, `bot chats open` cannot disambiguate a bare chat id.
    // The bot list comes from the last snapshot, never from a fresh refresh: a jump must answer at once
    // instead of waiting on a full graph rebuild.
    const knownBotId =
      (wanted
        ? [...lastTrees.values()]
            .flatMap((tree) => tree.nodes)
            .find((node) => normalizeSessionId(node.chatId) === wanted)?.botId
        : null) ?? null
    const configuredBot =
      settings.orchestratorBot.trim().length > 0
        ? resolveBot(lastSnapshot?.bots ?? [], settings.orchestratorBot)
        : null
    const fallbackBotId = input.botId ?? botIdForChat(input.chatId) ?? knownBotId ?? configuredBot?.id ?? null
    const target: FocusTarget = cached?.focusTarget ?? {
      kind: 'chat',
      chatId: input.chatId,
      ...(wanted ? { terminalId: `orca_session_id:${wanted}` } : {}),
      ...(fallbackBotId ? { botId: fallbackBotId } : {}),
    }
    const ok = await runJump(target)
    // The person just picked this conversation: remember it in memory (never blocking on a rebuild) so
    // the next 15s snapshot keeps the board's highlighted card instead of snapping back to the old one.
    if (ok) {
      selectedChatId = input.chatId
      manualHighlightNodeId = null
    }
    return { ok, message: ok ? '已打开会话' : '打开会话失败：该会话可能已关闭或所属 Bot 已删除，请刷新后重试' }
  }))

  /** Reveals a flow card's conversation in the middle bar, following the same cascade for both a bot
   *  chat and a worker (measured against regia/Orca 1.4.305):
   *   ① a REAL terminal handle (never a `orca_session_id:` session handle) → `terminal.focus` (fast);
   *   ② a chat, or a worker that is really a session, is opened with `bot chats open <bareChatId>
   *      --bot <bot> --focus` — a session handle is rejected by `terminal.focus`
   *      ("is a chat session, not a terminal"), so that doomed call is never made;
   *   ③ a worker whose handle is not a session falls back to `terminal switch`;
   *   ④ the last resort is `workspace.open`.
   *  A jump sets a short suppression window, so the workspace change it causes never fires a fresh
   *  poll storm right as the target conversation mounts. */
  const isSessionHandle = (handle: string | null | undefined): boolean =>
    typeof handle === 'string' && handle.startsWith('orca_session_id:')
  const jumpToFocusTarget = async (target: FocusTarget): Promise<boolean> => {
    // Every jump suppresses the workspace change it is about to trigger, before it is made.
    suppressWorkspaceChangeUntil = now() + JUMP_SUPPRESS_MS
    const chatish = target.chatId ?? (isSessionHandle(target.terminalId) ? normalizeSessionId(target.terminalId) : null)
    const openViaChat = async (): Promise<boolean> => {
      const bare = chatish ? normalizeSessionId(chatish) : ''
      if (!bare) return false
      return getCli().openChat(target.botId || target.botName || '', bare)
    }
    // ① A genuine terminal handle (a worker's real terminal, never a chat session) → terminal.focus.
    if (target.kind !== 'chat' && target.terminalId && !isSessionHandle(target.terminalId)) {
      const focused = await orca.host
        .call('terminal.focus', { terminalId: target.terminalId })
        .then((result) => (result as { focused?: boolean } | null)?.focused === true)
        .catch((error) => {
          orca.log(`task-flow: terminal.focus ${target.terminalId} 失败：${String(error)}`)
          return false
        })
      if (focused) return true
    }
    // ② A chat — or a worker that is really a session — is opened directly; a chat is never a terminal.
    if ((target.kind === 'chat' || target.kind === 'worker') && chatish) {
      if (await openViaChat()) return true
    }
    // ③ A non-session worker terminal → `terminal switch`.
    if (target.kind === 'worker' && target.terminalId && !isSessionHandle(target.terminalId)) {
      if (await getCli().switchTerminal(target.terminalId)) return true
    }
    // ④ The workspace itself, as a last resort.
    if (target.workspaceId) {
      return orca.host
        .call('workspace.open', { workspaceId: target.workspaceId })
        .then((result) => (result as { opened?: boolean } | null)?.opened === true)
        .catch((error) => {
          orca.log(`task-flow: workspace.open ${target.workspaceId} 失败：${String(error)}`)
          return false
        })
    }
    return false
  }

  /** In-flight dedup: two clicks on the same target share one jump, so a double click never spawns two CLI processes. */
  const jumpKey = (target: FocusTarget): string =>
    [target.kind, target.chatId ?? '', target.terminalId ?? '', target.workspaceId ?? ''].join('|')
  const runJump = (target: FocusTarget): Promise<boolean> => {
    const key = jumpKey(target)
    const existing = openingNodes.get(key)
    if (existing) return existing
    const running = jumpToFocusTarget(target).finally(() => {
      openingNodes.delete(key)
    })
    openingNodes.set(key, running)
    return running
  }

  handle('taskflow.focusNode', (async (input: { nodeId: string; focusTarget?: FocusTarget }) => {
    const nodeId = (input?.nodeId ?? '').trim()
    const node = nodeId ? lastFlowNodes.get(nodeId) : undefined
    // Fall back to the request's own focusTarget so a freshly-built downstream node the runtime has
    // not cached yet can still be jumped to.
    const target = node?.focusTarget ?? input?.focusTarget
    if (!target) return { ok: false as const, message: '找不到该会话卡片', highlightedNodeId: null }
    const ok = await runJump(target)
    const cardId = lastFlowNodeCard[nodeId] ?? (target.chatId ? normalizeSessionId(target.chatId) : null)
    if (cardId) selectedChatId = cardId
    if (node) manualHighlightNodeId = nodeId
    // Keep the highlight this jump just applied through the refresh it triggers; otherwise
    // `collectInput` sees the newly-fronted chat, treats it as an active-session change and clears it.
    keepHighlightOnce = true
    // A jump into another workspace also moves the focus; spare the switch it causes, so it is
    // never read as the person leaving the flow. The next hand switch clears the lock as usual.
    keepHighlightUntil = now() + KEEP_HIGHLIGHT_MS
    keepHighlightOriginWorkspaceId = lastFocusedWorkspaceId
    // The jump itself already happened: the graph rebuild must never hold the answer hostage.
    void refresh(false, { bypassGap: true })
    return {
      ok,
      message: ok ? '已切换中间栏会话' : '切换失败，请查看 orca plugin logs',
      highlightedNodeId: node ? nodeId : null,
    }
  }))

  // --- local「待分配」todos -----------------------------------------------------------------

  const setTodos = async (todos: LocalTodo[]): Promise<void> => {
    stored = { ...stored, todos }
    await persist(['cards'])
  }

  handle('taskflow.createTodo', (async (input: {
    title: string
    description?: string
    targetBot?: string
    project?: TodoProjectBinding | null
  }) => {
    const title = (input?.title ?? '').trim()
    if (title.length === 0) return { ok: false as const, message: '待办标题不能为空' }
    if (title.length > 200) return { ok: false as const, message: '待办标题过长（最多 200 字）' }
    const description = (input?.description ?? '').trim().slice(0, 4000)
    const targetBot = (input?.targetBot ?? '').trim().slice(0, 64)
    const project = sanitizeTodoProject(input?.project)
    const ts = now()
    const todo: LocalTodo = {
      id: newTodoId(ts),
      title,
      description,
      createdAt: ts,
      updatedAt: ts,
      ...(targetBot ? { targetBot } : {}),
      ...(project ? { project } : {}),
    }
    await setTodos([...stored.todos, todo])
    await refresh(false, { bypassGap: true })
    return { ok: true as const, todo }
  }))

  handle('taskflow.updateTodo', (async (input: {
    id: string
    title?: string
    description?: string
    targetBot?: string
    project?: TodoProjectBinding | null
  }) => {
    const index = stored.todos.findIndex((todo) => todo.id === input?.id)
    if (index < 0) return { ok: false as const, message: '找不到该待办' }
    const current = stored.todos[index]!
    const title = input.title !== undefined ? input.title.trim() : current.title
    if (title.length === 0) return { ok: false as const, message: '待办标题不能为空' }
    if (title.length > 200) return { ok: false as const, message: '待办标题过长（最多 200 字）' }
    const description = input.description !== undefined ? input.description.trim().slice(0, 4000) : current.description
    const targetBot =
      input.targetBot !== undefined ? input.targetBot.trim().slice(0, 64) : (current.targetBot ?? '')
    const todo: LocalTodo = { ...current, title, description, updatedAt: now() }
    if (targetBot) todo.targetBot = targetBot
    else delete todo.targetBot
    // `null` (or an invalid binding) clears the project; `undefined` keeps the existing binding.
    if (input.project !== undefined) {
      const project = sanitizeTodoProject(input.project)
      if (project) todo.project = project
      else delete todo.project
    }
    const todos = stored.todos.slice()
    todos[index] = todo
    await setTodos(todos)
    await refresh(false, { bypassGap: true })
    return { ok: true as const, todo }
  }))

  handle('taskflow.deleteTodo', (async (input: { id: string }) => {
    const todos = stored.todos.filter((todo) => todo.id !== input?.id)
    if (todos.length === stored.todos.length) return { ok: false as const, message: '找不到该待办' }
    await setTodos(todos)
    await refresh(false, { bypassGap: true })
    return { ok: true as const }
  }))

  handle('taskflow.startTodo', (async (input: { id: string }) => {
    const todo = stored.todos.find((candidate) => candidate.id === input?.id)
    if (!todo) return { ok: false as const, message: '找不到该待办' }
    if (startingTodos.has(todo.id)) return { ok: false as const, message: '该待办正在创建会话中，请稍候' }
    const bot = settings.orchestratorBot.trim()
    if (bot.length === 0) return { ok: false as const, message: '请先在配置中选择编排 Bot' }

    // A re-entrancy lock kept in memory only: the `starting` flag never touches `orca.storage`, so a
    // crash mid-start can never leave a todo permanently locked「starting」on disk.
    startingTodos.add(todo.id)
    try {
      // Never drop the title; a description, an optional first bot and a bound project are layered in
      // the fixed order the body helper documents, and the no-inbox hint always closes the message.
      const body = formatStartTodoBody(todo)
      // A brand-new chat via `--chat new`: never `orca bot new-chat`, which would reset the Home Chat.
      const sent = await sendHandoffReliable({
        bot,
        chat: 'new',
        subject: todo.title,
        body,
        type: 'handoff',
        payload: JSON.stringify({ kind: 'todo_start', todoId: todo.id }),
      })
      if (!sent.ok) {
        startingTodos.delete(todo.id)
        return { ok: false as const, message: `创建编排会话失败：${sent.message}` }
      }
      // The CLI rarely prints the chat id: read it back from the inbox's `to_handle`.
      const newChatId = await resolveNewChatId(getCli(), sent)
      // Success: the todo has become a real chat, so it leaves「待分配」.
      startingTodos.delete(todo.id)
      await setTodos(stored.todos.filter((candidate) => candidate.id !== todo.id))
      if (newChatId) selectedChatId = newChatId
      manualHighlightNodeId = null
      await refresh(false, { bypassGap: true })
      return {
        ok: true as const,
        message: newChatId ? '已创建编排会话' : '已创建编排会话（未能确认新会话 id）',
        newChatId: newChatId || null,
      }
    } catch (error) {
      startingTodos.delete(todo.id)
      return {
        ok: false as const,
        message: `创建编排会话失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }))

  // --- Agent CLI manager (view F): strictly on-demand, never part of the 15s poll --------------

  handle('taskflow.listAgentClis', (async (input: { fast?: boolean; refresh?: boolean } | undefined) => {
    try {
      const result = await agentCliManager.list({
        ...(input?.fast === true ? { fast: true } : {}),
        ...(input?.refresh === true ? { refresh: true } : {}),
      })
      return {
        ok: true,
        items: result.items,
        managers: result.managers,
        checkedAt: result.checkedAt,
        ...(result.partial === true ? { partial: true } : {}),
        activeRun: result.activeRun ?? null,
      }
    } catch (error) {
      return {
        ok: false,
        items: [],
        managers: [],
        checkedAt: now(),
        message: `检测 Agent CLI 失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }))

  handle('taskflow.runAgentCliAction', (async (input: { cliId: string; action?: 'install' | 'update' }) => {
    // Only the two whitelisted fields are read: no caller-supplied command, arguments or manager.
    const cliId = (input?.cliId ?? '').trim()
    const action = input?.action === 'update' ? ('update' as const) : ('install' as const)
    return agentCliManager.run({
      cliId,
      action,
      onProgress: (progress: AgentCliProgress) => {
        orca.panels.post('taskflow.agentCliProgress', progress)
      },
    })
  }))

  handle('taskflow.cancelAgentCliAction', (async (input: { runId?: string; cliId?: string }) => {
    return agentCliManager.cancel({
      ...(input?.runId ? { runId: input.runId } : {}),
      ...(input?.cliId ? { cliId: input.cliId } : {}),
    })
  }))

  handle('taskflow.archiveCard', (async (input: { cardId: string; archived: boolean }) => {
    const state = cardState(input.cardId)
    if (input.archived) await setCardState(input.cardId, { ...state, archivedAt: now() })
    else {
      const { archivedAt: _drop, ...rest } = state
      await setCardState(input.cardId, rest)
    }
    return { ok: true as const }
  }))

  handle('taskflow.clearStaleBinding', (async (input: { chatId: string; targetChatId?: string }) => {
    const chatId = input.chatId.trim()
    const node = chatId
      ? [...lastTrees.values()].flatMap((tree) => tree.nodes).find((candidate) => candidate.chatId === chatId)
      : undefined
    const bot = node?.botName ?? node?.botId ?? ''
    if (!chatId || bot.length === 0) {
      return { ok: false as const, message: '找不到持有这条绑定的编排会话' }
    }
    const target = (input.targetChatId ?? '').trim()
    // A single target unbind drops just that row; no target clears every binding row for the session.
    const body = target
      ? [
          `${UNBIND_MARKER} 清理失效绑定`,
          `绑定表里仍有一行指向已关闭的会话 ${target}，请清理它：`,
          '1. 在 memory/session-bindings.md 里删掉该行，或把 status 改成 released。',
          '2. 该绑定对应的 Item 若仍未关闭，先把它关闭。',
          '3. 不要重新打开那个已关闭的会话。',
        ].join('\n')
      : [
          `${UNBIND_MARKER} 清理全部绑定`,
          `请静默删除 memory/session-bindings.md 中 session_id = ${chatId} 的全部绑定行。`,
        ].join('\n')
    const normalizedChatId = normalizeSessionId(chatId) ?? chatId.toLowerCase()
    const card =
      lastSnapshot?.cards.find(
        (candidate) =>
          candidate.cardId === chatId ||
          (normalizeSessionId(candidate.orchestratorChatId) ?? '') === normalizedChatId,
      ) ?? null
    const cardId = card?.cardId ?? normalizedChatId
    const operationKey = staleBindingUnbindOperationKey(cardId, chatId, target || null)
    const result = await transitionUnbindOperation({
      cardId,
      operationKey,
      mirrorCleanup: false,
      send: (request) =>
        sendUnbindMail(
          {
            bot,
            chatId,
            subject: `${UNBIND_MARKER} ${target ? '清理失效绑定' : '清理全部绑定'}`,
            body,
            payload: {
              kind: 'unbind',
              sessionId: chatId,
              target: target || null,
              scope: target ? 'target' : 'all',
            },
          },
          request,
        ),
    })
    const ok = result.status === 'sent' || result.status === 'alreadySent'
    return {
      ok,
      message: ok ? '已把解绑提示发给该编排会话' : '解绑提示发送失败：发送结果未知或未送达',
    }
  }))

  handle('taskflow.runWatchdogNow', (async (input: { refresh?: boolean } | undefined) => {
    // A person's immediate scan keeps the fresh semantics unless the caller explicitly opts into
    // reusing the caches (the scheduled period passes `{ fresh: false }`).
    const result = await runWatchdogCycle(undefined, { fresh: input?.refresh !== false })
    return {
      ok: result.ok,
      message: result.message,
      scannedAt: lastWatchdogScanAt ?? now(),
      watchdog: result.watchdog,
    }
  }))

  handle('taskflow.triggerWatchdogAction', (async (input: { alertId: string }) => {
    const alertId = (input?.alertId ?? '').trim()
    if (alertId.length === 0) {
      return { ok: false as const, message: '缺少告警 id', watchdog: watchdogNowView() }
    }
    const alert = lastWatchdogAlerts.find((candidate) => candidate.id === alertId)
    if (!alert) {
      return { ok: false as const, message: '这条告警已经消失', watchdog: watchdogNowView() }
    }
    if (alert.remediationMode === 'escalate_only') {
      // A red line only ever escalates, even when a person presses the button by hand.
      const entry = stored.watchdog[alertId]
      if (entry && entry.signature === watchdogSignature(alert) && entry.escalatedAt !== undefined) {
        return { ok: true as const, message: '该红线项已升级过，请人工核实后再决定', watchdog: watchdogNowView() }
      }
      const escalated = await runWatchdogCycle(alertId)
      return {
        ok: escalated.ok,
        message: escalated.ok ? '红线项不会自动处置，已升级给编排 Bot 与 owner' : escalated.message,
        watchdog: escalated.watchdog,
      }
    }
    const result = await runWatchdogCycle(alertId)
    return { ok: result.ok, message: result.message, watchdog: result.watchdog }
  }))

  handle(
    'taskflow.ignoreWatchdogAlert',
    (async (input: { alertId: string; hours?: number; permanent?: boolean }) => {
      const alertId = (input?.alertId ?? '').trim()
      const alert = lastWatchdogAlerts.find((candidate) => candidate.id === alertId)
      if (!alert) {
        return { ok: false as const, message: '这条告警已经消失', watchdog: watchdogNowView() }
      }
      const signature = watchdogSignature(alert)
      const previous = stored.watchdog[alertId]
      const base: WatchdogAlertState = {
        ...(previous && previous.signature === signature ? previous : {}),
        signature,
        kind: alert.kind,
      }
      if (input?.permanent === true) {
        // Permanent「不再提醒」binds to the semantic state signature (never the 24h window): clear
        // `ignoredUntil` so it can never be confused with a temporary ignore or counted as one.
        const entry: WatchdogAlertState = {
          ...base,
          permanentlyIgnoredSignature: alert.stateSignature ?? watchdogStateSignature(alert),
        }
        delete entry.ignoredUntil
        stored = { ...stored, watchdog: { ...stored.watchdog, [alertId]: entry } }
        lastWatchdogAlerts = applyWatchdogState(lastWatchdogAlerts, stored.watchdog, now())
        await persist(['watchdog'])
        await publishWatchdog(lastSnapshot)
        return {
          ok: true as const,
          message: '已设为不再提醒，底层状态变化后会自动恢复',
          watchdog: watchdogNowView(),
        }
      }
      const hours = clampNumber(input?.hours, WATCHDOG_IGNORE_MS / 3_600_000, 1, 168)
      const entry: WatchdogAlertState = {
        ...base,
        ignoredUntil: now() + hours * 3_600_000,
      }
      // A temporary ignore must never keep a stale permanent marker (it would inflate the permanent
      // count and survive the 24h window).
      delete entry.permanentlyIgnoredSignature
      stored = { ...stored, watchdog: { ...stored.watchdog, [alertId]: entry } }
      lastWatchdogAlerts = applyWatchdogState(lastWatchdogAlerts, stored.watchdog, now())
      await persist(['watchdog'])
      await publishWatchdog(lastSnapshot)
      return {
        ok: true as const,
        message: `已忽略该告警 ${hours} 小时，状态变化后会自动解除`,
        watchdog: watchdogNowView(),
      }
    }),
  )

  handle(
    'taskflow.restoreWatchdogIgnored',
    (async (input: { alertId?: string } | undefined) => {
      const alertId = (input?.alertId ?? '').trim()
      const next: WatchdogState = { ...stored.watchdog }
      const activeById = new Map(lastWatchdogAlerts.map((alert) => [alert.id, alert]))
      const hasScanResults = lastWatchdogAlerts.length > 0
      let clearedCount = 0
      let restoredCount = 0
      const matchesActive = (id: string, signature: string): boolean => {
        const alert = activeById.get(id)
        return alert !== undefined && signature === watchdogStateSignature(alert)
      }
      const clearPermanent = (id: string, countIt: boolean): void => {
        const entry = next[id]
        if (!entry || entry.permanentlyIgnoredSignature === undefined) return
        const signature = entry.permanentlyIgnoredSignature
        const active = hasScanResults && matchesActive(id, signature)
        // On a single undo, stale markers elsewhere are still cleaned up, but a live permanent ignore
        // on another alert is left untouched.
        if (!countIt && active) return
        const copy: WatchdogAlertState = { ...entry }
        delete copy.permanentlyIgnoredSignature
        next[id] = copy
        clearedCount += 1
        if (active) restoredCount += 1
      }
      if (alertId.length > 0) {
        // Sweep stale markers left behind by alerts that no longer exist or changed state.
        if (hasScanResults) {
          for (const id of Object.keys(next)) {
            if (id === alertId) continue
            const entry = next[id]
            if (!entry?.permanentlyIgnoredSignature) continue
            if (!matchesActive(id, entry.permanentlyIgnoredSignature)) clearPermanent(id, false)
          }
        }
        clearPermanent(alertId, true)
      } else {
        for (const id of Object.keys(next)) clearPermanent(id, true)
      }
      // With no scan result yet, fall back to the number of cleared entries.
      if (!hasScanResults) restoredCount = clearedCount
      stored = { ...stored, watchdog: next }
      lastWatchdogAlerts = applyWatchdogState(lastWatchdogAlerts, stored.watchdog, now())
      await persist(['watchdog'])
      await publishWatchdog(lastSnapshot)
      const message =
        restoredCount > 0
          ? `已恢复 ${restoredCount} 条不再提醒的巡检项`
          : '没有需要恢复的不再提醒巡检项'
      return { ok: true as const, restoredCount, watchdog: watchdogNowView(), message }
    }),
  )

  handle('taskflow.delegateWatchdogToOrchestrator', (async (input: { alertId: string }) => {
    const alertId = (input?.alertId ?? '').trim()
    const alert = lastWatchdogAlerts.find((candidate) => candidate.id === alertId)
    if (!alert) {
      return { ok: false as const, message: '这条告警已经消失', watchdog: watchdogNowView() }
    }
    const orchestrator = orchestratorTarget()
    if (!orchestrator) {
      return { ok: false as const, message: '请先配置编排 Bot', watchdog: watchdogNowView() }
    }
    // A double click, or a click while A1's cycle is already mailing this finding: never open a second
    // chat for it.
    if (delegatingAlerts.has(alertId)) {
      return { ok: false as const, message: '这条告警正在转交中，请稍候', watchdog: watchdogNowView() }
    }
    const signature = watchdogSignature(alert)
    const previous = stored.watchdog[alertId]
    // Already handed over: an idempotent answer, so a stale drawer cannot open a duplicate chat.
    if (
      previous &&
      previous.signature === signature &&
      previous.delegatedUntil !== undefined &&
      previous.delegatedUntil > now()
    ) {
      return {
        ok: true as const,
        message: '这条告警已经交给编排 Bot 处理，无需重复转交',
        newChatId: previous.delegatedChatId ?? null,
        watchdog: watchdogNowView(),
      }
    }
    // A standard orchestration task, not a silent self-heal: no watchdog marker, so the orchestrator
    // opens a real「推进中」card and routes it to whichever specialist bot fits.
    const delegation = buildDelegationToOrchestrator(alert)
    delegatingAlerts.add(alertId)
    try {
      let sent: HandoffResult
      try {
        sent = await sendHandoffReliable({
          bot: orchestrator.botName,
          chat: 'new',
          subject: delegation.subject,
          body: delegation.body,
          type: 'handoff',
          payload: JSON.stringify({ kind: 'delegation', alertId: delegation.alertId }),
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return { ok: false as const, message: `交给编排 Bot 失败：${reason}`, watchdog: watchdogNowView() }
      }
      if (!sent.ok) {
        // Nothing was delivered, so nothing is marked: the alert stays visible for a real retry.
        return { ok: false as const, message: `交给编排 Bot 失败：${sent.message}`, watchdog: watchdogNowView() }
      }
      const newChatId = await resolveNewChatId(getCli(), sent)
      // The person handed it over: suppress both automatic re-dispatch and escalation for 24h, and hide
      // it from the drawer/pill so the red dot stops nagging while it is being fixed.
      const entry: WatchdogAlertState = {
        ...(previous && previous.signature === signature ? previous : {}),
        signature,
        kind: alert.kind,
        delegatedUntil: now() + WATCHDOG_IGNORE_MS,
      }
      if (newChatId) entry.delegatedChatId = newChatId
      stored = { ...stored, watchdog: { ...stored.watchdog, [alertId]: entry } }
      lastWatchdogAlerts = applyWatchdogState(lastWatchdogAlerts, stored.watchdog, now())
      await persist(['watchdog'])
      await publishWatchdog(lastSnapshot)
      // A non-blocking rebuild, so the task card this delegation just opened reaches「推进中」quickly.
      void refresh(false, { bypassGap: true })
      return {
        ok: true as const,
        message: `已交给 ${orchestrator.botName} 新建会话处理`,
        newChatId: newChatId || null,
        watchdog: watchdogNowView(),
      }
    } finally {
      delegatingAlerts.delete(alertId)
    }
  }))

  disposables.push(
    orca.hooks.on('agent.prompt.before', async (event, next) => {
      try {
        // The orchestrator's own turns are never downstream: injecting the protocol into them would
        // make it police itself and drop its own replies (or answer a downstream `handoff` as if it
        // were the dispatched worker). A downstream (status)/(reply) report still gets a concise
        // three-state reminder so the orchestrator records this session accurately.
        const ownerAnswerNeedsBlock =
          detectOwnerAnswerPrompt(event.prompt) !== null &&
          !event.prompt.includes(OWNER_ANSWER_PROTOCOL_MARKER)
        if (isOrchestratorOwnTerminal(event.terminalId) && !ownerAnswerNeedsBlock) {
          if (
            settings.enablePromptProtocolHook &&
            event.inputKind === 'orchestration' &&
            shouldAppendOrchestratorHint(event.prompt)
          ) {
            return next({ ...event, prompt: appendOrchestratorStateHint(event.prompt) })
          }
          return next(event)
        }
        const decision = decide(event, {
          enabled: settings.enablePromptProtocolHook,
          orchestratorBot: settings.orchestratorBot,
          orchestratorChatIds: lastOrchestratorChatIds,
          chainChatIds: lastChainChatIds,
        })
        if (decision.action === 'inject') return next({ ...event, prompt: decision.prompt })
        return next(event)
      } catch (error) {
        orca.log(`task-flow: 协议注入异常，已放行原 prompt：${String(error)}`)
        return next(event)
      }
    }),
  )

  for (const event of ['workspace.created', 'workspace.removed'] as const) {
    disposables.push(orca.events.on(event, () => refreshSoon()))
  }

  // A cross-workspace move must drop the manual card lock the moment Orca reports it, without
  // waiting for the debounce or a CLI poll.
  disposables.push(
    orca.events.on('workspace.changed', (payload) => {
      const workspaceId = (payload as { context?: { workspaceId?: string } } | null)?.context?.workspaceId
      if (workspaceId && workspaceId !== lastFocusedWorkspaceId) {
        const jumped = spareJumpWorkspace(workspaceId)
        lastFocusedWorkspaceId = workspaceId
        if (!jumped) {
          activeEventSessionId = null
          selectedChatId = null
          manualHighlightNodeId = null
        }
      }
      // A workspace change we just caused (opening the board / a card jump) must not fire a fresh
      // poll storm right as the target view mounts; its own Stale-While-Revalidate pull repaints it.
      if (now() < suppressWorkspaceChangeUntil) return
      refreshSoon()
    }),
  )

  disposables.push(
    orca.events.on('agent.status.changed', (payload) => {
      // A session Orca reports in the orchestrator's own workspace is the orchestrator's, not a
      // downstream one — remembered at once, so the next prompt is gated even before a poll lands.
      if (isOrchestratorWorkspace(payload.workspaceId)) {
        noteOrchestratorTerminal(payload.sessionId)
        noteOrchestratorTerminal(payload.terminalId)
        noteOrchestratorTerminal(payload.paneKey)
      }
      // Follow the most recently active conversation inside the focused workspace: when the event
      // names a session in the current chain, remember it so the refresh highlights that node.
      const sessionId = normalizeSessionId(payload.sessionId)
      const eventWorkspace = (payload.workspaceId ?? '').trim().toLowerCase()
      const focused = (lastFocusedWorkspaceId ?? '').trim().toLowerCase()
      const inFocusedWorkspace =
        focused.length === 0 ||
        eventWorkspace.length === 0 ||
        eventWorkspace === focused ||
        eventWorkspace.endsWith(`::${focused}`) ||
        focused.endsWith(`::${eventWorkspace}`)
      if (sessionId && inFocusedWorkspace && lastChainChatIds.includes(sessionId)) {
        activeEventSessionId = sessionId
      }
      // A repeated heartbeat (the same normalized state for the same session) carries no new
      // information: ignore it instead of scheduling yet another refresh.
      const agentKey = sessionId || (payload.paneKey ?? '').trim() || (payload.terminalId ?? '').trim()
      const nextState = (payload.state ?? '').trim().toLowerCase()
      const previousState = agentKey ? lastAgentState.get(agentKey) : undefined
      if (agentKey) lastAgentState.set(agentKey, nextState)
      if (agentKey && nextState !== '' && previousState === nextState) return
      // On a background board, an agent that belongs to no orchestrator/closeout/tracked chain must
      // not wake a full CLI refresh; only a session that can change what the board shows does.
      if (!boardActive()) {
        const relevant =
          isOrchestratorWorkspace(payload.workspaceId) ||
          (agentKey !== '' &&
            (isOrchestratorOwnTerminal(agentKey) ||
              lastChainChatIds.includes(agentKey) ||
              lastOrchestratorChatIds.includes(agentKey)))
        if (!relevant) return
      }
      refreshSoon()
    }),
  )

  disposables.push(
    orca.settings.onDidChange((change) => {
      const previous = settings
      void loadSettings().then(() => {
        if (disposed) return
        forgetSettingsCaches(previous, settings)
        // A person flipping the sidebar toggle in Orca's own Settings hides/shows the board project now;
        // the value check also catches a batched change that arrives under a different/absent key.
        if (
          change?.key === 'showBoardProjectInSidebar' ||
          previous.showBoardProjectInSidebar !== settings.showBoardProjectInSidebar
        ) {
          void syncBoardProjectVisibility()
        }
        scheduleWatchdog()
        scheduleMobileWebReconcile()
        // The new configuration decides the Bot faces and the Git probes: never serve the old caches.
        return refresh(true)
      })
    }),
  )

  loadPromise = (async () => {
    await loadStored()
    if (disposed) return
    await loadSettings()
  })().finally(() => {
    loadPromiseResolved = true
    if (storageReady && !disposed) settleStorageReadyWaiters('ready')
  })
  void (async () => {
    if (!(await awaitLoadReady())) return
    await reconcileMobileWeb()
    if (disposed) return
    // Startup is「board active」for a short while (the first-install board is opening), so an early
    // agent event is never wrongly suppressed as a background heartbeat.
    lastBoardRequestAt = now()
    // The anchor document exists from the first start, and the one global board is opened exactly
    // once per install — after that a restart never steals focus again.
    await prepareBoardFile()
    if (disposed) return
    if (deps.mcpPort !== undefined && deps.mcpPort !== null) {
      try {
        const handler = createMcpMessageHandler({ tools: mcpTools, log: (message) => orca.log(message) })
        const server = await startTaskFlowMcpHttpServer({
          port: deps.mcpPort,
          handleMessage: handler,
          log: (message) => orca.log(message),
        })
        if (disposed) {
          void server.close()
          return
        }
        mcpServer = server
      } catch (error) {
        orca.log(
          `task-flow: MCP 端点未启动（${error instanceof Error ? error.message : String(error)}），其余功能照常运行`,
        )
      }
    }
    if (disposed) return
    await orca.host
      .call('statusBar.update', { id: STATUS_BAR_ID, text: 'Task Flow', tone: 'neutral' })
      .catch(() => {})
    if (disposed) return
    await ensureFirstRunBoard()
    if (disposed) return
    // Cover upgrades and restarts: if the board workspace already exists, sync its sidebar visibility
    // once (this never creates a project — it is a no-op when the board is not registered).
    void syncBoardProjectVisibility()
    startupFinished = true
    await refresh()
    if (disposed) return
    schedule(settings.refreshSeconds * 1000)
    scheduleWatchdog()
  })()

  return {
    refresh,
    get mcpUrl() {
      return mcpServer?.url ?? null
    },
    async dispose(): Promise<void> {
      disposed = true
      signalDisposed?.()
      signalDisposed = null
      settleStorageReadyWaiters('disposed')
      if (timer) clearTimeout(timer)
      if (debounceTimer) clearTimeout(debounceTimer)
      if (gapTimer) clearTimeout(gapTimer)
      if (watchdogTimer) clearTimeout(watchdogTimer)
      if (mobileReconcileTimer) clearTimeout(mobileReconcileTimer)
      if (loadRetryTimer) clearTimeout(loadRetryTimer)
      if (legacyResidualTimer) clearTimeout(legacyResidualTimer)
      timer = null
      debounceTimer = null
      gapTimer = null
      watchdogTimer = null
      mobileReconcileTimer = null
      loadRetryTimer = null
      legacyResidualTimer = null
      void mobileReconcileChain
        .catch(() => undefined)
        .finally(() => closeMobileServer())
      void closeMobileServer()
      mobileSendLocks.clear()
      mobileSendCache.clear()
      // Stop the first-install registration poll: clear its pending timer and wake its loop to exit.
      if (boardPollTimer) clearTimeout(boardPollTimer)
      boardPollTimer = null
      boardPollCancel?.()
      boardPollCancel = null
      void mcpServer?.close()
      mcpServer = null
      for (const disposable of disposables) disposable.dispose()
      disposables.length = 0
      lastSnapshot = null
      lastSnapshotAt = 0
      lastPublishedSignature = null
      lastSnapshotSignature = null
      lastStatusBarSignature = null
      orchestratorOwnTerminals.clear()
      orchestratorOwnTerminalAt.clear()
      gitProbeCache.clear()
      gitProbeFreshAt.clear()
      gitProbeAt.clear()
      botFaceCache.clear()
      avatarDataCache.clear()
      agentCliManager.dispose()
      const pendingWrite = persistChain.catch(() => undefined)
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(resolve, DISPOSE_PERSIST_TIMEOUT_MS)
      })
      try {
        await Promise.race([pendingWrite, timeout])
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle)
      }
    },
  }
}

