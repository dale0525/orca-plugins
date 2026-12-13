// The worker runtime: settings, the polling loop, the event-driven refresh, the status bar, the
// prompt hook and every board RPC handler. All IO arrives through `OrcaCli` and the Orca
// worker API, so the whole runtime can be mounted in a test with a fake CLI.
import type { OrcaWorkerApi } from 'orca/worker'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  BOARD_FILE_NAME,
  ensureBoardFile,
  PLUGIN_KEY,
  pluginDataDir,
  sameFolderPath,
  type PathEnv,
} from './board-file.ts'
import {
  advanceCleanup,
  executeCleanup,
  inspectCleanup,
  type BotTarget,
  type ChatCleanupFacts,
  type CleanupIo,
} from './cleanup-orchestrator.ts'
import { buildGraph, normalizeSessionId, normalizeWorkerState, resolveBot, slimTreeForSnapshot, type GraphInput, type GraphResult } from './graph-builder.ts'
import { NO_REPLY_HINT, UNBIND_MARKER } from './protocol.ts'
import {
  createOrcaCli,
  resolveActiveTerminal,
  type ActiveTerminalIdentity,
  type HandoffResult,
  type OrcaCli,
} from './orca-cli.ts'
import { readBotAvatar, avatarFingerprint, initialsAvatar, readProfileStateAvatars, type AvatarCache } from './avatars.ts'
import { decidePromptHook, shouldAppendOrchestratorHint, appendOrchestratorStateHint } from './prompt-hook.ts'
import {
  applyWatchdogState,
  buildDelegationToOrchestrator,
  collectWatchdogInput,
  planWatchdogActions,
  pruneWatchdogState,
  scanWatchdog,
  watchdogSignature,
  watchdogView,
  WATCHDOG_IGNORE_MS,
  type WatchdogAction,
  type WatchdogAlertState,
  type WatchdogState,
} from './watchdog.ts'
import type {
  AvatarInfo,
  BoardCard,
  CloseoutInspection,
  CloseoutTier,
  FlowCardNode,
  FocusResult,
  FocusTarget,
  GitProbe,
  LaneId,
  LocalTodo,
  RawBot,
  RawChat,
  RawItem,
  RawAgent,
  RawWorker,
  RawWorkerShow,
  RawWork,
  RawWorktree,
  SessionRelationTree,
  SettingsView,
  Snapshot,
  StoredCardState,
  WatchdogAlert,
  WatchdogView,
} from './protocol.ts'

const STATUS_BAR_ID = 'task-flow-status'
const STORAGE_KEY = 'taskflow.state.v1'
/** Beyond this a snapshot post is trimmed before it risks the 256 KiB host cap. */
const SNAPSHOT_SAFE_BYTES = 200 * 1024
const BOARD_ACTIVE_MS = 90_000
const IDLE_REFRESH_MS = 60_000
const EVENT_DEBOUNCE_MS = 800
/** A bot's face is re-read from disk at most this often; a manual refresh or a new bot forces it. */
const AVATAR_CACHE_TTL_MS = 5 * 60_000
/** How long after a card jump the workspace switch it caused may still be treated as its own. */
const KEEP_HIGHLIGHT_MS = 3000
const MAX_BOTS = 16
const MAX_WORKER_DETAILS = 12
/** Upper bound on the settled-detail cache; a periodic wipe is forbidden (it drops live cards). */
const MAX_WORKER_DETAIL_CACHE = 500
/** How many succeeded-but-unverifiable workers we (re)probe per refresh to prove a handoff. */
const MAX_UNVERIFIABLE_DETAILS = 12
/** At most this many `worker-show` probes run at once in one refresh, so a cold start or a failing
 *  CLI can never fan the detail probes out into a CLI storm. */
const MAX_WORKER_DETAIL_CONCURRENCY = 6
const MAX_PROBED_WORKTREES = 24

export const DEFAULT_SETTINGS: SettingsView = {
  orchestratorBot: '',
  closeoutBot: '',
  bindingFilePath: '',
  refreshSeconds: 15,
  autoCollapseArchivedHours: 24,
  enablePromptProtocolHook: true,
  showHomeChat: false,
  orcaCli: '',
  watchdogEnabled: true,
  watchdogIntervalMinutes: 5,
  watchdogAutoDispatch: true,
  watchdogAutoDelegate: true,
  watchdogStaleHours: 24,
}

type StoredState = {
  cards: Record<string, StoredCardState>
  watchdog: WatchdogState
  todos: LocalTodo[]
  /** Set once the first-install board open has succeeded, so a restart never steals focus again. */
  onboardingOpened?: boolean
}

export type RuntimeDeps = {
  cli?: OrcaCli
  now?: () => number
  env?: PathEnv
  /** Overridable so a test can prove the hook fails open when its own logic throws. */
  decide?: typeof decidePromptHook
  /** An explicit `profile-state.db`; `null` disables it so a test never reads the host's database. */
  profileStateDbPath?: string | null
}

export type WorkerRuntime = {
  /** `fresh` bypasses the in-memory Git and Bot-face caches, even if a poll is already running. */
  refresh(fresh?: boolean): Promise<Snapshot | null>
  dispose(): void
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
    const newest = cache.get(path)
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
  }
}

/**
 * The chat id a `--chat new` handoff created. `orca orchestration send` usually prints no chat id, so
 * the receipt's `messageId` is read back from the inbox row's `to_handle`. '' when neither knows it,
 * which is never treated as a failure.
 */
export async function resolveNewChatId(cli: OrcaCli, sent: HandoffResult): Promise<string> {
  // A printed id may still carry a `chat:` / `orca_session_id:` prefix; the chat index is keyed by the
  // bare lowercase id, so an unnormalised one would be looked up and never found.
  const printed = normalizeSessionId(sent.message)
  if (printed) return printed
  if (!sent.messageId) return ''
  const inbox = await cli.orchestrationInbox(60)
  const hit = inbox.find((message) => message.id === sent.messageId)
  return (hit?.to_handle ? normalizeSessionId(hit.to_handle) : null) ?? ''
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
  const said = typeof chat.lastSaid === 'string' ? chat.lastSaid.trim() : ''
  if (said.length === 0) return false
  if ((chat.lastActivityAt ?? 0) <= cleanup.startedAt) return false
  const baseline = cleanup.closeoutBaselineLastSaid
  if (baseline !== undefined && said === baseline.trim()) return false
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
    out.push({
      id,
      title,
      description: typeof record.description === 'string' ? record.description : '',
      createdAt: typeof record.createdAt === 'number' ? record.createdAt : 0,
      updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
      ...(typeof record.targetBot === 'string' && record.targetBot.trim()
        ? { targetBot: record.targetBot.trim().slice(0, 64) }
        : {}),
      ...(typeof record.linkedChatId === 'string' && record.linkedChatId.trim()
        ? { linkedChatId: record.linkedChatId.trim() }
        : {}),
    })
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
 * Per-chat facts the `cleaning` gate reads: open Items, live Workers, a `working` Agent, last activity.
 * It does NOT rely on `tree.nodes` alone: the current `cleanup.pendingChatIds` and `closeoutChatId` from a
 * `delegate_closeout_then_clean` run are extra chats that may never enter the tree, so every fact is
 * derived from the full `chats` / `items` / `workers` / `agents` data keyed by `normalizeSessionId`.
 * `openItemsCount` is `null` when the chat cannot be attributed to a Bot whose item list was reliably
 * read, so a「未知」chat can only be reclaimed through Condition A and never through a false「零个 Item」.
 */
function chatCleanupFactsOf(input: {
  tree: SessionRelationTree
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  agents: RawAgent[]
  unknownItemBots: Set<string>
  /** Chat ids that must have facts even when absent from `tree.nodes` (pending / closeout chats). */
  extraChatIds: Iterable<string>
}): Record<string, ChatCleanupFacts> {
  const { tree, chatsByBot, itemsByBot, workers, workerDetails, agents, unknownItemBots, extraChatIds } =
    input

  // chatId -> owning Bot + chat record, from the full chat list.
  const chatIndex = new Map<string, { botId: string; chat: RawChat }>()
  for (const [botId, chats] of Object.entries(chatsByBot)) {
    for (const chat of chats) {
      const id = normalizeSessionId(chat.id)
      if (id && !chatIndex.has(id)) chatIndex.set(id, { botId, chat })
    }
  }

  // Per-chat open Item count + the Bot that owns those items, from the full item lists.
  const openItemsByChat = new Map<string, number>()
  const itemBotByChat = new Map<string, string>()
  for (const [botId, items] of Object.entries(itemsByBot)) {
    for (const item of items) {
      const chatId = normalizeSessionId(item.chat?.id)
      if (!chatId) continue
      itemBotByChat.set(chatId, botId)
      const open = !CLOSED_ITEM_STATES.has((item.status ?? '').trim().toLowerCase())
      const current = openItemsByChat.get(chatId) ?? 0
      openItemsByChat.set(chatId, current + (open ? 1 : 0))
    }
  }

  // dispatch -> its executing session (worker effects), so a Worker is attributed to the chat it runs in.
  const sessionByDispatch = new Map<string, string>()
  for (const [dispatchId, detail] of Object.entries(workerDetails)) {
    const sid = normalizeSessionId(
      detail?.worker?.effects?.find((effect) => effect.kind === 'terminal' && effect.sessionId)?.sessionId,
    )
    if (sid) sessionByDispatch.set(dispatchId, sid)
  }
  // dispatch -> owning chat, mirroring the tree: its executing session when that is a real chat, else the
  // chat that dispatched it. Only dispatches linked by an Item count (matching how the tree builds workers).
  const ownerByDispatch = new Map<string, string>()
  for (const items of Object.values(itemsByBot)) {
    for (const item of items) {
      const chatId = normalizeSessionId(item.chat?.id)
      if (!chatId) continue
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch' || !link.ref) continue
        const sid = sessionByDispatch.get(link.ref)
        ownerByDispatch.set(link.ref, sid && chatIndex.has(sid) ? sid : chatId)
      }
    }
  }
  const activeWorkerByChat = new Map<string, number>()
  for (const worker of workers) {
    if (normalizeWorkerState(worker.state) !== 'working') continue
    if ((worker.liveness ?? 'live') !== 'live') continue
    const owner = ownerByDispatch.get(worker.dispatchId)
    if (owner) activeWorkerByChat.set(owner, (activeWorkerByChat.get(owner) ?? 0) + 1)
  }

  const workingSessions = new Set<string>()
  for (const agent of agents) {
    const id = normalizeSessionId(agent.orcaSessionId)
    if (id && (agent.state ?? '').trim().toLowerCase() === 'working') workingSessions.add(id)
  }

  const want = new Set<string>()
  for (const node of tree.nodes) {
    const id = normalizeSessionId(node.chatId)
    if (id) want.add(id)
  }
  for (const raw of extraChatIds) {
    const id = normalizeSessionId(raw)
    if (id) want.add(id)
  }

  const facts: Record<string, ChatCleanupFacts> = {}
  for (const chatId of want) {
    const info = chatIndex.get(chatId)
    const botId = itemBotByChat.get(chatId) ?? info?.botId ?? null
    // Items are known only when the chat maps to a Bot whose item list we actually read.
    const itemsKnown = Boolean(botId) && !unknownItemBots.has(botId as string)
    facts[chatId] = {
      closed: info?.chat.closed === true,
      openItemsCount: itemsKnown ? (openItemsByChat.get(chatId) ?? 0) : null,
      activeWorkerCount: activeWorkerByChat.get(chatId) ?? 0,
      hasWorkingAgent: workingSessions.has(chatId),
      lastActivityAt: info?.chat.lastActivityAt ?? null,
    }
  }
  return facts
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
const CLOSED_ITEM_STATES = new Set(['done', 'canceled', 'cancelled'])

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
}): string[] {
  const workerByDispatch = new Map(input.workers.map((worker) => [worker.dispatchId, worker]))
  const cached = input.cachedDispatchIds ?? new Set<string>()
  const retained = input.retainedSessionChatIds ?? new Set<string>()

  type Row = { dispatchId: string; openItem: boolean; retained: boolean; at: number }
  const rowByDispatch = new Map<string, Row>()
  const groupOfDispatch = new Map<string, string>()
  const noteGroup = (groupKey: string, dispatchId: string): void => {
    if (!groupOfDispatch.has(dispatchId)) groupOfDispatch.set(dispatchId, groupKey)
  }

  for (const items of Object.values(input.itemsByBot)) {
    for (const item of items) {
      const open = !CLOSED_ITEM_STATES.has((item.status ?? '').trim().toLowerCase())
      const session = normalizeSessionId(item.chat?.id)
      const isRetained = open || (session !== null && retained.has(session))
      // Group by the owning session so one conversation with several Items cannot hog round 1;
      // fall back to the Item when the Item carries no chat.
      const groupKey = session ? `session:${session}` : `item:${item.uid}`
      for (const link of item.links ?? []) {
        if (link.kind !== 'dispatch' || !link.ref) continue
        const row = rowByDispatch.get(link.ref) ?? { dispatchId: link.ref, openItem: false, retained: false, at: 0 }
        row.openItem = row.openItem || open
        row.retained = row.retained || isRetained
        row.at = Math.max(row.at, link.startedAt ?? 0, workerByDispatch.get(link.ref)?.startedAt ?? 0)
        rowByDispatch.set(link.ref, row)
        noteGroup(groupKey, link.ref)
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
      const live = (worker.liveness ?? 'live') === 'live'
      if (live || !SETTLED_DISPATCH_STATES.has(state)) return 0
    }
    return row.openItem || row.retained ? 1 : 2
  }

  // Tier 2 is closed history that is not on any board card: its detail changes nothing the person
  // sees, so probing it again every 15s is a pure CLI storm. Only tiers 0/1 are worth a probe.
  const flat = [...rowByDispatch.keys()]
    .filter((dispatchId) => !cached.has(dispatchId) && tierOf(dispatchId) < 2)
    .sort((left, right) => tierOf(left) - tierOf(right) || rowByDispatch.get(right)!.at - rowByDispatch.get(left)!.at)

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

/** Two cleanup records name the same run when the stamp the user's action set is unchanged. */
function sameCleanup(
  left: StoredCardState['cleanup'] | undefined,
  right: NonNullable<StoredCardState['cleanup']>,
): boolean {
  if (!left) return false
  return (
    left.state === right.state &&
    left.mode === right.mode &&
    left.startedAt === right.startedAt &&
    left.updatedAt === right.updatedAt
  )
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
  return {
    ...snapshot,
    tree: snapshot.tree ? slimTreeForSnapshot(snapshot.tree) : null,
    cards: snapshot.cards.map(trimCardWorkers),
  }
}

/** A last-resort trim when even the slim snapshot is over the safe cap (never fatal). */
function hardTrimSnapshot(snapshot: Snapshot): Snapshot {
  return {
    ...snapshot,
    tree: snapshot.tree ? { ...slimTreeForSnapshot(snapshot.tree), nodes: [] } : null,
    cards: snapshot.cards.map((card) => ({ ...trimCardWorkers(card), workers: [], embeddedNodes: [] })),
  }
}

export function createWorkerRuntime(orca: OrcaWorkerApi, deps: RuntimeDeps = {}): WorkerRuntime {
  const now = deps.now ?? (() => Date.now())
  const decide = deps.decide ?? decidePromptHook
  const env = deps.env ?? process.env
  const disposables: { dispose(): void }[] = []
  const workerDetailCache = new Map<string, RawWorkerShow>()
  const warnings: string[] = []

  let settings: SettingsView = { ...DEFAULT_SETTINGS }
  let stored: StoredState = { cards: {}, watchdog: {}, todos: [] }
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
  let lastFlowNodes = new Map<string, FlowCardNode>()
  let lastFlowNodeCard: Record<string, string> = {}
  /** The middle bar's active-session key from the last refresh, to detect a real switch. */
  let lastActiveSessionKey: string | null = null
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
  let orchestratorOwnTerminalsFor = ''
  /** The bot home worktree ids, to tell the orchestrator's own agent events from downstream ones. */
  let lastOrchestratorWorkspaceIds = new Set<string>()
  let lastWorktreePaths = new Set<string>()
  let lastChatsByBot: Record<string, RawChat[]> = {}
  /** The last full `bot item list` per Bot, so a cleanup fact lookup is not limited to tree chats. */
  let lastItemsByBot: Record<string, RawItem[]> = {}
  /** The last `worker-list` rows and their details, to attribute active Workers to a chat. */
  let lastWorkers: RawWorker[] = []
  let lastWorkerDetails: Record<string, RawWorkerShow> = {}
  /** The last `agents.list` rows: a closeout chat with a `working` agent has not reported yet. */
  let lastAgents: RawAgent[] = []
  /** Bots whose most recent `bot item list` fetch failed: their chats' items are「未知」, never「零」. */
  let lastItemsUnknownBots = new Set<string>()
  let lastTrees = new Map<string, GraphResult['trees'][number]>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null
  let watchdogRunning = false
  let lastWatchdogAlerts: WatchdogAlert[] = []
  /**
   * Alerts whose delegation is in flight — a person's click and A1's own cycle share this lock, so two
   * paths can never open two orchestrator chats for the same finding.
   */
  const delegatingAlerts = new Set<string>()
  let lastWatchdogScanAt: number | null = null
  let inFlight: Promise<Snapshot | null> | null = null
  /** Whether the run being shared right now was asked to bypass the Git/avatar caches. */
  let inFlightFresh = false
  let refreshQueued = false
  /** A queued refresh that must bypass the caches (manual refresh / watchdog / settings change). */
  let refreshQueuedFresh = false
  let disposed = false

  let cli: OrcaCli | null = deps.cli ?? null
  let cliSelector = settings.orcaCli

  const getCli = (): OrcaCli => {
    if (deps.cli) return deps.cli
    if (!cli || cliSelector !== settings.orcaCli) {
      cliSelector = settings.orcaCli
      cli = createOrcaCli({ orcaCli: settings.orcaCli, env, onWarning: (message) => noteWarning(message) })
    }
    return cli
  }

  const noteWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }

  /** Folds a terminal, pane or session handle to the bare lowercase id the hook compares on. */
  const noteOrchestratorTerminal = (handle: string | null | undefined): void => {
    const id = normalizeSessionId(handle)
    if (id) orchestratorOwnTerminals.add(id)
  }

  /**
   * Drops the terminals cached for a previous orchestrator bot. Called the moment the setting
   * changes, so a cleared or switched `orchestratorBot` never keeps gating on stale ids until the
   * next poll's `agents.list` refills the set.
   */
  const forgetOrchestratorTerminals = (orchestratorBot: string): void => {
    if (orchestratorOwnTerminalsFor === orchestratorBot) return
    orchestratorOwnTerminals.clear()
    orchestratorOwnTerminalsFor = orchestratorBot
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

  const persist = async (): Promise<void> => {
    await orca.storage.set(STORAGE_KEY, stored as never).catch((error) => {
      orca.log(`task-flow: 保存清理追踪态失败：${String(error)}`)
    })
  }

  const cardState = (cardId: string): StoredCardState => stored.cards[cardId] ?? {}

  const setCardState = async (cardId: string, next: StoredCardState): Promise<void> => {
    stored = { ...stored, cards: { ...stored.cards, [cardId]: next } }
    await persist()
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
      if (!bots.some((bot) => bot.id === botId)) botFaceCache.delete(botId)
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
          const dataUrl = resolved.kind === 'dataUrl' ? resolved.value : null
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
  ): Promise<{
    input: GraphInput
    chatsByBot: Record<string, RawChat[]>
    itemsUnknownBots: Set<string>
  }> => {
    const client = getCli()
    const bots = await client.botList()
    // A failed probe still answers with an empty list: the diagnostic is what tells「没有 Bot」
    // apart from「orca 跑不起来」, so the board can say which one it is.
    lastCliError = client.lastError?.() ?? null
    if (bots.length === 0) noteWarning('orca bot list 没有返回任何 Bot')
    const usedBots = bots.slice(0, MAX_BOTS)
    const orchestrator = resolveBot(bots, settings.orchestratorBot)
    if (settings.orchestratorBot.trim().length > 0 && !orchestrator) {
      noteWarning(`设置里的编排 Bot「${settings.orchestratorBot}」不在 orca bot list 里`)
    }

    const [chatsLists, itemsLists, workLists] = await Promise.all([
      Promise.all(usedBots.map((bot) => client.botChats(bot.id))),
      Promise.all(usedBots.map((bot) => client.botItems(bot.id))),
      Promise.all(usedBots.map((bot) => client.botWork(bot.id))),
    ])
    const chatsByBot: Record<string, RawChat[]> = {}
    const itemsByBot: Record<string, RawItem[]> = {}
    const workByBot: Record<string, RawWork[]> = {}
    usedBots.forEach((bot, index) => {
      chatsByBot[bot.id] = chatsLists[index] ?? []
      itemsByBot[bot.id] = itemsLists[index] ?? []
      workByBot[bot.id] = workLists[index] ?? []
    })
    // A failed `bot item list` returns an empty list just like a real empty Bot: remember which Bots
    // failed so a chat's「0 open Item」is only trusted when its Bot's items were really read.
    const itemsUnknownBots = client.botItemsFailedBots?.() ?? new Set<string>()

    const [worktrees, workers, inbox, agents] = await Promise.all([
      client.worktreePs(300),
      client.orchestrationWorkerList(),
      client.orchestrationInbox(60),
      client.agentList(),
    ])
    lastWorktreePaths = new Set(
      worktrees.map((worktree) => worktree.path).filter((path): path is string => Boolean(path)),
    )
    // A checkout re-created on the same path is a different worktree: a probe left over from a path
    // that no longer exists must never satisfy the cache again (it is re-probed when it comes back).
    for (const path of gitProbeCache.keys()) {
      if (!lastWorktreePaths.has(path)) gitProbeCache.delete(path)
    }

    const botHomes = orchestrator
      ? worktrees.filter((worktree) => worktree.botHome === true && worktree.bot === orchestrator.name)
      : []
    const botHome = botHomes[0]
    lastOrchestratorWorkspaceIds = new Set(botHomes.map((worktree) => worktree.worktreeId.toLowerCase()))
    const bindingsPath = resolveBindingsPath(botHome?.path ?? null)
    const bindings = bindingsPath ? await client.readBindings(bindingsPath) : []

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
    for (const items of Object.values(itemsByBot)) {
      for (const item of items) {
        for (const link of item.links ?? []) {
          if (link.kind === 'dispatch' && link.ref) linkedDispatchIds.add(link.ref)
        }
      }
    }
    for (const worker of workers) linkedDispatchIds.add(worker.dispatchId)

    const workerDetails: Record<string, RawWorkerShow> = {}
    const workerByDispatch = new Map(workers.map((worker) => [worker.dispatchId, worker]))
    // A succeeded-but-unverifiable worker's cached snapshot is only trusted once it proves the
    // handoff; a stale (pre-handoff) entry must be re-probed, so it never enters the skip set.
    const staleCachedDispatchIds = new Set<string>()
    const effectiveCachedDispatchIds = new Set<string>()
    for (const dispatchId of workerDetailCache.keys()) {
      if (
        isSucceededUnverifiable(workerByDispatch.get(dispatchId)) &&
        !detailHasHandoff(workerDetailCache.get(dispatchId))
      ) {
        staleCachedDispatchIds.add(dispatchId)
      } else {
        effectiveCachedDispatchIds.add(dispatchId)
      }
    }
    // The probe budget goes to the dispatches that can still change the board, not to the first
    // twelve ids `bot item list` happens to return. An Item that already has an effective cached
    // detail yields its first-round slot to a group that has none, so >12 cards keep rotating in.
    const baseDispatches = orderDispatchesForDetails({
      itemsByBot,
      workers,
      cachedDispatchIds: effectiveCachedDispatchIds,
      retainedSessionChatIds,
    }).slice(0, MAX_WORKER_DETAILS)
    // A succeeded-but-unverifiable worker is only a live-unknown red line when it did NOT hand its
    // terminal to a follow-up dispatch, and `worker-list` cannot prove that handoff on its own. Probe
    // those few rows so the watchdog reads the projection instead of guessing — bounded so a cold
    // start or a failing CLI cannot fan out: a per-round cap plus a concurrency limit below.
    const unverifiableDispatches = workers
      .filter((worker) => isSucceededUnverifiable(worker))
      .map((worker) => worker.dispatchId)
      .slice(0, MAX_UNVERIFIABLE_DETAILS)
    const detailDispatches = [...new Set([...baseDispatches, ...unverifiableDispatches])]
    // Serve everything we can from cache first; a stale handoff entry is bypassed and re-probed.
    const toProbe: string[] = []
    for (const dispatchId of detailDispatches) {
      const cached = workerDetailCache.get(dispatchId)
      if (cached && !staleCachedDispatchIds.has(dispatchId)) {
        workerDetails[dispatchId] = cached
      } else {
        toProbe.push(dispatchId)
      }
    }
    await mapWithConcurrency(toProbe, MAX_WORKER_DETAIL_CONCURRENCY, async (dispatchId) => {
      const detail = await client.orchestrationWorkerShow(dispatchId)
      if (!detail) return
      // A live worker's detail changes every poll; only a settled one may be reused — and a
      // succeeded-but-unverifiable one only once it actually proves the handoff, so a genuine unknown
      // keeps being re-checked instead of being frozen forever.
      const stillNeedsProof = isSucceededUnverifiable(workerByDispatch.get(dispatchId)) && !detailHasHandoff(detail)
      if (isSettledDetail(detail) && !stillNeedsProof) {
        workerDetailCache.set(dispatchId, detail)
      }
      workerDetails[dispatchId] = detail
    })
    // Reuse every cached settled detail for the dispatches the current cards link to: a dispatch that
    // long ago left the `worker-list` 100-row window still names its project, at zero extra CLI cost.
    for (const dispatchId of linkedDispatchIds) {
      if (workerDetails[dispatchId]) continue
      const cached = workerDetailCache.get(dispatchId)
      if (cached) workerDetails[dispatchId] = cached
    }
    // Never clear the whole cache: a periodic wipe would drop live cards' project attribution. Evict
    // oldest non-active entries only, and never an entry a current card still links to.
    evictWorkerDetailCache(workerDetailCache, linkedDispatchIds, MAX_WORKER_DETAIL_CACHE)

    // Another orchestrator owns a different set of terminals; the old ones must not linger.
    forgetOrchestratorTerminals(settings.orchestratorBot)
    const homeAgents = await Promise.all(
      botHomes.map((worktree) =>
        // A host without `agents.list` (or without that workspace) simply tells us nothing.
        orca.host.call('agents.list', { workspaceId: worktree.worktreeId }).catch(() => null),
      ),
    )
    for (const list of homeAgents) {
      for (const agent of list?.agents ?? []) {
        noteOrchestratorTerminal(agent.sessionId)
        noteOrchestratorTerminal(agent.terminalId)
      }
    }
    // Each bot's face, resolved from its own home (bot.json + uploaded image), so cards can show it
    // without the front end reading the disk. A bot with no local home falls back to initials.
    await resolveBotFaces(usedBots, worktrees, fresh)

    const [context, topology] = await Promise.all([
      orca.host.call('workspace.readContext').catch(() => null),
      client.terminalListVisualLayouts().catch(() => null),
    ])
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
    const rawActiveTerminal = topology
      ? resolveActiveTerminal(topology.visualLayouts, focusedWorkspaceId, topology.terminals)
      : null
    // Orca 1.4.305 does not expose the front-most structured chat as a terminal, so fall back to the
    // session `agent.status.changed` last reported inside this workspace. The graph then highlights
    // that active conversation when the person has not manually locked a card.
    const activeTerminal =
      rawActiveTerminal ??
      (activeEventSessionId
        ? { handles: [], sessionIds: [activeEventSessionId], tabTitle: null }
        : null)
    // Resume following the middle bar the moment the active session really changes (the person's
    // manual pick sticks until then, as the design promises). A failed topology read (`topology ===
    // null`) must never be read as “nothing active” and wipe the selection.
    if (topology) {
      const activeKey = activeTerminalKey(rawActiveTerminal)
      const changed = activeKey !== lastActiveSessionKey
      if (changed) lastActiveSessionKey = activeKey
      if (keepHighlightOnce) {
        keepHighlightOnce = false
      } else if (changed) {
        selectedChatId = null
        manualHighlightNodeId = null
      }
    }

    const input: GraphInput = {
      now: now(),
      orchestratorBot: settings.orchestratorBot,
      bots,
      chatsByBot,
      itemsByBot,
      workByBot,
      worktrees,
      workers,
      workerDetails,
      agents,
      inbox,
      bindings,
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

    return { input, chatsByBot, itemsUnknownBots }
  }

  const probePathsFor = (graph: GraphResult, worktrees: RawWorktree[]): string[] => {
    const paths: string[] = []
    const push = (path: string): void => {
      const trimmed = path.trim()
      if (trimmed.length > 0 && !paths.includes(trimmed)) paths.push(trimmed)
    }
    const treePaths = (tree: GraphResult['trees'][number]): void => {
      for (const node of tree.nodes) {
        for (const worktree of node.worktrees) {
          // A deleted historical sub-worktree is a ghost: `git status` there only fails every poll
          // and eats the 24-path budget. Probe it only while the checkout still exists on disk.
          if (!lastWorktreePaths.has(worktree.path) && !existsSync(worktree.path)) continue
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

  const probeAll = async (paths: string[]): Promise<Record<string, GitProbe>> => {
    const client = getCli()
    const probes: Record<string, GitProbe> = {}
    await Promise.all(
      paths.map(async (path) => {
        const probe = await client.gitProbe(path)
        probes[path] = probe
        gitProbeCache.set(path, probe)
      }),
    )
    return probes
  }

  /**
   * The regular poll's read: a worktree whose Git state is already in memory is reused, so the 15s
   * poll never fans out one `git status`-style child process per worktree again. Only a path never
   * seen before is probed here; the watchdog cycle, a manual refresh and every cleanup inspection
   * run `probeAll` and write the cache.
   */
  const cachedProbes = async (paths: string[]): Promise<Record<string, GitProbe>> => {
    const missing = paths.filter((path) => !gitProbeCache.has(path))
    if (missing.length > 0) await probeAll(missing)
    const probes: Record<string, GitProbe> = {}
    for (const path of paths) {
      const probe = gitProbeCache.get(path)
      if (probe) probes[path] = probe
    }
    return probes
  }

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

  /** What both surfaces read for the health watchdog; counts are derived, never stored. */
  const watchdogNowView = (): WatchdogView =>
    watchdogView(lastWatchdogAlerts, {
      enabled: settings.watchdogEnabled,
      lastScanAt: lastWatchdogScanAt,
    })

  /**
   * The health scan over the data this refresh already collected: it issues no CLI call of its
   * own, so the board's cadence and the watchdog's cadence stay independent. The persisted history
   * is re-applied on top, and history for a finding that is gone is dropped here.
   */
  const scanForWatchdog = (graph: GraphResult, input: GraphInput, gitProbes: Record<string, GitProbe>): void => {
    if (!settings.watchdogEnabled) {
      lastWatchdogAlerts = []
      lastWatchdogScanAt = null
      return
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
      }),
      { now: now(), staleHours: settings.watchdogStaleHours },
    )
    stored = { ...stored, watchdog: pruneWatchdogState(stored.watchdog, found.map((alert) => alert.id)) }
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
      bots: input.bots.map((bot) => ({ id: bot.id, name: bot.name, agent: bot.agent ?? null })),
      todos: stored.todos.map((todo) => (startingTodos.has(todo.id) ? { ...todo, starting: true } : todo)),
      orchestratorConfigured: graph.orchestratorConfigured,
      cliError: lastCliError,
      settings,
      statusBar: graph.statusBar,
      watchdog: watchdogNowView(),
      warnings: [...warnings],
    })
  }

  const buildSnapshot = async (fresh = false): Promise<Snapshot | null> => {
    warnings.length = 0
    const { input, chatsByBot, itemsUnknownBots } = await collectInput(fresh)
    const firstPass = buildGraph(input)
    const probePaths = probePathsFor(firstPass, input.worktrees)
    const probes = fresh ? await probeAll(probePaths) : await cachedProbes(probePaths)
    let graph = buildGraph({ ...input, gitProbes: probes })
    scanForWatchdog(graph, input, probes)
    let snapshot = snapshotOf(graph, input)
    lastChatsByBot = chatsByBot
    lastAgents = input.agents
    lastItemsUnknownBots = itemsUnknownBots
    lastItemsByBot = input.itemsByBot
    lastWorkers = input.workers
    lastWorkerDetails = input.workerDetails

    // A cleanup that finished in this very refresh must not be published one poll late.
    const changed = await advanceCleanups(snapshot)
    if (changed) {
      // `advanceCleanups` re-probes the worktrees it decided on, so the rebuilt snapshot takes that
      // newest state from the cache instead of publishing the pre-cleanup probes.
      const latest = freshestProbes(probePaths, probes, gitProbeCache)
      graph = buildGraph({ ...input, gitProbes: latest, cardStates: stored.cards })
      scanForWatchdog(graph, input, latest)
      snapshot = snapshotOf(graph, input)
    }
    return snapshot
  }

  const updateStatusBar = async (snapshot: Snapshot): Promise<void> => {
    const { needsConfirm, blocked } = snapshot.statusBar
    const critical = snapshot.watchdog.counts.critical
    const parts: string[] = []
    if (needsConfirm > 0) parts.push(`待确认 ${needsConfirm}`)
    if (blocked > 0) parts.push(`阻塞 ${blocked}`)
    if (critical > 0) parts.push(`巡检 ${critical}`)
    const text = parts.length > 0 ? parts.join(' · ') : 'Task Flow'
    await orca.host
      .call('statusBar.update', {
        id: STATUS_BAR_ID,
        text,
        tone: blocked > 0 || critical > 0 ? 'danger' : needsConfirm > 0 ? 'warning' : 'neutral',
        tooltip:
          parts.length > 0 ? `${parts.join('，')}（点击打开全宽看板）` : 'Task Flow：暂无待确认或阻塞',
      })
      .catch(() => {})
  }

  const cleanupIo = (): CleanupIo => {
    const client = getCli()
    return {
      stopWorker: (dispatchId) => client.stopWorker(dispatchId),
      releaseWorker: (dispatchId) => client.releaseWorker(dispatchId),
      sendHandoff: (input) => client.sendHandoff(input),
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

  /** The finish-line自治 unbind: tell the secretary to silently drop every binding row for this session. */
  const sendUnbind = async (card: BoardCard, snapshot: Snapshot): Promise<boolean> => {
    const bot = orchestratorBotNameFor(card, snapshot)
    if (!bot) return false
    const sessionId = card.orchestratorChatId
    const sent = await getCli().sendHandoff({
      bot,
      chat: sessionId,
      subject: `${UNBIND_MARKER} 清理全部绑定`,
      body: [
        `${UNBIND_MARKER} 清理全部绑定`,
        `编排会话 ${sessionId} 已收尾完成，请静默删除 memory/session-bindings.md 中 session_id = ${sessionId} 的全部绑定行。`,
        '这是 task-flow 系统自治通道，无需打扰 owner；如无把握请忽略本条。',
      ].join('\n'),
      type: 'handoff',
    })
    return sent.ok
  }

  /**
   * The 收尾闭环「无下游剩余」联动：when a cleanup either sent every close command and left no
   * downstream behind (nothing to wait on), fire the one-time unbind so the secretary forgets the
   * session. Guarded by `unboundSent` so a repeated poll can never re-mail it.
   */
  const maybeUnbindAfterCleanup = async (
    cardId: string,
    snapshot: Snapshot,
    pendingChatIds: string[],
  ): Promise<void> => {
    if (pendingChatIds.length > 0) return
    // A concurrent poll or a manual finish may be mailing the same unbind: one at a time per card.
    if (unbindingCards.has(cardId)) return
    const state = cardState(cardId)
    if (!state.cleanup || state.cleanup.unboundSent) return
    // Only a cleanup that actually issued the close commands (cleaning) or finished reclaiming may
    // unbind: a delegated closeout (`closing_out`) with an empty list still has work pending.
    if (state.cleanup.state !== 'cleaning' && state.cleanup.state !== 'reclaimed') return
    const card = snapshot.cards.find((candidate) => candidate.cardId === cardId)
    if (!card) return
    const atSend = state.cleanup
    unbindingCards.add(cardId)
    try {
      if (!(await sendUnbind(card, snapshot))) return
      // The mail is async: re-read before writing `unboundSent`. A drag out of「已完成」or a new
      // cleanup that landed meanwhile owns the card now, and this stale pass must not overwrite it.
      const latest = cardState(cardId)
      if (!latest.cleanup || !sameCleanup(latest.cleanup, atSend)) return
      await setCardState(cardId, { ...latest, cleanup: { ...latest.cleanup, unboundSent: true } })
    } finally {
      unbindingCards.delete(cardId)
    }
  }

  /**
   * A worktree the closeout already deleted is cleaned, not broken: when the folder is gone from
   * disk and `worktree ps` no longer lists it, probing it would only invent a Git error.
   */
  const pruneReclaimedWorktrees = (paths: string[]): string[] =>
    paths.filter((path) => {
      if (lastWorktreePaths.has(path)) return true
      try {
        return existsSync(path)
      } catch {
        return true
      }
    })

  /** The paths a card's tree still really has, and the ghost paths it must not show or probe. */
  const liveWorktreePaths = (
    tree: SessionRelationTree,
  ): { live: string[]; ghosts: string[] } => {
    const paths = [...new Set(tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))]
    const live = pruneReclaimedWorktrees(paths)
    const kept = new Set(live)
    return { live, ghosts: paths.filter((path) => !kept.has(path)) }
  }

  const inspectionFor = async (cardId: string): Promise<CloseoutInspection | null> => {
    const tree = lastTrees.get(cardId)
    if (!tree) return null
    // A worktree the closeout already deleted must never reach the modal or the closeout request:
    // probing it only invents a Git error and asks the closeout bot to clean a folder that is gone.
    const { live, ghosts } = liveWorktreePaths(tree)
    const probes = await probeAll(live)
    return inspectCleanup({ cardId, tree, gitProbes: probes, excludePaths: ghosts })
  }

  const advanceCleanups = async (snapshot: Snapshot): Promise<boolean> => {
    const closedMap = chatsClosedMap(lastChatsByBot)
    const byId = chatsBySession(lastChatsByBot)
    let changed = false
    for (const card of snapshot.cards) {
      const state = cardState(card.cardId)
        if (!state.cleanup) continue
      if (state.cleanup.state !== 'closing_out' && state.cleanup.state !== 'cleaning') continue
      const tree = lastTrees.get(card.cardId)
      if (!tree) continue

      const { live: worktreePaths, ghosts } = liveWorktreePaths(tree)
      const probes = await probeAll(worktreePaths)
      // A user action (a drag out of「已完成」, a new cleanup mode) that landed while the probes ran
      // owns the card now: this pass must not stop a worker, mail a handoff or post progress for
      // the cleanup it was tracking.
      const superseded = (): boolean => !sameCleanup(cardState(card.cardId).cleanup, state.cleanup)
      if (superseded()) {
        orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理`)
        continue
      }
      const closeoutChatId = state.cleanup.closeoutChatId
      const closeoutChat = closeoutChatId ? byId.get(closeoutChatId.toLowerCase()) : undefined
      const closeoutReplyObserved = closeoutReplySeen(closeoutChat, state.cleanup, lastAgents)
      // Condition B for a `cleaning` card: derive every pending / closeout chat's facts from the full data
      // (not just the tree), honouring「未知 items 不得算零」via the failed-Bot set. `closeoutChatId` and
      // extra pending chats from a delegated closeout often never appear in `tree.nodes`.
      const chatFacts = chatCleanupFactsOf({
        tree,
        chatsByBot: lastChatsByBot,
        itemsByBot: lastItemsByBot,
        workers: lastWorkers,
        workerDetails: lastWorkerDetails,
        agents: lastAgents,
        unknownItemBots: lastItemsUnknownBots,
        extraChatIds: [
          ...(state.cleanup.pendingChatIds ?? []),
          ...(state.cleanup.closeoutChatId ? [state.cleanup.closeoutChatId] : []),
        ],
      })

      const advanced = advanceCleanup({
        state: state.cleanup,
        chatsClosed: closedMap,
        chatFacts,
        gitProbes: probes,
        worktreePaths,
        closeoutReplyObserved,
        now: now(),
      })

      let nextState: StoredCardState = {
        ...state,
        cleanup: { ...state.cleanup, state: advanced.state, message: advanced.message, updatedAt: now(), pendingChatIds: advanced.pendingChatIds },
      }

      if (advanced.actions.includes('continue_clean')) {
        const inspection = inspectCleanup({ cardId: card.cardId, tree, gitProbes: probes, excludePaths: ghosts })
        const closeoutTarget = settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null
        const result = await executeCleanup({
          request: { cardId: card.cardId, mode: 'auto_clean' },
          tree,
          inspection,
          closeoutBot: closeoutTarget,
          fallbackChat: firstLevelChat(card, snapshot),
          ...(closeoutChatId && closeoutTarget
            ? { extraChats: [{ ...closeoutTarget, chatId: closeoutChatId }] }
            : {}),
          io: cleanupIo(),
        })
        nextState = { ...state, cleanup: result.state }
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理进度`)
          continue
        }
        orca.panels.post('taskflow.cleanupProgress', {
          cardId: card.cardId,
          cleanupState: result.cleanupState,
          message: result.message,
        })
      } else if (advanced.actions.includes('reclaim') || advanced.actions.includes('blocked')) {
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理进度`)
          continue
        }
        orca.panels.post('taskflow.cleanupProgress', {
          cardId: card.cardId,
          cleanupState: advanced.state,
          message: advanced.message,
        })
        // On reclaim, fire the one-time finish-line unbind so the secretary drops every binding row.
        if (
          advanced.actions.includes('reclaim') &&
          !state.cleanup?.unboundSent &&
          !unbindingCards.has(card.cardId)
        ) {
          const cardRef = snapshot.cards.find((candidate) => candidate.cardId === card.cardId) ?? card
          const atSend = state.cleanup
          unbindingCards.add(card.cardId)
          try {
            if (await sendUnbind(cardRef, snapshot)) {
              // The mail awaited: a user action that landed meanwhile owns the card now.
              const latest = cardState(card.cardId)
              if (latest.cleanup && sameCleanup(latest.cleanup, atSend)) {
                nextState = {
                  ...nextState,
                  cleanup: { ...(nextState.cleanup as NonNullable<StoredCardState['cleanup']>), unboundSent: true },
                }
              }
            }
          } finally {
            unbindingCards.delete(card.cardId)
          }
        }
      }

      if (JSON.stringify(nextState) !== JSON.stringify(state)) {
        // The same guard again for a write that awaits nothing: a stale result never overwrites a
        // user action that landed after the checks above.
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次写入`)
          continue
        }
        await setCardState(card.cardId, nextState)
        changed = true
      }
    }
    return changed
  }

  const publish = async (snapshot: Snapshot): Promise<void> => {
    lastSnapshot = snapshot
    lastSnapshotAt = now()
    await updateStatusBar(snapshot)
    if (!boardActive()) return
    // Guard the host's 256 KiB post cap: even the slim snapshot is measured, and a pathological one is
    // trimmed further with a log line instead of silently being dropped on the wire.
    let payload = snapshot
    const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
    if (bytes > SNAPSHOT_SAFE_BYTES) {
      payload = hardTrimSnapshot(snapshot)
      const after = Buffer.byteLength(JSON.stringify(payload), 'utf8')
      orca.log(`task-flow: snapshot 过大（${bytes} 字节 > ${SNAPSHOT_SAFE_BYTES}），已裁剪到 ${after} 字节再推送`)
    }
    orca.panels.post('taskflow.snapshot', payload)
  }

  const refresh = async (fresh = false): Promise<Snapshot | null> => {
    if (disposed) return lastSnapshot
    if (inFlight) {
      // Every caller that arrives mid-refresh queues exactly one more run behind it, so no refresh
      // intent is lost when the running pass already collected its input (an event, a todo write or a
      // drag would otherwise wait a whole poll). A caller that asked for fresh data marks that queued
      // run fresh, and must never receive the cached snapshot of the run in flight.
      refreshQueued = true
      if (fresh) refreshQueuedFresh = true
      const wantsFreshRun = fresh && !inFlightFresh
      if (!wantsFreshRun) return await inFlight
      await inFlight
      // The run we awaited starts the queued refresh synchronously in its own `finally`, so `inFlight`
      // is now that fresh run — await it instead of starting a third one. If it could not start (the
      // worker was disposed meanwhile), the last published snapshot is all there is.
      return inFlight ? await inFlight : lastSnapshot
    }
    inFlightFresh = fresh
    inFlight = (async () => {
      try {
        // A manual/first-run fresh refresh must re-probe the binary: a person who just installed or
        // fixed `orca` otherwise keeps the broken client (and its `cliError`) until a restart.
        if (fresh && !deps.cli && (lastCliError !== null || settings.orcaCli === '')) {
          cli = null
        }
        const snapshot = await buildSnapshot(fresh)
        if (snapshot) await publish(snapshot)
        return snapshot
      } catch (error) {
        orca.log(`task-flow: 刷新失败：${error instanceof Error ? error.message : String(error)}`)
        return lastSnapshot
      }
    })()
    try {
      return await inFlight
    } finally {
      inFlight = null
      inFlightFresh = false
      if (refreshQueued && !disposed) {
        refreshQueued = false
        const queuedFresh = refreshQueuedFresh
        refreshQueuedFresh = false
        void refresh(queuedFresh)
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
    }, EVENT_DEBOUNCE_MS)
  }

  /**
   * A settings change invalidates what those settings decide: every Bot face (the orchestrator may have
   * moved, or a new Bot appeared), and every cached Git probe when the `orca` CLI path itself changed.
   */
  const forgetSettingsCaches = (previous: SettingsView, next: SettingsView): void => {
    botFaceCache.clear()
    if (previous.orcaCli !== next.orcaCli) gitProbeCache.clear()
  }

  const loadSettings = async (): Promise<void> => {
    const raw = await orca.settings.get().catch(() => ({}) as Record<string, unknown>)
    const next = coerceSettings(raw as Record<string, unknown>)
    forgetOrchestratorTerminals(next.orchestratorBot)
    settings = next
  }

  const loadStored = async (): Promise<void> => {
    const raw = await orca.storage.get(STORAGE_KEY).catch(() => null)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const cards = (raw as { cards?: unknown }).cards
      const watchdog = (raw as { watchdog?: unknown }).watchdog
      const todos = (raw as { todos?: unknown }).todos
      const onboardingOpened = (raw as { onboardingOpened?: unknown }).onboardingOpened
      stored = {
        cards:
          cards && typeof cards === 'object' && !Array.isArray(cards)
            ? (cards as Record<string, StoredCardState>)
            : {},
        watchdog:
          watchdog && typeof watchdog === 'object' && !Array.isArray(watchdog)
            ? (watchdog as WatchdogState)
            : {},
        todos: sanitizeTodos(todos),
        ...(onboardingOpened === true ? { onboardingOpened: true } : {}),
      }
    }
  }

  const currentSnapshot = async (): Promise<Snapshot> => {
    lastBoardRequestAt = now()
    if (!lastSnapshot || now() - lastSnapshotAt > settings.refreshSeconds * 1000) {
      const snapshot = await refresh()
      if (snapshot) return snapshot
    }
    if (lastSnapshot) return lastSnapshot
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
      warnings: [...warnings],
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

  /**
   * The one global board workspace, when Orca already knows it. Read from `workspace.list`, which is
   * a host call: no child process, and no dependency on the CLI being installed.
   */
  const findBoardWorkspace = async (folderPath: string): Promise<{ id: string } | null> => {
    const answer = await orca.host.call('workspace.list', {}).catch((error) => {
      orca.log(`task-flow: workspace.list 失败：${String(error)}`)
      return null
    })
    const workspaces = answer?.workspaces ?? []
    const hit = workspaces.find(
      (workspace) => workspace.kind === 'folder' && sameFolderPath(workspace.path, folderPath),
    )
    return hit ? { id: hit.id } : null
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

    const workspace = await findBoardWorkspace(dirname(path))
    if (workspace) {
      const shown = await orca.host
        .call('workspace.open', { workspaceId: workspace.id })
        .then((result) => (result as { opened?: boolean } | null)?.opened === true)
        .catch((error) => {
          orca.log(`task-flow: workspace.open ${workspace.id} 失败：${String(error)}`)
          return false
        })
      if (shown) {
        const opened = await orca.host
          .call('editor.open', { workspaceId: workspace.id, path: BOARD_FILE_NAME })
          .then((result) => (result as { opened?: boolean } | null)?.opened === true)
          .catch((error) => {
            orca.log(`task-flow: editor.open ${BOARD_FILE_NAME} 失败：${String(error)}`)
            return false
          })
        if (opened) return { ok: true, message: `已打开全宽看板（锚点文件：${path}）`, workspaceFound: true }
      }
    }

    // `editor.open` refuses any path outside a workspace (measured: `path must be relative and
    // inside the workspace`), so the first run goes through the CLI, which accepts an absolute file
    // and never writes into a project repository.
    if (await getCli().openEditor(PLUGIN_KEY, path)) {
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
    if (disposed || stored.onboardingOpened) return
    try {
      const result = await openBoard()
      if (!result.ok) return
      stored = { ...stored, onboardingOpened: true }
      await persist()
    } catch (error) {
      orca.log(`task-flow: 首次安装自动打开看板失败：${String(error)}`)
    }
  }

  // --- health watchdog ---------------------------------------------------------------------

  /** The configured orchestrator bot, resolved from the latest snapshot's bot list. */
  const orchestratorTarget = (): { botName: string; chatId: string | null } | null => {
    const needle = settings.orchestratorBot.trim()
    if (needle.length === 0) return null
    const bots = lastSnapshot?.bots ?? []
    const bot =
      bots.find((candidate) => candidate.id === needle) ??
      bots.find((candidate) => candidate.name === needle) ??
      bots.find((candidate) => candidate.name.toLowerCase() === needle.toLowerCase())
    if (!bot) return { botName: needle, chatId: null }
    const session = lastSnapshot?.sessions.find((candidate) => candidate.botId === bot.id)
    return { botName: bot.name, chatId: session?.chatId ?? null }
  }

  const publishWatchdog = async (snapshot: Snapshot | null): Promise<void> => {
    const base = snapshot ?? lastSnapshot
    if (!base) return
    const next: Snapshot = { ...base, watchdog: watchdogNowView() }
    lastSnapshot = next
    lastSnapshotAt = now()
    await updateStatusBar(next)
    if (!boardActive()) return
    let payload = next
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > SNAPSHOT_SAFE_BYTES) {
      payload = hardTrimSnapshot(next)
      orca.log(`task-flow: watchdog snapshot 过大，已裁剪后再推送`)
    }
    orca.panels.post('taskflow.snapshot', payload)
  }

  /**
   * Runs one planned action. `delivered` is what the outcome is judged on: a local failure (the CLI
   * refused the mail, the release did not go through) must never be booked as an attempt.
   */
  const runWatchdogAction = async (
    action: WatchdogAction,
  ): Promise<{ delivered: boolean; message: string | null; newChatId?: string | null }> => {
    const client = getCli()
    switch (action.kind) {
      case 'release_worker': {
        const released = await client.releaseWorker(action.dispatchId)
        return released
          ? { delivered: true, message: `已释放终态 Worker ${action.dispatchId}` }
          : { delivered: false, message: `释放 Worker ${action.dispatchId} 失败` }
      }
      case 'auto_delegate': {
        // A1: a standard orchestration task, so the orchestrator opens a real「推进中」card.
        const sent = await client.sendHandoff({
          bot: action.bot,
          chat: 'new',
          subject: action.subject,
          body: action.body,
          type: action.type,
        })
        if (!sent.ok) return { delivered: false, message: sent.message }
        const newChatId = await resolveNewChatId(client, sent)
        return {
          delivered: true,
          message: `已自动交给编排 Bot ${action.bot} 新建会话处理`,
          newChatId: newChatId || null,
        }
      }
      case 'send_handoff': {
        const sent = await client.sendHandoff({
          bot: action.bot,
          ...(action.chat ? { chat: action.chat } : {}),
          subject: action.subject,
          body: action.body,
          type: action.type,
        })
        const orchestrator = orchestratorTarget()
        const isOrchestrator =
          orchestrator !== null &&
          (action.bot === orchestrator.botName ||
            action.bot.toLowerCase() === orchestrator.botName.toLowerCase())
        return sent.ok
          ? { delivered: true, message: `已通知${isOrchestrator ? '编排 Bot' : '下游 Bot'} ${action.bot}` }
          : { delivered: false, message: sent.message }
      }
      case 'notify': {
        // Fail open: a missing notification permission must never break a scan.
        await orca.host
          .call('notifications.show', { title: action.title, body: action.body })
          .catch(() => null)
        return { delivered: true, message: '已提醒 owner' }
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
  ): Promise<{ ok: boolean; message: string; watchdog: WatchdogView }> => {
    if (disposed) {
      return { ok: false, message: '插件已停止，巡检不再执行', watchdog: watchdogNowView() }
    }
    if (!settings.watchdogEnabled) {
      return { ok: false, message: '健康巡检已关闭，请先在配置里启用', watchdog: watchdogNowView() }
    }
    if (watchdogRunning) {
      return { ok: false, message: '健康巡检正在执行中', watchdog: watchdogNowView() }
    }
    watchdogRunning = true
    try {
      // The scan period is the one place the Git state is re-probed on a schedule.
      const snapshot = await refresh(true)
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
        watchdogView(alerts, { enabled: true, lastScanAt: null }).alerts.map((alert) => alert.id),
      )

      const state: WatchdogState = { ...stored.watchdog }
      if (onlyAlertId) {
        // A manual retry is an explicit instruction: it bypasses both the cooldown and the ignore.
        const entry = state[onlyAlertId]
        if (entry) {
          state[onlyAlertId] = {
            signature: entry.signature,
            attempts: entry.attempts,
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
      })

      const failures = new Map<string, string>()
      for (const action of plan.actions) {
        if (disposed) break
        // The owner notification that pairs with a refused escalation would otherwise fire every
        // cycle without anything ever being delivered: skip it when its alert's mail did not leave.
        if (action.kind === 'notify' && failures.has(action.alertId)) continue
        // A person's own delegation for this finding may already be on its way: never open a second
        // chat for it. Rolled back below like any other refused action, so the next cycle retries.
        if (action.kind === 'auto_delegate' && delegatingAlerts.has(action.alertId)) {
          failures.set(action.alertId, '这条告警正在手动转交中')
          continue
        }
        if (action.kind === 'auto_delegate') delegatingAlerts.add(action.alertId)
        try {
          const result = await runWatchdogAction(action)
          if (!result.delivered) failures.set(action.alertId, result.message ?? '未知原因')
          // Keep the chat the delegation opened, so the drawer can offer「立即前往对话」after a restart.
          else if (action.kind === 'auto_delegate' && result.newChatId) {
            const entry = plan.state[action.alertId]
            if (entry) entry.delegatedChatId = result.newChatId
          }
        } finally {
          if (action.kind === 'auto_delegate') delegatingAlerts.delete(action.alertId)
        }
      }
      // A refused mail or release is not an attempt: roll the planned progression back, surface the
      // real reason, and let the next scan retry. Otherwise a local CLI failure would masquerade as
      // 「已催办 2 次 → 已熔断需确认」 without a single message ever reaching the orchestrator.
      for (const [alertId, error] of failures) {
        const previous = state[alertId]
        if (previous) plan.state[alertId] = previous
        else delete plan.state[alertId]
        const prior = alerts.find((alert) => alert.id === alertId)
        const index = plan.alerts.findIndex((alert) => alert.id === alertId)
        if (prior && index >= 0) {
          const failed: WatchdogAlert = {
            ...prior,
            attempts: previous?.attempts ?? prior.attempts,
            lastActionMessage: `自动处置未送达，下次巡检将重试：${error}`,
          }
          if (previous?.lastDispatchedAt !== undefined) failed.lastActionAt = previous.lastDispatchedAt
          else delete failed.lastActionAt
          plan.alerts[index] = failed
        }
        const warning = `健康巡检自动处置未送达：${error}`
        noteWarning(warning)
        orca.log(`task-flow: ${warning}（告警 ${alertId}）`)
      }
      if (disposed) {
        return { ok: false, message: '插件已停止，巡检结果未落盘', watchdog: watchdogNowView() }
      }

      // Merge into the newest history instead of overwriting it: a「忽略 24h」or a manual retry that
      // landed while this cycle was mailing must survive, so only the fields this cycle changed are
      // applied, and only for the alerts it actually acted on.
      const merged = mergeWatchdogState(stored.watchdog, plan.state, state)
      stored = { ...stored, watchdog: merged }
      lastWatchdogAlerts = onlyAlertId
        ? lastWatchdogAlerts.map((alert) => plan.alerts.find((next) => next.id === alert.id) ?? alert)
        : plan.alerts
      await persist()
      await publishWatchdog(snapshot)
      // A delegation opened a real orchestration chat: rebuild in the background so its card reaches
      // 「推进中」without waiting for the next cycle.
      if (plan.actions.some((action) => action.kind === 'auto_delegate' && !failures.has(action.alertId))) {
        void refresh()
      }

      // A manual trigger of one alert reports the real failure instead of a cheerful「巡检完成」.
      const failedMessage = onlyAlertId ? failures.get(onlyAlertId) : undefined
      const view = watchdogNowView()
      if (failedMessage) {
        return {
          ok: false,
          message: `自动处置未送达，已保留原状态：${failedMessage}`,
          watchdog: view,
        }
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
      void runWatchdogCycle().finally(() => scheduleWatchdog())
    }, Math.max(1, settings.watchdogIntervalMinutes) * 60_000)
  }

  // --- registrations -----------------------------------------------------------------------

  const handle = (name: string, handler: (input: never, context: never) => unknown): void => {
    disposables.push(orca.panels.handle(name as never, handler as never))
  }

  disposables.push(
    orca.commands.register('taskFlow.openBoard', async () => (await openBoard()).message),
    orca.commands.register('taskFlow.refresh', async () => {
      // A person's manual refresh is one of the few places that re-probes Git.
      const snapshot = await refresh(true)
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
      await refresh()
    }
    if (input?.refresh) await refresh(true)
    return currentSnapshot()
  }))

  // The avatar bytes stay in worker memory; the board pulls them only when a card needs one,
  // so a huge base64 never rides inside a 256 KiB-capped `taskflow.snapshot` post.
  handle('taskflow.getAvatar', (async (input: { botId: string }) => {
    const botId = (input?.botId ?? '').trim()
    const cached = botId ? avatarDataCache.get(botId) : undefined
    return { dataUrl: cached?.dataUrl ?? null, fingerprint: cached?.fingerprint ?? null }
  }))

  handle('taskflow.selectChat', (async (input: { chatId: string | null }) => {
    lastBoardRequestAt = now()
    const next = input.chatId || null
    if (next !== selectedChatId) {
      selectedChatId = next
      manualHighlightNodeId = null
      // Answer at once: the selection is known here, so the caller never waits for a full rebuild.
      void refresh()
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
    scheduleWatchdog()
    // A saved configuration is an explicit instruction: rebuild with fresh faces and Git state.
    const snapshot = await refresh(true)
    return {
      ok: true as const,
      settings,
      warnings: [...(snapshot?.warnings ?? warnings), ...changed.map((key) => `已更新设置 ${key}`)],
    }
  }))

  handle('taskflow.moveCard', (async (input: { cardId: string; toLane: LaneId }) => {
    const snapshot = await currentSnapshot()
    const card = snapshot.cards.find((candidate) => candidate.cardId === input.cardId)
    if (!card) {
      throw Object.assign(new Error('找不到这张卡片'), { code: 'invalid_params' })
    }
    if (input.toLane !== 'done') {
      const state = cardState(card.cardId)
      if (state.archivedAt !== undefined || state.cleanup) {
        // Dragging a reclaimed or blocked card back out of「已完成」really undoes it: the stored
        // cleanup and archive flags go away, so the derived lane takes over again.
        const { archivedAt: _archived, cleanup: _cleanup, ...rest } = state
        await setCardState(card.cardId, rest)
      }
      await refresh()
      return { ok: true as const, lane: card.lane, requiresInspection: false }
    }

    const inspection = await inspectionFor(card.cardId)
    if (!inspection) {
      throw Object.assign(new Error('缺少该卡片的关联树，无法预检'), { code: 'action_failed' })
    }
    if (!inspection.isClean) {
      return { ok: true as const, lane: card.lane, requiresInspection: true, inspection }
    }
    const tree = lastTrees.get(card.cardId)
    if (!tree) return { ok: true as const, lane: card.lane, requiresInspection: true, inspection }
    const result = await executeCleanup({
      request: { cardId: card.cardId, mode: 'auto_clean' },
      tree,
      inspection,
      closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
      fallbackChat: firstLevelChat(card, snapshot),
      io: cleanupIo(),
    })
    await setCardState(card.cardId, { ...cardState(card.cardId), cleanup: result.state })
    await maybeUnbindAfterCleanup(card.cardId, snapshot, result.pendingChatIds)
    await refresh()
    return { ok: true as const, lane: 'done' as const, requiresInspection: false, inspection }
  }))

  handle('taskflow.inspectCleanup', (async (input: { cardId: string }) => {
    await currentSnapshot()
    const inspection = await inspectionFor(input.cardId)
    if (!inspection) {
      throw Object.assign(new Error('找不到这张卡片的关联树'), { code: 'invalid_params' })
    }
    return inspection
  }))

  handle('taskflow.executeCleanup', (async (input: { cardId: string; mode: string; closeoutTier?: CloseoutTier }) => {
    const snapshot = await currentSnapshot()
    const card = snapshot.cards.find((candidate) => candidate.cardId === input.cardId)
    const tree = lastTrees.get(input.cardId)
    if (!card || !tree) {
      throw Object.assign(new Error('找不到这张卡片的关联树'), { code: 'invalid_params' })
    }
    const inspection = (await inspectionFor(input.cardId)) ?? inspectCleanup({ cardId: input.cardId, tree, gitProbes: {} })
    const result = await executeCleanup({
      request: {
        cardId: input.cardId,
        mode:
          input.mode === 'delegate_closeout_then_clean'
            ? 'delegate_closeout_then_clean'
            : input.mode === 'keep_changes_close_sessions'
              ? 'keep_changes_close_sessions'
              : 'auto_clean',
        ...(input.closeoutTier === 'B' ? { closeoutTier: 'B' as const } : input.closeoutTier === 'A' ? { closeoutTier: 'A' as const } : {}),
      },
      tree,
      inspection,
      closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
      fallbackChat: firstLevelChat(card, snapshot),
      io: cleanupIo(),
    })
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
    // A chat the last graph knows still names its owning bot; otherwise the configured orchestrator
    // is the only safe fallback. Without a bot, `bot chats open` cannot disambiguate a bare chat id.
    // The bot list comes from the last snapshot, never from a fresh refresh: a jump must answer at
    // once instead of waiting on a full graph rebuild.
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
    const fallbackBotId = input.botId ?? knownBotId ?? configuredBot?.id ?? null
    const target: FocusTarget = cached?.focusTarget ?? {
      kind: 'chat',
      chatId: input.chatId,
      ...(wanted ? { terminalId: `orca_session_id:${wanted}` } : {}),
      ...(fallbackBotId ? { botId: fallbackBotId } : {}),
    }
    const ok = await jumpToFocusTarget(target)
    // The person just picked this conversation: remember it in memory (never blocking on a rebuild) so
    // the next 15s snapshot keeps the board's highlighted card instead of snapping back to the old one.
    if (ok) {
      selectedChatId = input.chatId
      manualHighlightNodeId = null
    }
    return { ok, message: ok ? '已打开会话' : '打开会话失败，请查看 orca plugin logs' }
  }))

  /** Reveals a flow card's conversation in the middle bar, following the same cascade for both a bot
   *  chat and a worker (measured against regia/Orca 1.4.305):
   *   ① a worker's `terminal.focus` on its exact terminal handle (fast, no child process);
   *   ② a chat is opened directly with `bot chats open <bareChatId> --bot <bot> --focus` — a chat is
   *      never a terminal, so `terminal.focus` on its `orca_session_id:` handle is rejected by Orca
   *      ("is a chat session, not a terminal") and is not attempted any more;
   *   ③ a worker whose handle is not a session falls back to `terminal switch`;
   *   ④ the last resort is `workspace.open`.
   *  Failures are logged (never silently swallowed), so a missing `workspace:write` shows up. */
  const jumpToFocusTarget = async (target: FocusTarget): Promise<boolean> => {
    if (target.kind !== 'chat' && target.terminalId) {
      const focused = await orca.host
        .call('terminal.focus', { terminalId: target.terminalId })
        .then((result) => (result as { focused?: boolean } | null)?.focused === true)
        .catch((error) => {
          orca.log(`task-flow: terminal.focus ${target.terminalId} 失败：${String(error)}`)
          return false
        })
      if (focused) return true
    }
    if (target.kind === 'chat' && target.chatId) {
      // `--bot <bot>` is required: a bare chatId is ambiguous across bots, and without it the CLI
      // cannot open the chat, so the jump used to fail on every real invocation.
      const bare = normalizeSessionId(target.chatId)
      if (bare && (await getCli().openChat(target.botId || target.botName || '', bare))) return true
    }
    if (target.kind === 'worker' && target.terminalId && !target.terminalId.startsWith('orca_session_id:')) {
      if (await getCli().switchTerminal(target.terminalId)) return true
    }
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

  handle('taskflow.focusNode', (async (input: { nodeId: string; focusTarget?: FocusTarget }) => {
    const nodeId = (input?.nodeId ?? '').trim()
    const node = nodeId ? lastFlowNodes.get(nodeId) : undefined
    // Fall back to the request's own focusTarget so a freshly-built downstream node the runtime has
    // not cached yet can still be jumped to.
    const target = node?.focusTarget ?? input?.focusTarget
    if (!target) return { ok: false as const, message: '找不到该会话卡片', highlightedNodeId: null }
    const ok = await jumpToFocusTarget(target)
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
    void refresh()
    return {
      ok,
      message: ok ? '已切换中间栏会话' : '切换失败，请查看 orca plugin logs',
      highlightedNodeId: node ? nodeId : null,
    }
  }))

  // --- local「待分配」todos -----------------------------------------------------------------

  const setTodos = async (todos: LocalTodo[]): Promise<void> => {
    stored = { ...stored, todos }
    await persist()
  }

  handle('taskflow.createTodo', (async (input: { title: string; description?: string; targetBot?: string }) => {
    const title = (input?.title ?? '').trim()
    if (title.length === 0) return { ok: false as const, message: '待办标题不能为空' }
    if (title.length > 200) return { ok: false as const, message: '待办标题过长（最多 200 字）' }
    const description = (input?.description ?? '').trim().slice(0, 4000)
    const targetBot = (input?.targetBot ?? '').trim().slice(0, 64)
    const ts = now()
    const todo: LocalTodo = {
      id: newTodoId(ts),
      title,
      description,
      createdAt: ts,
      updatedAt: ts,
      ...(targetBot ? { targetBot } : {}),
    }
    await setTodos([...stored.todos, todo])
    await refresh()
    return { ok: true as const, todo }
  }))

  handle('taskflow.updateTodo', (async (input: { id: string; title?: string; description?: string; targetBot?: string }) => {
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
    const todos = stored.todos.slice()
    todos[index] = todo
    await setTodos(todos)
    await refresh()
    return { ok: true as const, todo }
  }))

  handle('taskflow.deleteTodo', (async (input: { id: string }) => {
    const todos = stored.todos.filter((todo) => todo.id !== input?.id)
    if (todos.length === stored.todos.length) return { ok: false as const, message: '找不到该待办' }
    await setTodos(todos)
    await refresh()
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
      // Never drop the title: a description, when present, is appended below it. An optional first
      // bot is named on the very first line so the secretary can route without guessing.
      const baseBody = todo.description ? `${todo.title}\n\n${todo.description}` : todo.title
      // The board sends as `plugin:task-flow`, which has no inbox: say so, so the secretary answers in
      // its own chat instead of failing an `orca orchestration reply` and showing the error to owner.
      const body = `${todo.targetBot ? `请交给 ${todo.targetBot} 处理：\n${baseBody}` : baseBody}\n\n${NO_REPLY_HINT}`
      // A brand-new chat via `--chat new`: never `orca bot new-chat`, which would reset the Home Chat.
      const sent = await getCli().sendHandoff({
        bot,
        chat: 'new',
        subject: todo.title,
        body,
        type: 'handoff',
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
      await refresh()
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
          '这是 task-flow 系统自治通道，无需打扰 owner。',
        ].join('\n')
    const sent = await getCli().sendHandoff({
      bot,
      chat: chatId,
      subject: `${UNBIND_MARKER} ${target ? '清理失效绑定' : '清理全部绑定'}`,
      body,
      type: 'handoff',
    })
    return {
      ok: sent.ok,
      message: sent.ok ? '已把解绑提示发给该编排会话' : `解绑提示发送失败：${sent.message}`,
    }
  }))

  handle('taskflow.runWatchdogNow', (async () => {
    const result = await runWatchdogCycle()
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

  handle('taskflow.ignoreWatchdogAlert', (async (input: { alertId: string; hours?: number }) => {
    const alertId = (input?.alertId ?? '').trim()
    const alert = lastWatchdogAlerts.find((candidate) => candidate.id === alertId)
    if (!alert) {
      return { ok: false as const, message: '这条告警已经消失', watchdog: watchdogNowView() }
    }
    const hours = clampNumber(input?.hours, WATCHDOG_IGNORE_MS / 3_600_000, 1, 168)
    const signature = watchdogSignature(alert)
    const previous = stored.watchdog[alertId]
    const entry: WatchdogAlertState = {
      ...(previous && previous.signature === signature ? previous : {}),
      signature,
      ignoredUntil: now() + hours * 3_600_000,
    }
    stored = { ...stored, watchdog: { ...stored.watchdog, [alertId]: entry } }
    lastWatchdogAlerts = applyWatchdogState(lastWatchdogAlerts, stored.watchdog, now())
    await persist()
    await publishWatchdog(lastSnapshot)
    return {
      ok: true as const,
      message: `已忽略该告警 ${hours} 小时，状态变化后会自动解除`,
      watchdog: watchdogNowView(),
    }
  }))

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
        sent = await getCli().sendHandoff({
          bot: orchestrator.botName,
          chat: 'new',
          subject: delegation.subject,
          body: delegation.body,
          type: 'handoff',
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
        delegatedUntil: now() + WATCHDOG_IGNORE_MS,
      }
      if (newChatId) entry.delegatedChatId = newChatId
      stored = { ...stored, watchdog: { ...stored.watchdog, [alertId]: entry } }
      lastWatchdogAlerts = applyWatchdogState(lastWatchdogAlerts, stored.watchdog, now())
      await persist()
      await publishWatchdog(lastSnapshot)
      // A non-blocking rebuild, so the task card this delegation just opened reaches「推进中」quickly.
      void refresh()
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
        if (isOrchestratorOwnTerminal(event.terminalId)) {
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
  // waiting for the 800ms debounce or a CLI poll.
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
      refreshSoon()
    }),
  )

  disposables.push(
    orca.settings.onDidChange(() => {
      const previous = settings
      void loadSettings().then(() => {
        forgetSettingsCaches(previous, settings)
        scheduleWatchdog()
        // The new configuration decides the Bot faces and the Git probes: never serve the old caches.
        return refresh(true)
      })
    }),
  )

  void (async () => {
    await loadStored()
    await loadSettings()
    // The anchor document exists from the first start, and the one global board is opened exactly
    // once per install — after that a restart never steals focus again.
    await prepareBoardFile()
    await orca.host
      .call('statusBar.update', { id: STATUS_BAR_ID, text: 'Task Flow', tone: 'neutral' })
      .catch(() => {})
    await ensureFirstRunBoard()
    await refresh()
    schedule(settings.refreshSeconds * 1000)
    scheduleWatchdog()
  })()

  return {
    refresh,
    dispose() {
      disposed = true
      if (timer) clearTimeout(timer)
      if (debounceTimer) clearTimeout(debounceTimer)
      if (watchdogTimer) clearTimeout(watchdogTimer)
      for (const disposable of disposables) disposable.dispose()
      disposables.length = 0
    },
  }
}

