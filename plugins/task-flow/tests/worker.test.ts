import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { mockHost, mountWorker, hostError, type MockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import {
  buildUnbindBody,
  cleanExplanationMarkdown,
  chatCleanupFactsOf,
  closeoutReplySeen,
  createWorkerRuntime,
  deriveAgentsFromWorktrees,
  evictWorkerDetailCache,
  freshestProbes,
  mergeBindings,
  mergeChatsWithClosedHistory,
  needsYouExplanationEntries,
  isPermanentDeliveryFailure,
  mergeItemsWithClosedHistory,
  orderDispatchesForDetails,
  pathPresenceOf,
  resolveNewChatId,
  sanitizeBindings,
  sanitizeCardStates,
  trimBindings,
  trimDecisions,
  LEGACY_STORAGE_KEY,
  STORAGE_SHARD_KEYS,
  MAX_CARDS_SHARD_BYTES,
  MAX_STORED_BINDINGS,
  MAX_STORED_DECISIONS,
  STORED_DECISION_TTL_MS,
  sanitizeDecisions,
  sanitizeTodos,
  type RuntimeDeps,
  type WorkerRuntime,
} from '../src/runtime.ts'
import { buildGraph } from '../src/graph-builder.ts'
import { BOARD_FOLDER_NAME, pluginDataDir } from '../src/board-file.ts'
import { PROTOCOL_MARKER, buildReturnCommandHint, snapshotSignature } from '../src/protocol.ts'
import { minimalCleanupFingerprint } from '../src/cleanup-policy.ts'
import type {
  BindingRow,
  GitProbe,
  RawAgent,
  RawBot,
  RawChat,
  RawInboxMessage,
  RawItem,
  RawRepo,
  RawWork,
  RawWorker,
  RawWorkerShow,
  RawWorktree,
  SessionNode,
  SessionRelationTree,
  Snapshot,
  StoredBinding,
  WatchdogProbeFailures,
  WorkerReleaseResult,
} from '../src/protocol.ts'

const NOW = Date.now()
// Every mount writes its board anchor under one throw-away folder, never the real Orca data dir.
const TEST_DATA_ROOT = mkdtempSync(join(tmpdir(), 'task-flow-test-data-'))
after(() => rmSync(TEST_DATA_ROOT, { recursive: true, force: true }))

function persistedState(worker: Pick<TestWorker, 'host'>): Record<string, unknown> {
  const raw = worker.host.data().storage as Record<string, unknown>
  const cardsRaw = raw[STORAGE_SHARD_KEYS.cards]
  const envelope =
    cardsRaw && typeof cardsRaw === 'object' && !Array.isArray(cardsRaw) && 'cards' in (cardsRaw as object)
      ? (cardsRaw as Record<string, unknown>)
      : null
  const meta = (raw[STORAGE_SHARD_KEYS.meta] ?? {}) as Record<string, unknown>
  return {
    cards: envelope ? envelope.cards ?? {} : cardsRaw ?? {},
    todos: envelope ? envelope.todos ?? [] : [],
    watchdog: raw[STORAGE_SHARD_KEYS.watchdog] ?? {},
    bindings: raw[STORAGE_SHARD_KEYS.bindings] ?? [],
    decisions: raw[STORAGE_SHARD_KEYS.decisions] ?? [],
    discoveredEdges: raw[STORAGE_SHARD_KEYS.edges] ?? [],
    onboardingOpened: meta.onboardingOpened,
  }
}

type FakeState = {
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  workByBot: Record<string, RawWork[]>
  worktrees: RawWorktree[]
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  /** Every dispatch id the runtime actually spent a `worker-show` probe on. */
  shows: string[]
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  /** Rows `orca repo list --json` returns (the project picker's CLI fallback). */
  repos: RawRepo[]
  /** When set, `repoList` returns `null` (a failed probe), the way a broken CLI path would. */
  repoListError: string | null
  probes: Record<string, GitProbe>
  /** When set, every `gitProbe` throws this message, the way a broken CLI path would. */
  probeError: string | null
  stops: string[]
  releases: string[]
  /** Per-dispatch `worker-release` answers; a missing dispatch defaults to `released`. */
  releaseResults: Record<string, WorkerReleaseResult>
  /** Every `bot chats close` call, so tests can assert the 0.6 cleanup chain reached it. */
  closeChatsCalls: { botId: string; chatIds: string[]; priority?: string }[]
  /** Per-chat `bot chats close` answers; a missing chat defaults to `closed`. */
  closeChatOutcomes: Record<string, { status: 'closed' | 'already-closed' | 'refused'; reason?: string }>
  /** False simulates an older Orca whose CLI has no `bot chats close`. */
  closeChatsSupported: boolean
  /** Optional side-effect hook fired on every `bot chats close` (e.g. advance an injected clock). */
  onCloseChats?: (botId: string, chatIds: string[]) => void
  closeChatsError: string | null
  handoffs: HandoffInput[]
  /** When set, every `sendHandoff` fails the way the CLI does without a sender terminal. */
  handoffError: string | null
  /**
   * When set, every `sendHandoff` returns exactly this receipt. `orca orchestration send --chat new`
   * prints no chat id, so this is how a test proves the inbox fallback resolves it.
   */
  handoffReceipt: { message: string; messageId?: string } | null
  opened: { botId: string; chatId: string }[]
  switched: string[]
  editors: string[]
  editorOpenFails: boolean
  botListCalls: number
  repoListCalls: number
  /** Every collectInput, counted at `worktreePs` (always called once per poll, unlike the cached botList). */
  pollCalls: number
  /** Per-bot `botChats` fetch counts, so a Fast Poll can be proven to skip an idle bot. */
  chatsFetch: Record<string, number>
  /** Per-bot `botItems` fetch counts, so a Fast Poll can be proven to re-read a cleanup Bot's items. */
  itemsFetch: Record<string, number>
  /** Wall-clock timestamps of each poll, so a refresh cooldown's spacing can be measured. */
  pollTimes: number[]
  /** Calls to the retired `agent list` / `terminal list --include-visual-layouts` probes. */
  agentListCalls: number
  terminalLayoutCalls: number
  /** The diagnostic `botList` reports (a broken CLI path), surfaced to the snapshot as `cliError`. */
  botListError: string | null
  /** When true, `bot chats` throws: callers must treat it as a query failure, never as an empty list. */
  botChatsFail: boolean
  botChatsMalformed: boolean
  /** Bot ids whose `bot item list` should fail (as a broken CLI would): their chats' items become「未知」. */
  itemsFailBots: string[]
  /** When true, the read-only binding-table probe fails (conservative unbind send). */
  bindingsCheckedFails: boolean
  /** One-shot hold on the unbind binding probe so a test can interleave a concurrent card update. */
  unbindProbeGate: { promise: Promise<void> } | null
  /** Every path the read-only binding-table probe was asked for. */
  bindingsCheckedPaths: string[]
  /** When true, `botItemsForChat` throws instead of returning an unknown probe. */
  botItemsForChatThrows: boolean
  /** State returned by the fake `orchestration request-show` lookup (null → absent). */
  requestShowState: string | null
  /** Optional async hook fired while request-show is being queried (to interleave a card update). */
  requestShowHook: ((requestId: string) => void | Promise<void>) | null
  /** Every request id passed to request-show. */
  requestShowCalls: string[]
  /** Chat ids whose paged per-chat `bot item` probe should report unknown (a transient probe hiccup). */
  itemsForChatUnknown: Set<string>
  /** Read-only probes that fail this round (empty list + probeFailures flag), like a real CLI hiccup. */
  workerListFails: boolean
  inboxFails: boolean
  worktreePsFails: boolean
  /**
   * A one-shot hold on one `gitProbe` call, so a test can interleave a user action with a running
   * poll. The regular poll reuses the cached Git state, so a poll only probes while it decides a
   * cleanup advance; `skip` probes pass first and the next one is held until `promise` resolves.
   * One-shot on purpose: the user action's own Git inspection must never wait on the poll.
   */
  gate: { promise: Promise<void>; skip: number } | null
  /** Probes issued since the current poll started; `worktreePs` (start of a poll) resets it. */
  probeInPoll: number
  /** How many probes the gate actually held; the test asserts the interleaving happened. */
  probesHeld: number
  /** Every worktree path a `gitProbe` was issued for, so a test can prove a ghost path is skipped. */
  probedPaths: string[]
  /**
   * A one-shot hold on one `sendHandoff` call, so a test can land a person's action while a watchdog
   * cycle is already mailing. One-shot on purpose: nothing else can queue behind a held handoff.
   */
  handoffGate: { promise: Promise<void> } | null
  /** Narrows which handoff the gate holds; null holds the very next one (the old behaviour). */
  handoffGateWhen: ((input: HandoffInput) => boolean) | null
  /**
   * Per-handoff delivery failure, as Orca reports for a chat that no longer exists. Narrower than
   * `handoffError` (which fails every mail), so one dead chat can be proven not to block a cascade.
   */
  handoffFailWhen: ((input: HandoffInput) => boolean) | null
}

function cleanProbe(path: string, branch: string): GitProbe {
  return {
    path,
    isRepo: true,
    branch,
    hasUpstream: true,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
  }
}

function state(): FakeState {
  return {
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
      { id: 'bot-closeout', name: 'Closeout', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [
        { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      ],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
      'bot-closeout': [],
    },
    itemsByBot: {
      'bot-orch': [
        {
          uid: 'item-root',
          title: '根 Item',
          status: 'in_progress',
          chat: { id: 'chat-root' },
          links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
        },
      ],
      'bot-pm': [{ uid: 'item-pm', title: '执行 Item', status: 'in_progress', chat: { id: 'chat-pm' } }],
      'bot-closeout': [],
    },
    workByBot: {},
    worktrees: [
      {
        worktreeId: 'wt-pm',
        path: '/repo/.worktrees/pm',
        repo: 'repo',
        branch: 'feat/pm',
        agents: [{ orcaSessionId: 'chat-pm' }],
      },
      { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
    ],
    workers: [
      {
        dispatchId: 'ctx_pm',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        workspace: 'wt-pm::/repo/.worktrees/pm',
        startedAt: NOW - 5000,
        terminal: 'term-pm',
      },
    ],
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    shows: [],
    agents: [],
    inbox: [],
    bindings: [],
    bindingsCheckedFails: false,
    unbindProbeGate: null,
    bindingsCheckedPaths: [],
    botItemsForChatThrows: false,
    requestShowState: null,
    requestShowHook: null,
    requestShowCalls: [],
    repos: [],
    repoListError: null,
    botChatsFail: false,
    botChatsMalformed: false,
    probes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
    probeError: null,
    stops: [],
    releases: [],
    releaseResults: {},
    closeChatsCalls: [],
    closeChatOutcomes: {},
    closeChatsSupported: true,
    closeChatsError: null,
    handoffs: [],
    handoffError: null,
    handoffReceipt: null,
    opened: [],
    switched: [],
    editors: [],
    editorOpenFails: false,
    botListCalls: 0,
    repoListCalls: 0,
    pollCalls: 0,
    chatsFetch: {},
    itemsFetch: {},
    itemsForChatUnknown: new Set(),
    pollTimes: [],
    agentListCalls: 0,
    terminalLayoutCalls: 0,
    botListError: null,
    itemsFailBots: [],
    bindingsCheckedFails: false,
    workerListFails: false,
    inboxFails: false,
    worktreePsFails: false,
    gate: null,
    probeInPoll: 0,
    probesHeld: 0,
    probedPaths: [],
    handoffGate: null,
    handoffGateWhen: null,
    handoffFailWhen: null,
  }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function fakeCli(target: FakeState): OrcaCli {
  return {
    async botList() {
      target.botListCalls += 1
      target.probeInPoll = 0
      return clone(target.bots)
    },
    lastError() {
      return target.botListError
    },
    async repoList() {
      target.repoListCalls += 1
      if (target.repoListError !== null) return null
      return clone(target.repos)
    },
    async botChats(botId, options) {
      target.chatsFetch[botId] = (target.chatsFetch[botId] ?? 0) + 1
      if (target.botChatsFail) throw new Error('bot chats query failed')
      if (target.botChatsMalformed) return [null] as never
      const chats = target.chatsByBot[botId] ?? []
      // Real `orca bot chats` hides closed chats unless `--all`: mirror it so a test catches a Fast
      // Poll that would otherwise silently drop a finished card's closed chat.
      return clone(options?.all === false ? chats.filter((chat) => chat.closed !== true) : chats)
    },
    async botItems(botId, options) {
      target.itemsFetch[botId] = (target.itemsFetch[botId] ?? 0) + 1
      if (target.itemsFailBots.includes(botId)) return []
      const items = target.itemsByBot[botId] ?? []
      // Real `orca bot item list` returns only open items unless `--all`.
      const closed = new Set(['done', 'canceled', 'cancelled'])
      return clone(
        options?.all === false
          ? items.filter((item) => !closed.has((item.status ?? '').trim().toLowerCase()))
          : items,
      )
    },
    async botItemsForChat(botId, chatId) {
      target.itemsFetch[botId] = (target.itemsFetch[botId] ?? 0) + 1
      if (target.botItemsForChatThrows) throw new Error('synthetic item probe failure')
      const wanted = chatId.replace(/^(?:orca_session_id:|session:|chat:)/i, '').toLowerCase()
      if (target.itemsForChatUnknown.has(wanted)) return { ok: false, items: [], unknown: true }
      if (target.itemsFailBots.includes(botId)) return { ok: false, items: [], unknown: true }
      const items = (target.itemsByBot[botId] ?? []).filter(
        (item) =>
          (item.chat?.id ?? '').replace(/^(?:orca_session_id:|session:|chat:)/i, '').toLowerCase() === wanted,
      )
      return { ok: true, items: clone(items), unknown: false }
    },
    async orchestrationInboxForChat(chatId) {
      if (target.inboxFails) return { ok: false, messages: [], unknown: true }
      const wanted = chatId.replace(/^(?:orca_session_id:|session:|chat:)/i, '').toLowerCase()
      const messages = target.inbox.filter(
        (message) =>
          (message.to_handle ?? '').replace(/^(?:orca_session_id:|session:|chat:)/i, '').toLowerCase() === wanted,
      )
      return { ok: true, messages: clone(messages), unknown: false }
    },
    botItemsFailedBots() {
      return new Set(target.itemsFailBots)
    },
    probeFailures(): WatchdogProbeFailures {
      return {
        workerList: target.workerListFails,
        inbox: target.inboxFails,
        worktreePs: target.worktreePsFails,
        botList: target.botListError !== null,
        botItemsBots: [...target.itemsFailBots],
      }
    },
    async botWork(botId) {
      return clone(target.workByBot[botId] ?? [])
    },
    async worktreePs() {
      target.pollCalls += 1
      target.pollTimes.push(Date.now())
      target.probeInPoll = 0
      return target.worktreePsFails ? [] : clone(target.worktrees)
    },
    async orchestrationInbox() {
      return target.inboxFails ? [] : clone(target.inbox)
    },
    async orchestrationRequestShow(requestId) {
      target.requestShowCalls.push(requestId)
      const state = target.requestShowState ?? 'absent'
      if (target.requestShowHook) await target.requestShowHook(requestId)
      return { ok: true, requestId, state, interpretation: '', chatId: '' }
    },
    async orchestrationWorkerList() {
      return target.workerListFails ? [] : clone(target.workers)
    },
    async orchestrationWorkerShow(dispatchId) {
      target.shows.push(dispatchId)
      const detail = target.workerDetails[dispatchId]
      return detail ? clone(detail) : null
    },
    async agentList() {
      target.agentListCalls += 1
      return clone(target.agents)
    },
    async terminalListVisualLayouts() {
      target.terminalLayoutCalls += 1
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path) {
      target.probeInPoll += 1
      target.probedPaths.push(path)
      if (target.probeError !== null) throw new Error(target.probeError)
      const gate = target.gate
      if (gate && target.probeInPoll > gate.skip) {
        // Disarm before awaiting, so no later probe (the user action's own Git inspection)
        // can queue behind a held one.
        target.gate = null
        target.probesHeld += 1
        await gate.promise
      }
      return clone(target.probes[path] ?? cleanProbe(path, 'main'))
    },
    async readBindings() {
      return clone(target.bindings)
    },
    async readBindingsChecked(path) {
      target.bindingsCheckedPaths.push(path)
      const gate = target.unbindProbeGate
      if (gate) {
        target.unbindProbeGate = null
        await gate.promise
      }
      return target.bindingsCheckedFails
        ? { ok: false, rows: [] }
        : { ok: true, rows: clone(target.bindings) }
    },
    async stopWorker(dispatchId) {
      target.stops.push(dispatchId)
      const worker = target.workers.find((candidate) => candidate.dispatchId === dispatchId)
      if (worker) {
        worker.state = 'stopped'
        worker.liveness = 'exited'
      }
      return true
    },
    async abandonWorker() {
      return true
    },
    async releaseWorker(dispatchId) {
      target.releases.push(dispatchId)
      return clone(target.releaseResults[dispatchId] ?? { ok: true, state: 'released' as const })
    },
    closeChatsSupported() {
      return target.closeChatsSupported
    },
    async closeChats(botId, chatIds, options) {
      target.closeChatsCalls.push({ botId, chatIds: [...chatIds], priority: options?.priority })
      target.onCloseChats?.(botId, [...chatIds])
      if (!target.closeChatsSupported) {
        return { ok: false, supported: false, chats: [], error: 'unknown command: bot chats close' }
      }
      if (target.closeChatsError !== null) {
        return { ok: false, supported: true, chats: [], error: target.closeChatsError }
      }
      return {
        ok: true,
        supported: true,
        chats: chatIds.map((chatId) => ({
          chatId,
          title: null,
          ...(target.closeChatOutcomes[chatId] ?? { status: 'closed' as const }),
        })),
      }
    },
    async sendHandoff(input) {
      target.handoffs.push(clone(input))
      if (target.handoffError !== null) return { ok: false, message: target.handoffError }
      if (target.handoffFailWhen?.(input)) return { ok: false, message: 'chat was closed' }
      const gate = target.handoffGate
      if (gate && (!target.handoffGateWhen || target.handoffGateWhen(input))) {
        // Disarm before awaiting, so a later handoff never waits on a gate that was already released.
        target.handoffGate = null
        await gate.promise
      }
      if (target.handoffReceipt) return { ok: true, ...target.handoffReceipt }
      return { ok: true, message: 'chat-closeout' }
    },
    async openChat(botId, chatId) {
      target.opened.push({ botId, chatId })
      return true
    },
    async switchTerminal(terminalId) {
      target.switched.push(terminalId)
      return true
    },
    async openEditor(_pluginKey, path) {
      target.editors.push(path)
      return !target.editorOpenFails
    },
  }
}

/**
 * Keeps the orchestrator root chat in the open-tab set, so the card survives even after its root
 * Item and worker are settled (the graph drops non-open history roots otherwise).
 */
function keepRootOpen(target: FakeState): void {
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  if (home) home.agents = [{ orcaSessionId: 'chat-root' }]
}

/** A finished worker: the tree is clean, so a drag to done needs no pre-flight dialog. */
function settleDownstreamWorker(target: FakeState): void {
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
      terminalState: 'active',
    },
  ]
}

/** Marks the downstream Item done so a clean-tree drag to done passes the safety red line. */
function settleDownstreamItem(target: FakeState): void {
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
}

/**
 * A closed root + closed first-level downstream whose two grandchildren are still open, settled and
 * item-free: the exact residual shape an upgraded blocked card can inherit after a reclaim.
 */
function openGrandchildrenUnderClosedDownstream(target: FakeState): void {
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务一',
      lastActivityAt: NOW - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
      home: false,
      closed: false,
    },
    {
      id: 'chat-gc2',
      title: '孙任务二',
      lastActivityAt: NOW - 4000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 4000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: 'PM Item',
      status: 'done',
      chat: { id: 'chat-pm' },
      links: [
        { kind: 'dispatch', ref: 'ctx_gc1' },
        { kind: 'dispatch', ref: 'ctx_gc2' },
      ],
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙一 Item', status: 'done', chat: { id: 'chat-gc1' } },
    { uid: 'item-gc2', title: '孙二 Item', status: 'done', chat: { id: 'chat-gc2' } },
  ]
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
      terminalState: 'active',
    },
    {
      dispatchId: 'ctx_gc1',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-gc1::/repo/.worktrees/gc1',
      startedAt: NOW - 50_000,
      terminal: 'term-gc1',
      terminalState: 'active',
    },
    {
      dispatchId: 'ctx_gc2',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-gc2::/repo/.worktrees/gc2',
      startedAt: NOW - 40_000,
      terminal: 'term-gc2',
      terminalState: 'active',
    },
  ]
  target.workerDetails = {
    ctx_pm: {
      worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] },
      dispatch: { status: 'succeeded' },
    },
    ctx_gc1: {
      worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gc1' }] },
      dispatch: { status: 'succeeded' },
    },
    ctx_gc2: {
      worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gc2' }] },
      dispatch: { status: 'succeeded' },
    },
  }
  keepRootOpen(target)
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function settle(worker: TestWorker): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (worker.host.callsOf('statusBar.update').length >= 2) return
    await delay(20)
  }
  throw new Error(`the worker never published a first snapshot: ${worker.logs.join(' | ')}`)
}

/** Waits until no poll is running any more, so a call count is a stable baseline. */
async function settlePolls(target: FakeState): Promise<void> {
  let seen = -1
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (target.pollCalls === seen) return
    seen = target.pollCalls
    await delay(30)
  }
}

async function mount(
  target: FakeState,
  options: Pick<RuntimeDeps, 'cli' | 'decide' | 'env' | 'now' | 'pathPresence' | 'profileStateDbPath' | 'eventDebounceMs' | 'minRefreshGapMs' | 'buildGraph' | 'mcpPort'> & { host?: MockHost } = {},
): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
  const { host, ...deps } = options
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: fakeCli(target),
        now: () => Date.now(),
        // A unit test never reads the host's real profile database: it is the machine's private state.
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: TEST_DATA_ROOT },
        // No artificial refresh gap in tests: a queued refresh must run at once, not 5s later.
        minRefreshGapMs: 0,
        // Worktree paths in a unit test are fake (they do not exist on disk): a row from `worktree ps`
        // counts as present; anything else falls back to the real filesystem so the ghost logic is real.
        pathPresence: (path) =>
          target.worktrees.some((worktree) => worktree.path === path)
            ? 'present'
            : pathPresenceOf(path),
        ...deps,
      })
    },
    deactivate: () => runtime?.dispose(),
  }
  const worker = host ? await mountWorker(module, { host }) : await mountWorker(module)
  return { worker, runtime: () => runtime }
}

/** Mounts with one active stored binding, the precondition for `taskflow_request_decision`. */
async function mountWithActiveBinding(
  target: FakeState,
  binding: Partial<StoredBinding> & { dispatchGeneration?: number } = {},
): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt: NOW,
            ...binding,
          },
        ],
      },
    },
  })
  return mount(target, { mcpPort: 0, host })
}

test('the first refresh publishes a snapshot and keeps the status bar current', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.mode, 'orchestrator_recent')
    assert.equal(snapshot.focus.chatId, 'chat-root')
    assert.equal(snapshot.cards.length, 1)
    assert.equal(snapshot.cards[0]?.lane, 'in_progress')
    assert.equal(snapshot.cards[0]?.activeWorkerCount, 1)
    assert.equal(snapshot.tree?.root.chatId, 'chat-root')
    assert.deepEqual(snapshot.tree?.nodes.map((node) => node.chatId), ['chat-root', 'chat-pm'])
    assert.deepEqual(snapshot.bots.map((bot) => bot.name), ['Orch', 'PM', 'Closeout'])
    assert.equal(snapshot.settings.refreshSeconds, 15)
    assert.equal(snapshot.settings.enablePromptProtocolHook, true)
    assert.deepEqual(worker.refusals, [])
    const updates = worker.host.callsOf('statusBar.update') as { id: string; text: string }[]
    assert.equal(updates.at(-1)?.id, 'task-flow-status')
    assert.equal(updates.at(-1)?.text, 'Task Flow')
  } finally {
    await worker.deactivate()
  }
})

test('selecting a session answers immediately and the next snapshot locks the board onto it', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.selectChat', { chatId: 'chat-pm' })
    assert.equal(answer.ok, true)
    assert.equal(answer.focus.mode, 'selected', 'the selection is answered without waiting for a rebuild')
    assert.equal(answer.focus.chatId, 'chat-pm')
    // The rebuild the selection queued lands on its own; the tree is then rooted at the chosen chat.
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.tree?.root.chatId, 'chat-pm')
    assert.equal(snapshot.tree?.root.depth, 0)
  } finally {
    await worker.deactivate()
  }
})

test('saving the orchestrator and closeout bots persists them and refreshes', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.saveSettings', {
      orchestratorBot: 'Orch',
      closeoutBot: 'Closeout',
      refreshSeconds: 1,
    })
    assert.equal(answer.ok, true)
    assert.equal(answer.settings.orchestratorBot, 'Orch')
    assert.equal(answer.settings.closeoutBot, 'Closeout')
    assert.equal(answer.settings.refreshSeconds, 5, 'below the minimum it clamps to 5')
    assert.equal(worker.host.data().settings.orchestratorBot, 'Orch')
    assert.equal(worker.host.data().settings.closeoutBot, 'Closeout')
    assert.ok(answer.warnings.some((warning) => warning.includes('已更新设置 orchestratorBot')))
  } finally {
    await worker.deactivate()
  }
})

test('dragging a card whose only worktree is a clean main worktree to done runs the cascade without asking', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  // A clean MAIN worktree is not a child worktree, so it must NOT open the 2A「干净子 worktree」dialog:
  // the card still reclaims with zero dialogs.
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false)
    assert.equal(answer.lane, 'done')
    assert.deepEqual(target.stops, [])
    assert.deepEqual(target.releases, ['ctx_pm'])
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:cleanup]')).length,
      0,
      'a clean downstream chat takes the deterministic fast path without a cleanup handoff',
    )
    assert.ok(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-pm') && call.priority === 'background'),
      'the fast path closes the clean chat at background priority',
    )

    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.lane, 'done')
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
  } finally {
    await worker.deactivate()
  }
})

test('a dirty card is intercepted with the pre-flight inspection and nothing is stopped', async () => {
  const target = state()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [
      { code: 'M', path: 'src/a.ts' },
      { code: '??', path: 'notes.md' },
    ],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, true)
    assert.ok(answer.inspection)
    assert.equal(answer.inspection?.isClean, false)
    assert.match(answer.inspection?.reasons.join('\n') ?? '', /src\/a\.ts/)
    assert.deepEqual(target.stops, [])
    assert.equal(target.handoffs.length, 0)

    const inspected = await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    assert.equal(inspected.cardId, 'chat-root')
    assert.equal(inspected.worktrees.length, 1)
    assert.equal(inspected.worktrees[0]?.hasUpstream, false)
  } finally {
    await worker.deactivate()
  }
})

test('the three cleanup modes each reach the right target', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })

    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'B',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    assert.equal(delegated.closeoutChatId, 'chat-closeout')
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.bot, 'Closeout')
    assert.equal(target.handoffs[0]?.chat, 'new')
    assert.match(target.handoffs[0]?.subject ?? '', /closeout:B/)

    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning')
    assert.match(kept.message, /保留本地改动/)
  } finally {
    await worker.deactivate()
  }
})

test('the tracked cleanup reclaims once every downstream chat closes', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal(snapshot.cards[0]?.subStatus, '已回收')
    const progress = worker.posts.filter((post) => post.event === 'taskflow.cleanupProgress')
    assert.ok(progress.length > 0)
  } finally {
    await worker.deactivate()
  }
})

test('a settled non-closed downstream chat reclaims via Condition B and fires the unbind', async () => {
  // Orca does not always set `chat.closed` on a finished non-home chat, so「收尾中」used to hang forever.
  // Here the chat stays open but has zero open Items, no live Worker and no working Agent: it must reclaim.
  const target = state()
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    // The downstream chat goes quiet after the cleanup handoff but Orca never marks it closed.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed', 'a settled open chat is reclaimed, not stuck in「收尾中」')
    assert.equal(snapshot.cards[0]?.subStatus, '已回收')
    assert.ok(
      target.handoffs.some((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')),
      'reclaim still fires the one-time unbind to the orchestrator Bot',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a planned keepalive Item keeps a non-closed downstream chat in「收尾中」', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // A planned keepalive Item means the chat is NOT settled, even with no workers and no open work.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'cleaning', 'a planned keepalive never counts as settled')
  } finally {
    await worker.deactivate()
  }
})

test('a failed bot item list keeps a settled chat in「收尾中」 instead of a false reclaim', async () => {
  // The Bot's item list cannot be read, so its chats' item status is「未知」. Treating that as「0 open」
  // would falsely reclaim a chat that may still hold open items; the settle gate must refuse.
  const target = state()
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
  target.itemsFailBots = ['bot-pm']
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      snapshot.cards[0]?.cleanupState,
      'blocked',
      'an unknown item status (failed bot item list) is never read as zero and blocks archiving',
    )
    assert.match(snapshot.cards[0]?.cleanupMessage ?? '', /探针失败/)
  } finally {
    await worker.deactivate()
  }
})

test('a delegated closeout chat absent from the tree reclaims via Condition B after it settles', async () => {
  // `delegate_closeout_then_clean` adds the closeout chat (which never enters `tree.nodes`) to
  // `pendingChatIds`. It must get facts from the full data and settle, not block at the 180s hard timeout.
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 1,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  target.handoffReceipt = { message: '', messageId: 'msg-closeout' }
  target.inbox = [
    {
      id: 'msg-closeout',
      from_handle: 'orca_session_id:chat-root',
      to_handle: 'orca_session_id:chat-closeout-new',
      type: 'handoff',
      subject: '[task-flow:closeout:A] 精准收尾',
      created_at: new Date(NOW).toISOString(),
    },
  ]
  const clock = { value: Date.now() }
  const { worker, runtime } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', closeoutBot: 'Closeout' })
    const result = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(result.cleanupState, 'closing_out')
    assert.equal(result.closeoutChatId, 'chat-closeout-new')

    // The closeout bot answers in its own chat and the worktree is clean again → cascade into cleaning.
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout-new',
        title: '收尾',
        lastSaid: '已提交并推送，worktree 已清理',
        lastActivityAt: clock.value + 5000,
        closed: false,
      },
    ]
    target.probes['/repo/.worktrees/pm'] = cleanProbe('/repo/.worktrees/pm', 'feat/pm')
    await settlePolls(target)
    await runtime()?.refresh()
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    let card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.cleanupState, 'cleaning')

    // chat-pm closes (Condition A); the closeout chat stays open but idle (0 items / 0 workers / not working).
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: true },
    ]
    target.chatsByBot['bot-closeout'] = [
      { id: 'chat-closeout-new', title: '收尾', lastActivityAt: clock.value + 60_000, closed: false },
    ]
    await settlePolls(target)
    await runtime()?.refresh()
    snapshot = await worker.request('taskflow.getSnapshot', {})
    card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(
      card?.cleanupState,
      'reclaimed',
      'the out-of-tree closeout chat reclaims via Condition B instead of blocking at 180s',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a persisted pendingChatId with a chat: prefix still reclaims after normalisation', async () => {
  const key = await storageKeyOf()
  const target = state()
  settleDownstreamWorker(target)
  // The downstream chat is settled and explicitly closed: only the prefixed id could miss the lookup.
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW, home: false, closed: true },
  ]
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: NOW,
              updatedAt: NOW,
              pendingChatIds: ['orca_session_id:chat-pm'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')?.cleanupState,
      'reclaimed',
      'a prefixed pending id is normalised before the chatsClosed lookup',
    )
  } finally {
    await worker.deactivate()
  }
})

test('archiving a card persists and folds it into done', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.archiveCard', { cardId: 'chat-root', archived: true })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.archived, true)
    assert.equal(snapshot.cards[0]?.lane, 'done')

    await worker.request('taskflow.archiveCard', { cardId: 'chat-root', archived: false })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.archived, false)
  } finally {
    await worker.deactivate()
  }
})

test('opening a node asks the CLI to reveal that chat when the fast path does not confirm', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-pm', botId: 'bot-pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened, [{ botId: 'bot-pm', chatId: 'chat-pm' }])
  } finally {
    await worker.deactivate()
  }
})

test('opening a node never asks terminal.focus for a chat, which Orca always rejects', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-pm', botId: 'bot-pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(worker.host.callsOf('terminal.focus'), [], 'a chat is not a terminal: skip that IPC')
    assert.deepEqual(target.opened, [{ botId: 'bot-pm', chatId: 'chat-pm' }])
  } finally {
    await worker.deactivate()
  }
})

test('focusing a downstream chat node opens it with its bot, not a bare chat id', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // The fast path (terminal.focus) does not confirm here, so the CLI fallback must name the bot.
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'session:chat-pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened.at(-1), { botId: 'bot-pm', chatId: 'chat-pm' })
  } finally {
    await worker.deactivate()
  }
})

test('a worker focus falls back to terminal switch when terminal.focus does not confirm', async () => {
  const target = state()
  // A worker with no session id: its focus handle is the raw `structworker_`-style terminal handle.
  delete target.workerDetails.ctx_pm
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'worker:ctx_pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.switched, ['term-pm'], 'terminal.focus did not confirm, so switch the terminal')
  } finally {
    await worker.deactivate()
  }
})

test('focusNode falls back to the request focusTarget when the cached node is unknown', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.focusNode', {
      nodeId: 'session:not-cached',
      focusTarget: { kind: 'chat', chatId: 'chat-pm', botId: 'bot-pm' },
    })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened.at(-1), { botId: 'bot-pm', chatId: 'chat-pm' })
  } finally {
    await worker.deactivate()
  }
})

test('the prompt hook injects the protocol into an in-chain dispatch', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = [
      '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-root) (handoff) ────',
      'Subject: 开发任务',
      '',
      '请实现后端。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-1',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.ok(decision.event.prompt.includes(PROTOCOL_MARKER))
    assert.ok(decision.event.prompt.includes('请实现后端。'))
  } finally {
    await worker.deactivate()
  }
})

test('the prompt hook fails open when its own logic throws', async () => {
  const target = state()
  const { worker } = await mount(target, {
    decide: () => {
      throw new Error('boom')
    },
  })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-root) (handoff) ────\n任务'
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-1',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.equal(decision.event.prompt, prompt, 'the original prompt goes through untouched')
    assert.ok(worker.logs.some((line) => line.includes('协议注入异常')))
  } finally {
    await worker.deactivate()
  }
})

test('an agent status event triggers an immediate refresh', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const before = target.pollCalls
    await worker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: Date.now(),
    })
    for (let attempt = 0; attempt < 60 && target.pollCalls === before; attempt += 1) await delay(50)
    assert.ok(target.pollCalls > before, 'the event debounced into a real refresh')
  } finally {
    await worker.deactivate()
  }
})

test('opening the board writes the anchor file into the plugin data dir, never into a repository', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-board-'))
  try {
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root } })
    try {
      await settle(worker)
      const message = (await worker.command('taskFlow.openBoard')) as string
      assert.match(message, /已打开全宽看板/)
      const expected = join(root, 'plugins-data', 'dale0525.task-flow', 'Task Flow', 'board.taskflow')
      // First install opens the board once on its own; clicking the status bar opens it again.
      assert.deepEqual(target.editors, [expected, expected])
      assert.ok(existsSync(expected), 'the anchor document exists in the plugin data folder')
    } finally {
      await worker.deactivate()
    }

    target.editorOpenFails = true
    const failing = await mount(target, { env: { ORCA_USER_DATA_PATH: root } })
    try {
      await settle(failing.worker)
      const message = (await failing.worker.command('taskFlow.openBoard')) as string
      assert.match(message, /无法打开全宽看板/)
      assert.match(message, /orca 命令路径/, 'the failure message tells the person how to fix the CLI path')
      assert.equal(
        failing.worker.host.callsOf('commands.run').length,
        0,
        'a failed open no longer falls back to the deleted right-hand panel',
      )
    } finally {
      await failing.worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the prompt hook never injects into the orchestrator own turn', async () => {
  const target = state()
  // A worker running in the orchestrator's own chat: its terminal belongs to the orchestrator.
  target.workers.push({
    dispatchId: 'ctx_root',
    state: 'working',
    liveness: 'live',
    agent: 'pi',
    workspace: 'bot-home::/repo/bots/orch',
    startedAt: NOW - 5000,
    terminal: 'term-root',
  })
  target.workerDetails.ctx_root = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-root' }] } }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = [
      '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '请继续。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-root',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.equal(decision.event.prompt, prompt, 'the orchestrator own prompt goes through untouched')
  } finally {
    await worker.deactivate()
  }
})

test('the prompt hook never injects into the orchestrator own session terminals', async () => {
  const target = state()
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  // `worktree ps` names the sessions running in the bot home folder, worker or not. The root chat is
  // open too, so it must be part of the open set (otherwise the board correctly drops it as history).
  // `agents` are now derived from `worktree.ps` (the duplicate `agent list` call is gone), so the
  // terminal pane that used to come from `agent list` is carried on the home worktree's agents here.
  home.agents = [
    { orcaSessionId: 'sess-home' },
    { orcaSessionId: 'chat-root' },
    { orcaSessionId: 'sess-agent', paneKey: 'pane-agent', state: 'working' },
  ]
  const { worker } = await mount(target)
  try {
    // `agents.list` reports the bot home's own terminals as well.
    worker.host.respond('agents.list', {
      agents: [
        {
          terminalId: 'term-home',
          title: '编排会话',
          agent: 'pi',
          state: 'working',
          stateStartedAt: NOW,
          sessionId: 'sess-list',
        },
      ],
    })
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    // `agent.status.changed` reports a session no poll has seen yet.
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-event',
      terminalId: 'term-event',
      sessionId: 'sess-event',
      state: 'working',
      receivedAt: NOW,
    })
    // A downstream bot answering the orchestrator with a handoff or a question: neither may be
    // read as a dispatch to the orchestrator itself.
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (question) ────',
      'Subject: 需要裁定',
      '',
      '下游把问题回传给编排 Bot。',
    ].join('\n')
    const ownTerminals = [
      'sess-home',
      'sess-agent',
      'pane-agent',
      'term-home',
      'sess-list',
      'term-event',
      'sess-event',
      'pane-event',
      'chat-root',
      'orca_session_id:chat-root',
    ]
    for (const terminalId of ownTerminals) {
      const decision = await worker.hooks.fire('agent.prompt.before', {
        agent: 'pi',
        terminalId,
        prompt,
        inputKind: 'orchestration',
      })
      assert.equal(decision.kind, 'continue')
      if (decision.kind !== 'continue') return
      assert.equal(decision.event.prompt, prompt, `${terminalId} 属于编排 Bot，不应被注入下游协议`)
    }
    // A downstream terminal still gets the protocol: the guard is not a blanket pass.
    const downstream = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-pm',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(downstream.kind, 'continue')
    if (downstream.kind !== 'continue') return
    assert.ok(downstream.event.prompt.includes(PROTOCOL_MARKER), 'the downstream worker is still gated')
  } finally {
    await worker.deactivate()
  }
})

test('a fresh orchestrator own terminal is gated at once, inside the debounce window', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await settlePolls(target)
    const baseline = target.pollCalls
    // A terminal Orca opens in the orchestrator's home folder, seen by no poll yet.
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-fresh',
      terminalId: 'term-fresh',
      sessionId: 'sess-fresh',
      state: 'working',
      receivedAt: NOW,
    })
    // A `handoff` from a chat in the chain is exactly what the protocol hook would inject into:
    // without the live terminal set it is read as a dispatch to the orchestrator itself.
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '下游把结论回传给编排 Bot。',
    ].join('\n')
    for (const terminalId of ['term-fresh', 'sess-fresh', 'pane-fresh']) {
      const decision = await worker.hooks.fire('agent.prompt.before', {
        agent: 'pi',
        terminalId,
        prompt,
        inputKind: 'orchestration',
      })
      assert.equal(decision.kind, 'continue')
      if (decision.kind !== 'continue') return
      assert.equal(decision.event.prompt, prompt, `${terminalId} 是编排 Bot 的新终端，必须立即放行`)
    }
    assert.equal(
      target.pollCalls,
      baseline,
      'the guard must hold in memory, before the 800ms debounced refresh runs',
    )
  } finally {
    await worker.deactivate()
  }
})

test('switching the orchestrator bot drops the previous bot own terminals', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-old',
      terminalId: 'term-old',
      sessionId: 'sess-old',
      state: 'working',
      receivedAt: NOW,
    })
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '下游把结论回传给编排 Bot。',
    ].join('\n')
    const fire = (terminalId: string) =>
      worker.hooks.fire('agent.prompt.before', { agent: 'pi', terminalId, prompt, inputKind: 'orchestration' })

    const before = await fire('term-old')
    assert.equal(before.kind, 'continue')
    if (before.kind !== 'continue') return
    assert.equal(before.event.prompt, prompt, 'Orch 在配置里时，它的终端不被注入')

    await worker.request('taskflow.saveSettings', { orchestratorBot: 'PM' })
    // The settings change queues one more poll; wait for it, so the terminal set is rebuilt for the
    // new orchestrator instead of the one that was still running when the setting changed.
    await runtime()?.refresh()
    const after = await fire('term-old')
    assert.equal(after.kind, 'continue')
    if (after.kind !== 'continue') return
    assert.ok(
      after.event.prompt.includes(PROTOCOL_MARKER),
      '换了编排 Bot 后，旧 Bot 缓存的终端不得继续被当作编排自身',
    )
  } finally {
    await worker.deactivate()
  }
})

test('dragging a reclaimed card back out of done really undoes the cleanup', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal(snapshot.cards[0]?.lane, 'done')

    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'in_progress' })
    assert.equal(answer.requiresInspection, false)
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'idle')
    assert.equal(snapshot.cards[0]?.archived, false)
    assert.notEqual(snapshot.cards[0]?.lane, 'done', 'the card is derived again, not stuck in done')
  } finally {
    await worker.deactivate()
  }
})

test('clearing a stale binding mails the session that still holds it', async () => {
  const target = state()
  // The orchestrator's own chat is open in its home folder, so it stays a live root.
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  target.bindings = [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-gone', subject: '旧任务' }]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // The binding table is only read for the configured orchestrator bot's home folder.
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const alert = snapshot.tree?.driftAlerts.find((entry) => entry.kind === 'target_chat_closed_but_bound')
    assert.ok(alert, 'the stale binding shows up as drift')
    assert.equal(alert?.targetChatId, 'chat-gone')

    const answer = await worker.request('taskflow.clearStaleBinding', {
      chatId: alert?.chatId ?? '',
      targetChatId: alert?.targetChatId ?? '',
    })
    assert.equal(answer.ok, true)
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.chat, 'chat-root')
    assert.equal(target.handoffs[0]?.bot, 'Orch')
    assert.match(target.handoffs[0]?.subject ?? '', /task-flow:unbind/)
    assert.match(target.handoffs[0]?.body ?? '', /chat-gone/)
    assert.ok(target.handoffs[0]?.requestId)
    assert.equal(target.handoffs[0]?.payload !== undefined, true)
    // Same single-target operation is deduped through the shared transition gate.
    const repeated = await worker.request('taskflow.clearStaleBinding', {
      chatId: alert?.chatId ?? '',
      targetChatId: alert?.targetChatId ?? '',
    })
    assert.equal(repeated.ok, true)
    assert.equal(target.handoffs.length, 1, 'the same single-target unbind is never sent twice')
    // Whole-session scope has a distinct operation key from the single-target scope.
    const whole = await worker.request('taskflow.clearStaleBinding', { chatId: alert?.chatId ?? '' })
    assert.equal(whole.ok, true)
    assert.equal(target.handoffs.length, 2, 'whole-session and single-target operation keys stay distinct')
    assert.match(target.handoffs[1]?.subject ?? '', /清理全部绑定/)
    const wholeRepeated = await worker.request('taskflow.clearStaleBinding', { chatId: alert?.chatId ?? '' })
    assert.equal(wholeRepeated.ok, true)
    assert.equal(target.handoffs.length, 2, 'the whole-session unbind is also deduped')
    const targetAgain = await worker.request('taskflow.clearStaleBinding', {
      chatId: alert?.chatId ?? '',
      targetChatId: alert?.targetChatId ?? '',
    })
    assert.equal(targetAgain.ok, true)
    assert.equal(target.handoffs.length, 2, 'another scope never forgets the earlier target operation')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { unbindHandoffs?: Record<string, unknown> }>
    }
    assert.deepEqual(
      Object.keys(persisted.cards?.['chat-root']?.unbindHandoffs ?? {}).sort(),
      ['chat-root::chat-root::all', 'chat-root::chat-root::target:chat-gone'],
    )
  } finally {
    await worker.deactivate()
  }
})

test('a worktree the tier B closeout already deleted counts as cleaned, not as a probe error', async () => {
  const target = state()
  // A second worktree that exists only in the graph: not on disk and not in `worktree ps`.
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_gone' }],
    },
  ]
  settleDownstreamWorker(target)
  target.workers.push({
    dispatchId: 'ctx_gone',
    state: 'succeeded',
    liveness: 'exited',
    agent: 'pi',
    workspace: 'wt-gone::/repo/.worktrees/gone',
    startedAt: NOW - 60_000,
    terminal: 'term-gone',
  })
  target.workerDetails.ctx_gone = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }
  target.probes['/repo/.worktrees/gone'] = {
    path: '/repo/.worktrees/gone',
    isRepo: false,
    branch: null,
    hasUpstream: false,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
    error: 'fatal: cannot change to /repo/.worktrees/gone',
  }
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'B',
    })
    assert.equal(delegated.cleanupState, 'closing_out')

    // The closeout bot reports back on its temporary chat.
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout',
        title: '收尾',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '已推送并清理 worktree',
        home: false,
        closed: false,
      },
    ]
    // A refresh already in flight coalesces with this one, so poll until the advance lands.
    const rootCard = (snapshot: { cards: { cardId: string; cleanupState: string }[] }) =>
      snapshot.cards.find((card) => card.cardId === 'chat-root')
    let cleanupState = delegated.cleanupState
    for (let attempt = 0; attempt < 40 && cleanupState === 'closing_out'; attempt += 1) {
      await delay(25)
      const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
      cleanupState = rootCard(snapshot)?.cleanupState ?? ''
    }
    assert.notEqual(cleanupState, 'blocked', 'a deleted worktree is not a Git failure')
    assert.equal(cleanupState, 'cleaning')
  } finally {
    await worker.deactivate()
  }
})

test('a cleanup the user starts mid-poll is never overwritten by the stale advance', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // Dirty, so the stale advance would decide to block the card.
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout',
        title: '收尾',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '完成',
        home: false,
        closed: false,
      },
    ]

    // Hold the poll inside the Git probe of the pass that decides the advance, then let the person
    // start a cleanup of their own. The regular poll reuses the cached Git state, so the first probe
    // of that pass is already the one the advance decides on: hold it.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await settlePolls(target)
    await delay(150)
    target.gate = { promise: held, skip: 0 }
    // Safety net: a gate nobody releases may slow this test down, but it can never hang the suite.
    const watchdog = setTimeout(() => release(), 1500)
    void runtime()?.refresh()
    for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(5)
    assert.equal(target.probesHeld, 1, 'the poll is held inside the probe that decides the advance')
    // The write now waits for the in-flight poll (`allowStale: false`), so start it, let it queue
    // behind the held pass, then release: the person's cleanup is the last write and must win.
    const keptPromise = worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    await delay(20)
    release()
    const kept = await keptPromise
    assert.equal(kept.cleanupState, 'cleaning')
    clearTimeout(watchdog)
    target.gate = null

    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.cleanupState, 'cleaning', 'the user action survives the stale poll')
    assert.notEqual(card?.cleanupState, 'blocked', 'the stale advance decision never sticks')
  } finally {
    await worker.deactivate()
  }
})

test('a card dragged out of the cleanup mid-poll fires none of the stale cleanup side effects', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    // The closeout bot replies, so the next advance would clean the tree for real.
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout',
        title: '收尾',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '已推送',
        home: false,
        closed: false,
      },
    ]

    // Hold the poll inside the Git probe of the pass that decides the advance, then let the person
    // switch the card to another cleanup mode while that pass is held.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await settlePolls(target)
    await delay(150)
    target.gate = { promise: held, skip: 0 }
    // Safety net: a gate nobody releases may slow this test down, but it can never hang the suite.
    const watchdog = setTimeout(() => release(), 1500)
    void runtime()?.refresh()
    for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(5)
    assert.equal(target.probesHeld, 1, 'the poll is held inside the probe that decides the advance')
    // The write waits for the in-flight poll; start it, release the held pass, then await the write so
    // the person's mode is the final state.
    const keptPromise = worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    await delay(20)
    release()
    const kept = await keptPromise
    assert.equal(kept.cleanupState, 'cleaning')
    clearTimeout(watchdog)
    target.gate = null
    // Let the user's own cleanup advance normally (its deterministic/minimal directive is expected),
    // then capture the baseline: the stale pass already ran, so nothing further may be added.
    await settlePolls(target)
    await delay(50)
    const stops = target.stops.length
    const releases = target.releases.length
    const handoffs = target.handoffs.length
    const progress = worker.posts.filter((post) => post.event === 'taskflow.cleanupProgress').length

    await delay(80)

    assert.deepEqual(target.stops.slice(stops), [], 'no worker is stopped for the cleanup the person replaced')
    assert.deepEqual(target.releases.slice(releases), [], 'no worker is released for it either')
    assert.equal(target.handoffs.length, handoffs, 'no cleanup handoff is mailed')
    assert.equal(
      worker.posts.filter((post) => post.event === 'taskflow.cleanupProgress').length,
      progress,
      'no stale cleanup progress is published',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState, 'cleaning')
  } finally {
    await worker.deactivate()
  }
})

test('the snapshot carries a quiet health watchdog view when nothing is wrong', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.watchdog.enabled, true)
    assert.deepEqual(snapshot.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 0 })
    assert.deepEqual(snapshot.watchdog.alerts, [])
    assert.equal(snapshot.settings.watchdogIntervalMinutes, 5)
    assert.equal(snapshot.settings.watchdogAutoDispatch, true)
    assert.equal(snapshot.settings.watchdogStaleHours, 24)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('a reclaimable worker is left to Orca autoReleaseAt and never force-released', async () => {
  const target = state()
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      terminalState: 'reclaimable',
      agent: 'pi',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const result = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    assert.deepEqual(target.releases, [], 'the plugin never spawns worker-release for a reclaimable Worker')
    assert.equal(target.handoffs.length, 0, 'a safe release needs no orchestrator round trip')
    // The worker is left to Orca autoReleaseAt: it must not clutter the drawer or the pill.
    assert.equal(result.watchdog.alerts.length, 0, 'a reclaimable worker is hidden from the drawer')
    assert.deepEqual(result.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 0 })
    assert.ok(
      worker.logs.some((line) => line.includes('ctx_pm') && line.includes('autoReleaseAt')),
      'the silent hand-off to Orca autoReleaseAt is logged',
    )
    // The attempt is still persisted, so a still-broken finding can escalate after its cooldown.
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number; lastDispatchedAt?: number }>
    }
    const history = Object.values(persisted.watchdog ?? {})[0]
    assert.equal(history?.attempts, 1, 'the silent log action is recorded in history')
    assert.equal(typeof history?.lastDispatchedAt, 'number', 'the action starts the cooldown')
  } finally {
    await worker.deactivate()
  }
})

test('a residual downstream chat is nudged straight to its own bot with the watchdog marker', async () => {
  const target = state()
  // A downstream chat whose worker still runs is not orphaned; only a settled tree is residual.
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const result = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    assert.equal(target.handoffs.length, 1)
    // Option A: one hop to the bot that owns the open Item, never the already closed root chat.
    assert.equal(target.handoffs[0]?.bot, 'PM')
    assert.equal(target.handoffs[0]?.chat, 'chat-pm')
    assert.match(target.handoffs[0]?.subject ?? '', /\[task-flow:watchdog\]/)
    assert.match(target.handoffs[0]?.body ?? '', /自治处置成功请静默闭环/)
    // A nudge to the downstream bot means it is silently self-healing: hide it from the drawer.
    assert.equal(result.watchdog.alerts.length, 0, 'the nudged chat is hidden while it self-heals')
    assert.deepEqual(result.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 0 })
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number }>
    }
    assert.equal(Object.values(persisted.watchdog ?? {})[0]?.attempts, 1, 'the silent nudge is recorded')

    // The cooldown keeps a second cycle from mailing the same nudge again.
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a critical watchdog finding shows up in the status bar with a danger tone', async () => {
  const target = state()
  // The downstream item claims to be in progress, but its tree has no live worker and went quiet.
  target.workers = []
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 40 * 60_000, home: false, closed: false },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // A ghost finding is only meaningful inside a configured orchestration chain.
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.watchdog.counts.critical, 1)
    const updates = worker.host.callsOf('statusBar.update') as { text: string; tone: string }[]
    assert.match(updates.at(-1)?.text ?? '', /巡检 1/)
    assert.equal(updates.at(-1)?.tone, 'danger')
  } finally {
    await worker.deactivate()
  }
})

test('ignoring an alert for 24 hours keeps the watchdog from mailing it', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts[0]?.id ?? ''
    assert.ok(alertId.length > 0)
    const ignored = await worker.request('taskflow.ignoreWatchdogAlert', { alertId })
    assert.equal(ignored.ok, true)
    assert.equal(ignored.watchdog.alerts[0]?.status, 'ignored')
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('a manual retry bypasses the cooldown and the third attempt trips the breaker', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
    // The first silent nudge is hidden from the drawer, so read its id from the persisted history.
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, unknown>
    }
    const alertId = Object.keys(persisted.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)

    const retried = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(retried.ok, true)
    assert.equal(target.handoffs.length, 2, 'a manual retry ignores the 15 minute cooldown')
    assert.match(target.handoffs[1]?.body ?? '', /第 2\/2 次/)

    const broken = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(broken.ok, true)
    assert.equal(broken.watchdog.alerts[0]?.status, 'circuit_broken')
    assert.equal(target.handoffs.length, 3)
    assert.match(target.handoffs[2]?.subject ?? '', /\[task-flow:escalate\]/)
    assert.equal(worker.host.callsOf('notifications.show').length, 1, 'the owner is told once')

    // Repeating the escalation must not spam the orchestrator or the owner.
    await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(target.handoffs.length, 3)
    assert.equal(worker.host.callsOf('notifications.show').length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a watchdog instruction mailed to the orchestrator is never injected with the protocol', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = [
      '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-root) (handoff) ────',
      'Subject: [task-flow:watchdog] 自治处置：残留下游会话',
      '',
      '下游会话 chat-pm 的上游任务已关闭，它仍未关闭，需要清理。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-pm',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.equal(decision.event.prompt, prompt, 'the watchdog instruction goes through untouched')
  } finally {
    await worker.deactivate()
  }
})

test('turning the watchdog off silences the scan and the actions', async () => {
  const target = state()
  target.workers = [
    { dispatchId: 'ctx_pm', state: 'succeeded', liveness: 'exited', terminalState: 'reclaimable' },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { watchdogEnabled: false })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.watchdog.enabled, false)
    assert.deepEqual(snapshot.watchdog.alerts, [])
    const result = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, false)
    assert.deepEqual(target.releases, [])
  } finally {
    await worker.deactivate()
  }
})

/** A worktree whose chat is closed and whose worker is settled: exactly the leftover the probe is for. */
function orphanWorktreeState(): FakeState {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 3 * 24 * 3_600_000,
      home: false,
      closed: true,
    },
  ]
  return target
}

test('a dirty orphan worktree is reported with its real Git state, never as clean', async () => {
  const target = orphanWorktreeState()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = snapshot.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alert, 'the leftover worktree is reported')
    assert.equal(alert?.worktreePath, '/repo/.worktrees/pm')
    assert.match(alert?.detail ?? '', /未提交改动 1 个文件/)
    assert.match(alert?.detail ?? '', /未推送提交 2 个/)
    assert.match(alert?.detail ?? '', /无上游分支/)
    assert.doesNotMatch(alert?.detail ?? '', /干净/)
    assert.equal(alert?.severity, 'info', '4A: a leftover worktree is a low-noise drawer-only hint')
    assert.equal(alert?.remediationMode, 'drawer_only')
    assert.deepEqual(target.stops, [], 'nothing is deleted or stopped automatically')
  } finally {
    await worker.deactivate()
  }
})

test('an orphan worktree whose Git probe failed is unverified, never clean', async () => {
  const target = orphanWorktreeState()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: false,
    branch: null,
    hasUpstream: false,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
    error: 'fatal: not a git repository',
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = snapshot.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alert)
    assert.match(alert?.detail ?? '', /探测失败/)
    assert.match(alert?.detail ?? '', /待人工核查/)
    assert.doesNotMatch(alert?.detail ?? '', /干净/)
  } finally {
    await worker.deactivate()
  }
})

test('a person ignoring an alert mid-cycle keeps the ignore after the cycle persists', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts[0]?.id ?? ''
    assert.ok(alertId.length > 0)

    // Hold the cycle inside the handoff it already planned, then let the person ignore the alert.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    // Safety net: a gate nobody releases may slow this test down, but it can never hang the suite.
    const watchdog = setTimeout(() => release(), 1500)
    const cycle = worker.request('taskflow.runWatchdogNow', {})
    for (let attempt = 0; attempt < 100 && target.handoffs.length === 0; attempt += 1) await delay(5)
    assert.equal(target.handoffs.length, 1, 'the cycle is held inside the handoff it planned')
    const ignored = await worker.request('taskflow.ignoreWatchdogAlert', { alertId })
    assert.equal(ignored.ok, true)
    release()
    const result = await cycle
    clearTimeout(watchdog)
    target.handoffGate = null
    assert.equal(result.ok, true)
    assert.equal(
      result.watchdog.alerts.find((candidate) => candidate.id === alertId)?.status,
      'ignored',
      'the returned cycle view already reflects the concurrent ignore',
    )

    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number; ignoredUntil?: number }>
    }
    const entry = persisted.watchdog?.[alertId]
    assert.ok(entry?.ignoredUntil, 'the concurrent ignore survives the cycle that was already running')
    assert.equal(entry?.attempts, 1, 'the attempt the cycle made is recorded too')

    const after = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = after.watchdog.alerts.find((candidate) => candidate.id === alertId)
    assert.equal(alert?.status, 'ignored')
    assert.equal(target.handoffs.length, 1, 'the ignore lands after the one handoff the cycle planned')
  } finally {
    await worker.deactivate()
  }
})

test('local todos can be created, updated and deleted, and show up in「待分配」', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const created = await worker.request('taskflow.createTodo', { title: '  写周报  ', description: '本周总结' })
    assert.equal(created.ok, true)
    assert.equal(created.todo?.title, '写周报')
    const id = created.todo?.id as string
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(snapshot.cards.some((card) => card.todo?.title === '写周报'))

    const updated = await worker.request('taskflow.updateTodo', { id, title: '写月报' })
    assert.equal(updated.todo?.title, '写月报')
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(snapshot.cards.some((card) => card.todo?.title === '写月报'))

    const removed = await worker.request('taskflow.deleteTodo', { id })
    assert.equal(removed.ok, true)
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(!snapshot.cards.some((card) => card.todo?.id === id))

    const blank = await worker.request('taskflow.createTodo', { title: '   ' })
    assert.equal(blank.ok, false)
  } finally {
    await worker.deactivate()
  }
})

test('starting a todo without an orchestrator is refused and the todo is kept', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const created = await worker.request('taskflow.createTodo', { title: '待开始' })
    const start = await worker.request('taskflow.startTodo', { id: created.todo?.id as string })
    assert.equal(start.ok, false)
    assert.match(start.message, /请先在配置中选择编排 Bot/)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(snapshot.cards.some((card) => card.todo?.title === '待开始'), 'the user text is never dropped')
  } finally {
    await worker.deactivate()
  }
})

test('starting a todo creates a new orchestrator chat and removes the todo', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const created = await worker.request('taskflow.createTodo', { title: '一键开始', description: '正文内容' })
    const id = created.todo?.id as string
    const start = await worker.request('taskflow.startTodo', { id })
    assert.equal(start.ok, true)
    assert.equal(start.newChatId, 'chat-closeout')
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.chat, 'new', 'the new chat is created via --chat new, never bot new-chat')
    assert.equal(target.handoffs[0]?.subject, '一键开始')
    assert.equal(
      target.handoffs[0]?.body,
      `一键开始\n\n正文内容`,
      'the title is never dropped and the description is appended',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(!snapshot.cards.some((card) => card.todo?.id === id), 'the started todo leaves「待分配」')
  } finally {
    await worker.deactivate()
  }
})

test('a todo with a target bot and no description keeps the title and names the bot on line one', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const created = await worker.request('taskflow.createTodo', {
      title: '调研竞品',
      targetBot: '调研专家',
    })
    assert.equal(created.todo?.targetBot, '调研专家')
    const start = await worker.request('taskflow.startTodo', { id: created.todo?.id as string })
    assert.equal(start.ok, true)
    assert.equal(
      target.handoffs[0]?.body,
      `请交给 调研专家 处理：\n调研竞品`,
      'the target bot is named and the title is never dropped',
    )
  } finally {
    await worker.deactivate()
  }
})


test('sanitizeTodos strips a persisted starting flag so a restart never locks a todo', () => {
  const out = sanitizeTodos([
    { id: 't1', title: '重启后', description: '', createdAt: 1, updatedAt: 1, starting: true },
    { id: 't2', title: '普通', description: 'd', createdAt: 2, updatedAt: 2 },
  ])
  assert.equal(out.length, 2)
  assert.equal('starting' in out[0]!, false, 'a persisted starting:true is stripped on load')
})

test('an in-flight todo start is memory-only: the persisted todo never carries starting', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const created = await worker.request('taskflow.createTodo', { title: '进行中', description: '' })
    const id = created.todo?.id as string
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    const startPromise = worker.request('taskflow.startTodo', { id })
    for (let attempt = 0; attempt < 100 && target.handoffs.length === 0; attempt += 1) await delay(5)
    assert.equal(target.handoffs.length, 1, 'the start is held inside the handoff')

    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.cards.find((card) => card.todo?.id === id)?.todo?.starting, true, 'the running state is visible')

    const persisted = persistedState(worker) as { todos?: { id: string; starting?: boolean }[] }
    const stored = persisted.todos?.find((todo) => todo.id === id)
    assert.ok(stored, 'the todo is still persisted while starting')
    assert.equal(stored?.starting, undefined, 'starting is never written to storage')

    release()
    await startPromise
  } finally {
    await worker.deactivate()
  }
})

test('the snapshot never inlines a bot avatar; getAvatar serves the bytes on demand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tf-avatar-'))
  try {
    // A real PNG header plus padding: big enough that the old inline base64 blew past 256 KiB.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(350 * 1024, 1),
    ])
    writeFileSync(join(root, 'avatar.png'), png)
    const target = state()
    target.worktrees = target.worktrees.map((worktree) =>
      worktree.botHome
        ? { ...worktree, path: root, agents: [{ orcaSessionId: 'chat-root' }] }
        : worktree,
    )
    const { worker } = await mount(target)
    try {
      await settle(worker)
      const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
      const json = JSON.stringify(snapshot)
      assert.ok(
        Buffer.byteLength(json, 'utf8') < 256 * 1024,
        `the snapshot (${Buffer.byteLength(json, 'utf8')} bytes) must stay well under 256 KiB`,
      )
      assert.ok(!json.includes('base64,'), 'no base64 data URL is inlined in the snapshot')
      const card = snapshot.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
      assert.equal(card?.avatar.kind, 'botAvatar', 'the bot face is a lightweight reference')
      if (card?.avatar.kind === 'botAvatar') {
        assert.ok(card.avatar.fingerprint.length > 0)
        assert.ok(card.avatar.fallbackInitials.length > 0)
      }
      const avatar = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.match(avatar.dataUrl ?? '', /^data:image\/png;base64,/)
      assert.ok((avatar.fingerprint ?? '').length > 0)
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a chat jump opens the chat directly and rebuilds no graph', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const before = target.pollCalls
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'session:chat-pm' })
    assert.equal(answer.ok, true)
    assert.equal(answer.highlightedNodeId, 'session:chat-pm')
    assert.deepEqual(worker.host.callsOf('terminal.focus'), [], 'no rejected terminal.focus on a chat')
    assert.deepEqual(target.opened.at(-1), { botId: 'bot-pm', chatId: 'chat-pm' })
    // The rebuild is queued behind the answer, never awaited by it.
    for (let attempt = 0; attempt < 100 && target.pollCalls === before; attempt += 1) await delay(5)
    assert.ok(target.pollCalls > before, 'the queued rebuild still lands on its own')
  } finally {
    await worker.deactivate()
  }
})

test('a worker with a session handle opens the chat instead of a doomed terminal.focus', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'worker:ctx_pm' })
    assert.equal(answer.ok, true)
    // The worker's `orca_session_id:` handle is a chat session, never a terminal: it opens via
    // `openChat`, and is never sent to `terminal.focus` or `terminal switch`.
    assert.deepEqual(worker.host.callsOf('terminal.focus'), [], 'a session handle is never sent to terminal.focus')
    assert.deepEqual(target.opened.at(-1), { botId: 'bot-pm', chatId: 'chat-pm' })
    assert.deepEqual(target.switched, [], 'a session handle is never sent to `terminal switch`')
  } finally {
    await worker.deactivate()
  }
})

test('a workspace change clears the manual selection so the board follows the new workspace', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.selectChat', { chatId: 'chat-pm' })
    await runtime()?.refresh()
    const selected = await worker.request('taskflow.getSnapshot', {})
    assert.equal(selected.focus.mode, 'selected')
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'another-workspace', branch: 'main', displayName: 'other', terminals: [] },
    })
    await delay(60)
    const after = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.notEqual(after.focus.mode, 'selected', 'a cross-workspace move drops the manual lock')
  } finally {
    await worker.deactivate()
  }
})

test('a card jump into another workspace keeps its highlight through the switch it causes', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    // Start on the orchestrator home workspace's full flow.
    worker.host.respond('workspace.readContext', {
      workspaceId: 'bot-home',
      branch: '',
      displayName: 'orch',
      terminals: [],
    })
    await runtime()?.refresh()
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.chatId, 'chat-root')

    // Click the downstream bot, which lives in another workspace (wt-pm).
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'session:chat-pm' })
    assert.equal(answer.ok, true)
    assert.equal(answer.highlightedNodeId, 'session:chat-pm')

    // Orca now reports the workspace switch the jump itself caused.
    worker.host.respond('workspace.readContext', { workspaceId: 'wt-pm', branch: 'feat/pm', displayName: 'pm', terminals: [] })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'wt-pm', branch: 'feat/pm', displayName: 'pm', terminals: [] },
    })
    await runtime()?.refresh()

    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.mode, 'selected', 'the jump keeps its lock through its own workspace switch')
    assert.equal(snapshot.focus.chatId, 'chat-root')
    assert.equal(snapshot.focus.highlightedNodeId, 'session:chat-pm', 'the tapped node stays highlighted')
    assert.equal(snapshot.tree?.root.chatId, 'chat-root', 'the full orchestrator flow is still shown')

    // A later, hand switch to a third workspace resumes automatic following.
    worker.host.respond('workspace.readContext', { workspaceId: 'wt-exp', branch: 'feat/exp', displayName: 'exp', terminals: [] })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'wt-exp', branch: 'feat/exp', displayName: 'exp', terminals: [] },
    })
    await runtime()?.refresh()
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.notEqual(snapshot.focus.mode, 'selected', 'a later hand switch drops the lock again')
  } finally {
    await worker.deactivate()
  }
})

test('an agent status event inside the focused workspace highlights that conversation', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane-pm',
      sessionId: 'chat-pm',
      state: 'working',
      receivedAt: Date.now(),
    })
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.focus.mode, 'active', 'the panel follows the most recent activity')
    assert.equal(snapshot.focus.chatId, 'chat-root')
    assert.match(snapshot.focus.highlightedNodeId ?? '', /ctx_pm|chat-pm/)
  } finally {
    await worker.deactivate()
  }
})

test('a downstream status report to the orchestrator gets the three-state hint', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const status = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (status) ────',
      'Subject: 进展',
      '',
      '后台仍在推进。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'chat-root',
      prompt: status,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.ok(decision.event.prompt.includes('[task-flow-orchestrator-state:v1]'), 'the hint is appended')
    assert.ok(decision.event.prompt.includes('working'))
    assert.ok(decision.event.prompt.includes('blocked'))
    assert.ok(decision.event.prompt.includes('waiting_user'))
    assert.ok(decision.event.prompt.includes('done'))

    // A handoff (a dispatch, not a reply) and the watchdog's own mail never carry the hint.
    const handoff = status.replace('(status)', '(handoff)')
    const hopHandoff = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'chat-root',
      prompt: handoff,
      inputKind: 'orchestration',
    })
    assert.equal(hopHandoff.kind, 'continue')
    if (hopHandoff.kind === 'continue') {
      assert.equal(hopHandoff.event.prompt, handoff)
    }
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------------------------------ worker details and history */

test('a worker that runs in its own conversation is not torn off its dispatching chat', async () => {
  const target = state()
  // `effects` names the worker's own internal conversation, which is not a bot chat.
  target.workerDetails = {
    ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'structworker-internal-1' }] } },
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.activeWorkerCount, 1, 'the active worker never disappears from its parent')
    assert.equal(snapshot.tree?.root.workers[0]?.dispatchId, 'ctx_pm')
    assert.equal(
      snapshot.tree?.root.workers[0]?.chatId,
      'structworker-internal-1',
      'the worker conversation is kept for focus only',
    )
    assert.deepEqual(
      snapshot.cards[0]?.embeddedNodes.filter((node) => node.kind === 'worker').map((node) => node.nodeId),
      ['worker:ctx_pm'],
    )
  } finally {
    await worker.deactivate()
  }
})

test('a failed attempt a retry already resolved never shows as a failed node', async () => {
  const target = state()
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [
        { kind: 'dispatch', ref: 'ctx_retry_1', startedAt: NOW - 30_000 },
        { kind: 'dispatch', ref: 'ctx_retry_2', startedAt: NOW - 20_000 },
      ],
    },
  ]
  target.workerDetails = {}
  target.workers = [
    {
      dispatchId: 'ctx_retry_1',
      taskId: 'task_1',
      state: 'failed',
      liveness: 'exited',
      agent: 'pi',
      startedAt: NOW - 30_000,
    },
    {
      dispatchId: 'ctx_retry_2',
      taskId: 'task_1',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      startedAt: NOW - 20_000,
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(
      snapshot.cards[0]?.embeddedNodes.filter((node) => node.status === 'failed'),
      [],
      'the resolved retry is not rendered as a live failure',
    )
    assert.equal(snapshot.cards[0]?.activeWorkerCount, 0)
  } finally {
    await worker.deactivate()
  }
})

test('the detail budget goes to live and open-item dispatches before closed history', async () => {
  const target = state()
  const closedHistory = Array.from({ length: 12 }, (_, index) => ({
    uid: `item-old-${index}`,
    title: `已结束 Item ${index}`,
    status: 'done',
    chat: { id: 'chat-root' },
    links: [{ kind: 'dispatch', ref: `ctx_old_${index}` }],
  }))
  target.itemsByBot['bot-orch'] = [
    ...closedHistory,
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    assert.ok(target.shows.includes('ctx_pm'), 'the live worker is probed even when history fills the list')
  } finally {
    await worker.deactivate()
  }
})

/**
 * The `worker-show --full` result for a succeeded worker handed to a follow-up dispatch (captured
 * from a real 1.4.305 install): `worker-list` omits all of this, so the runtime must probe it.
 */
function handedOnShow(owner = 'ctx_next'): RawWorkerShow {
  return {
    dispatch: { status: 'completed', completedAt: new Date(NOW - 60_000).toISOString() },
    worker: { dispatchId: 'ctx_old', state: 'succeeded' },
    projection: {
      liveness: { verdict: 'unverifiable', reason: 'handed_on' },
      resource: { state: 'transferred', terminalState: null },
    },
    handedOnTo: owner,
  }
}

test('a succeeded worker handed to a follow-up is settled by worker-list projection and never shown as a live unknown', async () => {
  const target = state()
  target.workers = [
    {
      dispatchId: 'ctx_old',
      taskId: 'task_old',
      state: 'succeeded',
      liveness: 'unverifiable',
      agent: 'pi',
      // `worker-list --full` already carries the projection, so no `worker-show` is needed.
      projection: {
        liveness: { verdict: 'unverifiable', reason: 'handed_on' },
        resource: { state: 'transferred' },
      },
    },
  ]
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      target.shows.includes('ctx_old'),
      false,
      'the handoff is read from worker-list --full without spending a worker-show probe',
    )
    assert.equal(
      snapshot.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      false,
      'the handed-on history record raises no live-unknown red line',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a succeeded worker with no handoff evidence stays a live-unknown red line', async () => {
  const target = state()
  target.workers = [
    {
      dispatchId: 'ctx_stuck',
      taskId: 'task_stuck',
      state: 'succeeded',
      liveness: 'unverifiable',
      agent: 'pi',
      projection: { liveness: { verdict: 'unverifiable' }, resource: { state: 'owned' } },
    },
  ]
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      snapshot.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      true,
      'no handoff evidence means the unknown is still a red line',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a succeeded worker that goes live → unverifiable after its live detail was fetched is re-probed, not falsely flagged', async () => {
  const target = state()
  // ctx_x is on an open item, so round 1 probes it while it is succeeded+live.
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_x' }],
    },
  ]
  target.workers = [
    {
      dispatchId: 'ctx_x',
      taskId: 'task_x',
      state: 'succeeded',
      liveness: 'live',
      agent: 'pi',
      terminal: 'term-x',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 60_000,
    },
  ]
  // Round 1 detail: just finished, terminal still live/owned/active — must NOT be frozen in the cache.
  target.workerDetails = {
    ctx_x: {
      dispatch: { status: 'completed', completedAt: new Date(NOW - 5_000).toISOString() },
      worker: { dispatchId: 'ctx_x', state: 'succeeded' },
      projection: { liveness: { verdict: 'live' }, resource: { state: 'owned', terminalState: 'active' } },
      handedOnTo: null,
    },
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const showsBefore = target.shows.filter((id) => id === 'ctx_x').length
    assert.ok(showsBefore >= 1, 'the succeeded+live worker is probed in round 1')
    // A follow-up takes the terminal over: worker-list flips to succeeded+unverifiable; the fresh
    // worker-show proves the handoff.
    target.workers = [
      { dispatchId: 'ctx_x', taskId: 'task_x', state: 'succeeded', liveness: 'unverifiable', agent: 'pi' },
    ]
    target.workerDetails = { ctx_x: { ...handedOnShow('ctx_next'), worker: { dispatchId: 'ctx_x', state: 'succeeded' } } }
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const showsAfter = target.shows.filter((id) => id === 'ctx_x').length
    assert.ok(showsAfter > showsBefore, 'the stale succeeded+live snapshot is bypassed and worker-show is re-probed')
    assert.equal(
      snapshot.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      false,
      'the handed-on record raises no live-unknown red line',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a cached snapshot with no handoff proof is bypassed once the worker is succeeded+unverifiable', async () => {
  const target = state()
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_x' }],
    },
  ]
  target.workers = [
    {
      dispatchId: 'ctx_x',
      taskId: 'task_x',
      state: 'succeeded',
      liveness: 'live',
      agent: 'pi',
      terminal: 'term-x',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 60_000,
    },
  ]
  // Round 1: a completed detail with no projection is cacheable (nothing marks it still live).
  target.workerDetails = {
    ctx_x: {
      dispatch: { status: 'completed', completedAt: new Date(NOW - 5_000).toISOString() },
      worker: { dispatchId: 'ctx_x', state: 'succeeded' },
    },
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const showsBefore = target.shows.filter((id) => id === 'ctx_x').length
    target.workers = [
      { dispatchId: 'ctx_x', taskId: 'task_x', state: 'succeeded', liveness: 'unverifiable', agent: 'pi' },
    ]
    target.workerDetails = { ctx_x: { ...handedOnShow('ctx_next'), worker: { dispatchId: 'ctx_x', state: 'succeeded' } } }
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const showsAfter = target.shows.filter((id) => id === 'ctx_x').length
    assert.ok(showsAfter > showsBefore, 'the cached snapshot lacks handoff proof, so it is re-probed')
    assert.equal(snapshot.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'), false)
  } finally {
    await worker.deactivate()
  }
})

test('a worker-show that fails on the first round is retried next round and the red line clears once the handoff is proven', async () => {
  const target = state()
  // An open Item keeps the dispatch probe-eligible even after it settled.
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_x' }],
    },
  ]
  target.workers = [
    { dispatchId: 'ctx_x', taskId: 'task_x', state: 'succeeded', liveness: 'unverifiable', agent: 'pi' },
  ]
  target.workerDetails = {} // worker-show returns null this round
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const first = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      first.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      true,
      'no evidence yet → conservative red line',
    )
    target.workerDetails = { ctx_x: { ...handedOnShow('ctx_next'), worker: { dispatchId: 'ctx_x', state: 'succeeded' } } }
    const second = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      second.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      false,
      'the evidence clears the red line',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a proven handed-on terminal is cached, so a second refresh issues no extra worker-show call', async () => {
  const target = state()
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_x' }],
    },
  ]
  target.workers = [
    { dispatchId: 'ctx_x', taskId: 'task_x', state: 'succeeded', liveness: 'unverifiable', agent: 'pi' },
  ]
  target.workerDetails = { ctx_x: { ...handedOnShow('ctx_next'), worker: { dispatchId: 'ctx_x', state: 'succeeded' } } }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.getSnapshot', { refresh: true }) // proves the handoff and caches it
    const before = target.shows.filter((id) => id === 'ctx_x').length
    const again = await worker.request('taskflow.getSnapshot', { refresh: true })
    const after = target.shows.filter((id) => id === 'ctx_x').length
    assert.equal(after, before, 'a proven handed-on record is served from cache: no extra CLI call')
    assert.equal(again.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'), false)
  } finally {
    await worker.deactivate()
  }
})

test('a mail the CLI refused never counts as an automatic attempt', async () => {
  const target = state()
  // A settled downstream chat whose upstream is closed is the one shape the watchdog cleans up.
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.handoffError = 'no_active_sender_terminal: Could not determine the calling terminal'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const refused = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(refused.ok, true)
    const alert = refused.watchdog.alerts[0]
    assert.equal(alert?.attempts, 0, 'a refused mail is not an attempt')
    assert.equal(alert?.status, 'open', 'a refused mail never looks auto-dispatched')
    assert.match(alert?.lastActionMessage ?? '', /未送达/)
    assert.match(alert?.lastActionMessage ?? '', /no_active_sender_terminal/)
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number; lastDispatchedAt?: number; escalatedAt?: number }>
    }
    const entry = persisted.watchdog?.[alert?.id ?? '']
    assert.equal(entry?.attempts ?? 0, 0, 'nothing is booked for a mail that never left')
    assert.equal(entry?.lastDispatchedAt, undefined, 'nothing was dispatched, so nothing is cooling down')

    // Once the identity fix lands the very next cycle mails the nudge for real, as attempt 1.
    target.handoffError = null
    const delivered = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 2, 'both cycles reached the fake CLI')
    // Once the nudge really leaves it is auto-handled: hidden, but the attempt is on record.
    assert.equal(delivered.watchdog.alerts.length, 0, 'the delivered nudge is hidden from the drawer')
    const afterPersisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number }>
    }
    assert.equal(Object.values(afterPersisted.watchdog ?? {})[0]?.attempts, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a refused escalation never trips the breaker', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    // The first silent nudge is hidden from the drawer, so read its id from the persisted history.
    const persisted0 = persistedState(worker) as {
      watchdog?: Record<string, unknown>
    }
    const alertId = Object.keys(persisted0.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)
    await worker.request('taskflow.triggerWatchdogAction', { alertId })

    // The third attempt is the escalation; the CLI refuses it just like the identity bug did.
    target.handoffError = 'no_active_sender_terminal'
    const refused = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(refused.ok, false, 'a manual trigger whose mail never left reports the real failure')
    assert.match(refused.message, /未送达/)
    assert.match(refused.message, /no_active_sender_terminal/)
    // A refused escalation never fakes a breaker: the alert stays hidden (still auto-dispatched).
    assert.equal(
      refused.watchdog.alerts.find((entry) => entry.id === alertId),
      undefined,
      'a local send failure never surfaces a breaker',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('健康巡检自动处置未送达')),
      'the refused escalation reason is recorded',
    )
    assert.equal(
      worker.host.callsOf('notifications.show').length,
      0,
      'the notification paired with a refused escalation is skipped',
    )
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { escalatedAt?: number; attempts?: number }>
    }
    assert.equal(
      persisted.watchdog?.[alertId]?.escalatedAt,
      undefined,
      'no escalation timestamp is written for a mail that never left',
    )
    assert.equal(persisted.watchdog?.[alertId]?.attempts, 2, 'the two real attempts are kept')

    // A real escalation delivery is still allowed to trip the breaker afterwards.
    target.handoffError = null
    const broken = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(broken.ok, true)
    assert.equal(broken.watchdog.alerts.find((entry) => entry.id === alertId)?.status, 'circuit_broken')
    assert.equal(worker.host.callsOf('notifications.show').length, 1, 'the owner is told once it landed')
  } finally {
    await worker.deactivate()
  }
})

test('a failed escalation in a background cycle opens no breaker and no notification', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // A planned keepalive Item, so advancing the clock cannot trip the (unrelated) ghost red line.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  // A controllable clock, so the 15 minute cooldown and the escalation deadline are real time here.
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    clock.value += 16 * 60_000
    const nudged = await worker.request('taskflow.runWatchdogNow', {})
    // Both silent nudges stay hidden; read the id from the persisted history.
    assert.equal(nudged.watchdog.alerts.length, 0, 'the silently nudged alert stays hidden')
    const persistedBefore = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number }>
    }
    const alertId = Object.keys(persistedBefore.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)
    assert.equal(persistedBefore.watchdog?.[alertId]?.attempts, 2, 'two real nudges already landed')
    assert.equal(worker.host.callsOf('notifications.show').length, 0)

    // The second cooldown has expired: this cycle is the escalation, and the CLI refuses it.
    clock.value += 16 * 60_000
    target.handoffError = 'no_active_sender_terminal: Could not determine the calling terminal'
    const refused = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(refused.ok, true, 'a background cycle still finishes; only the action failed')
    assert.equal(refused.watchdog.alerts.length, 0, 'a refused escalation never surfaces as a breaker')
    assert.ok(
      worker.logs.some((line) => line.includes('健康巡检自动处置未送达')),
      'the failed escalation is surfaced in the logs',
    )
    assert.equal(worker.host.callsOf('notifications.show').length, 0, 'no paired notification is shown')
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number; escalatedAt?: number }>
    }
    assert.equal(persisted.watchdog?.[alertId]?.escalatedAt, undefined, 'no escalation stamp was written')
    assert.equal(persisted.watchdog?.[alertId]?.attempts, 2, 'the two delivered nudges stay on record')

    // A plain refresh re-applies the persisted history: still hidden, because no breaker landed.
    target.handoffError = null
    clock.value += 60_000
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      snapshot.watchdog.alerts.find((entry) => entry.id === alertId),
      undefined,
      'the drawer never shows a breaker for an escalation that never reached anyone',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a silently handled alert stays hidden through both cooldowns, then surfaces as a breaker', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // A planned keepalive Item, so advancing the clock never trips the (unrelated) ghost red line.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  // A controllable clock, so both 15 minute cooldowns and the escalation deadline are real time here.
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    // A1's auto-delegation is off here: this test pins the breaker-surfacing behaviour that remains
    // when a person turns the new switch off (its own path is covered by the A1 tests below).
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })

    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.deepEqual(first.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 0 }, 'fully auto-handled: no pill noise')
    assert.equal(target.handoffs.length, 1, 'attempt 1 is mailed silently')

    clock.value += 16 * 60_000
    const second = await worker.request('taskflow.runWatchdogNow', {})
    assert.deepEqual(second.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 0 }, 'still hidden on the second silent attempt')
    assert.equal(target.handoffs.length, 2, 'attempt 2 is mailed after its own cooldown')

    clock.value += 16 * 60_000
    const broken = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 3, 'the second cooldown expires into one escalation')
    assert.deepEqual(broken.watchdog.counts, { total: 1, critical: 0, warning: 1, info: 0 }, 'a real breaker surfaces again in the pill')
    const alert = broken.watchdog.alerts.find((entry) => entry.id.startsWith('orphan_chat_or_item:orphan_downstream_chat'))
    assert.equal(alert?.status, 'circuit_broken', 'the still-broken finding reappears as a breaker')
    assert.equal(worker.host.callsOf('notifications.show').length, 1, 'the owner is reminded exactly once')
  } finally {
    await worker.deactivate()
  }
})

test('the runtime reads a Bot face from the profile database once per refresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-runtime-avatar-'))
  try {
    const home = join(root, 'bot-home')
    mkdirSync(home, { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'mascot:O1' }))
    writeFileSync(join(home, 'avatar.png'), png)
    const dbPath = join(root, 'profile-state.db')
    const db = new DatabaseSync(dbPath)
    try {
      db.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT NOT NULL)')
      db.prepare('INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)').run(
        'bots',
        JSON.stringify([{ id: 'bot-orch', avatar: 'upload:abc123', avatarRevision: 1 }]),
      )
    } finally {
      db.close()
    }

    const target = state()
    const botHome = target.worktrees.find((worktree) => worktree.botHome === true)
    assert.ok(botHome)
    botHome.path = home
    const { worker } = await mount(target, { profileStateDbPath: dbPath })
    try {
      await settle(worker)
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      assert.equal(snapshot.cards[0]?.avatar.kind, 'botAvatar', 'the database upload wins over bot.json')
      const bytes = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(
        bytes.dataUrl,
        `data:image/png;base64,${png.toString('base64')}`,
        'the bytes come from the avatar.png the database points at',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the regular 15s poll reuses the cached Git state; a forced refresh re-probes', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    assert.ok(target.probeInPoll > 0, 'the first poll probes each worktree once')
    await settlePolls(target)
    target.probeInPoll = 0
    await runtime()?.refresh()
    assert.equal(target.probeInPoll, 0, 'the regular poll starts no git child process at all')
    await runtime()?.refresh(true)
    assert.ok(target.probeInPoll > 0, 'a watchdog cycle / manual refresh re-probes every worktree')
    await settlePolls(target)
    target.probeInPoll = 0
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.ok(target.probeInPoll > 0, 'the board’s manual refresh re-probes')
  } finally {
    await worker.deactivate()
  }
})

test('a bot face is reused for five minutes and only re-read on a forced refresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-avatar-ttl-'))
  try {
    const home = join(root, 'bot-home')
    mkdirSync(home, { recursive: true })
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const first = Buffer.from([...png, 1, 1, 1])
    const second = Buffer.from([...png, 2, 2, 2])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'upload:rev1', avatarRevision: 1 }))
    writeFileSync(join(home, 'avatar.png'), first)
    utimesSync(join(home, 'avatar.png'), new Date(1_000_000), new Date(1_000_000))

    const target = state()
    target.worktrees.find((worktree) => worktree.botHome === true)!.path = home
    const { worker } = await mount(target, { profileStateDbPath: null })
    try {
      await settle(worker)
      const initial = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(initial.dataUrl, `data:image/png;base64,${first.toString('base64')}`)

      // The image changes on disk, but the 15s poll must not re-open the bot home for it.
      writeFileSync(join(home, 'avatar.png'), second)
      utimesSync(join(home, 'avatar.png'), new Date(2_000_000), new Date(2_000_000))
      await worker.request('taskflow.getSnapshot', {})
      const cached = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(cached.dataUrl, `data:image/png;base64,${first.toString('base64')}`)

      // A manual refresh forces a re-read, so a changed face still shows up within one click.
      await worker.request('taskflow.getSnapshot', { refresh: true })
      const reread = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(reread.dataUrl, `data:image/png;base64,${second.toString('base64')}`)
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('freshestProbes merges the probe advanceCleanups just took', () => {
  const stale = cleanProbe('/repo/.worktrees/pm', 'feat/pm')
  const recreated = { ...cleanProbe('/repo/.worktrees/pm', 'feat/pm'), isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] }
  const merged = freshestProbes(['/repo/.worktrees/pm', '/repo/.worktrees/exp'], { '/repo/.worktrees/pm': stale }, new Map([['/repo/.worktrees/pm', recreated]]))
  assert.equal(merged['/repo/.worktrees/pm']?.isDirty, true, 'the newest probe wins')
  assert.deepEqual(merged['/repo/.worktrees/exp'], undefined, 'a path without a probe is not invented')
  const untouched = freshestProbes(['/repo/.worktrees/exp'], { '/repo/.worktrees/exp': stale }, new Map())
  assert.equal(untouched['/repo/.worktrees/exp'], stale, 'without a newer probe the pass keeps its own')
})

test('a manual refresh never takes the cached snapshot of a poll already running', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-fresh-race-'))
  try {
    const home = join(root, 'bot-home')
    mkdirSync(home, { recursive: true })
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const first = Buffer.from([...png, 1, 1, 1])
    const second = Buffer.from([...png, 2, 2, 2])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'upload:rev1', avatarRevision: 1 }))
    writeFileSync(join(home, 'avatar.png'), first)
    utimesSync(join(home, 'avatar.png'), new Date(1_000_000), new Date(1_000_000))

    const target = state()
    target.worktrees.find((worktree) => worktree.botHome === true)!.path = home
    const { worker, runtime } = await mount(target, { profileStateDbPath: null })
    try {
      await settle(worker)
      const initial = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(initial.dataUrl, `data:image/png;base64,${first.toString('base64')}`)
      await settlePolls(target)
      // The face changes on disk, and a worktree never probed before makes the *poll* spend one probe,
      // which is where this test holds it mid-flight.
      writeFileSync(join(home, 'avatar.png'), second)
      utimesSync(join(home, 'avatar.png'), new Date(2_000_000), new Date(2_000_000))
      target.worktrees.push({ worktreeId: 'wt-new', path: '/repo/.worktrees/new', repo: 'repo', branch: 'feat/new', agents: [] })
      let release = (): void => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const watchdog = setTimeout(() => release(), 1500)
      target.gate = { promise: held, skip: 0 }
      const slow = runtime()!.refresh(false)
      for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(5)
      assert.equal(target.probesHeld, 1, 'the regular poll is held inside its cache-miss probe')

      let freshSettled = false
      const fresh = runtime()!.refresh(true).then((snapshot) => {
        freshSettled = true
        return snapshot
      })
      await delay(80)
      assert.equal(freshSettled, false, 'the fresh caller must not receive the in-flight cached snapshot')

      release()
      await slow
      const freshSnapshot = await fresh
      clearTimeout(watchdog)
      target.gate = null
      assert.ok(freshSnapshot, 'the queued fresh run published a snapshot')
      assert.ok(target.probeInPoll > 0, 'the fresh run really probed the worktrees')
      const reread = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(
        reread.dataUrl,
        `data:image/png;base64,${second.toString('base64')}`,
        'the fresh run re-read the Bot face instead of serving the 5-minute cache',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a regular caller mid-poll still queues one more refresh, so a todo is not lost for 15s', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    await runtime()?.refresh()
    await settlePolls(target)
    // A worktree that was never probed makes the poll probe after it collected its input: that is
    // where this test holds the pass, so a todo written now is past its `collectInput`.
    target.worktrees.push({ worktreeId: 'wt-late', path: '/repo/.worktrees/late', repo: 'repo', branch: 'feat/late', agents: [] })
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const watchdog = setTimeout(() => release(), 2000)
    target.gate = { promise: held, skip: 0 }
    const heldPoll = runtime()!.refresh(false)
    for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(5)
    assert.equal(target.probesHeld, 1, 'the poll is held after it collected its input')
    const before = target.pollCalls

    // A todo write and one more regular refresh both arrive while that pass is held: neither may be
    // dropped, or the board would not show the new todo until the next 15s poll.
    const created = worker.request('taskflow.createTodo', { title: '排队期间写入的待办', description: '' })
    const queued = runtime()!.refresh(false)
    await delay(30)
    release()
    await heldPoll
    const answer = await created
    assert.equal(answer.ok, true)
    await queued
    clearTimeout(watchdog)
    target.gate = null
    await settlePolls(target)

    assert.ok(target.pollCalls > before, 'the held pass queued one more run instead of dropping the intent')
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(
      snapshot.todos.some((todo) => todo.title === '排队期间写入的待办'),
      'the follow-up run picked up the todo written while the poll was in flight',
    )
  } finally {
    await worker.deactivate()
  }
})

test('saving settings re-reads the Bot faces the 5-minute cache is holding', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-settings-face-'))
  try {
    const home = join(root, 'bot-home')
    mkdirSync(home, { recursive: true })
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const first = Buffer.from([...png, 1, 1, 1])
    const second = Buffer.from([...png, 2, 2, 2])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'upload:rev1', avatarRevision: 1 }))
    writeFileSync(join(home, 'avatar.png'), first)
    utimesSync(join(home, 'avatar.png'), new Date(1_000_000), new Date(1_000_000))

    const target = state()
    target.worktrees.find((worktree) => worktree.botHome === true)!.path = home
    const { worker } = await mount(target, { profileStateDbPath: null })
    try {
      await settle(worker)
      writeFileSync(join(home, 'avatar.png'), second)
      utimesSync(join(home, 'avatar.png'), new Date(2_000_000), new Date(2_000_000))
      await worker.request('taskflow.getSnapshot', {})
      const stillCached = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(stillCached.dataUrl, `data:image/png;base64,${first.toString('base64')}`, 'the TTL holds')

      await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
      const reread = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(
        reread.dataUrl,
        `data:image/png;base64,${second.toString('base64')}`,
        'a saved configuration clears the face cache',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('changing the orca CLI path drops the Git probe cache', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    await runtime()?.refresh()
    assert.equal(target.probeInPoll, 0, 'the cache is warm, so a regular poll probes nothing')

    // A broken CLI path makes every probe fail, so nothing can refill the cache. The next regular poll
    // can only spend a probe again when the settings change cleared the cache it would have matched.
    target.probeError = 'git: command not found'
    await worker.request('taskflow.saveSettings', { orcaCli: '/opt/other/orca' })
    assert.equal(worker.host.data().settings.orcaCli, '/opt/other/orca')
    await settlePolls(target)
    target.probeInPoll = 0
    await runtime()?.refresh()
    assert.ok(target.probeInPoll > 0, 'the cleared cache forces a real probe again')
    target.probeError = null
  } finally {
    await worker.deactivate()
  }
})

test('a Bot that appears after the face cache is warm is resolved at once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-new-face-'))
  try {
    const home = join(root, 'new-bot-home')
    mkdirSync(home, { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'upload:new', avatarRevision: 1 }))
    writeFileSync(join(home, 'avatar.png'), png)

    const target = state()
    const { worker, runtime } = await mount(target, { profileStateDbPath: null })
    try {
      await settle(worker)
      target.bots.push({ id: 'bot-new', name: 'NewBot', agent: 'pi' })
      target.chatsByBot['bot-new'] = []
      target.itemsByBot['bot-new'] = []
      target.workByBot['bot-new'] = []
      target.worktrees.push({ worktreeId: 'wt-new-home', path: home, repo: 'Bots', branch: '', bot: 'NewBot', botHome: true })
      await runtime()?.refresh()
      const face = await worker.request('taskflow.getAvatar', { botId: 'bot-new' })
      assert.equal(
        face.dataUrl,
        `data:image/png;base64,${png.toString('base64')}`,
        'a new Bot id is never stale in the face cache',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('opening a card chat locks the selection in memory without waiting for a rebuild', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    const before = target.pollCalls
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-root', botId: 'bot-orch' })
    assert.equal(answer.ok, true)
    // The jump itself never rebuilds the graph; the queued refresh lands on its own afterwards.
    await runtime()?.refresh()
    assert.ok(target.pollCalls > before)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.mode, 'selected', 'the jump locks the selection on its own')
    assert.equal(snapshot.focus.chatId, 'chat-root', 'the next snapshot keeps the clicked card, it does not snap back')
  } finally {
    await worker.deactivate()
  }
})

test('a worktree re-created on the same path is re-probed, never served from a stale probe', async () => {
  const target = state()
  const extra = { worktreeId: 'wt-extra', path: '/repo/.worktrees/extra', repo: 'repo', branch: 'feat/extra', agents: [] }
  target.worktrees.push(extra)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    await runtime()?.refresh()
    assert.equal(target.probeInPoll, 0, 'a cached path is not probed again by a regular poll')

    // The checkout disappears, so its probe must not survive in the cache.
    target.worktrees = target.worktrees.filter((worktree) => worktree.path !== extra.path)
    await runtime()?.refresh()
    // It comes back on the same path, but now it is a dirty checkout: serving the old clean probe
    // would hide that from the board and the watchdog.
    target.worktrees.push(extra)
    target.probes['/repo/.worktrees/extra'] = {
      ...cleanProbe('/repo/.worktrees/extra', 'feat/extra'),
      isDirty: true,
      changedFiles: [{ code: 'M', path: 'src/a.ts' }],
    }
    target.probeInPoll = 0
    await runtime()?.refresh()
    assert.ok(target.probeInPoll > 0, 'the re-created path is probed again instead of matching the stale entry')
  } finally {
    await worker.deactivate()
  }
})

test('a rebuilt cleanup record never re-sends an already delivered unbind', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'reclaimed',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              // Deliberately drop cleanup.unboundSent: the cleanup object was rebuilt from stale state.
            },
            unbindHandoff: {
              operationKey: 'chat-root::chat-root',
              requestId: 'req-delivered',
              state: 'sent',
              updatedAt: started,
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'the card-level operation marker prevents a duplicate unbind after a cleanup rebuild',
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { unboundSent?: boolean; unboundAt?: number }
        unbindHandoff?: { requestId?: string; state?: string }
      }>
    }
    const card = persisted.cards?.['chat-root']
    assert.equal(card?.unbindHandoff?.requestId, 'req-delivered')
    assert.equal(card?.unbindHandoff?.state, 'sent')
    assert.equal(card?.cleanup?.unboundSent, true, 'the rebuilt cleanup mirrors the delivered marker')
  } finally {
    await worker.deactivate()
  }
})

test('a real unbind send failure clears its reservation so the next pass can deliver once', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    target.handoffFailWhen = (input) => (input.subject ?? '').includes('[task-flow:unbind]')
    await runtime()?.refresh()
    const isUnbind = (handoff: { subject?: string | null }): boolean =>
      (handoff.subject ?? '').includes('[task-flow:unbind]')
    assert.equal(target.handoffs.filter(isUnbind).length, 1, 'the failed attempt reached the host')
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { unboundSent?: boolean }
        unbindHandoff?: { requestId?: string; state?: string }
      }>
    }
    assert.equal(
      persisted.cards?.['chat-root']?.unbindHandoff,
      undefined,
      'a real failure clears the in-flight reservation instead of swallowing the unbind forever',
    )
    assert.notEqual(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
    target.handoffFailWhen = null
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 2, 'the next pass retries and delivers once')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sent')
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 2, 'a further refresh never sends a duplicate')
  } finally {
    await worker.deactivate()
  }
})

test('dragging a reclaimed card out clears its unbind marker so a fresh cleanup can unbind again', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  const { worker, runtime } = await mount(target)
  const isUnbind = (handoff: { subject?: string | null }): boolean =>
    (handoff.subject ?? '').includes('[task-flow:unbind]')
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 1)
    await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'in_progress' })
    let persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: unknown; unbindHandoff?: unknown }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup, undefined)
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff, undefined)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 2, 'a fresh cleanup cycle can unbind the same card again')
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 2)
    persisted = persistedState(worker) as typeof persisted
    assert.ok(persisted.cards?.['chat-root']?.unbindHandoff, 'the new cycle persists its own delivered marker')
  } finally {
    await worker.deactivate()
  }
})

const UNBIND_LAST_ASKED = `──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────\nSubject: [task-flow:unbind] 清理全部绑定\n请静默删除绑定行。`

function unbindInboxReceipt(input: {
  requestId: string
  messageId: string
  sentAt: number
  to?: string
  subject?: string
  from?: string
  createdAt?: number
}): Record<string, unknown> {
  return {
    id: input.messageId,
    from_handle: input.from ?? 'plugin:task-flow',
    to_handle: input.to ?? 'chat-root',
    type: 'handoff',
    subject: input.subject ?? '[task-flow:unbind] 清理全部绑定',
    body: '请静默删除绑定行。',
    created_at: new Date(input.createdAt ?? input.sentAt).toISOString(),
    read: 1,
    payload: JSON.stringify({
      senderPayload: {
        kind: 'unbind',
        sessionId: input.to ?? 'chat-root',
        requestId: input.requestId,
      },
    }),
  }
}

async function seedBlockedSafetyUnbindHost(
  options?: { withMarker?: boolean; sentAt?: number; withResidualEdges?: boolean },
): Promise<{
  host: MockHost
  started: number
  sentAt: number
  requestId: string
  messageId: string
}> {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const sentAt = options?.sentAt ?? started + 1000
  const requestId = 'req-unbind-1'
  const messageId = 'msg-unbind-1'
  const withMarker = options?.withMarker !== false
  return {
    host: mockHost({
      storage: {
        [key]: {
          cards: {
            'chat-root': {
              cleanup: {
                state: 'blocked',
                mode: 'auto_clean',
                startedAt: started,
                updatedAt: started,
                pendingChatIds: [],
                targets: {},
                blockedBySafety: true,
                unboundSent: true,
                unboundAt: sentAt,
                message: '仍有运行中或等待回复的 Agent',
              },
              ...(withMarker
                ? {
                    unbindHandoff: {
                      operationKey: 'chat-root::chat-root::all',
                      requestId,
                      cycleId: requestId,
                      state: 'sent',
                      updatedAt: sentAt,
                      sentAt,
                      messageId,
                    },
                  }
                : {}),
            },
          },
          ...(options?.withResidualEdges
            ? {
                discoveredEdges: [
                  { parent: 'chat-root', child: 'chat-pm', updatedAt: started, source: 'inbox' },
                  { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
                  { parent: 'chat-pm', child: 'chat-gc2', updatedAt: started + 2, source: 'inbox' },
                ],
              }
            : {}),
          watchdog: {},
          todos: [],
          onboardingOpened: true,
        },
      },
    }),
    started,
    sentAt,
    requestId,
    messageId,
  }
}

/** Removes synthetic dispatch item links so the relation tree can only reach grandchildren via the released binding bridge. */
function detachBridgeItemLinks(target: FakeState): void {
  for (const item of target.itemsByBot['bot-orch'] ?? []) delete item.links
  for (const item of target.itemsByBot['bot-pm'] ?? []) delete item.links
}

/** Blocked safety card whose root->mid binding is released-only and mid->grandchild edges persist. */
async function seedReleasedBridgeHost(options: {
  withMarker?: boolean
  bindings?: unknown[]
  edges?: unknown[]
  cleanup?: Record<string, unknown>
} = {}): Promise<{
  host: MockHost
  started: number
  sentAt: number
  requestId: string
  messageId: string
}> {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const sentAt = started + 1000
  const requestId = 'req-unbind-bridge'
  const messageId = 'msg-unbind-bridge'
  const withMarker = options.withMarker !== false
  return {
    host: mockHost({
      settings: { orchestratorBot: 'Orch' },
      storage: {
        [key]: {
          cards: {
            'chat-root': {
              cleanup: options.cleanup ?? {
                state: 'blocked',
                mode: 'auto_clean',
                startedAt: started,
                updatedAt: started,
                pendingChatIds: [],
                targets: {},
                blockedBySafety: true,
                unboundSent: true,
                unboundAt: sentAt,
                message: '仍有运行中或等待回复的 Agent',
              },
              ...(withMarker
                ? {
                    unbindHandoff: {
                      operationKey: 'chat-root::chat-root::all',
                      requestId,
                      cycleId: requestId,
                      state: 'sent',
                      updatedAt: sentAt,
                      sentAt,
                      messageId,
                    },
                  }
                : {}),
            },
          },
          bindings: options.bindings ?? [
            {
              sessionId: 'chat-root',
              targetChatId: 'chat-pm',
              targetBot: 'PM',
              status: 'released',
              updatedAt: started,
            },
          ],
          discoveredEdges: options.edges ?? [
            { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
            { parent: 'chat-pm', child: 'chat-gc2', updatedAt: started + 2, source: 'inbox' },
          ],
          watchdog: {},
          todos: [],
          onboardingOpened: true,
        },
      },
    }),
    started,
    sentAt,
    requestId,
    messageId,
  }
}

function waitingRootState(): FakeState {
  const target = state()
  target.chatsByBot['bot-orch'] = [
    {
      id: 'chat-root',
      title: '根任务',
      lastActivityAt: NOW,
      lastAsked: UNBIND_LAST_ASKED,
      home: false,
      closed: false,
    },
  ]
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
    { orcaSessionId: 'chat-root', state: 'waiting' },
  ]
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  return target
}

test('an unbind-triggered root turn does not block cleanup on the running-agent redline', async () => {
  const seeded = await seedBlockedSafetyUnbindHost()
  const target = waitingRootState()
  target.inbox = [
    unbindInboxReceipt({
      requestId: seeded.requestId,
      messageId: seeded.messageId,
      sentAt: seeded.sentAt,
    }) as never,
  ]
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.notEqual(card?.lane, 'blocked', 'the self-triggered unbind turn is exempt from the redline')
    assert.doesNotMatch(card?.subStatus ?? '', /清理异常|运行中|等待/)
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string; message?: string } }>
    }
    assert.notEqual(persisted.cards?.['chat-root']?.cleanup?.state, 'blocked')
    assert.doesNotMatch(persisted.cards?.['chat-root']?.cleanup?.message ?? '', /运行中或等待回复的 Agent/)
  } finally {
    await worker.deactivate()
  }
})

test('the unbind exemption fails closed for real working turns, user marker mentions, later mail or weak receipts', async () => {
  const assertBlocked = async (
    label: string,
    prepare: (target: FakeState, seeded: Awaited<ReturnType<typeof seedBlockedSafetyUnbindHost>>) => void,
    hostOptions?: Parameters<typeof seedBlockedSafetyUnbindHost>[0],
  ): Promise<void> => {
    const seeded = await seedBlockedSafetyUnbindHost(hostOptions)
    const target = waitingRootState()
    target.inbox = [
      unbindInboxReceipt({
        requestId: seeded.requestId,
        messageId: seeded.messageId,
        sentAt: seeded.sentAt,
      }) as never,
    ]
    prepare(target, seeded)
    const { worker, runtime } = await mount(target, { host: seeded.host })
    try {
      await settle(worker)
      await runtime()?.refresh()
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
      assert.equal(card?.lane, 'blocked', label)
      assert.match(card?.cleanupMessage ?? '', /运行中或等待回复的 Agent/)
    } finally {
      await worker.deactivate()
    }
  }

  await assertBlocked('a different root turn is a real working turn, not our unbind turn', (target) => {
    target.chatsByBot['bot-orch']![0]!.lastAsked = '继续处理真实任务'
  })
  await assertBlocked(
    'a user turn merely mentioning [task-flow:unbind] never proves the plugin receipt',
    (target) => {
      target.chatsByBot['bot-orch']![0]!.lastAsked = '我们讨论一下 [task-flow:unbind] 标记'
    },
  )
  await assertBlocked(
    'a later non-unbind inbound message revokes the exemption immediately',
    (target, seeded) => {
      target.inbox.push({
        id: 'msg-later-user',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'chat-root',
        type: 'reply',
        subject: '新进展',
        body: '后续邮件',
        created_at: new Date(seeded.sentAt + 2000).toISOString(),
        read: 1,
      })
    },
  )
  await assertBlocked(
    'pasted old From/Subject headers anywhere in the turn body never count as the current envelope',
    (target) => {
      target.chatsByBot['bot-orch']![0]!.lastAsked = `请核对这封旧邮件：\n${UNBIND_LAST_ASKED}`
    },
  )
  await assertBlocked(
    'an inbound message with the same timestamp fails closed instead of sorting by id',
    (target, seeded) => {
      target.inbox.push({
        id: '000-same-timestamp-mail',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'chat-root',
        type: 'reply',
        subject: '同刻回复',
        body: '与回执同刻到达，无法证明先后',
        created_at: new Date(seeded.sentAt).toISOString(),
        read: 1,
      })
    },
  )
  await assertBlocked(
    'a marker without a persisted receipt fails closed',
    () => undefined,
    { withMarker: false },
  )
  await assertBlocked(
    'a downstream working agent is never exempted by the root unbind turn',
    (target) => {
      target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.agents = [
        { orcaSessionId: 'chat-pm', state: 'working' },
      ]
    },
  )
})

test('an upgraded blocked card with empty targets closes settled residual grandchildren automatically', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'blocked',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              targets: {},
              unboundSent: true,
              unboundAt: started + 1000,
              message: '仍有运行中或等待回复的 Agent',
            },
          },
        },
        discoveredEdges: [
          { parent: 'chat-root', child: 'chat-pm', updatedAt: started, source: 'inbox' },
          { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
          { parent: 'chat-pm', child: 'chat-gc2', updatedAt: started + 2, source: 'inbox' },
        ],
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await runtime()?.refresh()
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
      if (card?.lane === 'done') break
    }
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [
        { botId: 'bot-exp', chatIds: ['chat-gc1', 'chat-gc2'] },
        { botId: 'bot-orch', chatIds: ['chat-root'] },
      ],
      'the unfiltered close call log closes exactly the two settled grandchildren and the root',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.lane, 'done', 'the formerly deadlocked blocked card converges to done')
    assert.equal(card?.archived, true)
    const persisted = persistedState(worker) as {
      cards?: Record<string, { archivedAt?: number; cleanup?: { state?: string } }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.ok(typeof persisted.cards?.['chat-root']?.archivedAt === 'number')
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'migrated sent evidence suppresses extra unbind sends',
    )
  } finally {
    await worker.deactivate()
  }
})

test('retryCloseChats rescans residual grandchildren, archives, and dispatches no extra unbind', async () => {
  const seeded = await seedBlockedSafetyUnbindHost({
    withMarker: false,
    withResidualEdges: true,
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  // Keep the first auto pass from finishing so the explicit retry is the path that closes both.
  target.closeChatsError = 'synthetic transient close failure'
  const { worker, runtime } = await mount(target, { host: seeded.host })
  const isUnbind = (handoff: { subject?: string | null }): boolean =>
    (handoff.subject ?? '').includes('[task-flow:unbind]')
  try {
    await settle(worker)
    const before = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string }; archivedAt?: number }>
    }
    assert.equal(before.cards?.['chat-root']?.cleanup?.state, 'cleaning')
    assert.equal(before.cards?.['chat-root']?.archivedAt, undefined)
    target.closeChatsError = null
    const retried = await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    assert.equal(retried.ok, true, 'retry never refuses with 没有待关闭的下游会话 for safety-blocked cards')
    await runtime()?.refresh()
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [
        { botId: 'bot-exp', chatIds: ['chat-gc1', 'chat-gc2'] },
        { botId: 'bot-exp', chatIds: ['chat-gc1', 'chat-gc2'] },
        { botId: 'bot-orch', chatIds: ['chat-root'] },
      ],
      'the unfiltered close call log shows exactly the refused auto pass, the one retry pass, and root close',
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string }; archivedAt?: number }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.ok(
      typeof persisted.cards?.['chat-root']?.archivedAt === 'number',
      'retry convergence keeps the archive intent and stamps archivedAt',
    )
    assert.equal(target.handoffs.filter(isUnbind).length, 0, 'no extra unbind is sent')
  } finally {
    await worker.deactivate()
  }
})

test('residual grandchildren whose last turn is not settled are never closed', async () => {
  const seeded = await seedBlockedSafetyUnbindHost({ withMarker: false, withResidualEdges: true })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-exp']![0]!.lastTurn = { state: 'open', at: NOW - 1000 }
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.ok(closedIds.includes('chat-gc2'), 'the settled residual grandchild is still closed')
    assert.equal(closedIds.includes('chat-gc1'), false, 'an open last turn blocks closing even without an Agent row')
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { state?: string; blockedBySafety?: boolean; message?: string }
        archivedAt?: number
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'blocked')
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.blockedBySafety, true)
    assert.match(persisted.cards?.['chat-root']?.cleanup?.message ?? '', /运行中或等待回复的 Agent/)
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('missing lastTurn on open grandchildren stays fail-safe blocked until a settled turn appears', async () => {
  const seeded = await seedBlockedSafetyUnbindHost({
    withMarker: false,
    withResidualEdges: true,
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  for (const chat of target.chatsByBot['bot-exp'] ?? []) delete chat.lastTurn
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [],
      'missing lastTurn never silently drops the grandchildren and allows close/archive',
    )
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          message?: string
          targets?: Record<string, { state?: string; requiresSettledTurn?: boolean }>
        }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'blocked')
    assert.match(persisted.cards?.['chat-root']?.cleanup?.message ?? '', /运行中或等待回复的 Agent/)
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc1']?.state, 'blocked_safety')
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc1']?.requiresSettledTurn, true)
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc2']?.state, 'blocked_safety')

    for (const chat of target.chatsByBot['bot-exp'] ?? []) {
      chat.lastTurn = { state: 'settled', outcome: 'success', at: NOW - 3000 }
    }
    await runtime()?.refresh()
    await runtime()?.refresh()
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [
        { botId: 'bot-exp', chatIds: ['chat-gc1', 'chat-gc2'] },
        { botId: 'bot-orch', chatIds: ['chat-root'] },
      ],
      'once both turns are explicitly settled the exact residual set is closed',
    )
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.ok(typeof persisted.cards?.['chat-root']?.archivedAt === 'number')
  } finally {
    await worker.deactivate()
  }
})

test('a residual target already in the cleanup table refuses close when lastTurn disappears next round', async () => {
  const seeded = await seedBlockedSafetyUnbindHost({
    withMarker: false,
    withResidualEdges: true,
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.closeChatsError = 'synthetic transient close failure'
  const clock = { value: Date.now() }
  const { worker, runtime } = await mount(target, { host: seeded.host, now: () => clock.value })
  try {
    await settle(worker)
    assert.equal(target.closeChatsCalls.length, 1, 'the first pass tries to close the settled residual set')
    target.closeChatsError = null
    for (const chat of target.chatsByBot['bot-exp'] ?? []) delete chat.lastTurn
    clock.value += 30_000
    await runtime()?.refresh()
    assert.equal(
      target.closeChatsCalls.length,
      1,
      'an already-listed residual target with missing lastTurn is not closed on the next round',
    )
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: { state?: string; message?: string; targets?: Record<string, { state?: string }> }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'blocked')
    assert.match(persisted.cards?.['chat-root']?.cleanup?.message ?? '', /运行中或等待回复的 Agent/)
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc1']?.state, 'blocked_safety')

    for (const chat of target.chatsByBot['bot-exp'] ?? []) {
      chat.lastTurn = { state: 'settled', outcome: 'success', at: NOW - 3000 }
    }
    await runtime()?.refresh()
    await runtime()?.refresh()
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [
        { botId: 'bot-exp', chatIds: ['chat-gc1', 'chat-gc2'] },
        { botId: 'bot-exp', chatIds: ['chat-gc1', 'chat-gc2'] },
        { botId: 'bot-orch', chatIds: ['chat-root'] },
      ],
    )
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.ok(typeof persisted.cards?.['chat-root']?.archivedAt === 'number')
  } finally {
    await worker.deactivate()
  }
})

test('a bindings-only released root bridges persisted edges and closes residual grandchildren and great-grandchildren', async () => {
  const seeded = await seedReleasedBridgeHost({
    edges: [
      { parent: 'chat-pm', child: 'chat-gc1', updatedAt: Date.now() - 50_000, source: 'inbox' },
      { parent: 'chat-pm', child: 'chat-gc2', updatedAt: Date.now() - 49_000, source: 'inbox' },
      { parent: 'chat-gc1', child: 'chat-ggc1', updatedAt: Date.now() - 48_000, source: 'inbox' },
    ],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-exp']!.push({
    id: 'chat-ggc1',
    title: '曾孙任务',
    lastActivityAt: NOW - 5000,
    lastTurn: { state: 'settled', outcome: 'success', at: NOW - 5000 },
    home: false,
    closed: false,
  })
  target.itemsByBot['bot-exp']!.push({
    uid: 'item-ggc1',
    title: '曾孙 Item',
    status: 'done',
    chat: { id: 'chat-ggc1' },
    links: [{ kind: 'dispatch', ref: 'ctx_ggc1' }],
  })
  target.workers.push({
    dispatchId: 'ctx_ggc1',
    state: 'succeeded',
    liveness: 'exited',
    agent: 'pi',
    workspace: 'wt-ggc1::/repo/.worktrees/ggc1',
    startedAt: NOW - 30_000,
    terminal: 'term-ggc1',
    terminalState: 'active',
  })
  target.workerDetails.ctx_ggc1 = {
    worker: { effects: [{ kind: 'terminal', sessionId: 'chat-ggc1' }] },
    dispatch: { status: 'succeeded' },
  }
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await runtime()?.refresh()
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
      if (card?.lane === 'done') break
    }
    const expClose = target.closeChatsCalls.find((call) => call.botId === 'bot-exp')
    assert.ok(expClose, 'the bridged grandchildren are closed through their owning Bot')
    assert.deepEqual(
      [...expClose.chatIds].sort(),
      ['chat-gc1', 'chat-gc2', 'chat-ggc1'],
      'the closed mid root does not stop traversal to grandchildren and great-grandchildren',
    )
    assert.deepEqual(
      target.closeChatsCalls.filter((call) => call.botId === 'bot-orch').map((call) => call.chatIds),
      [['chat-root']],
      'the root closes only after the bridged residual descendants are settled',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.lane, 'done')
    assert.equal(card?.archived, true)
    const persisted = persistedState(worker) as {
      cards?: Record<string, { archivedAt?: number; cleanup?: { state?: string } }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.ok(typeof persisted.cards?.['chat-root']?.archivedAt === 'number')
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'the bridged subtree never triggers a duplicate unbind handoff',
    )
  } finally {
    await worker.deactivate()
  }
})

test('bridged grandchildren still obey every safety gate and are never closed while blocked', async () => {
  const gcIds = ['chat-gc1', 'chat-gc2', 'chat-gc3', 'chat-gc4', 'chat-gc5', 'chat-gc6']
  const seeded = await seedReleasedBridgeHost({
    edges: gcIds.map((child, index) => ({
      parent: 'chat-pm',
      child,
      updatedAt: Date.now() - 50_000 + index,
      source: 'inbox',
    })),
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-exp'] = gcIds.map((id, index) => ({
    id,
    title: `孙任务 ${index + 1}`,
    lastActivityAt: NOW - 3000 - index * 100,
    ...(id === 'chat-gc6' ? {} : { lastTurn: { state: 'settled' as const, outcome: 'success' as const, at: NOW - 3000 } }),
    home: false,
    closed: false,
  }))
  target.itemsByBot['bot-exp'] = gcIds.map((id, index) => ({
    uid: `item-${id}`,
    title: `孙 Item ${index + 1}`,
    status: id === 'chat-gc1' ? 'in_progress' : id === 'chat-gc2' ? 'needs_you' : 'done',
    chat: { id },
    ...(id === 'chat-gc3' ? { links: [{ kind: 'dispatch', ref: 'ctx_gc3' }] } : {}),
  }))
  target.workers.push({
    dispatchId: 'ctx_gc3',
    state: 'working',
    liveness: 'live',
    agent: 'pi',
    workspace: 'wt-gc3::/repo/.worktrees/gc3',
    startedAt: NOW - 10_000,
    terminal: 'term-gc3',
  })
  target.workerDetails.ctx_gc3 = {
    worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gc3' }] },
  }
  target.agents.push({ orcaSessionId: 'chat-gc4', state: 'waiting', kind: 'pi' })
  target.inbox.push({
    id: 'msg-gc5-unread',
    from_handle: 'orca_session_id:chat-root',
    to_handle: 'orca_session_id:chat-gc5',
    type: 'reply',
    subject: '未读回复',
    body: '未读',
    created_at: new Date(NOW - 1000).toISOString(),
    read: 0,
  })
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    for (const id of gcIds) {
      assert.equal(closedIds.includes(id), false, `${id} must not be closed while its safety gate is red`)
    }
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.notEqual(card?.archived, true)
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: { state?: string; targets?: Record<string, { state?: string; requiresSettledTurn?: boolean }> }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'blocked')
    assert.notEqual(persisted.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    const targets = persisted.cards?.['chat-root']?.cleanup?.targets ?? {}
    for (const id of gcIds) {
      assert.ok(targets[id], `${id} is reached by the bridge and recorded as a residual target`)
      assert.notEqual(targets[id]?.state, 'closed', `${id} stays open while its gate is red`)
    }
    assert.equal(targets['chat-gc6']?.state, 'blocked_safety')
    assert.equal(targets['chat-gc6']?.requiresSettledTurn, true)
  } finally {
    await worker.deactivate()
  }
})

test('another session released binding never pulls its edges subtree into this card cleanup', async () => {
  const seeded = await seedReleasedBridgeHost({
    bindings: [
      {
        sessionId: 'chat-other-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'released',
        updatedAt: Date.now() - 50_000,
      },
    ],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-orch']!.push({
    id: 'chat-other-root',
    title: '其他任务',
    lastActivityAt: NOW - 2000,
    home: false,
    closed: false,
  })
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    for (const id of ['chat-pm', 'chat-gc1', 'chat-gc2']) {
      assert.equal(closedIds.includes(id), false, `${id} belongs to another session and must not be closed`)
    }
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.tree?.root.chatId, 'chat-root')
    assert.deepEqual(snapshot.tree?.nodes.map((node) => node.chatId), ['chat-root'])
  } finally {
    await worker.deactivate()
  }
})

test('a bridged released subtree still preserves the unbind-turn exemption and blocked recovery', async () => {
  const seeded = await seedReleasedBridgeHost({
    edges: [{ parent: 'chat-pm', child: 'chat-gc1', updatedAt: Date.now() - 50_000, source: 'inbox' }],
  })
  const target = waitingRootState()
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: NOW - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  target.workers.push({
    dispatchId: 'ctx_gc1',
    state: 'succeeded',
    liveness: 'exited',
    agent: 'pi',
    workspace: 'wt-gc1::/repo/.worktrees/gc1',
    startedAt: NOW - 50_000,
    terminal: 'term-gc1',
    terminalState: 'active',
  })
  target.workerDetails.ctx_gc1 = {
    worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gc1' }] },
    dispatch: { status: 'succeeded' },
  }
  target.inbox = [
    unbindInboxReceipt({
      requestId: seeded.requestId,
      messageId: seeded.messageId,
      sentAt: seeded.sentAt,
    }) as never,
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await runtime()?.refresh()
      if (target.closeChatsCalls.some((call) => call.botId === 'bot-exp')) break
    }
    assert.ok(
      target.closeChatsCalls.some(
        (call) => call.botId === 'bot-exp' && call.chatIds.includes('chat-gc1'),
      ),
      'the bridged residual grandchild is closed while the root unbind turn stays exempt',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.notEqual(card?.lane, 'blocked', 'the unbind-triggered root turn is still exempt from the redline')
    assert.doesNotMatch(card?.subStatus ?? '', /清理异常|运行中|等待/)
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'the persisted sent marker suppresses a duplicate unbind after bridging',
    )
  } finally {
    await worker.deactivate()
  }
})

test('real bindings/edges shard recovery finds grandchildren when mid is missing and blocks archiving', async () => {
  const started = Date.now() - 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'blocked',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              targets: {},
              blockedBySafety: true,
              unboundSent: true,
              unboundAt: started + 1000,
              message: '仍有运行中或等待回复的 Agent',
            },
          },
        },
        todos: [],
      },
      [STORAGE_SHARD_KEYS.bindings]: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'released',
          updatedAt: started,
        },
      ],
      [STORAGE_SHARD_KEYS.edges]: [
        { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
        { parent: 'chat-gc1', child: 'chat-ggc1', updatedAt: started + 2, source: 'inbox' },
        { parent: 'chat-pm', child: 'chat-gc2', updatedAt: started + 3, source: 'inbox' },
      ],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  // The real closed mid is absent from the live chats/chatIndex snapshot.
  target.chatsByBot['bot-pm'] = []
  target.chatsByBot['bot-exp']!.push({
    id: 'chat-ggc1',
    title: '曾孙任务',
    lastActivityAt: NOW - 5000,
    lastTurn: { state: 'settled', outcome: 'success', at: NOW - 5000 },
    home: false,
    closed: false,
  })
  target.itemsByBot['bot-exp']!.push({
    uid: 'item-ggc1',
    title: '曾孙 Item',
    status: 'done',
    chat: { id: 'chat-ggc1' },
    links: [{ kind: 'dispatch', ref: 'ctx_ggc1' }],
  })
  target.workers.push({
    dispatchId: 'ctx_ggc1',
    state: 'succeeded',
    liveness: 'exited',
    agent: 'pi',
    workspace: 'wt-ggc1::/repo/.worktrees/ggc1',
    startedAt: NOW - 30_000,
    terminal: 'term-ggc1',
    terminalState: 'active',
  })
  target.workerDetails.ctx_ggc1 = {
    worker: { effects: [{ kind: 'terminal', sessionId: 'chat-ggc1' }] },
    dispatch: { status: 'succeeded' },
  }
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          message?: string
          targets?: Record<string, { state?: string; requiresSettledTurn?: boolean; lastReasonText?: string }>
        }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'blocked')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    const targets = cleanup?.targets ?? {}
    for (const id of ['chat-pm', 'chat-gc1', 'chat-gc2', 'chat-ggc1']) {
      assert.ok(targets[id], `${id} stays in path evidence instead of being silently dropped`)
    }
    assert.equal(targets['chat-pm']?.state, 'blocked_safety')
    assert.equal(targets['chat-pm']?.requiresSettledTurn, true)
    assert.match(targets['chat-pm']?.lastReasonText ?? '', /无法核验桥接路径会话 chat-pm/)
    assert.match(cleanup?.message ?? '', /无法核验桥接路径会话.*的安全状态/)
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    for (const id of ['chat-gc1', 'chat-gc2', 'chat-ggc1']) {
      assert.equal(closedIds.includes(id), false, `${id} is never closed while the bridge path is unverifiable`)
    }
  } finally {
    await worker.deactivate()
  }
})

test('first standard cleanup gives bridge targets requiresSettledTurn and blocks on missing lastTurn', async () => {
  const started = Date.now() - 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: { cards: {}, todos: [] },
      [STORAGE_SHARD_KEYS.bindings]: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'released',
          updatedAt: started,
        },
      ],
      [STORAGE_SHARD_KEYS.edges]: [
        { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
        { parent: 'chat-gc1', child: 'chat-ggc1', updatedAt: started + 2, source: 'inbox' },
      ],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-orch']![0]!.closed = false
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '中间任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: NOW - 3000,
      home: false,
      closed: false,
    },
    {
      id: 'chat-ggc1',
      title: '曾孙任务',
      lastActivityAt: NOW - 4000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 4000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-orch'] = [
    { uid: 'item-root', title: '根 Item', status: 'done', chat: { id: 'chat-root' } },
  ]
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: 'PM Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
    { uid: 'item-ggc1', title: '曾孙 Item', status: 'done', chat: { id: 'chat-ggc1' } },
  ]
  target.workers = []
  target.workerDetails = {}
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    const result = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'auto_clean',
    })
    await runtime()?.refresh()
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          message?: string
          targets?: Record<string, { state?: string; requiresSettledTurn?: boolean }>
        }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'blocked')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(cleanup?.targets?.['chat-gc1']?.requiresSettledTurn, true)
    assert.equal(cleanup?.targets?.['chat-gc1']?.state, 'blocked_safety')
    assert.equal(cleanup?.targets?.['chat-ggc1']?.requiresSettledTurn, true)
    assert.match(cleanup?.message ?? '', /运行中或等待回复的 Agent/)
    assert.equal(
      target.closeChatsCalls.flatMap((call) => call.chatIds).includes('chat-gc1'),
      false,
      'missing lastTurn never reaches close_now on the first standard cleanup pass',
    )
    assert.equal(result.cleanupState, 'cleaning', 'first cleanup seeds pending bridge targets before the blocked convergence')
  } finally {
    await worker.deactivate()
  }
})

test('a released-but-not-closed mid stays a strict settled-turn target and is never wrongly closed', async () => {
  const seeded = await seedReleasedBridgeHost({
    edges: [{ parent: 'chat-pm', child: 'chat-gc1', updatedAt: Date.now() - 50_000, source: 'inbox' }],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 2000,
      lastTurn: { state: 'open', at: NOW - 1000 },
      home: false,
      closed: false,
    },
  ]
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: NOW - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          message?: string
          targets?: Record<string, { state?: string; requiresSettledTurn?: boolean }>
        }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'blocked')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(cleanup?.targets?.['chat-pm']?.requiresSettledTurn, true)
    assert.equal(cleanup?.targets?.['chat-pm']?.state, 'blocked_safety')
    assert.match(cleanup?.message ?? '', /运行中或等待回复的 Agent/)
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closedIds.includes('chat-pm'), false, 'a released binding never marks its open mid closed')
  } finally {
    await worker.deactivate()
  }
})

test('a bridged target in a backoff window preserves nextRetryAt and still suppresses duplicate unbind', async () => {
  const clock = { value: Date.now() }
  const nextRetryAt = clock.value + 30_000
  const seeded = await seedReleasedBridgeHost({
    cleanup: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: clock.value - 60_000,
      updatedAt: clock.value - 60_000,
      pendingChatIds: ['chat-gc1'],
      targets: {
        'chat-gc1': {
          chatId: 'chat-gc1',
          botName: 'Expert',
          state: 'retrying',
          attempts: 1,
          nextRetryAt,
          requiresSettledTurn: true,
        },
      },
      unboundSent: true,
      unboundAt: clock.value - 59_000,
    },
    edges: [{ parent: 'chat-pm', child: 'chat-gc1', updatedAt: clock.value - 50_000, source: 'inbox' }],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: clock.value - 5000,
      lastTurn: { state: 'settled', outcome: 'success', at: clock.value - 5000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host, now: () => clock.value })
  try {
    await settle(worker)
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          message?: string
          targets?: Record<string, { state?: string; nextRetryAt?: number; lastReasonText?: string }>
        }
      }>
    }
    let cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'cleaning')
    assert.equal(cleanup?.targets?.['chat-gc1']?.state, 'retrying')
    assert.equal(cleanup?.targets?.['chat-gc1']?.nextRetryAt, nextRetryAt)
    assert.equal(cleanup?.targets?.['chat-gc1']?.lastReasonText, undefined)
    assert.deepEqual(target.closeChatsCalls, [], 'the bridge scan never overwrites the retry backoff window')
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'the persisted unbind marker still suppresses a duplicate handoff',
    )

    clock.value += 30_000
    await runtime()?.refresh()
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.ok(closedIds.includes('chat-gc1'), 'once the backoff expires the bridged target retries and closes')
    persisted = persistedState(worker) as typeof persisted
    cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'reclaimed')
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'single-entry unbind is preserved after the bridged subtree converges',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a foreign-owner grandchild binding truncates its whole bridge branch in cleanup', async () => {
  const seeded = await seedReleasedBridgeHost({
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'released',
        updatedAt: Date.now() - 50_000,
      },
      {
        sessionId: 'chat-other-root',
        targetChatId: 'chat-gc1',
        targetBot: 'Expert',
        status: 'released',
        updatedAt: Date.now() - 49_000,
      },
    ],
    edges: [
      { parent: 'chat-pm', child: 'chat-gc1', updatedAt: Date.now() - 48_000, source: 'inbox' },
      { parent: 'chat-gc1', child: 'chat-ggc1', updatedAt: Date.now() - 47_000, source: 'inbox' },
      { parent: 'chat-pm', child: 'chat-gc2', updatedAt: Date.now() - 46_000, source: 'inbox' },
    ],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-exp']!.push({
    id: 'chat-ggc1',
    title: '曾孙任务',
    lastActivityAt: NOW - 5000,
    lastTurn: { state: 'settled', outcome: 'success', at: NOW - 5000 },
    home: false,
    closed: false,
  })
  target.itemsByBot['bot-exp']!.push({
    uid: 'item-ggc1',
    title: '曾孙 Item',
    status: 'done',
    chat: { id: 'chat-ggc1' },
  })
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closedIds.includes('chat-gc1'), false, 'foreign-owner grandchild is truncated')
    assert.equal(closedIds.includes('chat-ggc1'), false, 'its deeper descendants are truncated with it')
    assert.ok(closedIds.includes('chat-gc2'), 'the still-owned sibling branch can converge normally')
  } finally {
    await worker.deactivate()
  }
})

test('root auto-close refuses working, waiting, open agents and an open lastTurn', async () => {
  const seedReclaimed = async (): Promise<MockHost> => {
    const key = await storageKeyOf()
    const started = Date.now() - 60_000
    return mockHost({
      storage: {
        [key]: {
          cards: {
            'chat-root': {
              cleanup: {
                state: 'reclaimed',
                mode: 'auto_clean',
                startedAt: started,
                updatedAt: started,
                pendingChatIds: [],
                targets: {},
                unboundSent: true,
                unboundAt: started + 1000,
              },
            },
          },
          watchdog: {},
          todos: [],
          onboardingOpened: true,
        },
      },
    })
  }
  const cases: Array<{ label: string; prepare: (target: FakeState) => void }> = [
    {
      label: 'waiting agent',
      prepare: (target) => {
        target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
          { orcaSessionId: 'chat-root', state: 'waiting' },
        ]
      },
    },
    {
      label: 'open agent',
      prepare: (target) => {
        target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
          { orcaSessionId: 'chat-root', state: 'open' },
        ]
      },
    },
    {
      label: 'open lastTurn',
      prepare: (target) => {
        target.worktrees.find((worktree) => worktree.botHome === true)!.agents = []
        target.chatsByBot['bot-orch']![0]!.lastTurn = { state: 'open', at: NOW }
      },
    },
  ]
  for (const entry of cases) {
    const target = waitingRootState()
    target.itemsByBot['bot-orch']![0]!.status = 'done'
    entry.prepare(target)
    const { worker, runtime } = await mount(target, { host: await seedReclaimed() })
    try {
      await settle(worker)
      await runtime()?.refresh()
      assert.deepEqual(
        target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
        [],
        `root auto-close must wait for ${entry.label}`,
      )
    } finally {
      await worker.deactivate()
    }
  }

  const control = waitingRootState()
  control.itemsByBot['bot-orch']![0]!.status = 'done'
  control.worktrees.find((worktree) => worktree.botHome === true)!.agents = []
  control.chatsByBot['bot-orch']![0]!.lastTurn = { state: 'settled', outcome: 'success', at: NOW - 30000 }
  const { worker, runtime } = await mount(control, { host: await seedReclaimed() })
  try {
    await settle(worker)
    await runtime()?.refresh()
    assert.deepEqual(
      control.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [{ botId: 'bot-orch', chatIds: ['chat-root'] }],
      'the control case proves root auto-close itself is otherwise eligible',
    )
  } finally {
    await worker.deactivate()
  }
})

test('an async unbind re-check aborts a dragged-out card and a new pending cleanup without sending', async () => {
  const runCase = async (mode: 'drag-out' | 'new-pending'): Promise<void> => {
    const target = state()
    settleDownstreamWorker(target)
    settleDownstreamItem(target)
    target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
      { orcaSessionId: 'chat-root', state: 'working' },
    ]
    const { worker } = await mount(target)
    try {
      await settle(worker)
      await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
      await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
      target.chatsByBot['bot-pm'] = [
        { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
      ]
      await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
      let release = (): void => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      target.unbindProbeGate = { promise: held }
      const probeCount = target.bindingsCheckedPaths.length
      const cleanup = worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
      for (let attempt = 0; attempt < 100 && target.bindingsCheckedPaths.length === probeCount; attempt += 1) {
        await delay(2)
      }
      assert.ok(target.bindingsCheckedPaths.length > probeCount, 'the unbind probe is held mid-flight')
      if (mode === 'drag-out') {
        await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'in_progress' })
      } else {
        // Reopen the downstream chat, then run a second cleanup while the first send is held so the
        // card acquires a new non-empty pending list in the same cycle.
        target.chatsByBot['bot-pm'] = [
          { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
        ]
        const second = worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const card = (persistedState(worker) as {
            cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
          }).cards?.['chat-root']
          if (card?.cleanup?.pendingChatIds?.includes('chat-pm')) break
          await delay(2)
        }
        const card = (persistedState(worker) as {
          cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
        }).cards?.['chat-root']
        assert.equal(card?.cleanup?.pendingChatIds?.includes('chat-pm'), true)
        release()
        await cleanup
        await second
        target.unbindProbeGate = null
        assert.equal(
          target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
          0,
          'the held old-cycle unbind never reaches the host after a new pending cleanup appeared',
        )
        const persisted = persistedState(worker) as {
          cards?: Record<string, { unbindHandoff?: unknown }>
        }
        assert.equal(persisted.cards?.['chat-root']?.unbindHandoff, undefined)
        return
      }
      release()
      await cleanup
      target.unbindProbeGate = null
      assert.equal(
        target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
        0,
        'a card dragged out during the async unbind probe never sends the stale unbind',
      )
      const persisted = persistedState(worker) as {
        cards?: Record<string, { unbindHandoff?: unknown; cleanup?: unknown }>
      }
      assert.equal(persisted.cards?.['chat-root']?.unbindHandoff, undefined)
      assert.equal(persisted.cards?.['chat-root']?.cleanup, undefined)
    } finally {
      await worker.deactivate()
    }
  }
  await runCase('drag-out')
  await runCase('new-pending')
})

test('a delivered unbind keeps its sent receipt even when cleanup changes while the send is in flight', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
    { orcaSessionId: 'chat-root', state: 'working' },
  ]
  const { worker } = await mount(target)
  const isUnbind = (handoff: { subject?: string | null }): boolean =>
    (handoff.subject ?? '').includes('[task-flow:unbind]')
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    target.handoffGateWhen = (input) => (input.subject ?? '').includes('[task-flow:unbind]')
    const cleanup = worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    for (let attempt = 0; attempt < 100 && target.handoffs.filter(isUnbind).length === 0; attempt += 1) {
      await delay(2)
    }
    assert.equal(target.handoffs.filter(isUnbind).length, 1, 'the host send is in flight')
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
    ]
    const second = worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const card = (persistedState(worker) as {
        cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
      }).cards?.['chat-root']
      if (card?.cleanup?.pendingChatIds?.includes('chat-pm')) break
      await delay(2)
    }
    release()
    await cleanup
    await second
    target.handoffGate = null
    target.handoffGateWhen = null
    assert.equal(target.handoffs.filter(isUnbind).length, 1, 'the delivered unbind is not re-sent')
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { unboundSent?: boolean }
        unbindHandoff?: { state?: string; requestId?: string }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sent')
    assert.ok(persisted.cards?.['chat-root']?.unbindHandoff?.requestId)
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
  } finally {
    await worker.deactivate()
  }
})

test('a validation abort preserves an older unknown sending reservation', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const oldRequestId = 'req-old-unknown'
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'idle',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              targets: {},
            },
            unbindHandoff: {
              operationKey: 'chat-root::chat-root::all',
              requestId: oldRequestId,
              cycleId: oldRequestId,
              state: 'sending',
              updatedAt: started,
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
    { orcaSessionId: 'chat-root', state: 'working' },
  ]
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.unbindProbeGate = { promise: held }
    const probeCount = target.bindingsCheckedPaths.length
    const cleanup = worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    for (let attempt = 0; attempt < 100 && target.bindingsCheckedPaths.length === probeCount; attempt += 1) {
      await delay(2)
    }
    assert.ok(target.bindingsCheckedPaths.length > probeCount)
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
    ]
    const second = worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const card = (persistedState(worker) as {
        cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
      }).cards?.['chat-root']
      if (card?.cleanup?.pendingChatIds?.includes('chat-pm')) break
      await delay(2)
    }
    const cardBeforeRelease = (persistedState(worker) as {
      cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
    }).cards?.['chat-root']
    assert.equal(cardBeforeRelease?.cleanup?.pendingChatIds?.includes('chat-pm'), true)
    release()
    await cleanup
    await second
    target.unbindProbeGate = null
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        unbindHandoff?: { requestId?: string; cycleId?: string; state?: string }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sending')
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.requestId, oldRequestId)
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.cycleId, oldRequestId)
  } finally {
    await worker.deactivate()
  }
})

test('a retry Git re-check merges concurrent unbindHandoffs instead of overwriting them', async () => {
  const seeded = await seedBlockedSafetyUnbindHost({ withMarker: false })
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW, lastAsked: '继续处理真实任务', home: false, closed: false },
  ]
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
    { orcaSessionId: 'chat-root', state: 'working' },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await runtime()?.refresh()
    const before = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string } }>
    }
    assert.equal(before.cards?.['chat-root']?.cleanup?.state, 'blocked')
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.gate = { promise: held, skip: 0 }
    const retrying = worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(2)
    assert.ok(target.probesHeld > 0, 'retry Git probe is held mid-flight')
    const cleared = await worker.request('taskflow.clearStaleBinding', {
      chatId: 'chat-root',
      targetChatId: 'chat-gone',
    })
    assert.equal(cleared.ok, true)
    release()
    await retrying
    target.gate = null
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        unbindHandoffs?: Record<string, { state?: string; requestId?: string }>
      }>
    }
    const concurrent = persisted.cards?.['chat-root']?.unbindHandoffs?.[
      'chat-root::chat-root::target:chat-gone'
    ]
    assert.equal(concurrent?.state, 'sent', 'the concurrent target unbind marker survives the retry commit')
    assert.ok(concurrent?.requestId)
  } finally {
    await worker.deactivate()
  }
})

test('dirty-Git or closeout-timeout blocked cards are not bypassed by unboundSent or retry', async () => {
  for (const message of [
    '收尾后仍不干净，已停止自动清理：feat/pm 仍有未提交改动：M src/a.ts',
    '收尾 Bot 未在时限内回报，已停止自动清理，请人工确认',
  ]) {
    const key = await storageKeyOf()
    const started = Date.now() - 60_000
    const host = mockHost({
      storage: {
        [key]: {
          cards: {
            'chat-root': {
              cleanup: {
                state: 'blocked',
                mode: 'auto_clean',
                startedAt: started,
                updatedAt: started,
                pendingChatIds: [],
                targets: {},
                unboundSent: true,
                unboundAt: started + 1000,
                message,
              },
            },
          },
          discoveredEdges: [
            { parent: 'chat-root', child: 'chat-pm', updatedAt: started, source: 'inbox' },
            { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
            { parent: 'chat-pm', child: 'chat-gc2', updatedAt: started + 2, source: 'inbox' },
          ],
          watchdog: {},
          todos: [],
          onboardingOpened: true,
        },
      },
    })
    const target = state()
    openGrandchildrenUnderClosedDownstream(target)
    const { worker, runtime } = await mount(target, { host })
    try {
      await settle(worker)
      await runtime()?.refresh()
      assert.deepEqual(
        target.closeChatsCalls.flatMap((call) => call.chatIds),
        [],
        'auto recovery never touches unknown blockers',
      )
      const retried = await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
      assert.equal(retried.ok, false)
      assert.equal(retried.cleanupState, 'blocked')
      assert.equal(retried.message, message)
      assert.deepEqual(target.closeChatsCalls.flatMap((call) => call.chatIds), [])
      const persisted = persistedState(worker) as {
        cards?: Record<string, { cleanup?: { state?: string } }>
      }
      assert.equal(persisted.cards?.['chat-root']?.cleanup?.state, 'blocked')
    } finally {
      await worker.deactivate()
    }
  }
})

test('auto recovery of a safety-blocked card re-checks Git and delegates a dirty worktree closeout', async () => {
  const seeded = await seedBlockedSafetyUnbindHost({ withMarker: false })
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW, lastAsked: '继续处理真实任务', home: false, closed: false },
  ]
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
    { orcaSessionId: 'chat-root', state: 'working' },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.probes['/repo/.worktrees/pm'] = {
    ...cleanProbe('/repo/.worktrees/pm', 'feat/pm'),
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker, runtime } = await mount(target, { host: seeded.host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await runtime()?.refresh()
    const after = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string; closeoutChatId?: string } }>
    }
    assert.equal(after.cards?.['chat-root']?.cleanup?.state, 'closing_out')
    assert.ok(
      target.handoffs.some((handoff) => (handoff.subject ?? '').includes('[task-flow:closeout:')),
      'dirty worktree goes through the full closeout re-check on auto recovery',
    )
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [],
    )
    const closeoutChatId = after.cards?.['chat-root']?.cleanup?.closeoutChatId
    assert.ok(closeoutChatId, 'the closeout chat is tracked for the reply check')
    // The closeout succeeds, the worktree is clean again, and the root is no longer a redline.
    target.chatsByBot['bot-pm'] = [
      {
        id: 'chat-pm',
        title: '执行任务',
        lastActivityAt: Date.now() + 5000,
        lastTurn: { state: 'settled', outcome: 'success', at: Date.now() + 5000 },
        home: false,
        closed: false,
      },
      {
        id: closeoutChatId,
        title: '收尾',
        lastSaid: '已提交并推送，worktree 已清理',
        lastActivityAt: Date.now() + 5000,
        lastTurn: { state: 'settled', outcome: 'success', at: Date.now() + 5000 },
        closed: false,
      },
    ]
    target.probes['/repo/.worktrees/pm'] = cleanProbe('/repo/.worktrees/pm', 'feat/pm')
    target.itemsByBot['bot-orch']![0]!.status = 'done'
    keepRootOpen(target)
    await settlePolls(target)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await runtime()?.refresh(true)
      const card = (persistedState(worker) as {
        cards?: Record<string, { cleanup?: { state?: string }; archivedAt?: number }>
      }).cards?.['chat-root']
      if (card?.cleanup?.state === 'reclaimed' && typeof card.archivedAt === 'number') break
    }
    const final = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string; message?: string; targets?: unknown }; archivedAt?: number }>
    }
    assert.equal(final.cards?.['chat-root']?.cleanup?.state, 'reclaimed')
    assert.ok(
      typeof final.cards?.['chat-root']?.archivedAt === 'number',
      'auto recovery preserves archive intent across closing_out → cleaning and stamps archivedAt',
    )
  } finally {
    await worker.deactivate()
  }
})

test('an unknown unbind send outcome keeps the reservation and retries with the same request id', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  const { worker, runtime } = await mount(target)
  const isUnbind = (handoff: { subject?: string | null }): boolean =>
    (handoff.subject ?? '').includes('[task-flow:unbind]')
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    target.handoffError = 'timed out'
    await runtime()?.refresh()
    const first = target.handoffs.filter(isUnbind)
    assert.equal(first.length, 1)
    const firstRequestId = first[0]?.requestId
    assert.ok(firstRequestId)
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { unboundSent?: boolean }
        unbindHandoff?: { requestId?: string; state?: string; cycleId?: string }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sending')
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.requestId, firstRequestId)
    assert.notEqual(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
    target.handoffError = null
    await runtime()?.refresh()
    const all = target.handoffs.filter(isUnbind)
    assert.equal(all.length, 2)
    assert.equal(all[1]?.requestId, firstRequestId, 'the retry reuses the original --retry-request UUID')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sent')
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 2)
  } finally {
    await worker.deactivate()
  }
})

test('a replay abort after an unknown unbind send keeps the original reservation and request id', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
    { orcaSessionId: 'chat-root', state: 'working' },
  ]
  const { worker, runtime } = await mount(target)
  const isUnbind = (handoff: { subject?: string | null }): boolean =>
    (handoff.subject ?? '').includes('[task-flow:unbind]')
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    target.handoffError = 'timed out'
    target.requestShowState = 'pending'
    let hooked = false
    target.requestShowHook = async () => {
      if (hooked) return
      hooked = true
      // A new pending cleanup appears while the host request-show query is in flight, so the replay
      // beforeAttempt check fails with cycle_changed after the first attempt already reached the host.
      target.chatsByBot['bot-pm'] = [
        { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
      ]
      await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    }
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    const first = target.handoffs.filter(isUnbind)
    assert.equal(first.length, 1, 'only the first timed-out attempt reached the host; replay was aborted')
    const firstRequestId = first[0]?.requestId
    assert.ok(firstRequestId)
    assert.deepEqual(target.requestShowCalls, [firstRequestId], 'request-show queried the original id')
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        unbindHandoff?: { state?: string; requestId?: string; cycleId?: string }
      }>
    }
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sending')
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.requestId, firstRequestId)
    assert.equal(
      persisted.cards?.['chat-root']?.unbindHandoff?.cycleId,
      firstRequestId,
      'the replay abort keeps the original cycle id instead of minting a fresh one',
    )

    // The next round retries with the preserved request id rather than sending a new UUID.
    target.requestShowHook = null
    target.requestShowState = null
    target.handoffError = null
    keepRootOpen(target)
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh(true)
    await runtime()?.refresh(true)
    const all = target.handoffs.filter(isUnbind)
    assert.equal(all.length, 2, 'the retry reaches the host once with the preserved id')
    assert.equal(all[1]?.requestId, firstRequestId, 'the retry reuses the original --retry-request UUID')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sent')
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.requestId, firstRequestId)
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.cycleId, firstRequestId)
  } finally {
    await worker.deactivate()
  }
})

test('legacy cleanup.unboundSent migrates to the card marker before archive toggles or cleanup rebuilds', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'reclaimed',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              unboundSent: true,
              unboundAt: started + 1000,
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  const { worker, runtime } = await mount(target, { host })
  const isUnbind = (handoff: { subject?: string | null }): boolean =>
    (handoff.subject ?? '').includes('[task-flow:unbind]')
  try {
    await settle(worker)
    await worker.request('taskflow.archiveCard', { cardId: 'chat-root', archived: true })
    let persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { unboundSent?: boolean }
        unbindHandoff?: { requestId?: string; state?: string; sentAt?: number }
      }>
    }
    let marker = persisted.cards?.['chat-root']?.unbindHandoff
    assert.equal(marker?.state, 'sent')
    assert.match(marker?.requestId ?? '', /^legacy:/)
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
    await worker.request('taskflow.archiveCard', { cardId: 'chat-root', archived: false })
    persisted = persistedState(worker) as typeof persisted
    marker = persisted.cards?.['chat-root']?.unbindHandoff
    assert.equal(marker?.state, 'sent', 'archive toggle never drops the migrated marker')
    assert.equal(target.handoffs.filter(isUnbind).length, 0)
    // A rebuilt cleanup record must mirror the marker without re-dispatching the handoff.
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    await runtime()?.refresh()
    await runtime()?.refresh()
    assert.equal(target.handoffs.filter(isUnbind).length, 0)
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'sent')
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
  } finally {
    await worker.deactivate()
  }
})

test('reclaiming a card auto-unbinds the secretary exactly once', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    // Close the downstream chat so the tracked cleanup reclaims this poll.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    const unbinds = target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'))
    assert.equal(unbinds.length, 1, 'a reclaim fires exactly one finish-line unbind')
    assert.equal(unbinds[0]?.bot, 'Orch')
    assert.equal(unbinds[0]?.chat, 'chat-root')
    // A non-Home orchestrator session must both drop the binding rows AND settle its own open Items.
    assert.match(unbinds[0]?.body ?? '', /删除 memory\/session-bindings\.md/, '非 Home：仍要删绑定行')
    assert.match(unbinds[0]?.body ?? '', /全部未关闭 Item 逐一执行 orca bot item done 结清/, '非 Home：结清本会话未关闭 Item')
    assert.match(unbinds[0]?.body ?? '', /仅限本会话/, '结清只限本会话')
    // A further refresh must not re-mail it.
    await runtime()?.refresh()
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      1,
      'the unboundSent guard stops a second unbind',
    )
  } finally {
    await worker.deactivate()
  }
})

test('buildUnbindBody keeps the delete-bindings-only semantics for a Home chat', () => {
  const settle = buildUnbindBody('chat-root', true)
  assert.match(settle, /删除 memory\/session-bindings\.md/, 'non-Home body still drops binding rows')
  assert.match(settle, /全部未关闭 Item 逐一执行 orca bot item done 结清/, 'non-Home body settles its open Items')
  assert.match(settle, /仅限本会话/, 'settle is scoped to this session')

  const home = buildUnbindBody('chat-root', false)
  assert.match(home, /删除 memory\/session-bindings\.md/, 'Home body keeps the delete-bindings step')
  assert.doesNotMatch(home, /item done|结清|未关闭 Item/, 'Home body must NOT settle open Items')
})

test('reclaiming a Home-chat card only drops bindings and never settles Items', async () => {
  // The orchestrator's root chat is its own Home chat, shown because showHomeChat is on. The unbind it
  // fires on reclaim must keep the delete-bindings-only semantics and never tell the bot to settle Items.
  const target = state()
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '主聊天', lastActivityAt: NOW - 1000, home: true, closed: false },
  ]
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', showHomeChat: true })
    await runtime()?.refresh()
    assert.equal(
      (await worker.request('taskflow.getSnapshot', {})).cards.find((card) => card.cardId === 'chat-root')?.lane,
      'in_progress',
      'the Home-chat card is shown while the setting is on',
    )
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    // A Home-chat card settles its cleanup over a couple of polls in this fake host; keep polling until
    // it reclaims and mails the one-time unbind.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await runtime()?.refresh()
      const card = (await worker.request('taskflow.getSnapshot', {})).cards.find((c) => c.cardId === 'chat-root')
      if (card?.cleanupState === 'reclaimed') break
    }
    const unbinds = target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'))
    assert.equal(unbinds.length, 1, 'the Home-chat reclaim still fires the one-time unbind')
    assert.match(unbinds[0]?.body ?? '', /删除 memory\/session-bindings\.md/, 'Home：仍要删绑定行')
    assert.doesNotMatch(unbinds[0]?.body ?? '', /item done|结清|未关闭 Item/, 'Home：严禁结清 Item')
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------------------------------ 0.5.0 review fixes */

test('editing a todo can clear targetBot back to the auto decision', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const created = await worker.request('taskflow.createTodo', {
      title: '带首轮 Bot',
      description: '',
      targetBot: 'PM',
    })
    assert.equal(created.todo?.targetBot, 'PM')
    const id = created.todo?.id as string
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.match(
      snapshot.cards.find((card) => card.todo?.id === id)?.activityText ?? '',
      /PM/,
      'the card names the first-round bot before it is cleared',
    )

    const cleared = await worker.request('taskflow.updateTodo', { id, targetBot: '' })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.todo?.targetBot, undefined, 'an empty string clears the stored bot')
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.doesNotMatch(
      snapshot.cards.find((card) => card.todo?.id === id)?.activityText ?? '',
      /PM/,
      'the cleared target no longer leaks into the card text',
    )
  } finally {
    await worker.deactivate()
  }
})

test('opening a chat without a bot id still names the configured orchestrator bot', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-unknown' })
    assert.equal(answer.ok, true)
    assert.deepEqual(worker.host.callsOf('terminal.focus'), [], 'a chat never goes through terminal.focus')
    assert.deepEqual(target.opened, [{ botId: 'bot-orch', chatId: 'chat-unknown' }])
  } finally {
    await worker.deactivate()
  }
})

test('opening a legacy chat absent from every tree resolves its owning bot from the live chat read', async () => {
  const target = state()
  // A quarantined legacy window lives only in the live `bot chats` read, never in a rebuilt card tree.
  target.chatsByBot['bot-closeout'] = [
    { id: 'chat-legacy-orphan', title: '底层遗留会话', lastActivityAt: NOW - 3000, home: false, closed: false },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // A configured orchestrator exists, so a missing bot id would wrongly fall back to it.
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-legacy-orphan' })
    assert.equal(answer.ok, true)
    assert.deepEqual(
      target.opened,
      [{ botId: 'bot-closeout', chatId: 'chat-legacy-orphan' }],
      'the live chat read names the owning bot instead of the configured orchestrator',
    )
  } finally {
    await worker.deactivate()
  }
})

test('an unbind in flight never overwrites a card a person dragged back out', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    // No orchestrator setting: the root tab is not in the open set, and without an orchestrator the
    // open-set filter stays fail-open so the card survives the settled worker (same as the reclaim test).
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    // Close the downstream chat so the next poll reclaims and mails the finish-line unbind.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    // Hold only the finish-line unbind: an earlier cleanup handoff in the same poll passes through.
    target.handoffGateWhen = (input) => (input.subject ?? '').includes('[task-flow:unbind]')
    const safety = setTimeout(() => release(), 500)
    const poll = runtime()?.refresh()
    for (
      let attempt = 0;
      attempt < 200 && !target.handoffs.some((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'));
      attempt += 1
    ) {
      await delay(5)
    }
    assert.ok(
      target.handoffs.some((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')),
      'the unbind mail is in flight',
    )

    // The person drags the card back out while that mail is being awaited. The handler clears the
    // stored cleanup before its own refresh, so start it and let it reach that point before releasing.
    const movedPromise = worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'in_progress' })
    await delay(20)
    release()
    const moved = await movedPromise
    assert.equal(moved.ok, true, 'the drag-out lands while the unbind mail is still in flight')
    await poll
    clearTimeout(safety)
    target.handoffGate = null
    target.handoffGateWhen = null

    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { unboundSent?: boolean } }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup, undefined, 'the stale pass never writes unboundSent back')
    // A fresh read: the in-flight poll republished the stale「已完成」snapshot after the drag-out.
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.notEqual(snapshot.cards.find((card) => card.cardId === 'chat-root')?.lane, 'done')
  } finally {
    await worker.deactivate()
  }
})

// --- 0.5.2 first-install experience -------------------------------------------------------------

/** Seeded legacy single-key storage for migration-sensitive tests. */
async function storageKeyOf(): Promise<string> {
  return LEGACY_STORAGE_KEY
}

/** A host whose persisted state already records a completed onboarding, so startup opens nothing. */
function onboardedHost(key: string): MockHost {
  return mockHost({ storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } } })
}

test('opening the board uses workspace.list + editor.open (no child process) when the folder is a registered workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-board-native-'))
  try {
    const key = await storageKeyOf()
    const folderPath = join(root, 'plugins-data', 'dale0525.task-flow', 'Task Flow')
    const host = onboardedHost(key)
    // A different spelling of the same folder (one trailing separator) must still match.
    host.respond('workspace.list', {
      workspaces: [{ id: 'ws-board', kind: 'folder', name: 'Task Flow', path: `${folderPath}/`, branch: null, hostId: 'local' }],
      truncated: false,
    })
    host.respond('workspace.open', { opened: true })
    host.respond('editor.open', { opened: true })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      assert.equal(target.editors.length, 0, 'a seeded onboarding flag means no startup open')
      const answer = (await worker.command('taskFlow.openBoard')) as string
      assert.match(answer, /已打开全宽看板/)
      assert.equal(target.editors.length, 0, 'the native fast path never shells out to the orca CLI')
      assert.equal(host.callsOf('workspace.open').length, 1)
      assert.equal(host.callsOf('editor.open').length, 1)
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('when the board cannot be opened, a notification names the real reason (no dead button)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-board-fail-'))
  try {
    const key = await storageKeyOf()
    const host = onboardedHost(key)
    const target = state()
    target.editorOpenFails = true
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      const answer = (await worker.command('taskFlow.openBoard')) as string
      assert.match(answer, /无法打开全宽看板/)
      const notes = host.callsOf('notifications.show') as { title: string; body?: string }[]
      assert.equal(notes.length, 1, 'exactly one notification, from the failed click')
      assert.equal(notes[0]?.title, 'Task Flow 无法打开看板')
      assert.match(notes[0]?.body ?? '', /orca 命令路径/, 'the notification points at the setting that fixes it')
      assert.equal(host.callsOf('editor.open').length, 0, 'with no workspace found, editor.open is never attempted')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('first install opens the board exactly once; a restart never steals focus again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-onboarding-'))
  try {
    const target = state()
    const first = await mount(target, { env: { ORCA_USER_DATA_PATH: root } })
    let persisted: Record<string, unknown> = {}
    try {
      await settle(first.worker)
      assert.equal(target.editors.length, 1, 'the board is auto-opened once on first install')
      persisted = { ...(first.worker.host.data().storage as Record<string, unknown>) }
      const saved = persisted[STORAGE_SHARD_KEYS.meta] as { onboardingOpened?: boolean }
      assert.equal(saved.onboardingOpened, true, 'the flag is persisted only after a real open')
    } finally {
      await first.worker.deactivate()
    }

    const target2 = state()
    const host = mockHost({ storage: persisted as never })
    const second = await mount(target2, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(second.worker)
      assert.equal(target2.editors.length, 0, 'a restart with the flag set opens nothing')
      await second.worker.command('taskFlow.openBoard')
      assert.equal(target2.editors.length, 1, 'a manual open still works on that restart')
    } finally {
      await second.worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failed bot list surfaces its diagnostic as snapshot.cliError, cleared by the next success', async () => {
  const target = state()
  target.botListError = '调用 orca CLI 失败（尝试路径：/bad/orca；boom）。请填写 orca 命令路径。'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const bad = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.match(bad.cliError ?? '', /调用 orca CLI 失败/)
    assert.match(bad.cliError ?? '', /\/bad\/orca/)
    target.botListError = null
    const good = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(good.cliError, null, 'a successful bot list clears the diagnostic')
  } finally {
    await worker.deactivate()
  }
})

// --- 0.5.2 round 1: opening failures are never recorded as success -----------------------------

test('a board workspace that exists but will not open does not persist onboardingOpened', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-onboard-fail-'))
  try {
    const key = await storageKeyOf()
    const folderPath = join(root, 'plugins-data', 'dale0525.task-flow', 'Task Flow')
    const host = mockHost()
    // The workspace is registered (so `workspaceFound` is true), but the editor tab refuses and the
    // CLI fallback fails too: the board really did not open.
    host.respond('workspace.list', {
      workspaces: [{ id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folderPath, branch: null, hostId: 'local' }],
      truncated: false,
    })
    host.respond('workspace.open', { opened: true })
    host.respond('editor.open', { opened: false })
    const target = state()
    target.editorOpenFails = true
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      const persisted = persistedState(worker)
      assert.notEqual(persisted.onboardingOpened, true, 'a failed open must never mark onboarding done')
      assert.equal(target.editors.length, 1, 'the CLI fallback was tried and failed')
    } finally {
      await worker.deactivate()
    }

    // The next start retries instead of silently giving up.
    const retryHost = mockHost()
    const target2 = state()
    target2.editorOpenFails = true
    const second = await mount(target2, { env: { ORCA_USER_DATA_PATH: root }, host: retryHost })
    try {
      await settle(second.worker)
      assert.equal(target2.editors.length, 1, 'the next start tries to open the board again')
    } finally {
      await second.worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- 0.5.2 round 1: a forced refresh re-probes the binary -------------------------------------

/** A mount with the real `createOrcaCli`, so `resolveOrcaBinary` + the spawn path actually run. */
async function mountRealCli(env: Record<string, string | undefined>): Promise<TestWorker> {
  let runtime: WorkerRuntime | null = null
  return mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        runtime = createWorkerRuntime(orca, { now: () => Date.now(), profileStateDbPath: null, env })
      },
      deactivate: () => runtime?.dispose(),
    },
  )
}

test('a forced refresh re-probes orca, so a binary installed after the first failure recovers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-reprobe-'))
  const fake = join(root, 'orca-fake')
  try {
    // First poll: the configured CLI does not exist yet, so the diagnostic is set.
    const worker = await mountRealCli({ ORCA_USER_DATA_PATH: root, ORCA_CLI_COMMAND: fake })
    try {
      await settle(worker)
      const bad = await worker.request('taskflow.getSnapshot', { refresh: true })
      assert.ok(bad.cliError, 'the missing binary is reported, not swallowed')

      // The binary appears (a real executable, as an install would leave it), then a manual refresh.
      writeFileSync(fake, `#!/bin/sh\nprintf '%s' '{"ok":true,"result":{"bots":[{"id":"b1","name":"B1"}]}}'\n`, 'utf8')
      chmodSync(fake, 0o755)
      const good = await worker.request('taskflow.getSnapshot', { refresh: true })
      assert.equal(good.cliError, null, 'the fresh refresh re-probed and found the new binary')
      assert.deepEqual(good.bots.map((bot) => bot.id), ['b1'])
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- 0.5.3 红线告警一键交给编排 Bot + A1 分级自动委派 ------------------------------------------

/** A worker whose liveness nobody can verify: the one red line A1 may auto-delegate. */
function unverifiableWorker(): RawWorker {
  return {
    dispatchId: 'ctx_pm',
    state: 'working',
    liveness: 'unverifiable',
    agent: 'pi',
    workspace: 'wt-pm::/repo/.worktrees/pm',
    startedAt: NOW - 60_000,
    terminal: 'term-pm',
  }
}

/** The persisted watchdog history, read straight out of the runtime's own storage. */
function storedWatchdog(worker: TestWorker): Record<string, Record<string, unknown>> {
  const persisted = persistedState(worker) as {
    watchdog?: Record<string, Record<string, unknown>>
  }
  return persisted.watchdog ?? {}
}

test('a red-line alert is handed over as a standard orchestration task and hidden for 24h', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    assert.ok(alertId.length > 0, 'the red line is visible before it is handed over')

    const delegated = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(delegated.ok, true)
    assert.equal(delegated.newChatId, 'chat-closeout', 'the new chat id is returned for the jump')
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.bot, 'Orch')
    assert.equal(target.handoffs[0]?.chat, 'new', 'a standard new orchestration session, not a reply')
    assert.match(target.handoffs[0]?.subject ?? '', /存活未知的 Worker ctx_pm/)
    assert.doesNotMatch(target.handoffs[0]?.subject ?? '', /\[task-flow:/)
    assert.doesNotMatch(target.handoffs[0]?.body ?? '', /\[task-flow:/, 'never a silent self-heal marker')

    // Hidden from the drawer and the pill, and the history knows who took it over.
    assert.deepEqual(delegated.watchdog.alerts, [])
    assert.deepEqual(delegated.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 0 })
    const entry = storedWatchdog(worker)[alertId]
    assert.equal(entry?.delegatedChatId, 'chat-closeout')
    assert.equal(entry?.kind, 'worker_stalled_or_orphan', 'the delegation records the alert kind')
    assert.equal(typeof entry?.delegatedUntil, 'number')
    assert.ok((entry?.delegatedUntil as number) > Date.now(), 'the 24h suppression window is persisted')

    // Inside the window a cycle neither re-mails nor escalates it.
    const cycle = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
    assert.deepEqual(cycle.watchdog.alerts, [])
  } finally {
    await worker.deactivate()
  }
})

test('a delegation that never reaches the orchestrator is never booked as handed over', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  target.handoffError = 'no sender terminal'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    const refused = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(refused.ok, false)
    assert.match(refused.message, /no sender terminal/)
    assert.equal(storedWatchdog(worker)[alertId], undefined, 'nothing was written for a refused send')
    assert.equal(
      refused.watchdog.alerts.some((alert) => alert.id === alertId),
      true,
      'the finding stays visible for a real retry',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a delegation without a configured orchestrator is refused with a plain reason', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    assert.ok(alertId.length > 0)
    const refused = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(refused.ok, false)
    assert.equal(refused.message, '请先配置编排 Bot')
    assert.equal(target.handoffs.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('A1 auto-delegates an unverifiable worker on its second real cycle, and never twice', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  // A planned keepalive item, so advancing the clock never adds an unrelated ghost finding.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    // Ordinary refreshes are not watchdog cycles and must not advance the debounce.
    await worker.request('taskflow.getSnapshot', { refresh: true })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(target.handoffs.length, 0)

    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 0, 'the first cycle only observes')
    const alertId = first.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    assert.ok(alertId.length > 0, 'the red line stays visible while it waits for the second cycle')

    await worker.request('taskflow.getSnapshot', { refresh: true })
    const second = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1, 'the second real cycle delegates exactly once')
    assert.equal(target.handoffs[0]?.chat, 'new')
    assert.equal(target.handoffs[0]?.bot, 'Orch')
    assert.match(target.handoffs[0]?.subject ?? '', /连续 2 个巡检周期/)
    assert.doesNotMatch(target.handoffs[0]?.body ?? '', /\[task-flow:/)
    assert.deepEqual(second.watchdog.alerts, [], 'hidden for 24h once the orchestrator has it')
    const entry = storedWatchdog(worker)[alertId]
    assert.equal(entry?.autoDelegated, true)
    assert.equal(entry?.delegatedChatId, 'chat-closeout')

    // 25h later the finding surfaces again, but this fingerprint is never auto-delegated a second time.
    clock.value += 25 * 3_600_000
    const later = await worker.request('taskflow.runWatchdogNow', {})
    const autoDelegations = target.handoffs.filter((handoff) => /连续 2 个巡检周期/.test(handoff.subject ?? ''))
    assert.equal(autoDelegations.length, 1, 'one fingerprint, one automatic delegation')
    assert.equal(
      later.watchdog.alerts.some((alert) => alert.id === alertId),
      true,
      'after the window it is back in the drawer for a person to decide',
    )
  } finally {
    await worker.deactivate()
  }
})

test('A1 never books a refused auto delegation, so the next cycle can retry it', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  target.handoffError = 'no sender terminal'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    const refused = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(refused.ok, true, 'a background cycle still finishes; only the action failed')
    const entry = Object.values(storedWatchdog(worker))[0]
    assert.equal(entry?.autoDelegated, undefined, 'a refused delegation is never booked')
    assert.equal(entry?.delegatedUntil, undefined)
    assert.equal(
      refused.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      true,
      'the finding stays visible for the retry',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('健康巡检自动处置未送达')),
      'the failure is surfaced in the logs',
    )
  } finally {
    await worker.deactivate()
  }
})

test('A1 can be switched off: no automatic delegation, the manual button still works', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    await worker.request('taskflow.runWatchdogNow', {})
    const third = await worker.request('taskflow.runWatchdogNow', {})
    const autoDelegations = target.handoffs.filter((handoff) => /连续 2 个巡检周期/.test(handoff.subject ?? ''))
    assert.deepEqual(autoDelegations, [], 'the switch off means no automatic delegation at all')
    assert.equal(
      third.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      true,
      'the red line is still visible for a person',
    )
    const alertId = third.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    const delegated = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(delegated.ok, true, 'the manual delegation keeps working')
    assert.deepEqual(delegated.watchdog.alerts, [])
  } finally {
    await worker.deactivate()
  }
})

// --- 0.5.3 收尾闭环与幽灵 worktree 修复 -------------------------------------------------------

test('a delegated closeout resolves its new chat from the inbox and advances on the reply', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  // A dirty worktree is what makes a precise closeout necessary.
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 1,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  // `orca orchestration send --chat new` prints no chat id: only the inbox row knows the new chat.
  target.handoffReceipt = { message: '', messageId: 'msg-closeout' }
  target.inbox = [
    {
      id: 'msg-closeout',
      from_handle: 'orca_session_id:chat-root',
      to_handle: 'orca_session_id:chat-closeout-new',
      type: 'handoff',
      subject: '[task-flow:closeout:A] 精准收尾',
      created_at: new Date(NOW).toISOString(),
    },
  ]
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', closeoutBot: 'Closeout' })
    const result = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(result.cleanupState, 'closing_out')
    assert.equal(result.closeoutChatId, 'chat-closeout-new', 'the inbox fallback resolves the chat id')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { closeoutChatId?: string } }>
    }
    assert.equal(
      persisted.cards?.['chat-root']?.cleanup?.closeoutChatId,
      'chat-closeout-new',
      'the resolved chat id is persisted, so the poll can watch it',
    )

    // The closeout bot answers in its own chat and the worktree is clean again.
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout-new',
        title: '收尾',
        lastSaid: '已提交并推送，worktree 已清理',
        lastActivityAt: Date.now() + 5000,
        closed: false,
      },
    ]
    target.probes['/repo/.worktrees/pm'] = cleanProbe('/repo/.worktrees/pm', 'feat/pm')
    // Let any poll already in flight finish, so the next one reads the reply above.
    await settlePolls(target)
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(
      card?.cleanupState,
      'cleaning',
      'the reply is observed immediately instead of waiting out the 600s closeout timeout',
    )
    assert.ok(
      card?.cleanupProgress?.items?.some((item) => item.chatId === 'chat-pm'),
      'the cascade continues into closing the downstream chats',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a worktree that is gone from disk is never handed to the closeout', async () => {
  const target = state()
  // A dispatch whose workspace was deleted: no `worktree ps` row and nothing on disk.
  target.workers = [
    ...target.workers,
    {
      dispatchId: 'ctx_gone',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-gone::/repo/.worktrees/gone',
      startedAt: NOW - 120_000,
      terminal: 'term-gone',
    },
  ]
  target.workerDetails.ctx_gone = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }
  target.probes['/repo/.worktrees/gone'] = {
    path: '/repo/.worktrees/gone',
    isRepo: true,
    branch: 'feat/gone',
    hasUpstream: true,
    aheadCount: 3,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/gone.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const inspection = await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    const paths = inspection.worktrees.map((worktree) => worktree.path)
    assert.equal(paths.includes('/repo/.worktrees/gone'), false, 'the deleted ghost is pruned')
    assert.equal(paths.includes('/repo/bots/orch'), false, 'a bot home is never a project worktree')
    assert.ok(paths.includes('/repo/.worktrees/pm'), 'the real worktree is still inspected')
    assert.equal(
      inspection.reasons.some((reason) => reason.includes('/repo/.worktrees/gone')),
      false,
      'no reason ever names the ghost, so the closeout request never asks to clean it',
    )
  } finally {
    await worker.deactivate()
  }
})

// --- 0.5.3 review round: 并发防重、收尾回报判定、chat id 归一 -----------------------------------

test('resolveNewChatId normalises a printed id that still carries a session prefix', async () => {
  const cli = {
    orchestrationInbox: async () => [],
  } as unknown as OrcaCli
  assert.equal(await resolveNewChatId(cli, { ok: true, message: 'orca_session_id:CHAT-XYZ' }), 'chat-xyz')
  assert.equal(await resolveNewChatId(cli, { ok: true, message: 'chat:ABC123' }), 'abc123')
  assert.equal(await resolveNewChatId(cli, { ok: true, message: 'plain-id' }), 'plain-id')
  assert.equal(await resolveNewChatId(cli, { ok: true, message: '' }), '', 'nothing to resolve is not a failure')

  // The inbox fallback folds `to_handle` the same way.
  const inboxCli = {
    orchestrationInbox: async () => [
      { id: 'msg-1', to_handle: 'orca_session_id:CHAT-FROM-INBOX' },
    ],
  } as unknown as OrcaCli
  assert.equal(await resolveNewChatId(inboxCli, { ok: true, message: '', messageId: 'msg-1' }), 'chat-from-inbox')
})

test('closeoutReplySeen rejects an empty reply, a working agent and a stale reused reply', () => {
  const cleanup = { state: 'closing_out' as const, mode: 'auto_clean' as const, startedAt: NOW, updatedAt: NOW, pendingChatIds: [] }
  const chat = (patch: Record<string, unknown> = {}) => ({
    id: 'chat-closeout',
    title: '收尾',
    lastSaid: '已提交并推送',
    lastActivityAt: NOW + 1000,
    ...patch,
  })

  assert.equal(closeoutReplySeen(undefined, cleanup), false, 'no chat row is never a report')
  assert.equal(closeoutReplySeen(chat({ lastSaid: '' }), cleanup), false, 'an empty reply is not a report')
  assert.equal(closeoutReplySeen(chat({ lastSaid: '   ' }), cleanup), false, 'whitespace is not a report')
  assert.equal(closeoutReplySeen(chat({ lastActivityAt: NOW - 1000 }), cleanup), false, 'a reply from before the request is not a report')
  assert.equal(closeoutReplySeen(chat(), cleanup), true)
  assert.equal(closeoutReplySeen(chat({ closed: true, lastSaid: null }), cleanup), true, 'a closed chat has reported')
  assert.equal(
    closeoutReplySeen(chat(), cleanup, [{ orcaSessionId: 'orca_session_id:chat-closeout', state: 'working' }]),
    false,
    'an agent that is still working has not finished reporting',
  )
  assert.equal(
    closeoutReplySeen(chat(), cleanup, [{ orcaSessionId: 'chat-closeout', state: 'done' }]),
    true,
  )

  // A reused executor chat: only a reply different from the pre-request baseline counts.
  const reused = { ...cleanup, closeoutChatId: 'chat-pm', closeoutBaselineLastSaid: '旧结论' }
  assert.equal(closeoutReplySeen(chat({ id: 'chat-pm', lastSaid: '旧结论' }), reused), false)
  assert.equal(closeoutReplySeen(chat({ id: 'chat-pm', lastSaid: '已提交并推送' }), reused), true)
})

test('a double click on 交给编排 Bot opens exactly one chat', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = () => resolve()
  })
  target.handoffGate = { promise: gate }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    assert.ok(alertId.length > 0)

    const first = worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    await delay(50)
    const second = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(second.ok, false, 'the second click is refused while the first is in flight')
    assert.match(second.message, /正在转交中/)
    release()
    const answer = await first
    assert.equal(answer.ok, true)
    assert.equal(target.handoffs.length, 1, 'only one orchestrator chat was created')
  } finally {
    await worker.deactivate()
  }
})

test('a delegation for an already delegated alert is idempotent', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    const first = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(first.ok, true)
    assert.equal(target.handoffs.length, 1)

    const again = await worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    assert.equal(again.ok, true, 'a stale drawer click is answered idempotently, not as an error')
    assert.match(again.message, /无需重复转交/)
    assert.equal(again.newChatId, 'chat-closeout', 'the original chat is reported back')
    assert.equal(target.handoffs.length, 1, 'no second chat is created')
  } finally {
    await worker.deactivate()
  }
})

test('a manual delegation and A1 never open two chats for the same finding', async () => {
  const target = state()
  target.workers = [unverifiableWorker()]
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = () => resolve()
  })
  target.handoffGate = { promise: gate }
  // Only the person's own delegation is held; A1's mail (if it ever fired) would pass straight through.
  target.handoffGateWhen = (input) => !(input.subject ?? '').startsWith('只读排查')
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    // Cycle 1 only observes, so the finding is still one cycle short of A1's debounce.
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 0)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const alertId = snapshot.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    assert.ok(alertId.length > 0)

    const manual = worker.request('taskflow.delegateWatchdogToOrchestrator', { alertId })
    await delay(50)
    assert.equal(target.handoffs.length, 1, 'the manual delegation is on its way')
    // A1's second cycle now finds the same alert eligible — and must stand down.
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1, 'A1 never opens a second chat for a finding being delegated')
    assert.ok(
      worker.logs.some((line) => line.includes('这条告警正在手动转交中')),
      'A1 really reached its delegation step and stood down on the lock',
    )
    release()
    assert.equal((await manual).ok, true)
    assert.equal(target.handoffs.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a reused executor chat needs a new reply before the closeout counts as reported', async () => {
  const target = state()
  keepRootOpen(target)
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 1,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  // No closeout bot configured: the request reuses the first-level executor chat, which already said
  // something before the request. The receipt carries no chat id either.
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, lastSaid: '旧结论', home: false, closed: false },
  ]
  target.handoffReceipt = { message: '' }
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const result = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(result.closeoutChatId, 'chat-pm', 'the reused executor chat is the closeout target')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { closeoutBaselineLastSaid?: string } }>
    }
    assert.equal(
      persisted.cards?.['chat-root']?.cleanup?.closeoutBaselineLastSaid,
      '旧结论',
      'the reply that was already there is remembered as the baseline',
    )

    // The same old reply must never be mistaken for the closeout reporting back.
    await settlePolls(target)
    await runtime()?.refresh()
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState,
      'closing_out',
      'a stale reply is not a report',
    )

    // A genuinely new reply is: the cascade continues (and stops here because the tree is still dirty).
    target.chatsByBot['bot-pm'] = [
      {
        id: 'chat-pm',
        title: '执行任务',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '已提交并推送',
        home: false,
        closed: false,
      },
    ]
    await settlePolls(target)
    await runtime()?.refresh()
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState,
      'blocked',
      'the new reply is observed and the dirty tree stops the cascade',
    )
  } finally {
    await worker.deactivate()
  }
})

/* =====================================================================================
 * Performance & regression suite: the four pain points the refactor had to close.
 * ===================================================================================== */

test('a poll never calls the retired agentList / terminal-layout probes and derives agents from worktreePs', async () => {
  const target = state()
  // A worktree agent carrying a real state must still reach the graph as an agent row.
  target.worktrees[0]!.agents = [{ orcaSessionId: 'chat-pm', state: 'working' }]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    assert.equal(target.agentListCalls, 0, 'the duplicate `agent list` is never called')
    assert.equal(target.terminalLayoutCalls, 0, 'the retired terminal-layout probe is never called')
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.ok(snapshot.tree?.nodes.some((node) => node.chatId === 'chat-pm'), 'the derived agent keeps chat-pm in the tree')
  } finally {
    await worker.deactivate()
  }
})

test('bot list is cached for five minutes and only a fresh refresh reloads it', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    const afterFirst = target.botListCalls
    assert.ok(afterFirst >= 1)
    await runtime()?.refresh()
    await runtime()?.refresh()
    assert.equal(target.botListCalls, afterFirst, 'two regular polls reuse the cached bot list')
    await runtime()?.refresh(true)
    assert.equal(target.botListCalls, afterFirst + 1, 'a manual fresh refresh reloads the bot list')
  } finally {
    await worker.deactivate()
  }
})

test('a live worker detail is cached for 60s and re-read only when its state changes', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    const first = target.shows.filter((id) => id === 'ctx_pm').length
    assert.equal(first, 1, 'the live worker is shown once on the first poll')
    await runtime()?.refresh()
    assert.equal(target.shows.filter((id) => id === 'ctx_pm').length, 1, 'a warm poll reuses the 60s cache')
    target.workers = target.workers.map((w) => (w.dispatchId === 'ctx_pm' ? { ...w, state: 'blocked' } : w))
    await runtime()?.refresh()
    assert.ok(target.shows.filter((id) => id === 'ctx_pm').length >= 2, 'a state change forces a re-read')
  } finally {
    await worker.deactivate()
  }
})

test('a Fast Poll reads only active bots, while a Full Scan reads every bot', async () => {
  const target = state()
  target.bots.push({ id: 'bot-idle', name: 'Idle', agent: 'pi' })
  target.chatsByBot['bot-idle'] = [{ id: 'chat-idle', title: '旧会话', lastActivityAt: NOW - 100, home: false, closed: true }]
  target.itemsByBot['bot-idle'] = []
  target.workByBot['bot-idle'] = []
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    // The settings write also fires an `onDidChange` fresh refresh; let every poll settle first.
    await settlePolls(target)
    target.chatsFetch = {}
    await runtime()?.refresh()
    assert.equal(target.chatsFetch['bot-idle'] ?? 0, 0, 'the idle bot is not probed on a Fast Poll')
    assert.ok((target.chatsFetch['bot-orch'] ?? 0) >= 1, 'the active orchestrator bot is probed')
    target.chatsFetch = {}
    await runtime()?.refresh(true)
    assert.ok((target.chatsFetch['bot-idle'] ?? 0) >= 1, 'a Full Scan reads the idle bot again')
  } finally {
    await worker.deactivate()
  }
})

test('a storm of agent status events is filtered and debounced into very few refreshes', async () => {
  const target = state()
  const { worker } = await mount(target, { eventDebounceMs: 30 })
  try {
    await settle(worker)
    // Repeated identical heartbeats: only the first (a genuinely new state) may schedule a refresh.
    const beforeSame = target.pollCalls
    for (let i = 0; i < 20; i += 1) {
      await worker.emit('agent.status.changed', { workspaceId: null, sessionId: 'chat-pm', paneKey: 'pane-pm', state: 'working', receivedAt: NOW })
    }
    await delay(120)
    assert.ok(target.pollCalls - beforeSame <= 1, 'repeated identical states coalesce to at most one refresh')
    // A burst of alternating states: the debounce folds them into one (or two) refreshes, never 20.
    const beforeDiff = target.pollCalls
    for (let i = 0; i < 20; i += 1) {
      await worker.emit('agent.status.changed', { workspaceId: null, sessionId: 'chat-pm', paneKey: 'pane-pm', state: i % 2 === 0 ? 'working' : 'blocked', receivedAt: NOW })
    }
    await delay(200)
    const extra = target.pollCalls - beforeDiff
    assert.ok(extra >= 1 && extra <= 2, `twenty state changes coalesce into at most two refreshes, got ${extra}`)
  } finally {
    await worker.deactivate()
  }
})

test('a queued refresh is held to the minimum gap instead of firing back-to-back', async () => {
  const target = state()
  const { worker, runtime } = await mount(target, { minRefreshGapMs: 250 })
  try {
    await settle(worker)
    await settlePolls(target)
    target.worktrees.push({ worktreeId: 'wt-gap', path: '/repo/.worktrees/gap', repo: 'repo', branch: 'feat/gap', agents: [] })
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const watchdog = setTimeout(() => release(), 2000)
    target.gate = { promise: held, skip: 0 }
    const heldPoll = runtime()!.refresh(false)
    for (let i = 0; i < 100 && target.probesHeld === 0; i += 1) await delay(5)
    assert.equal(target.probesHeld, 1, 'the poll is held inside its probe')
    // Several refreshes arrive while that pass is in flight: they collapse into one queued run.
    void runtime()!.refresh(false)
    void runtime()!.refresh(false)
    release()
    await heldPoll
    clearTimeout(watchdog)
    target.gate = null
    const countAtFinish = target.pollCalls
    await delay(100)
    assert.equal(target.pollCalls, countAtFinish, 'the queued run does not fire before the gap elapses')
    await delay(260)
    assert.equal(target.pollCalls, countAtFinish + 1, 'the coalesced queued run fires exactly once after the gap')
  } finally {
    await worker.deactivate()
  }
})

test('a warm poll builds the graph once and an identical snapshot is not re-pushed', async () => {
  const target = state()
  let builds = 0
  const countingBuild: typeof buildGraph = (input) => {
    builds += 1
    return buildGraph(input)
  }
  const { worker, runtime } = await mount(target, { buildGraph: countingBuild })
  try {
    await settle(worker)
    await settlePolls(target)
    // One fresh poll warms every Git probe, so the following regular poll has nothing to probe.
    await runtime()?.refresh(true)
    await settlePolls(target)
    // Two consecutive warm polls carry identical content; the second must neither rebuild twice nor re-push.
    await runtime()?.refresh()
    await settlePolls(target)
    const postsBefore = worker.posts.filter((post) => post.event === 'taskflow.snapshot').length
    const statusBefore = worker.host.callsOf('statusBar.update').length
    builds = 0
    await runtime()?.refresh()
    assert.equal(builds, 1, 'a warm regular poll builds the graph exactly once (no double build)')
    assert.equal(
      worker.posts.filter((post) => post.event === 'taskflow.snapshot').length,
      postsBefore,
      'an unchanged snapshot is not re-pushed to the board',
    )
    assert.equal(worker.host.callsOf('statusBar.update').length, statusBefore, 'an unchanged status bar is not re-called')
  } finally {
    await worker.deactivate()
  }
})

test('getSnapshot returns a stale snapshot immediately and refreshes in the background', async () => {
  const target = state()
  let clock = 1_000_000
  const { worker } = await mount(target, { now: () => clock })
  try {
    await settle(worker)
    const first = await worker.request('taskflow.getSnapshot', {})
    assert.equal(first.cards.length, 1)
    clock += 20_000 // past the default 15s cadence → the cached snapshot is stale
    const before = target.pollCalls
    const startedAt = Date.now()
    const stale = await worker.request('taskflow.getSnapshot', {})
    const elapsed = Date.now() - startedAt
    assert.equal(stale.cards.length, 1, 'the cached snapshot is returned at once')
    assert.ok(elapsed < 100, `stale-while-revalidate must not block the answer (took ${elapsed}ms)`)
    for (let i = 0; i < 100 && target.pollCalls === before; i += 1) await delay(10)
    assert.ok(target.pollCalls > before, 'a background refresh was triggered for the stale snapshot')
  } finally {
    await worker.deactivate()
  }
})

test('opening the board matches an ancestor folder workspace, opens the relative path and caches it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-board-ancestor-'))
  try {
    const key = await storageKeyOf()
    const dataDir = pluginDataDir({ ORCA_USER_DATA_PATH: root })
    const host = onboardedHost(key)
    // The registered folder is the plugin data dir; the anchor file lives one level deeper in `Task Flow`.
    host.respond('workspace.list', { workspaces: [{ id: 'ws-board', kind: 'folder', name: 'data', path: dataDir, branch: null, hostId: 'local' }], truncated: false })
    host.respond('workspace.open', { opened: true })
    host.respond('editor.open', { opened: true })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      assert.equal(target.editors.length, 0, 'a seeded onboarding flag means no startup open')
      const listBefore = host.callsOf('workspace.list').length
      await worker.command('taskFlow.openBoard')
      assert.equal(target.editors.length, 0, 'the ancestor native route never shells out to the orca CLI')
      const edits = host.callsOf('editor.open') as { workspaceId?: string; path?: string }[]
      assert.equal(edits.at(-1)?.workspaceId, 'ws-board')
      assert.equal(edits.at(-1)?.path, 'Task Flow/board.taskflow', 'the file is opened by its path inside the ancestor workspace')
      assert.equal(host.callsOf('workspace.open').length, 1)
      assert.equal(host.callsOf('workspace.list').length, listBefore + 1, 'one workspace.list resolves the folder')
      await worker.command('taskFlow.openBoard')
      assert.equal(host.callsOf('workspace.list').length, listBefore + 1, 'the cached workspace is reused (0 round-trips)')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a sibling folder that only shares a path prefix is not mistaken for the board workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-board-sibling-'))
  try {
    const key = await storageKeyOf()
    const dataDir = pluginDataDir({ ORCA_USER_DATA_PATH: root })
    const host = onboardedHost(key)
    // A folder whose path merely starts with the data dir's path (…-sibling) must NOT be a false match.
    host.respond('workspace.list', { workspaces: [{ id: 'ws-sib', kind: 'folder', name: 'sib', path: `${dataDir}-sibling`, branch: null, hostId: 'local' }], truncated: false })
    host.respond('workspace.open', { opened: true })
    host.respond('editor.open', { opened: true })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      const beforeEditors = target.editors.length
      const beforeEditorOpen = host.callsOf('editor.open').length
      await worker.command('taskFlow.openBoard')
      assert.ok(target.editors.length > beforeEditors, 'a false ancestor match must fall back to the CLI')
      assert.equal(host.callsOf('editor.open').length, beforeEditorOpen, 'no relative editor.open against the wrong workspace')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a worker session jump opens the chat, dedups double clicks and suppresses the caused workspace change', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    const beforeOpened = target.opened.length
    const [a, b] = await Promise.all([
      worker.request('taskflow.focusNode', { nodeId: 'worker:ctx_pm' }),
      worker.request('taskflow.focusNode', { nodeId: 'worker:ctx_pm' }),
    ])
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(target.opened.length, beforeOpened + 1, 'a double click opens exactly one chat')
    assert.deepEqual(worker.host.callsOf('terminal.focus'), [], 'a session handle is never sent to terminal.focus')
    await settlePolls(target)
    const afterJump = target.pollCalls
    // Orca reports the workspace switch the jump caused: it must not wake another poll.
    await worker.emit('workspace.changed', { context: { workspaceId: 'wt-pm', branch: 'feat/pm', displayName: 'pm', terminals: [] } })
    await delay(80)
    assert.equal(target.pollCalls, afterJump, 'the jump-caused workspace change is suppressed')
  } finally {
    await worker.deactivate()
  }
})

/* =====================================================================================
 * 0.5.5 `cleaning` compatibility: Fast Poll must feed advanceCleanup fresh, complete facts.
 * ===================================================================================== */

test('a card in closing_out force-fetches a Bot its pending chats reference, even if that Bot looks idle', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'closing_out',
              mode: 'auto_clean',
              closeoutTier: 'A',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-qa'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  target.bots.push({ id: 'bot-qa', name: 'QA', agent: 'pi' })
  // bot-qa is idle by every regular Fast-Poll rule: its only chat is closed, and it has no open item,
  // no unfinished work and no live worker. Only the card's `pendingChatIds` refers to it.
  target.chatsByBot['bot-qa'] = [
    { id: 'chat-qa', title: 'QA 会话', lastActivityAt: NOW - 3000, home: false, closed: true },
  ]
  target.itemsByBot['bot-qa'] = []
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await settlePolls(target)
    target.itemsFetch = {}
    target.chatsFetch = {}
    await runtime()?.refresh()
    assert.ok(
      (target.chatsFetch['bot-qa'] ?? 0) >= 1,
      'a Bot referenced by a closing_out card is re-read rather than served from cache',
    )
    assert.ok((target.itemsFetch['bot-qa'] ?? 0) >= 1, 'its Items are re-read so「0 open Item」is never judged from a stale list')
  } finally {
    await worker.deactivate()
  }
})

test('a cleaning card force-fetches its closeout Bot, and a failed item read keeps it from settling', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', closeoutBot: 'Closeout' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-closeout'],
              closeoutChatId: 'chat-closeout',
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  target.chatsByBot['bot-closeout'] = [
    { id: 'chat-closeout', title: '收尾会话', lastActivityAt: Date.now() + 5000, home: false, closed: false },
  ]
  target.itemsByBot['bot-closeout'] = []
  // This Bot's `bot item list` fails: its chats' items are「未知」and must never count as「零」.
  target.itemsFailBots = ['bot-closeout']
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState,
      'blocked',
      'a chat whose item list could not be read is never settled and blocks archiving',
    )
    // While the cleanup runs, the closeout Bot's items are re-read fresh even on a Fast Poll.
    await settlePolls(target)
    target.itemsFetch = {}
    await runtime()?.refresh()
    assert.ok(
      (target.itemsFetch['bot-closeout'] ?? 0) >= 1,
      'the closeout Bot is forced active so its item count is never served from a stale cache',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a cleaning card with a reliably-empty closeout chat is reclaimed (protection only guards unknown)', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', closeoutBot: 'Closeout' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-closeout'],
              closeoutChatId: 'chat-closeout',
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  target.chatsByBot['bot-closeout'] = [
    { id: 'chat-closeout', title: '收尾会话', lastActivityAt: Date.now() + 5000, home: false, closed: true },
  ]
  target.itemsByBot['bot-closeout'] = []
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.notEqual(
      snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState,
      'cleaning',
      'a reliably-read, settled chat lets the cleanup advance instead of hanging',
    )
  } finally {
    await worker.deactivate()
  }
})

/* =====================================================================================
 * 0.5.6 unified fixes: Fast-Poll history, agent derivation, cooldowns, SWR, heartbeat.
 * ===================================================================================== */

test('deriveAgentsFromWorktrees passes updatedAt through and never lets an idle row hide a working one', () => {
  const worktrees = [
    {
      worktreeId: 'wt-a',
      path: '/repo/a',
      agents: [
        { orcaSessionId: 'sess-1', paneKey: 'pane-1', state: 'done', updatedAt: 200 },
        { orcaSessionId: 'sess-1', paneKey: 'pane-1', state: 'working', updatedAt: 100 },
        { orcaSessionId: 'sess-2', paneKey: 'pane-2', state: 'idle', updatedAt: 50 },
        { orcaSessionId: 'sess-2', paneKey: 'pane-2', state: 'idle', updatedAt: 90 },
      ],
    },
  ] as never
  const agents = deriveAgentsFromWorktrees(worktrees)
  const byId = new Map(agents.map((agent) => [agent.orcaSessionId, agent]))
  assert.equal(byId.get('sess-1')?.state, 'working', 'a working row outranks a newer done row')
  assert.equal(byId.get('sess-1')?.updatedAt, 100, 'updatedAt is carried through for the watchdog')
  assert.equal(byId.get('sess-2')?.updatedAt, 90, 'the fresher idle row wins')
})

test('a Fast Poll unions active chats with the closed history so finished cards do not blink away', () => {
  const fresh = [{ id: 'chat-a', title: 'A', closed: false }]
  const cached = [
    { id: 'chat-a', title: 'A (stale)', closed: true },
    { id: 'chat-b', title: 'B', closed: true },
    { id: 'chat-c', title: 'C', closed: false },
  ]
  const merged = mergeChatsWithClosedHistory(fresh, cached)
  assert.deepEqual(
    merged.map((chat) => `${chat.id}:${chat.closed}`),
    ['chat-a:false', 'chat-b:true'],
    'fresh wins for a shared id; closed history is kept; a stale open row is not resurrected',
  )
})

test('a Fast Poll keeps closed item history but never a stale open item', () => {
  const fresh = [{ uid: 'i-open', title: 'O', status: 'in_progress' }]
  const cached = [
    { uid: 'i-open', title: 'O (stale)', status: 'done' },
    { uid: 'i-done', title: 'D', status: 'done' },
    { uid: 'i-gone', title: 'G', status: 'needs_you' },
  ] as never
  const merged = mergeItemsWithClosedHistory(fresh, cached)
  assert.deepEqual(merged.map((item) => item.uid), ['i-open', 'i-done'], 'fresh open wins; closed history kept; a stale open row is dropped')
})

test('a stale_binding on a closed chat is discovered by the full scan and released silently', async () => {
  const target = state()
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  target.chatsByBot['bot-orch'].push({
    id: 'chat-old',
    title: '旧会话',
    lastActivityAt: NOW - 5000,
    home: false,
    closed: true,
  })
  target.bindings = [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-old', subject: '旧任务' }]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const cycle = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(cycle.ok, true)
    // The full scan reads closed chats, even one `bot chats` would hide from a normal list.
    assert.ok(
      Object.keys(storedWatchdog(worker)).some((id) => id.includes('stale_binding')),
      'the full scan finds the binding that still points at a closed chat',
    )
    // A-class: the stale binding is handled silently and never shows in the drawer.
    assert.equal(
      cycle.watchdog.alerts.some((alert) => alert.subKind === 'stale_binding'),
      false,
      'the A-class stale binding never shows in the drawer',
    )
    const persisted = persistedState(worker) as {
      bindings?: { targetChatId: string; status: string }[]
    }
    assert.equal(
      persisted.bindings?.find((binding) => binding.targetChatId === 'chat-old')?.status,
      'released',
      'the autonomous handler released the binding straight from plugin storage',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a cleanup Fast Poll reads with --all so a chat that just closed is seen as closed', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-pm'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState, 'cleaning', 'the open pending chat keeps the cleanup waiting')
    // The downstream chat closes between polls. A --all-less read would hide it and the cleanup would
    // hang; the cleanup Bot is forced to read with --all, so the closed fact lands this round.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: Date.now() + 5000, home: false, closed: true },
    ]
    await settlePolls(target)
    await runtime()?.refresh()
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.notEqual(
      snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState,
      'cleaning',
      'the just-closed chat is reclaimed instead of hanging in「收尾中」',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a background refresh inside the minimum gap is deferred, not run back-to-back', async () => {
  const target = state()
  const { worker, runtime } = await mount(target, { minRefreshGapMs: 500 })
  try {
    await settle(worker)
    await settlePolls(target)
    const baseline = target.pollCalls
    await runtime()?.refresh()
    assert.equal(target.pollCalls, baseline, 'a non-concurrent background refresh waits out the gap')
    await delay(650)
    assert.equal(target.pollCalls, baseline + 1, 'the deferred refresh runs exactly once after the gap')
  } finally {
    await worker.deactivate()
  }
})

test('a fresh refresh clears a pending cooldown timer so it never double-runs', async () => {
  const target = state()
  const { worker, runtime } = await mount(target, { minRefreshGapMs: 500 })
  try {
    await settle(worker)
    await settlePolls(target)
    const baseline = target.pollCalls
    await runtime()?.refresh()
    assert.equal(target.pollCalls, baseline, 'the background refresh is deferred')
    await runtime()?.refresh(true)
    assert.equal(target.pollCalls, baseline + 1, 'the fresh refresh clears the timer and runs at once')
    await delay(700)
    assert.equal(target.pollCalls, baseline + 1, 'the cleared timer never fires a second run')
  } finally {
    await worker.deactivate()
  }
})

test('disposing the worker clears a pending cooldown timer', async () => {
  const target = state()
  const { worker, runtime } = await mount(target, { minRefreshGapMs: 500 })
  await settle(worker)
  await settlePolls(target)
  const baseline = target.pollCalls
  await runtime()?.refresh()
  assert.equal(target.pollCalls, baseline, 'the background refresh is deferred')
  await worker.deactivate()
  await delay(700)
  assert.equal(target.pollCalls, baseline, 'a disposed worker never runs the deferred refresh')
})

test('a failed `bot list` never caches an empty board for five minutes', async () => {
  const target = state()
  const goodBots = target.bots.map((bot) => ({ ...bot }))
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // The CLI breaks: it returns no bots and reports an error.
    target.bots = []
    target.botListError = 'orca bot list 失败：退出码 1'
    const failed = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(failed.bots.length, goodBots.length, 'the last good list is kept for a degraded render')
    assert.ok(failed.cliError, 'the broken CLI is surfaced, not hidden as「no bots」')

    // Recovery: the CLI works again. A non-fresh poll must retry immediately, not serve a cached [].
    target.bots = goodBots
    target.botListError = null
    await settlePolls(target)
    const recovered = await worker.request('taskflow.getSnapshot', {})
    assert.equal(recovered.bots.length, goodBots.length, 'the next poll is not locked into the failed empty list')
  } finally {
    await worker.deactivate()
  }
})

test('a write pre-check rebuilds instead of answering from a stale SWR snapshot', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    const baseline = target.pollCalls
    await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    assert.ok(target.pollCalls > baseline, 'inspectCleanup awaits a real rebuild (allowStale: false)')
  } finally {
    await worker.deactivate()
  }
})

test('the heartbeat reports the published content signature so a quiet board stays silent', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const beat = await worker.request('taskflow.heartbeat', {})
    assert.equal(beat.ok, true)
    assert.equal(typeof beat.signature, 'string', 'the heartbeat carries the content signature')
    assert.ok((beat.signature ?? '').length > 0)
  } finally {
    await worker.deactivate()
  }
})


/* ------------------------------------------------ project filter: probe budget fairness + cache reuse */

test('the detail budget never lets one multi-dispatch Item starve the other cards', () => {
  const oldLinks = Array.from({ length: 8 }, (_, index) => ({
    kind: 'dispatch' as const,
    ref: `ctx_old_${index}`,
    startedAt: NOW - index * 1000,
  }))
  const itemsByBot: Record<string, RawItem[]> = {
    'bot-orch': [
      { uid: 'item-old', title: '旧卡（8 条历史 dispatch）', status: 'done', chat: { id: 'chat-old' }, links: oldLinks },
      { uid: 'item-a', title: '卡 A', status: 'done', chat: { id: 'chat-a' }, links: [{ kind: 'dispatch', ref: 'ctx_a', startedAt: NOW - 50_000 }] },
      { uid: 'item-b', title: '卡 B', status: 'done', chat: { id: 'chat-b' }, links: [{ kind: 'dispatch', ref: 'ctx_b', startedAt: NOW - 60_000 }] },
    ],
  }
  // The two single-dispatch cards are still on the board (their Items are done but the cards are
  // not reclaimed); the old card is a live board card too.
  const retained = new Set(['chat-old', 'chat-a', 'chat-b'])
  const picked = orderDispatchesForDetails({ itemsByBot, workers: [], retainedSessionChatIds: retained }).slice(0, 12)
  assert.ok(picked.some((id) => id.startsWith('ctx_old_')), 'the old card still gets a probe slot')
  assert.ok(picked.includes('ctx_a'), 'card A gets at least one probe slot')
  assert.ok(picked.includes('ctx_b'), 'card B gets at least one probe slot')
  // The same fairness holds for open Items without any retained hint: every group gets one before
  // any group gets two.
  const openItems = {
    'bot-orch': itemsByBot['bot-orch']!.map((item) => ({ ...item, status: 'in_progress' })),
  }
  const generic = orderDispatchesForDetails({ itemsByBot: openItems, workers: [] }).slice(0, 12)
  assert.ok(generic.includes('ctx_a') && generic.includes('ctx_b'))
  assert.ok(generic.some((id) => id.startsWith('ctx_old_')))
})

test('an already-cached detail is not probed again', () => {
  const itemsByBot: Record<string, RawItem[]> = {
    'bot-orch': [
      {
        uid: 'item-old',
        title: '旧卡',
        status: 'in_progress',
        chat: { id: 'chat-old' },
        links: [
          { kind: 'dispatch', ref: 'ctx_old_0', startedAt: NOW },
          { kind: 'dispatch', ref: 'ctx_old_1', startedAt: NOW - 1000 },
        ],
      },
    ],
  }
  const ordered = orderDispatchesForDetails({ itemsByBot, workers: [], cachedDispatchIds: new Set(['ctx_old_0']) })
  assert.ok(!ordered.includes('ctx_old_0'), 'a cached dispatch is never spent on again')
  assert.ok(ordered.includes('ctx_old_1'), 'the uncached attempt is still probed')
})

test('a settled detail cached for a dropped dispatch keeps its project without another probe', async () => {
  const target = state()
  const repoUuid = '11111111-1111-4111-8111-111111111111'
  const deleted = '/repos/RepoAlpha/.worktrees/wt-feature-a'
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_dropped', startedAt: NOW - 9000 }],
    },
  ]
  target.itemsByBot['bot-pm'] = []
  target.worktrees = [
    { worktreeId: `${repoUuid}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', branch: 'main', isMainWorktree: true },
    { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
  ]
  target.workers = [
    {
      dispatchId: 'ctx_dropped',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: '',
      startedAt: NOW - 9000,
      terminal: 'term-dropped',
    },
  ]
  target.workerDetails = {
    ctx_dropped: {
      dispatch: { status: 'succeeded', completedAt: new Date(NOW - 8000).toISOString() },
      projection: { workspace: { id: `${repoUuid}::${deleted}` } },
    },
  }
  target.probes = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    const first = snapshot.cards.find((card) => card.cardId === 'chat-root')
    assert.deepEqual(first?.projects, ['RepoAlpha'], 'the first refresh attributes the deleted sub-worktree')
    assert.ok(target.shows.includes('ctx_dropped'), 'the first refresh probed the dispatch once')

    // The dispatch falls out of the worker-list 100-row window: no raw row, no fresh detail.
    target.shows = []
    target.workers = []
    target.workerDetails = {}
    await worker.request('taskflow.getSnapshot', { refresh: true })
    snapshot = await worker.request('taskflow.getSnapshot', {})
    const second = snapshot.cards.find((card) => card.cardId === 'chat-root')
    assert.deepEqual(
      second?.projects,
      ['RepoAlpha'],
      'the cached settled detail keeps the project after the dispatch leaves worker-list',
    )
    assert.ok(
      !target.shows.includes('ctx_dropped'),
      'the cached detail is reused at zero extra CLI cost',
    )
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------ round-2 review: starvation, cache, cold start, ghost probes */

test('a card with 14 historical dispatches still yields the budget to another card', () => {
  const manyLinks = Array.from({ length: 14 }, (_, index) => ({
    kind: 'dispatch' as const,
    ref: `ctx_many_${index}`,
    startedAt: NOW - index * 100,
  }))
  const itemsByBot: Record<string, RawItem[]> = {
    'bot-orch': [
      { uid: 'item-many', title: '多 dispatch 卡', status: 'in_progress', chat: { id: 'chat-many' }, links: manyLinks },
      {
        uid: 'item-single',
        title: '单 dispatch 卡',
        status: 'in_progress',
        chat: { id: 'chat-single' },
        links: [{ kind: 'dispatch', ref: 'ctx_single', startedAt: NOW - 50_000 }],
      },
    ],
  }
  const picked = orderDispatchesForDetails({ itemsByBot, workers: [] }).slice(0, 12)
  assert.ok(picked.includes('ctx_single'), 'the single-dispatch card gets a slot')
  const fromMany = picked.filter((id) => id.startsWith('ctx_many_'))
  assert.ok(fromMany.length > 0, 'the multi-dispatch card still gets slots')
  assert.ok(fromMany.length < 12, 'the multi-dispatch card never eats the whole budget')
})

test('a later round rotates in cards that had no cached detail', () => {
  const itemsByBot: Record<string, RawItem[]> = {
    'bot-orch': Array.from({ length: 14 }, (_, index) => ({
      uid: `item-${index}`,
      title: `卡 ${index}`,
      status: 'in_progress',
      chat: { id: `chat-${index}` },
      links: [{ kind: 'dispatch', ref: `ctx_${index}`, startedAt: NOW - index * 1000 }],
    })),
  }
  const round1 = orderDispatchesForDetails({ itemsByBot, workers: [] }).slice(0, 12)
  assert.deepEqual(round1, Array.from({ length: 12 }, (_, index) => `ctx_${index}`))
  const round2 = orderDispatchesForDetails({ itemsByBot, workers: [], cachedDispatchIds: new Set(round1) }).slice(0, 12)
  assert.ok(round2.includes('ctx_12') && round2.includes('ctx_13'), 'the two starved cards rotate in')
})

test('one session with several Items cannot hog the first round', () => {
  const itemsByBot: Record<string, RawItem[]> = {
    'bot-orch': [
      { uid: 'i1', title: 'a', status: 'in_progress', chat: { id: 'chat-multi' }, links: [{ kind: 'dispatch', ref: 'ctx_m1', startedAt: NOW }] },
      { uid: 'i2', title: 'b', status: 'in_progress', chat: { id: 'chat-multi' }, links: [{ kind: 'dispatch', ref: 'ctx_m2', startedAt: NOW - 1000 }] },
      { uid: 'i3', title: 'c', status: 'in_progress', chat: { id: 'chat-multi' }, links: [{ kind: 'dispatch', ref: 'ctx_m3', startedAt: NOW - 2000 }] },
      { uid: 'i4', title: 'd', status: 'in_progress', chat: { id: 'chat-single' }, links: [{ kind: 'dispatch', ref: 'ctx_s', startedAt: NOW - 3000 }] },
    ],
  }
  const picked = orderDispatchesForDetails({ itemsByBot, workers: [] })
  assert.deepEqual(picked.slice(0, 2).sort(), ['ctx_m1', 'ctx_s'], 'each session gets one before the multi-Item one repeats')
})

test('the settled-detail cache evicts oldest inactive entries and never wipes active cards', () => {
  const cache = new Map<string, RawWorkerShow>()
  for (let index = 0; index < 8; index += 1) cache.set(`ctx_${index}`, { dispatch: { status: 'succeeded' } })
  evictWorkerDetailCache(cache, new Set(['ctx_6', 'ctx_7']), 4)
  assert.equal(cache.size, 4)
  assert.ok(cache.has('ctx_6') && cache.has('ctx_7'), 'the active cards survive eviction')

  const onlyActive = new Map<string, RawWorkerShow>()
  for (let index = 0; index < 6; index += 1) onlyActive.set(`ctx_${index}`, {})
  evictWorkerDetailCache(onlyActive, new Set(onlyActive.keys()), 3)
  assert.equal(onlyActive.size, 6, 'a cache of only active cards is never wiped')
})

test('a cold start with an active binding probes its done Item before 14 historical done Items', async () => {
  const target = state()
  target.itemsByBot['bot-orch'] = [
    { uid: 'item-root', title: '根', status: 'in_progress', chat: { id: 'chat-root' }, links: [] },
  ]
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-bound',
      title: '绑定下游 done',
      status: 'done',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_bound', startedAt: NOW - 5000 }],
    },
    ...Array.from({ length: 14 }, (_, index) => ({
      uid: `item-hist-${index}`,
      title: `历史 ${index}`,
      status: 'done' as const,
      chat: { id: `chat-hist-${index}` },
      links: [{ kind: 'dispatch', ref: `ctx_hist_${index}`, startedAt: NOW - 10_000 - index }],
    })),
  ]
  target.chatsByBot['bot-pm'] = [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }]
  target.bindings = [{ sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'PM', status: 'working' }]
  target.workers = []
  target.workerDetails = {}
  target.probes = {}
  // Seed the orchestrator before the very first poll, so the cold-start path reads the bindings.
  const { worker } = await mount(target, { host: mockHost({ settings: { orchestratorBot: 'Orch' } }) })
  try {
    await settle(worker)
    assert.ok(target.shows.includes('ctx_bound'), 'the bound session is probed on the very first cold poll')
    assert.ok(
      !target.shows.some((id) => id.startsWith('ctx_hist_')),
      'closed history that is not on the board is never swept in the background',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a deleted sub-worktree restored from a cached detail is never probed again', async () => {
  const target = state()
  const repoUuid = '11111111-1111-4111-8111-111111111111'
  const deleted = '/repo/RepoAlpha/.worktrees/wt-feature-a'
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_del', startedAt: NOW - 9000 }],
    },
  ]
  target.worktrees = [
    { worktreeId: `${repoUuid}::/repo/RepoAlpha`, path: '/repo/RepoAlpha', repo: 'RepoAlpha', branch: 'main', isMainWorktree: true },
    { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
  ]
  target.workers = [
    {
      dispatchId: 'ctx_del',
      state: 'working',
      liveness: 'live',
      agent: 'pi',
      workspace: `${repoUuid}::${deleted}`,
      startedAt: NOW - 9000,
      terminal: 'term-del',
    },
  ]
  target.workerDetails = { ctx_del: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-root' }] } } }
  target.probes = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(
      snapshot.cards.find((card) => card.cardId === 'chat-root')?.projects,
      ['RepoAlpha'],
      'the deleted sub-worktree still names its project',
    )
    assert.ok(
      !target.probedPaths.includes(deleted),
      'a deleted ghost path is never handed to git status again',
    )
  } finally {
    await worker.deactivate()
  }
})

test('two consecutive Full Scans keep a dropped dispatch\'s settled detail (no cache-deletion regression)', async () => {
  const target = state()
  const repoUuid = '11111111-1111-4111-8111-111111111111'
  const deleted = '/repos/RepoAlpha/.worktrees/wt-feature-a'
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_dropped', startedAt: NOW - 9000 }],
    },
  ]
  target.itemsByBot['bot-pm'] = []
  target.worktrees = [
    { worktreeId: `${repoUuid}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', branch: 'main', isMainWorktree: true },
    { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
  ]
  target.workers = [
    {
      dispatchId: 'ctx_dropped',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: '',
      startedAt: NOW - 9000,
      terminal: 'term-dropped',
    },
  ]
  target.workerDetails = {
    ctx_dropped: {
      dispatch: { status: 'succeeded', completedAt: new Date(NOW - 8000).toISOString() },
      projection: { workspace: { id: `${repoUuid}::${deleted}` } },
    },
  }
  target.probes = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // The dispatch falls out of the worker-list window but its Item still links it.
    target.shows = []
    target.workers = []
    target.workerDetails = {}
    // Two consecutive Full Scans: the second must still find the settled cache the first one used.
    // `evictWorkerDetailCache` protects every `linkedDispatchIds` entry (0.5.7 project filter relies
    // on it); a second full-scan prune must not delete it again.
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.deepEqual(card?.projects, ['RepoAlpha'], 'the settled detail survives two Full Scans')
    assert.ok(
      !target.shows.includes('ctx_dropped'),
      'the surviving cache is reused, so the second Full Scan issues no worker-show probe',
    )
  } finally {
    await worker.deactivate()
  }
})

// --- 1A/2A/A2/A3/A4: worktree boundary guards -------------------------------------------------

test('a clean child worktree auto-triggers the two-stage closeout instead of the 2A dialog', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false, 'no tier/confirm dialog: the drag goes straight to two-stage')
    assert.equal(answer.inspection?.isClean, true)
    assert.deepEqual(
      (answer.inspection?.cleanChildWorktrees ?? []).map((worktree) => worktree.path),
      ['/repo/.worktrees/pm'],
    )
    // A child worktree's presence is a closeout residual: delegate to the closeout bot (tier B here)
    // instead of asking the person to pick, and never run the bare session cascade.
    assert.equal(target.handoffs.length, 1, 'one closeout request is sent, no modal')
    assert.match(target.handoffs[0]?.subject ?? '', /closeout:B/)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'closing_out')
  } finally {
    await worker.deactivate()
  }
})

test('dragging a dirty residual card auto-starts the two-stage closeout (no tier dialog)', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 1,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', closeoutBot: 'Closeout' })
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false, 'no multi-tier dialog and no confirm step')
    const closeout = target.handoffs.find((handoff) => (handoff.subject ?? '').includes('[task-flow:closeout'))
    assert.ok(closeout, 'the residual drag sends a closeout request instead of a bare cascade')
    assert.match(closeout!.subject, /closeout:B/, 'a child worktree auto-computes tier B')
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'closing_out', 'stage 1 (closing_out) starts automatically')
  } finally {
    await worker.deactivate()
  }
})

test('a worktree still listed by worktree ps but gone from disk is pruned and never blocks', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // `worktree ps` still lists /repo/.worktrees/pm, but the folder is gone from disk (ENOENT).
  const { worker } = await mount(target, {
    pathPresence: (path) => (path === '/repo/.worktrees/pm' ? 'absent' : 'present'),
  })
  try {
    await settle(worker)
    const inspection = await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    assert.equal(
      inspection.worktrees.some((worktree) => worktree.path === '/repo/.worktrees/pm'),
      false,
      'a stale cache entry is still treated as the ghost it is',
    )
    assert.equal(inspection.isClean, true, 'the ghost never blocks the closeout')
  } finally {
    await worker.deactivate()
  }
})

test('a non-Git folder project passes the closeout instead of blocking on a fake dirty state', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: false,
    branch: null,
    hasUpstream: false,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false, 'a non-Git folder has no Git changes to protect')
    assert.equal(answer.lane, 'done')
  } finally {
    await worker.deactivate()
  }
})

test("inspectCleanup probes every one of a card's live worktrees, beyond the board cap of 24", async () => {
  const target = state()
  // Keep the base ctx_pm worker (workspace wt-pm) so chat-pm stays connected; add 29 more worktrees
  // and workers on top, for 30 live worktrees on one card — more than the board's 24 probe budget.
  const capPaths = Array.from({ length: 29 }, (_, index) => `/repo/.worktrees/cap-${index}`)
  target.worktrees = [
    ...target.worktrees,
    ...capPaths.map((path, index) => ({ worktreeId: `wt-cap-${index}`, path, repo: 'repo', branch: `feat/cap-${index}`, agents: [] })),
  ]
  const capDispatches = capPaths.map((_, index) => `ctx_cap_${index}`)
  target.workers = [
    ...target.workers,
    ...capPaths.map((path, index) => ({
      dispatchId: capDispatches[index]!,
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: `wt-cap-${index}::${path}`,
      startedAt: NOW - 1000,
      terminal: `term-cap-${index}`,
      terminalState: 'active',
    })),
  ]
  target.workerDetails = {
    ...target.workerDetails,
    ...Object.fromEntries(
      capDispatches.map((dispatchId) => [dispatchId, { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }]),
    ),
  }
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: capDispatches.map((ref) => ({ kind: 'dispatch', ref })),
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const inspection = await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    const capPathsSeen = inspection.worktrees.map((worktree) => worktree.path).filter((path) => path.includes('/cap-'))
    assert.equal(capPathsSeen.length, 29, 'every extra worktree is inspected, never truncated to the board cap')
    assert.ok(inspection.worktrees.length >= 30, 'all thirty live worktrees reach the target-card inspection')
  } finally {
    await worker.deactivate()
  }
})

// --- P2-1: a closing_out recheck probes every worktree, beyond the board cap of 24 ---------------

test('a closing_out recheck probes every worktree of a >24-worktree card, tail included', async () => {
  const target = state()
  const capPaths = Array.from({ length: 29 }, (_, index) => `/repo/.worktrees/cap-${index}`)
  target.worktrees = [
    ...target.worktrees,
    ...capPaths.map((path, index) => ({ worktreeId: `wt-cap-${index}`, path, repo: 'repo', branch: `feat/cap-${index}`, agents: [] })),
  ]
  const capDispatches = capPaths.map((_, index) => `ctx_cap_${index}`)
  target.workers = [
    ...target.workers,
    ...capPaths.map((path, index) => ({
      dispatchId: capDispatches[index]!,
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: `wt-cap-${index}::${path}`,
      startedAt: NOW - 1000,
      terminal: `term-cap-${index}`,
      terminalState: 'active',
    })),
  ]
  target.workerDetails = {
    ...target.workerDetails,
    ...Object.fromEntries(
      capDispatches.map((dispatchId) => [dispatchId, { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }]),
    ),
  }
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: capDispatches.map((ref) => ({ kind: 'dispatch', ref })),
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    // The tail worktree (the 30th) reports dirt after the closeout bot replies.
    const tail = '/repo/.worktrees/cap-28'
    target.probes[tail] = {
      path: tail,
      isRepo: true,
      branch: 'feat/cap-28',
      hasUpstream: true,
      aheadCount: 0,
      isDirty: true,
      changedFiles: [{ code: 'M', path: 'src/tail.ts' }],
    }
    target.chatsByBot['bot-closeout'] = [
      { id: 'chat-closeout', title: '收尾', lastActivityAt: Date.now() + 5000, lastSaid: '已处理', home: false, closed: false },
    ]
    let cleanupState = 'closing_out'
    for (let attempt = 0; attempt < 40 && cleanupState === 'closing_out'; attempt += 1) {
      await delay(25)
      const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
      cleanupState = snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState ?? ''
    }
    assert.equal(cleanupState, 'blocked', 'the dirty tail worktree blocks after the recheck')
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const message = snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupMessage ?? ''
    assert.match(message, /cap-28/, 'the tail worktree is probed, never truncated at 24')
    assert.match(message, /未提交改动/)
    assert.doesNotMatch(message, /没有 Git 探测结果/, 'no worktree is left unprobed')
  } finally {
    await worker.deactivate()
  }
})

// --- board project auto-hide (showBoardProjectInSidebar) --------------------------------------

/** The board's own folder under a throw-away ORCA_USER_DATA_PATH. */
function boardFolderOf(root: string): string {
  return join(pluginDataDir({ ORCA_USER_DATA_PATH: root }), BOARD_FOLDER_NAME)
}

/** Waits until `predicate` holds, polling briefly, so a fire-and-forget sync can be observed. */
async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return
    await delay(10)
  }
  throw new Error(`timed out waiting for ${label}`)
}

const setHiddenCalls = (host: MockHost): { projectId: string; hidden: boolean }[] =>
  host.callsOf('project.setHidden') as { projectId: string; hidden: boolean }[]

test('first install hides the newly registered board project (default showBoardProjectInSidebar=false)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-register-'))
  try {
    const folder = boardFolderOf(root)
    const target = state()
    // Before the CLI registers the folder there is no board workspace; once it opens the editor the
    // workspace appears — exactly the beat the poll must wait out.
    const host = mockHost({
      results: {
        'workspace.list': () =>
          target.editors.length > 0
            ? {
                workspaces: [
                  { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
                ],
                truncated: false,
              }
            : { workspaces: [], truncated: false },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'project.setHidden after first registration')
      assert.equal(target.editors.length, 1, 'the CLI registered the board folder')
      const calls = setHiddenCalls(host)
      assert.equal(calls.length, 1, 'hidden exactly once, never twice')
      assert.deepEqual(calls[0], { projectId: 'proj-tf', hidden: true })
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an existing board workspace is hidden on startup, and a re-open does not call setHidden again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-existing-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'startup auto-hide')
      assert.deepEqual(setHiddenCalls(host), [{ projectId: 'proj-tf', hidden: true }])
      const answer = (await worker.command('taskFlow.openBoard')) as string
      assert.match(answer, /已打开全宽看板/)
      await delay(60)
      assert.equal(setHiddenCalls(host).length, 1, 'the in-memory cache skipped the redundant setHidden on re-open')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('toggling showBoardProjectInSidebar applies the change immediately (false→true→false)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-toggle-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'startup hide (hidden:true)')
      await worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: true })
      await waitUntil(() => setHiddenCalls(host).some((call) => call.hidden === false), 'show project (hidden:false)')
      await worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: false })
      await waitUntil(
        () => setHiddenCalls(host).length >= 3 && setHiddenCalls(host).at(-1)?.hidden === true,
        'hide project again (hidden:true)',
      )
      assert.deepEqual(
        setHiddenCalls(host).map((call) => call.hidden),
        [true, false, true],
        'one setHidden per state, no duplicates from the settings event echo',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failing project.setHidden is logged and never blocks opening the board', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-fail-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'project.setHidden': () => {
          throw hostError('action_failed', 'hide refused')
        },
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => worker.logs.some((line) => line.includes('project.setHidden')), 'the setHidden failure is logged')
      const answer = (await worker.command('taskFlow.openBoard')) as string
      assert.match(answer, /已打开全宽看板/, 'the board still opens when hiding fails')
      assert.equal(target.editors.length, 0, 'the native fast path opened it without the CLI')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- board project auto-hide: review round 1 edge cases ---------------------------------------

/** Change a setting as a person would in Orca's own Settings: a store write + onDidChange, no saveSettings. */
async function setSettingExternally(host: MockHost, key: string, value: unknown): Promise<void> {
  const worker = (host as unknown as { worker: { call: (method: string, params: unknown) => Promise<unknown> } })
    .worker
  await worker.call('settings.set', { key, value })
}

test('a setting flipped while the first-install poll is still running wins (live read, no stale snapshot)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-live-'))
  try {
    const folder = boardFolderOf(root)
    const target = state()
    let reveal = false
    const host = mockHost({
      results: {
        'workspace.list': () =>
          reveal && target.editors.length > 0
            ? {
                workspaces: [
                  { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
                ],
                truncated: false,
              }
            : { workspaces: [], truncated: false },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await waitUntil(() => target.editors.length > 0, 'the CLI registers the board folder')
      // Flip the setting DURING the poll, after the workspace row is still hidden from it.
      await worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: true })
      reveal = true
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'the late poll hides the project')
      assert.deepEqual(
        setHiddenCalls(host).map((call) => call.hidden),
        [false],
        'the live setting is read when the project appears: hidden:false, never the stale hidden:true',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rapid overlapping toggles serialize and converge to the newest target', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-serial-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    let inFlight = 0
    let maxInFlight = 0
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        // Slow enough that the second toggle lands while the first RPC is still in flight.
        'project.setHidden': async (params: { projectId: string; hidden: boolean }) => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await delay(30)
          inFlight -= 1
          return { hostId: 'local', hidden: params.hidden }
        },
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'startup hide')
      // false (startup) → true (p1) → false (p2): the newest target is hidden:true.
      const p1 = worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: true })
      await delay(10)
      const p2 = worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: false })
      await Promise.all([p1, p2])
      await waitUntil(() => inFlight === 0, 'all setHidden RPCs settle')
      await delay(80)
      const calls = setHiddenCalls(host)
      assert.equal(maxInFlight, 1, 'RPCs for one project never overlap')
      assert.equal(calls.at(-1)?.hidden, true, 'final hidden:true (the newest setting is false)')
      assert.equal(host.data().settings.showBoardProjectInSidebar, false, 'the authoritative setting is false')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('workspace.list failing falls back to project.list, matching only a local folder project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-fallback-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': () => {
          throw hostError('action_failed', 'workspace list unavailable')
        },
        'project.list': {
          projects: [
            // Same path, but a remote host copy must be ignored...
            { id: 'remote-tf', name: 'Task Flow', kind: 'folder', hostId: 'ssh:remote', path: folder },
            // ...and a local Git project that happens to share the path must be ignored too.
            { id: 'local-git-tf', name: 'Task Flow', kind: 'git', hostId: 'local', path: folder },
            { id: 'proj-tf', name: 'Task Flow', kind: 'folder', hostId: 'local', path: folder },
          ],
          truncated: false,
        },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'the project.list fallback hides the local folder')
      assert.deepEqual(setHiddenCalls(host).at(-1), { projectId: 'proj-tf', hidden: true })
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a host without project.setHidden is skipped safely (never hides, never throws)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-unsupported-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    // The mock worker facade's host.has is fixed by the registry, so wrap the real `orca` and make it
    // report an older host that predates `project.setHidden`.
    let runtime: WorkerRuntime | null = null
    const module = {
      default: (orca: OrcaWorkerApi) => {
        const wrapped = {
          ...orca,
          host: {
            ...orca.host,
            has: (method: string) => (method === 'project.setHidden' ? false : orca.host.has(method)),
          },
        } as OrcaWorkerApi
        runtime = createWorkerRuntime(wrapped, {
          cli: fakeCli(state()),
          now: () => Date.now(),
          profileStateDbPath: null,
          env: { ORCA_USER_DATA_PATH: root },
        })
      },
      deactivate: () => runtime?.dispose(),
    }
    const worker = await mountWorker(module, { host })
    try {
      await settle(worker)
      await delay(100)
      assert.equal(setHiddenCalls(host).length, 0, 'no setHidden call on an unsupported host')
      assert.ok(await worker.request('taskflow.getSnapshot', {}), 'the worker still serves snapshots')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('project.setHidden failing once is retried and then succeeds (state not poisoned)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-retry-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    let attempts = 0
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => {
          attempts += 1
          if (attempts === 1) throw hostError('action_failed', 'transient hide failure')
          return { hostId: 'local', hidden: params.hidden }
        },
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'the first (failing) attempt')
      await worker.command('taskFlow.openBoard')
      await waitUntil(() => setHiddenCalls(host).length >= 2, 'the retry after failure succeeds')
      assert.equal(setHiddenCalls(host).length, 2)
      // A third sync after success is deduped (lastApplied is remembered only on success).
      await worker.command('taskFlow.openBoard')
      await delay(80)
      assert.equal(setHiddenCalls(host).length, 2, 'no redundant call once applied')
      assert.deepEqual(setHiddenCalls(host).at(-1), { projectId: 'proj-tf', hidden: true })
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an external Settings change (onDidChange) re-syncs the sidebar visibility', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-external-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'startup hide')
      await setSettingExternally(host, 'showBoardProjectInSidebar', true)
      await waitUntil(() => setHiddenCalls(host).some((call) => call.hidden === false), 'external toggle shows the project')
      assert.deepEqual(setHiddenCalls(host).map((call) => call.hidden), [true, false])
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose() clears the first-install poll timer so it stops probing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-dispose-'))
  try {
    const target = state()
    const host = mockHost({
      results: {
        // The workspace never appears, so the poll keeps waiting between attempts.
        'workspace.list': { workspaces: [], truncated: false },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    await waitUntil(() => target.editors.length > 0, 'the CLI registers the board folder')
    await delay(120) // let the poll run an attempt or two
    await worker.deactivate()
    await delay(60) // allow any in-flight probe to finish
    const settledCalls = host.callsOf('workspace.list').length
    await delay(450) // longer than one 200ms poll interval
    assert.equal(host.callsOf('workspace.list').length, settledCalls, 'no further polls after dispose')
    assert.equal(setHiddenCalls(host).length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- board project auto-hide: review round 2 regressions --------------------------------------

test('a same-value dedupe must not pin the flush promise (later toggles still fire)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-p0-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'project.setHidden': (params: { projectId: string; hidden: boolean }) => ({ hostId: 'local', hidden: params.hidden }),
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'startup hide (hidden:true)')
      // openBoard hits the SAME target → the dedupe branch that used to leak the flush promise.
      await worker.command('taskFlow.openBoard')
      await delay(40)
      // If the flush promise were pinned, this toggle would be swallowed and never emit hidden:false.
      await worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: true })
      await waitUntil(() => setHiddenCalls(host).some((call) => call.hidden === false), 'show project (hidden:false)')
      await worker.request('taskflow.saveSettings', { showBoardProjectInSidebar: false })
      await waitUntil(
        () => setHiddenCalls(host).length >= 3 && setHiddenCalls(host).at(-1)?.hidden === true,
        'hide project again (hidden:true)',
      )
      assert.deepEqual(
        setHiddenCalls(host).map((call) => call.hidden),
        [true, false, true],
        'after a same-value dedupe, later toggles still reach project.setHidden in order',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failed setHidden keeps flushing when a newer target arrives during the in-flight RPC', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-catch-'))
  try {
    const key = await storageKeyOf()
    const folder = boardFolderOf(root)
    let attempts = 0
    const host = mockHost({
      storage: { [key]: { cards: {}, watchdog: {}, todos: [], onboardingOpened: true } },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-board', kind: 'folder', name: 'Task Flow', path: folder, projectId: 'proj-tf', branch: null, hostId: 'local' },
          ],
          truncated: false,
        },
        // The first RPC is slow and fails; a newer target lands while it is still in flight.
        'project.setHidden': async (params: { projectId: string; hidden: boolean }) => {
          attempts += 1
          const n = attempts
          await delay(120)
          if (n === 1) throw hostError('action_failed', 'transient hide failure')
          return { hostId: 'local', hidden: params.hidden }
        },
      },
    })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      await waitUntil(() => setHiddenCalls(host).length >= 1, 'the slow first (failing) RPC is in flight')
      // Flip to showing the project while the failing hidden:true RPC is still running.
      await setSettingExternally(host, 'showBoardProjectInSidebar', true)
      await waitUntil(() => setHiddenCalls(host).length >= 2, 'the newest target is flushed after the failure')
      await waitUntil(() => setHiddenCalls(host).at(-1)?.hidden === false, 'final applied hidden:false')
      assert.deepEqual(
        setHiddenCalls(host).map((call) => call.hidden),
        [true, false],
        'the failed hidden:true was followed by the newest hidden:false, not swallowed',
      )
      assert.equal(host.data().settings.showBoardProjectInSidebar, true, 'the newest setting is authoritative')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('opening the board against an ancestor folder workspace never hides its project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-vis-ancestor-'))
  try {
    const key = await storageKeyOf()
    const dataDir = pluginDataDir({ ORCA_USER_DATA_PATH: root })
    const host = onboardedHost(key)
    // The registered folder is the plugin data dir (an ANCESTOR of the board file) and it carries a
    // projectId: opening the board there must not hide that ancestor project.
    host.respond('workspace.list', {
      workspaces: [
        { id: 'ws-ancestor', kind: 'folder', name: 'data', path: dataDir, projectId: 'ancestor-proj', branch: null, hostId: 'local' },
      ],
      truncated: false,
    })
    host.respond('workspace.open', { opened: true })
    host.respond('editor.open', { opened: true })
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      const answer = (await worker.command('taskFlow.openBoard')) as string
      assert.match(answer, /已打开全宽看板/)
      const edits = host.callsOf('editor.open') as { path?: string }[]
      assert.equal(edits.at(-1)?.path, 'Task Flow/board.taskflow', 'opened by its relative path inside the ancestor workspace')
      await delay(80)
      assert.equal(
        setHiddenCalls(host).length,
        0,
        'an ancestor folder workspace project is never hidden (only the exact board-folder project is)',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/* ------------------------------------------------------------------ 0.5.11: delivery backoff */

test('a permanent session-unreachable delivery error is told apart from a transient one', () => {
  assert.equal(
    isPermanentDeliveryFailure(
      'session_caller_not_live: Agent session chat-dead has ended: its chat was closed. No message was sent.',
    ),
    true,
  )
  assert.equal(isPermanentDeliveryFailure('the chat was closed before the message was sent'), true)
  assert.equal(isPermanentDeliveryFailure('no_active_sender_terminal: Could not determine the calling terminal'), false)
  assert.equal(isPermanentDeliveryFailure('command timed out after 30000ms'), false)
  assert.equal(isPermanentDeliveryFailure(''), false)
})

test('a permanently unreachable target is cooled down, never re-mailed every cycle', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.handoffError =
    'session_caller_not_live: Agent session chat-dead has ended: its chat was closed. No message was sent.'
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(first.ok, true)
    assert.equal(target.handoffs.length, 1)
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number; lastDispatchedAt?: number }>
    }
    const alertId = Object.keys(persisted.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)
    assert.equal(persisted.watchdog?.[alertId]?.attempts, 1, 'a permanent failure is still an attempt')
    assert.equal(
      typeof persisted.watchdog?.[alertId]?.lastDispatchedAt,
      'number',
      'and it starts the 15 minute cooldown',
    )

    // Five minutes later the same dead target must not be mailed again.
    clock.value += 5 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1, 'the cooldown keeps a dead target from being re-mailed')
    assert.ok(
      worker.logs.some((line) => line.includes('目标不可达')),
      'the permanent failure is reported once with its real reason',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a transient CLI failure never wipes the persisted watchdog history', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts[0]?.id ?? ''
    assert.ok(alertId.length > 0)
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId })

    // A broken CLI path: `botList` reports an error and one bot's item list fails. Neither is an
    // answer, so the persisted「忽略 24h」must survive this refresh untouched.
    target.botListError = 'command not found: orca'
    target.itemsFailBots = ['bot-pm']
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { ignoredUntil?: number }>
    }
    assert.ok(
      persisted.watchdog?.[alertId]?.ignoredUntil !== undefined,
      'the 24 hour ignore survives a transient CLI failure',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a global finding escalates to the orchestrator home, never an arbitrary business chat', async () => {
  const target = state()
  target.bots = [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }]
  target.chatsByBot = { 'bot-orch': [] }
  target.itemsByBot = { 'bot-orch': [] }
  target.workByBot = {}
  target.worktrees = [
    { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
  ]
  target.workers = [unverifiableWorker()]
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    await worker.request('taskflow.runWatchdogNow', {})
    const escalation = target.handoffs.find((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:escalate]'),
    )
    assert.ok(escalation, 'the global red-line finding escalates once')
    assert.equal(escalation?.chat, undefined, 'no --chat: the orchestrator home decides, not a stale chat')
    assert.equal(escalation?.bot, 'Orch')
  } finally {
    await worker.deactivate()
  }
})

test('the watchdog never re-reports a chat the cleanup already reclaimed', async () => {
  // The main case: the closeout state machine reclaimed a non-closed downstream chat (Condition B),
  // and the very next watchdog cycle used to fire two useless cleanups and trip the breaker.
  const target = state()
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    // The orchestrator's own chat is open in its home folder, so it stays a live root either way.
    const home = target.worktrees.find((worktree) => worktree.botHome === true)
    assert.ok(home)
    home.agents = [{ orcaSessionId: 'chat-root' }]
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    // The downstream chat goes quiet but Orca keeps `closed: false` — exactly what really happens.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const reclaimed = await worker.request('taskflow.getSnapshot', {})
    assert.equal(reclaimed.cards[0]?.cleanupState, 'reclaimed')
    const handedOff = target.handoffs.length

    clock.value += 6 * 60_000
    const cycle = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(cycle.ok, true)
    assert.equal(target.handoffs.length, handedOff, 'no cleanup nudge is mailed for a reclaimed chat')
    assert.deepEqual(
      cycle.watchdog.alerts.filter((alert) => alert.subKind === 'orphan_downstream_chat'),
      [],
    )
    assert.equal(worker.host.callsOf('notifications.show').length, 0, 'no red line, no breaker, no notification')
  } finally {
    await worker.deactivate()
  }
})

/* --------------------------------------------------- 0.5.11 round 2: review fixes */

test('a transient delivery error keeps the old retry semantics, a session-unreachable one does not', () => {
  assert.equal(isPermanentDeliveryFailure('no_active_sender_terminal: Could not determine the calling terminal'), false)
  assert.equal(isPermanentDeliveryFailure('worker stream has ended unexpectedly'), false, 'a bare「has ended」is not a closed chat')
  assert.equal(isPermanentDeliveryFailure('Agent session chat-dead has ended: its chat was closed.'), true)
  assert.equal(isPermanentDeliveryFailure('session_caller_not_live: no message sent'), true)
})

test('a permanently refused nudge is counted, cooled down, then trips the breaker onto an available target', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // A planned keepalive Item, so advancing the clock cannot trip the (unrelated) ghost red line.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.handoffError = 'session_caller_not_live: Agent session chat-dead has ended: its chat was closed. No message was sent.'
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
    const persisted = () => {
      const storage = persistedState(worker) as {
        watchdog?: Record<string, { attempts?: number; lastDispatchedAt?: number }>
      }
      return { storage, alertId: Object.keys(storage.watchdog ?? {})[0] ?? '' }
    }
    const first = persisted()
    assert.equal(first.storage.watchdog?.[first.alertId]?.attempts, 1)
    const dispatchedAt = first.storage.watchdog?.[first.alertId]?.lastDispatchedAt

    clock.value += 5 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1, 'the cooldown keeps a dead target from being re-mailed')

    clock.value += 11 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 2, 'the second attempt is spent after the cooldown')
    const second = persisted()
    assert.equal(second.storage.watchdog?.[second.alertId]?.attempts, 2)
    assert.notEqual(second.storage.watchdog?.[second.alertId]?.lastDispatchedAt, dispatchedAt)

    // The target is reachable again: the breaker escalates to the orchestrator home, not the closed root.
    target.handoffError = null
    clock.value += 16 * 60_000
    const broken = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(broken.ok, true)
    assert.equal(target.handoffs.length, 3)
    const escalation = target.handoffs[2]
    assert.match(escalation?.subject ?? '', /\[task-flow:escalate\]/)
    assert.equal(escalation?.chat, undefined, 'the closed root chat is never the escalation target')
    assert.equal(
      broken.watchdog.alerts.find((alert) => alert.status === 'circuit_broken') !== undefined,
      true,
      'the breaker surfaces once it really landed',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a refused escalation never locks the finding: the stamp survives only a real delivery', async () => {
  const target = state()
  target.bots = [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }]
  target.chatsByBot = { 'bot-orch': [] }
  target.itemsByBot = { 'bot-orch': [] }
  target.workByBot = {}
  target.worktrees = [
    { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
  ]
  target.workers = [unverifiableWorker()]
  target.workerDetails = {}
  target.handoffError = 'session_caller_not_live: Agent session chat-dead has ended: its chat was closed. No message was sent.'
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogAutoDelegate: false })
    const refused = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
    const persisted = () => {
      const storage = persistedState(worker) as {
        watchdog?: Record<string, { escalatedAt?: number; lastDispatchedAt?: number }>
      }
      return { storage, alertId: Object.keys(storage.watchdog ?? {})[0] ?? '' }
    }
    const failed = persisted()
    assert.equal(failed.storage.watchdog?.[failed.alertId]?.escalatedAt, undefined, 'nothing is stamped for an undelivered escalation')
    assert.equal(typeof failed.storage.watchdog?.[failed.alertId]?.lastDispatchedAt, 'number', 'the cooldown starts instead')
    assert.equal(
      refused.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.status,
      'open',
      'a refused red line is honestly still pending',
    )
    assert.equal(worker.host.callsOf('notifications.show').length, 0, 'no paired notification for a mail that never left')

    clock.value += 5 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1, 'the dead target is not re-mailed inside the cooldown')

    // The target is reachable again: once the cooldown has passed the finding escalates for real.
    target.handoffError = null
    clock.value += 11 * 60_000
    const delivered = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 2, 'a real delivery escalates exactly once')
    assert.match(target.handoffs[1]?.subject ?? '', /\[task-flow:escalate\]/)
    const stamped = persisted()
    assert.equal(typeof stamped.storage.watchdog?.[stamped.alertId]?.escalatedAt, 'number')
    assert.equal(
      delivered.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.status,
      'escalated',
    )
    assert.equal(worker.host.callsOf('notifications.show').length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('only a bot item list failure also protects the persisted suppression window', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts[0]?.id ?? ''
    assert.ok(alertId.length > 0)
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId })

    // `botList` stays healthy: only `bot item list` fails for the Bot that owns the alert.
    target.itemsFailBots = ['bot-pm']
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { ignoredUntil?: number }>
    }
    assert.ok(
      persisted.watchdog?.[alertId]?.ignoredUntil !== undefined,
      'an unreadable item list is not an answer, so the 24 hour ignore survives',
    )
  } finally {
    await worker.deactivate()
  }
})

test('cleanup facts attribute a multi-hop follow-up worker so the chat is never reclaimed early', async () => {
  const node = (chatId: string, patch: Partial<SessionNode> = {}): SessionNode => ({
    chatId,
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node('chat-root', { depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node('chat-pm')
  const tree: SessionRelationTree = {
    root,
    nodes: [root, child],
    flowNodes: [],
    driftAlerts: [],
    generatedAt: NOW,
  }
  const facts = await chatCleanupFactsOf({
    tree,
    chatsByBot: { 'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW, closed: false }] },
    itemsByBot: {
      'bot-pm': [
        {
          uid: 'item-pm',
          title: '执行 Item',
          status: 'in_progress',
          chat: { id: 'chat-pm' },
          links: [{ kind: 'dispatch', ref: 'ctx_base' }],
        },
      ],
    },
    workers: [{ dispatchId: 'ctx_live', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 60_000 }],
    workerDetails: {
      ctx_base: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] }, dispatch: { status: 'succeeded' } },
      // A follow-up dispatch that left `worker-list` its predecessor named only by `followUpOf`.
      ctx_live: { worker: { effects: [] }, dispatch: { followUpOf: 'ctx_base' } },
    },
    agents: [],
    unknownItemBots: new Set(),
    extraChatIds: [],
    inbox: [],
  })
  assert.equal(facts['chat-pm']?.activeWorkerCount, 1, 'a follow-up worker keeps its session busy')
  assert.equal(facts['chat-pm']?.runningOrWaitingAgent, false)
  assert.equal(facts['chat-pm']?.openItemsCount, 1)
})

test('a parked-done worker never counts toward a chat readiness activeWorkerCount, but a running one does', async () => {
  const node = (chatId: string, patch: Partial<SessionNode> = {}): SessionNode => ({
    chatId,
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node('chat-root', { depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node('chat-pm')
  const tree: SessionRelationTree = { root, nodes: [root, child], flowNodes: [], driftAlerts: [], generatedAt: NOW }
  const base = {
    tree,
    chatsByBot: { 'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW, closed: false }] },
    itemsByBot: {
      'bot-pm': [
        {
          uid: 'item-pm',
          title: '执行 Item',
          status: 'in_progress',
          chat: { id: 'chat-pm' },
          links: [{ kind: 'dispatch', ref: 'ctx_park' }],
        },
      ],
    },
    workerDetails: { ctx_park: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    agents: [],
    unknownItemBots: new Set<string>(),
    extraChatIds: [],
    inbox: [],
  }

  const parked = await chatCleanupFactsOf({
    ...base,
    workers: [
      {
        dispatchId: 'ctx_park',
        state: 'ready',
        workerState: 'ready',
        dispatchStatus: 'dispatched',
        liveness: 'live',
        agent: 'pi',
        startedAt: NOW - 60_000,
        projection: { stage: { activity: 'done' } },
      },
    ],
  })
  assert.equal(
    parked['chat-pm']?.activeWorkerCount,
    0,
    'a finished, parked worker never keeps its chat busy (so the chat can close)',
  )

  const working = await chatCleanupFactsOf({
    ...base,
    workers: [{ dispatchId: 'ctx_park', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 60_000 }],
  })
  assert.equal(working['chat-pm']?.activeWorkerCount, 1, 'a genuinely running worker still counts')
})

// --- 0.5.12: an orphan closeout chat left behind by a blocked cleanup -------------------------

/**
 * Drives the card into「异常阻塞」through a delegated closeout whose bot reported back while the
 * worktree was still dirty, so the stored cleanup keeps its `closeoutChatId`.
 */
async function blockedByDelegatedCloseout(worker: TestWorker, target: FakeState): Promise<void> {
  await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
  const delegated = await worker.request('taskflow.executeCleanup', {
    cardId: 'chat-root',
    mode: 'delegate_closeout_then_clean',
    closeoutTier: 'A',
  })
  assert.equal(delegated.cleanupState, 'closing_out')
  assert.equal(delegated.closeoutChatId, 'chat-closeout')
  // The closeout bot reports back while the worktree is still dirty: the re-probe blocks the card and
  // the stored cleanup keeps the closeout chat id.
  target.chatsByBot['bot-closeout'] = [
    { id: 'chat-closeout', title: '收尾', lastSaid: '已处理', lastActivityAt: Date.now() + 5000, home: false, closed: false },
  ]
  let cleanupState: string = delegated.cleanupState
  for (let attempt = 0; attempt < 60 && cleanupState !== 'blocked'; attempt += 1) {
    await delay(25)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    cleanupState = snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState ?? ''
  }
  assert.equal(cleanupState, 'blocked', 'the still-dirty worktree blocks the card')
}

test('a card left blocked by a delegated closeout still closes that orphan closeout chat on a drag to done', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  // A clean MAIN worktree reclaims with zero dialogs, so the drag reaches the plain auto_clean path.
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)

    // The owner cleans the worktree by hand and drags the card to「已完成」.
    target.probes['/repo/.worktrees/pm'] = cleanProbe('/repo/.worktrees/pm', 'feat/pm')
    target.handoffs.length = 0
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false)
    assert.ok(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-closeout')),
      'the orphan closeout chat from the earlier blocked cleanup is closed too',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a keep-changes cleanup closes the orphan closeout chat exactly once', async () => {
  const target = state()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)
    target.handoffs.length = 0
    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning')
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-closeout')).length,
      1,
      'the leftover closeout chat is closed once, never mailed twice',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a retry still runs the cascade when the leftover closeout chat is already gone', async () => {
  const target = state()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)
    // The owner closed the closeout chat by hand, so a Fast Poll reading its bot without `--all` no
    // longer lists it. An unknown chat must never break the retry.
    target.chatsByBot['bot-closeout'] = []
    target.handoffs.length = 0
    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning', 'the retry still runs')
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.handoffs.some((handoff) => handoff.chat === 'chat-pm'),
      true,
      'the normal downstream cascade is untouched',
    )
  } finally {
    await worker.deactivate()
  }
})

// --- review round 1: retried delegation, and closed / dead leftover closeout chats -------------

/** A card whose only worktree is dirty, so a delegated closeout is the only way to finish it. */
function dirtyCloseoutTarget(): FakeState {
  const target = state()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  return target
}

test('a closeout chat already marked closed is not mailed again', async () => {
  const target = dirtyCloseoutTarget()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)
    // The owner closed the closeout chat and a full scan read its Bot with `--all`, so the cached chat
    // list says `closed: true`. Mailing it again would only wake a dead chat.
    target.chatsByBot['bot-closeout'] = [
      { id: 'chat-closeout', title: '收尾', lastActivityAt: NOW, home: false, closed: true },
    ]
    await worker.request('taskflow.saveSettings', {})
    target.handoffs.length = 0
    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning')
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.handoffs.some((handoff) => handoff.chat === 'chat-closeout'),
      false,
      'a chat Orca already closed gets no second cleanup handoff',
    )
    assert.equal(target.handoffs.some((handoff) => handoff.chat === 'chat-pm'), true)
  } finally {
    await worker.deactivate()
  }
})

test('a dead closeout chat whose handoff fails never blocks the cascade', async () => {
  const target = dirtyCloseoutTarget()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)
    // The chat is gone from every list and Orca rejects the mail: only a warning may come of it.
    target.chatsByBot['bot-closeout'] = []
    target.handoffFailWhen = (input) => input.chat === 'chat-closeout'
    target.handoffs.length = 0
    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning', 'a dead extra chat never crashes the cascade')
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.handoffs.some((handoff) => handoff.chat === 'chat-pm'),
      true,
      'the normal downstream cascade still runs',
    )
    const persisted = persistedState(worker) as {
      legacyChats?: Record<string, unknown>
    }
    assert.deepEqual(persisted.legacyChats ?? {}, {}, 'a missing extra chat is never isolated as a legacy lock')
  } finally {
    await worker.deactivate()
  }
})

test('a retried delegation closes the old orphan closeout chat and never the new one', async () => {
  const target = dirtyCloseoutTarget()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)
    // The retry starts a *new* closeout chat; the chat the blocked attempt left behind must still go.
    target.handoffReceipt = { message: 'chat-closeout-new' }
    target.handoffs.length = 0
    const retried = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(retried.cleanupState, 'closing_out')
    assert.equal(retried.closeoutChatId, 'chat-closeout-new')
    const cleanupMails = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    )
    assert.deepEqual(
      cleanupMails.map((handoff) => handoff.chat),
      ['chat-closeout'],
      'only the leftover closeout chat is closed',
    )
    assert.equal(
      target.handoffs.some((handoff) => handoff.chat === 'chat-closeout-new'),
      false,
      'the chat this delegation just created is never closed',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a retried delegation that fails keeps the old closeout chat id', async () => {
  const target = dirtyCloseoutTarget()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await blockedByDelegatedCloseout(worker, target)
    target.handoffError = 'orca orchestration send 失败'
    const retried = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(retried.cleanupState, 'blocked')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { closeoutChatId?: string } }>
    }
    assert.equal(
      persisted.cards?.['chat-root']?.cleanup?.closeoutChatId,
      'chat-closeout',
      'a failed retry must not lose the handle to the chat the earlier attempt left behind',
    )
  } finally {
    await worker.deactivate()
  }
})


/* ------------------------------------------------------------------ 0.5.13 todo project binding */

test('the snapshot ships slim projects from host project.list, filtering hidden and keeping repo: ids', async () => {
  const host = mockHost({
    results: {
      'project.list': {
        projects: [
          { id: 'repo:zeta', name: 'acme-web', kind: 'git', hostId: 'local', path: '/w/acme-web' },
          { id: 'repo:alpha', name: 'acme-api', kind: 'git', hostId: 'local', path: '/w/acme-api' },
          { id: 'repo:hidden', name: 'Hidden', kind: 'git', hostId: 'local', path: '/w/hidden', hidden: true },
          { id: 'repo:alpha', name: 'Duplicate', kind: 'git', hostId: 'local', path: '/w/dup' },
          {
            id: 'repo:board',
            name: 'Task Flow',
            kind: 'folder',
            hostId: 'local',
            path: boardFolderOf(TEST_DATA_ROOT),
            hidden: false,
          },
        ],
        truncated: false,
      },
    },
  })
  const target = state()
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(snapshot.projects, [
      { id: 'repo:alpha', name: 'acme-api', path: '/w/acme-api', kind: 'git' },
      { id: 'repo:zeta', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
    ])
    assert.equal(target.repoListCalls, 0, 'the host API answered, so the CLI fallback is never called')
  } finally {
    await worker.deactivate()
  }
})

test('project.list failing falls back to orca repo list, filtering hiddenAt and the board folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-projects-'))
  try {
    const folder = boardFolderOf(root)
    const host = mockHost({
      results: {
        'project.list': () => {
          throw hostError('action_failed', 'project list unavailable')
        },
      },
    })
    const target = state()
    target.repos = [
      { id: 'repo:web', displayName: 'acme-web', kind: 'git', path: '/w/acme-web', hiddenAt: null },
      { id: 'repo:plugins', displayName: 'acme-api', kind: 'git', path: '/w/acme-api' },
      { id: 'repo:hidden', displayName: 'Hidden', kind: 'git', path: '/w/hidden', hiddenAt: 123 },
      { id: 'repo:board', displayName: 'Task Flow', kind: 'folder', path: folder, hiddenAt: null },
      { id: 'repo:nameless', displayName: '  ', kind: 'git', path: '/w/x' },
    ]
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root }, host })
    try {
      await settle(worker)
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      assert.deepEqual(snapshot.projects, [
        { id: 'repo:plugins', name: 'acme-api', path: '/w/acme-api', kind: 'git' },
        { id: 'repo:web', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
      ])
      assert.equal(target.repoListCalls, 1)
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a host without project.list falls back to orca repo list', async () => {
  const host = mockHost()
  const target = state()
  target.repos = [{ id: 'repo:only', displayName: 'Only', kind: 'git', path: '/w/only', hiddenAt: null }]
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      const wrapped = {
        ...orca,
        host: {
          ...orca.host,
          has: (method: string) => (method === 'project.list' ? false : orca.host.has(method)),
        },
      } as OrcaWorkerApi
      runtime = createWorkerRuntime(wrapped, {
        cli: fakeCli(target),
        now: () => Date.now(),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: TEST_DATA_ROOT },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
      })
    },
    deactivate: () => runtime?.dispose(),
  }
  const worker = await mountWorker(module, { host })
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(snapshot.projects, [
      { id: 'repo:only', name: 'Only', path: '/w/only', kind: 'git' },
    ])
    assert.equal(target.repoListCalls, 1)
  } finally {
    await worker.deactivate()
  }
})

test('both project sources failing yields an empty project list without breaking the snapshot', async () => {
  const host = mockHost({
    results: {
      'project.list': () => {
        throw hostError('action_failed', 'project list down')
      },
    },
  })
  const target = state()
  target.repoListError = 'repo list down'
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(snapshot.projects, [])
    assert.ok(snapshot.cards.length > 0, 'the snapshot still renders its cards')
  } finally {
    await worker.deactivate()
  }
})

test('sanitizeTodos keeps a valid project, drops malformed fields, and tolerates old todos', () => {
  const out = sanitizeTodos([
    {
      id: 't1',
      title: '带项目',
      description: '',
      createdAt: 1,
      updatedAt: 1,
      project: { id: ' repo-1 ', name: ' acme-web ', path: ' /w/acme-web ', kind: 'git' },
    },
    { id: 't2', title: '缺 id', description: '', createdAt: 2, updatedAt: 2, project: { id: '', name: 'NoId' } },
    { id: 't3', title: '缺 name', description: '', createdAt: 3, updatedAt: 3, project: { id: 'repo-3', name: '  ' } },
    {
      id: 't4',
      title: '坏字段',
      description: '',
      createdAt: 4,
      updatedAt: 4,
      project: { id: 'repo-4', name: 'Bad', path: '', kind: 'svn' },
    },
    { id: 't5', title: '旧数据', description: '', createdAt: 5, updatedAt: 5 },
  ])
  assert.deepEqual(out[0]?.project, { id: 'repo-1', name: 'acme-web', path: '/w/acme-web', kind: 'git' })
  assert.equal(out[1]?.project, undefined)
  assert.equal(out[2]?.project, undefined)
  assert.deepEqual(out[3]?.project, { id: 'repo-4', name: 'Bad' })
  assert.equal('project' in out[4]!, false, 'old todos without a project stay unbound')
})

test('todo create/update persists, changes, keeps and clears the project binding', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const project = { id: 'repo-1', name: 'acme-web', path: '/w/acme-web', kind: 'git' as const }
    const created = await worker.request('taskflow.createTodo', {
      title: '绑定项目',
      description: '',
      project,
    })
    assert.equal(created.ok, true)
    assert.deepEqual(created.todo?.project, project)
    const id = created.todo?.id as string

    let snapshot = await worker.request('taskflow.getSnapshot', {})
    let card = snapshot.cards.find((candidate) => candidate.cardId === id)
    assert.deepEqual(card?.todo?.project, project)
    assert.deepEqual(card?.projects, ['acme-web'], 'the bound project joins the top repo filter and search')

    const kept = await worker.request('taskflow.updateTodo', { id, title: '改标题' })
    assert.deepEqual(kept.todo?.project, project, 'omitting project keeps the existing binding')

    const changed = await worker.request('taskflow.updateTodo', {
      id,
      project: { id: 'repo-2', name: 'acme-api', kind: 'folder' },
    })
    assert.deepEqual(changed.todo?.project, { id: 'repo-2', name: 'acme-api', kind: 'folder' })
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(snapshot.cards.find((candidate) => candidate.cardId === id)?.projects, ['acme-api'])

    const cleared = await worker.request('taskflow.updateTodo', { id, project: null })
    assert.equal(cleared.todo?.project, undefined, 'an explicit null clears the binding')
    snapshot = await worker.request('taskflow.getSnapshot', {})
    card = snapshot.cards.find((candidate) => candidate.cardId === id)
    assert.deepEqual(card?.projects, [])
    assert.equal('project' in (card?.todo ?? {}), false)

    const invalidCreate = await worker.request('taskflow.createTodo', {
      title: '无效项目',
      project: { id: '', name: 'NoId' },
    })
    assert.equal(invalidCreate.todo?.project, undefined)

    await worker.request('taskflow.updateTodo', { id, project: { id: 'repo-3', name: 'acme-web' } })
    const invalidUpdate = await worker.request('taskflow.updateTodo', {
      id,
      project: { id: '', name: 'NoId' },
    })
    assert.equal(invalidUpdate.todo?.project, undefined, 'an invalid project on update clears the binding')
  } finally {
    await worker.deactivate()
  }
})

test('startTodo attaches the bound project without changing the unbound handoff body', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const run = async (input: {
      title: string
      description?: string
      targetBot?: string
      project?: { id: string; name: string; path?: string; kind?: 'git' | 'folder' }
    }): Promise<HandoffInput> => {
      const created = await worker.request('taskflow.createTodo', input)
      const started = await worker.request('taskflow.startTodo', { id: created.todo?.id as string })
      assert.equal(started.ok, true)
      return target.handoffs[target.handoffs.length - 1]!
    }

    const cases: [
      {
        title: string
        description?: string
        targetBot?: string
        project?: { id: string; name: string; path?: string; kind?: 'git' | 'folder' }
      },
      string,
    ][] = [
      [{ title: '无项目无描述' }, `无项目无描述`],
      [
        { title: '无项目有描述', description: '正文内容' },
        `无项目有描述\n\n正文内容`,
      ],
      [
        { title: '无项目有 Bot', targetBot: '调研专家' },
        `请交给 调研专家 处理：\n无项目有 Bot`,
      ],
      [
        { title: '有项目无 Bot', project: { id: 'repo-1', name: 'acme-web', path: '/w/acme-web', kind: 'git' } },
        `关联项目：acme-web（路径：/w/acme-web）\n有项目无 Bot`,
      ],
      [
        {
          title: '有项目有描述',
          description: '正文内容',
          project: { id: 'repo-1', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
        },
        `关联项目：acme-web（路径：/w/acme-web）\n有项目有描述\n\n正文内容`,
      ],
      [
        {
          title: '有项目有 Bot',
          targetBot: '调研专家',
          project: { id: 'repo-1', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
        },
        `请交给 调研专家 处理：\n关联项目：acme-web（路径：/w/acme-web）\n有项目有 Bot`,
      ],
      [
        { title: '有项目无路径', project: { id: 'repo-2', name: 'acme-api' } },
        `关联项目：acme-api（id: repo-2）\n有项目无路径`,
      ],
    ]
    for (const [input, expectedBody] of cases) {
      const handoff = await run(input)
      assert.equal(handoff.chat, 'new')
      assert.equal(handoff.subject, input.title, 'the subject stays the todo title')
      assert.equal(handoff.body, expectedBody)
    }
  } finally {
    await worker.deactivate()
  }
})


test('a failed project refresh keeps the last good cache and recovers once the source answers again', async () => {
  let failHost = false
  let hostProjects = [
    { id: 'repo:web', name: 'acme-web', kind: 'git', hostId: 'local', path: '/w/acme-web' },
  ]
  const host = mockHost({
    results: {
      'project.list': () => {
        if (failHost) throw hostError('action_failed', 'project list down')
        return { projects: hostProjects, truncated: false }
      },
    },
  })
  const target = state()
  target.repoListError = 'repo list down'
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(snapshot.projects, [
      { id: 'repo:web', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
    ])

    // Both sources fail on a fresh refresh: the cached list survives and is never overwritten with [].
    failHost = true
    snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.deepEqual(snapshot.projects, [
      { id: 'repo:web', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
    ])
    assert.equal(target.repoListCalls, 1, 'the CLI fallback was attempted')
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(snapshot.projects, [
      { id: 'repo:web', name: 'acme-web', path: '/w/acme-web', kind: 'git' },
    ], 'a non-fresh read still serves the preserved cache, not a locked empty list')

    // Recovery: the next fresh read replaces the cache with the new list.
    failHost = false
    hostProjects = [
      { id: 'repo:api', name: 'acme-api', kind: 'git', hostId: 'local', path: '/w/acme-api' },
    ]
    snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.deepEqual(snapshot.projects, [
      { id: 'repo:api', name: 'acme-api', path: '/w/acme-api', kind: 'git' },
    ])
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------------ backend resource-use optimisations (P1/P2) */

test('the heartbeat returns the cached published signature without re-serializing the snapshot', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    const beat = await worker.request('taskflow.heartbeat', {})
    assert.equal(beat.signature, snapshotSignature(snapshot), 'the heartbeat matches the last published snapshot')

    const original = JSON.stringify
    let calls = 0
    JSON.stringify = function (this: unknown, ...args: Parameters<typeof JSON.stringify>) {
      calls += 1
      return original.apply(this, args)
    } as typeof JSON.stringify
    try {
      const first = await worker.request('taskflow.heartbeat', {})
      const second = await worker.request('taskflow.heartbeat', {})
      assert.equal(first.signature, beat.signature)
      assert.equal(second.signature, beat.signature)
      assert.equal(calls, 0, 'repeated heartbeats reuse the cached signature instead of serializing the snapshot')
    } finally {
      JSON.stringify = original
    }
  } finally {
    await worker.deactivate()
  }
})

test('the scheduled watchdog cycle reuses static caches but full-scans closed chats and still handles a reclaimable worker', async (t) => {
  const target = state()
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      terminalState: 'reclaimable',
      agent: 'pi',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
    },
  ]
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  const realSetTimeout = globalThis.setTimeout.bind(globalThis)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { worker } = await mount(target, {
    host: mockHost({ settings: { orchestratorBot: 'Orch', watchdogIntervalMinutes: 1 } }),
  })
  try {
    for (let attempt = 0; attempt < 100 && worker.host.callsOf('statusBar.update').length < 2; attempt += 1) {
      await new Promise<void>((resolve) => realSetTimeout(resolve, 10))
    }
    assert.ok(worker.host.callsOf('statusBar.update').length >= 2, 'the initial snapshot landed')
    const botListBefore = target.botListCalls
    const repoListBefore = target.repoListCalls
    target.probeInPoll = 0
    const probedBefore = target.probedPaths.length
    // A closed chat + stale binding added after startup: only a full scan (--all) can see it.
    target.chatsByBot['bot-orch'].push({
      id: 'chat-old',
      title: '旧会话',
      lastActivityAt: NOW - 5000,
      home: false,
      closed: true,
    })
    target.bindings = [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-old', subject: '旧任务' }]

    t.mock.timers.tick(60_000)
    const persistedHasStaleBinding = (): boolean => {
      const persisted = persistedState(worker) as
        | { watchdog?: Record<string, unknown> }
        | undefined
      return Object.keys(persisted?.watchdog ?? {}).some((id) => id.includes('stale_binding'))
    }
    const deadline = Date.now() + 3000
    while (!persistedHasStaleBinding() && Date.now() < deadline) {
      await new Promise<void>((resolve) => realSetTimeout(resolve, 10))
    }
    assert.deepEqual(
      target.releases,
      [],
      'a reclaimable worker is left to Orca autoReleaseAt, never force-released',
    )
    assert.ok(persistedHasStaleBinding(), 'the scheduled full scan found the stale binding on a closed chat')
    assert.equal(target.botListCalls, botListBefore, 'the scheduled watchdog reuses the cached bot list')
    assert.equal(target.repoListCalls, repoListBefore, 'the scheduled watchdog reuses the cached project list')
    assert.equal(target.probedPaths.length, probedBefore, 'the scheduled watchdog reuses the Git probe cache')
    assert.equal(target.probeInPoll, 0, 'no git child process was spawned by the scheduled cycle')
  } finally {
    await worker.deactivate()
    t.mock.timers.reset()
  }
})

test('a quiet watchdog cycle with no state change does not rewrite storage', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', { refresh: false })
    const before = worker.host.callsOf('storage.set').length
    const again = await worker.request('taskflow.runWatchdogNow', { refresh: false })
    assert.equal(again.ok, true)
    assert.equal(
      worker.host.callsOf('storage.set').length,
      before,
      'an unchanged watchdog state skips the storage write',
    )
  } finally {
    await worker.deactivate()
  }
})

test('advancing several cleanup cards in one poll persists their state in a single write', async () => {
  const target = state()
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务一', lastActivityAt: NOW - 1000, home: false, closed: false },
    { id: 'chat-root2', title: '根任务二', lastActivityAt: NOW - 1000, home: false, closed: false },
  ]
  target.itemsByBot['bot-orch'] = [
    { uid: 'item-root', title: '根 Item 一', status: 'in_progress', chat: { id: 'chat-root' } },
    { uid: 'item-root2', title: '根 Item 二', status: 'in_progress', chat: { id: 'chat-root2' } },
  ]
  target.itemsByBot['bot-pm'] = []
  target.workers = []
  target.workByBot = {}
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root2', mode: 'auto_clean' })
    const before = worker.host.callsOf('storage.set').length
    await runtime()?.refresh()
    assert.equal(
      worker.host.callsOf('storage.set').length - before,
      1,
      'two cards advancing their cleanup state write storage exactly once',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const reclaimed = snapshot.cards.filter(
      (card) => (card.cardId === 'chat-root' || card.cardId === 'chat-root2') && card.cleanupState === 'reclaimed',
    )
    assert.equal(reclaimed.length, 2, 'both cards really advanced to reclaimed')
  } finally {
    await worker.deactivate()
  }
})

test('deleting a Bot prunes its cached avatar bytes so getAvatar returns null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-avatar-prune-'))
  try {
    const home = join(root, 'bot-home')
    mkdirSync(home, { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 4, 4])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'upload:gone', avatarRevision: 1 }))
    writeFileSync(join(home, 'avatar.png'), png)
    const target = state()
    target.worktrees.find((worktree) => worktree.botHome === true)!.path = home
    const { worker, runtime } = await mount(target, { profileStateDbPath: null })
    try {
      await settle(worker)
      const before = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(before.dataUrl, `data:image/png;base64,${png.toString('base64')}`)

      target.bots = target.bots.filter((bot) => bot.id !== 'bot-orch')
      await runtime()?.refresh(true)
      const after = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(after.dataUrl, null, 'a deleted Bot no longer keeps its base64 avatar in memory')
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('inspectCleanup reuses the just-refreshed Git probe and re-probes after a cleanup invalidates it', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.probes['/repo/.worktrees/pm'] = {
      ...cleanProbe('/repo/.worktrees/pm', 'feat/pm'),
      isDirty: true,
      changedFiles: [{ code: 'M', path: 'src/a.ts' }],
    }
    target.probeInPoll = 0
    target.probedPaths.length = 0
    const inspection = await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    assert.equal(
      inspection.worktrees.find((worktree) => worktree.path === '/repo/.worktrees/pm')?.isDirty,
      true,
      'the cleanup invalidated the old probe, so the changed worktree is re-probed',
    )
    assert.equal(target.probeInPoll, 1, 'the pre-flight reuses the refresh probe instead of probing the same path twice')
  } finally {
    await worker.deactivate()
  }
})

test('moveCard reuses a fresh probe and does not double-probe the pre-flight path', async () => {
  const target = state()
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await settlePolls(target)
    target.probeInPoll = 0
    target.probedPaths.length = 0
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false)
    assert.equal(answer.lane, 'done')
    assert.equal(
      target.probedPaths.filter((path) => path === '/repo/.worktrees/pm').length,
      1,
      'the pre-flight reused the fresh probe; only the post-cleanup refresh probes once',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a stale event-only orchestrator terminal is pruned on a full scan, a fresh one survives', async () => {
  const target = state()
  const clock = { value: Date.now() }
  const { worker, runtime } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-new',
      terminalId: 'term-new',
      sessionId: 'sess-new',
      state: 'working',
      receivedAt: clock.value,
    })
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '下游把结论回传给编排 Bot。',
    ].join('\n')
    const fire = (terminalId: string) =>
      worker.hooks.fire('agent.prompt.before', { agent: 'pi', terminalId, prompt, inputKind: 'orchestration' })
    await runtime()?.refresh(true)
    const fresh = await fire('term-new')
    assert.equal(fresh.kind, 'continue')
    if (fresh.kind !== 'continue') return
    assert.equal(fresh.event.prompt, prompt, 'a freshly registered terminal survives the full-scan prune')

    clock.value += 10 * 60_000
    await runtime()?.refresh(false, { bypassGap: true, watchdogScan: true })
    const stale = await fire('term-new')
    assert.equal(stale.kind, 'continue')
    if (stale.kind !== 'continue') return
    assert.ok(
      stale.event.prompt.includes(PROTOCOL_MARKER),
      'a terminal absent from the full scan past the grace window is pruned and gated as downstream',
    )
  } finally {
    await worker.deactivate()
  }
})


test('a scheduled watchdog scan reuses static TTL caches, full-scans closed chats and re-probes stale Git', async () => {
  const clock = { value: Date.now() }
  const target = state()
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  const host = mockHost({
    settings: {
      orchestratorBot: 'Orch',
      watchdogIntervalMinutes: 1,
      watchdogAutoDispatch: false,
    },
  })
  const { worker } = await mount(target, {
    host,
    now: () => clock.value,
    minRefreshGapMs: 60_000,
  })
  try {
    await settle(worker)
    await settlePolls(target)
    const botListBefore = target.botListCalls
    const repoListBefore = target.repoListCalls
    target.chatsByBot['bot-orch'].push({
      id: 'chat-old',
      title: '旧会话',
      lastActivityAt: clock.value - 5000,
      home: false,
      closed: true,
    })
    target.bindings = [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-old', subject: '旧任务' }]
    target.probedPaths.length = 0
    target.probeInPoll = 0
    // Past the 1-minute watchdog Git TTL, still inside the 5-minute static metadata TTLs.
    clock.value += 2 * 60_000
    const result = await worker.request('taskflow.runWatchdogNow', { refresh: false })
    assert.equal(result.ok, true)
    assert.equal(target.botListCalls, botListBefore, 'an unexpired bot list cache is reused')
    assert.equal(target.repoListCalls, repoListBefore, 'an unexpired project list cache is reused')
    assert.ok(target.probedPaths.includes('/repo/.worktrees/pm'), 'the expired Git probe is refreshed')
    assert.ok(
      Object.keys(storedWatchdog(worker)).some((id) => id.includes('stale_binding')),
      'the watchdog full scan reads closed chats and finds the stale binding (handled silently)',
    )
    assert.equal(
      result.watchdog.alerts.some((alert) => alert.subKind === 'stale_binding'),
      false,
      'the A-class stale binding never shows in the drawer',
    )
  } finally {
    await worker.deactivate()
  }
})

test('heartbeat reports the newest snapshot signature even while the board is inactive', async () => {
  const clock = { value: Date.now() }
  const target = state()
  const { worker, runtime } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await settlePolls(target)
    const before = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    const oldSignature = snapshotSignature(before)
    const postsBefore = worker.posts.filter((post) => post.event === 'taskflow.snapshot').length

    clock.value += 120_000
    target.chatsByBot['bot-orch']![0]!.title = '新的根任务标题'
    target.itemsByBot['bot-orch']![0]!.title = '新的根 Item 标题'
    await runtime()?.refresh()
    assert.equal(
      worker.posts.filter((post) => post.event === 'taskflow.snapshot').length,
      postsBefore,
      'an inactive board does not receive a push',
    )
    const after = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    const newSignature = snapshotSignature(after)
    assert.notEqual(newSignature, oldSignature, 'the snapshot really changed')
    const beat = await worker.request('taskflow.heartbeat', {})
    assert.equal(
      beat.signature,
      newSignature,
      'the heartbeat reports the newest snapshot signature, not the last posted one',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a watchdog cycle persists a prior poll watchdog prune once and skips the next quiet cycle', async () => {
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {
          'orphan_chat_or_item:stale_binding:chat-root:chat-old': {
            signature: 'old-signature',
            attempts: 1,
            lastDispatchedAt: NOW - 1000,
          },
        },
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await settlePolls(target)
    const before = worker.host.callsOf('storage.set').length
    const first = await worker.request('taskflow.runWatchdogNow', { refresh: false })
    assert.equal(first.ok, true)
    const afterFirst = worker.host.callsOf('storage.set').length
    assert.equal(afterFirst - before, 1, 'the pruned watchdog history is persisted exactly once')
    const persisted = persistedState(worker) as { watchdog?: Record<string, unknown> }
    assert.deepEqual(Object.keys(persisted.watchdog ?? {}), [], 'the stale alert history is gone from storage')

    const second = await worker.request('taskflow.runWatchdogNow', { refresh: false })
    assert.equal(second.ok, true)
    assert.equal(
      worker.host.callsOf('storage.set').length,
      afterFirst,
      'a follow-up cycle with no watchdog state change skips persist',
    )
  } finally {
    await worker.deactivate()
  }
})

test('orchestratorOwnTerminals enforces its 256-entry FIFO hard cap', async () => {
  const target = state()
  const { worker, runtime } = await mount(target, {
    host: mockHost({ settings: { orchestratorBot: 'Orch' } }),
    eventDebounceMs: 60_000,
  })
  try {
    await settle(worker)
    await settlePolls(target)
    for (let index = 0; index < 300; index += 1) {
      await worker.emit('agent.status.changed', {
        workspaceId: 'bot-home',
        sessionId: `sess-${index}`,
        paneKey: `pane-${index}`,
        terminalId: `term-${index}`,
        state: 'working',
        receivedAt: NOW,
      })
    }
    await runtime()?.refresh(false, { bypassGap: true, watchdogScan: true })
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '下游把结论回传给编排 Bot。',
    ].join('\n')
    const fire = (terminalId: string) =>
      worker.hooks.fire('agent.prompt.before', { agent: 'pi', terminalId, prompt, inputKind: 'orchestration' })

    const oldest = await fire('term-0')
    assert.equal(oldest.kind, 'continue')
    if (oldest.kind !== 'continue') return
    assert.ok(
      oldest.event.prompt.includes(PROTOCOL_MARKER),
      'the oldest terminal beyond the cap is evicted and gated as downstream',
    )
    const newest = await fire('term-299')
    assert.equal(newest.kind, 'continue')
    if (newest.kind !== 'continue') return
    assert.equal(newest.event.prompt, prompt, 'the newest terminal stays inside the cap')
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------- Issue #8: Step 2 integration wiring */

test('scenario 8: a transient probe failure preserves every persisted watchdog field and recovers without a storm', async () => {
  const key = await storageKeyOf()
  const future = NOW + 3_600_000
  const seededEntry = (kind: string) => ({
    signature: `sig-${kind}`,
    kind,
    attempts: 1,
    ignoredUntil: future,
    permanentlyIgnoredSignature: `perm-${kind}`,
    autoDelegated: true,
    autoDelegatedAt: NOW - 2000,
    escalatedAt: NOW - 1000,
  })
  const seeded = {
    'quota_resume_overdue:ctx_q': seededEntry('quota_resume_overdue'),
    'reply_arrived_unrelayed:chat-root:msg-r': seededEntry('orphan_chat_or_item'),
    'orphan_worktree:/repo/.worktrees/old': seededEntry('orphan_worktree'),
  }
  const host = mockHost({
    storage: {
      [key]: { cards: {}, watchdog: seeded, todos: [], onboardingOpened: true },
    },
  })
  const target = state()
  target.workers = [unverifiableWorker()]
  // Every read-only probe fails from the start: the per-kind guard must protect all seeded entries.
  target.workerListFails = true
  target.inboxFails = true
  target.worktreePsFails = true
  target.botListError = 'command not found: orca'
  target.itemsFailBots = ['bot-orch', 'bot-pm', 'bot-closeout']
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.runWatchdogNow', {})
    const afterFailure = storedWatchdog(worker)
    for (const [id, entry] of Object.entries(seeded)) {
      assert.deepEqual(afterFailure[id], entry, `the ${entry.kind} entry survives its probe failure intact`)
    }

    // Probes recover: the real worker finding appears and can be ignored for 24h.
    target.workerListFails = false
    target.inboxFails = false
    target.worktreePsFails = false
    target.botListError = null
    target.itemsFailBots = []
    const healthy = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = healthy.watchdog.alerts.find((alert) => alert.subKind === 'unverifiable_worker')?.id ?? ''
    assert.ok(alertId.length > 0)
    const ignored = await worker.request('taskflow.ignoreWatchdogAlert', { alertId, hours: 24 })
    assert.equal(ignored.ok, true)

    // One transient failure round again: the persisted 24h ignore (and its kind) must survive.
    target.workerListFails = true
    await worker.request('taskflow.getSnapshot', { refresh: true })
    await worker.request('taskflow.runWatchdogNow', {})
    const preserved = storedWatchdog(worker)[alertId]
    assert.equal(typeof preserved?.ignoredUntil, 'number', 'the real 24h ignore survives the failed probe round')
    assert.equal(preserved?.kind, 'worker_stalled_or_orphan')

    // Next round recovers: the ignore is applied again and nothing storms.
    target.workerListFails = false
    const recovered = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(recovered.ok, true)
    assert.equal(target.handoffs.length, 0)
    assert.equal(target.releases.length, 0)
    assert.equal(worker.host.callsOf('notifications.show').length, 0)
    assert.equal(
      recovered.watchdog.alerts.find((alert) => alert.id === alertId)?.status,
      'ignored',
      'the surviving ignore is applied again once the probes recover',
    )
  } finally {
    await worker.deactivate()
  }
})

test('scenario 9: 20 handed_on workers read from worker-list --full raise no truncation false alarms', async () => {
  const target = state()
  target.itemsByBot = { 'bot-orch': [], 'bot-pm': [], 'bot-closeout': [] }
  target.workers = Array.from({ length: 20 }, (_, index) => ({
    dispatchId: `ctx_h${index}`,
    taskId: `task_h${index}`,
    state: 'succeeded',
    liveness: 'unverifiable',
    agent: 'pi',
    projection: {
      liveness: { verdict: 'unverifiable', reason: 'handed_on' },
      resource: { state: 'transferred' },
    },
  }))
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      snapshot.watchdog.alerts.filter((alert) => alert.subKind === 'unverifiable_worker').length,
      0,
      'every handed_on row is recognized from the worker-list projection, beyond the old 12-row cap',
    )
    assert.equal(
      target.shows.filter((id) => id.startsWith('ctx_h')).length,
      0,
      'no worker-show probe is spent on a projection that already proves the handoff',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a reclaimable worker is never force-released: left to Orca autoReleaseAt and kept out of warnings', async () => {
  const target = state()
  target.itemsByBot = { 'bot-orch': [], 'bot-pm': [], 'bot-closeout': [] }
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      terminalState: 'reclaimable',
      agent: 'pi',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
    },
  ]
  target.workerDetails = {}
  target.releaseResults = {
    ctx_pm: { ok: false, state: 'retained', reason: 'identity_unproven' },
  }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(first.ok, true)
    assert.deepEqual(target.releases, [], 'the plugin never spawns worker-release for a reclaimable Worker')
    assert.equal(
      first.watchdog.alerts.find((entry) => entry.dispatchId === 'ctx_pm'),
      undefined,
      'a reclaimable worker is hidden from the drawer',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('ctx_pm') && line.includes('autoReleaseAt')),
      'the silent hand-off to Orca autoReleaseAt is logged',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: false })
    assert.equal(
      snapshot.warnings.some((line) => line.includes('ctx_pm')),
      false,
      'no warning is surfaced for a silently handled reclaimable Worker',
    )
    const refreshed = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      refreshed.watchdog.alerts.find((entry) => entry.dispatchId === 'ctx_pm'),
      undefined,
      'the reclaimable worker stays hidden across a refresh',
    )
    // Cycles later it still never force-releases and never trips a breaker / notification.
    clock.value += 16 * 60_000
    const later = await worker.request('taskflow.runWatchdogNow', {})
    assert.deepEqual(target.releases, [])
    assert.equal(later.watchdog.alerts.some((entry) => entry.status === 'circuit_broken'), false)
    assert.equal(worker.host.callsOf('notifications.show').length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('an A-class finding degrades to info only after three real failures; looking never counts', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.workers[0]!.startedAt = NOW - 30 * 60 * 60 * 1000
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30 * 60 * 60 * 1000, home: false, closed: false },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const alertId = 'orphan_chat_or_item:orphan_downstream_chat:chat-pm'
    // A `looking` refusal is a deferred backoff, never a failure: realFailures stays 0.
    target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'Someone is looking at it.' }
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(storedWatchdog(worker)[alertId]?.realFailures ?? 0, 0, 'looking does not count as a failure')
    // Now genuine failures: realFailures increments 1 -> 2 while staying hidden, then 3 degrades to info.
    target.closeChatsError = 'boom'
    for (const expected of [1, 2]) {
      clock.value += 16 * 60_000
      const cycle = await worker.request('taskflow.runWatchdogNow', {})
      assert.equal(storedWatchdog(worker)[alertId]?.realFailures, expected)
      assert.equal(cycle.watchdog.alerts.some((alert) => alert.id === alertId), false, `still hidden at realFailures=${expected}`)
    }
    clock.value += 16 * 60_000
    const third = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(storedWatchdog(worker)[alertId]?.realFailures, 3)
    const hint = third.watchdog.alerts.find((alert) => alert.id === alertId)
    assert.ok(hint, 'after 3 real failures it degrades to a visible info hint')
    assert.equal(hint?.severity, 'info')
    assert.equal(third.watchdog.counts.total, 0, 'info never counts toward total')
    assert.equal(worker.host.callsOf('notifications.show').length, 0, 'A-class never notifies')
  } finally {
    await worker.deactivate()
  }
})

test('a low-noise info alert never produces a status bar red dot, warning tone or notification', async () => {
  const target = orphanWorktreeState()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.deepEqual(snapshot.watchdog.counts, { total: 0, critical: 0, warning: 0, info: 1 })
    const alert = snapshot.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.equal(alert?.severity, 'info')
    const cycle = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(cycle.ok, true)
    assert.equal(target.handoffs.length, 0)
    assert.equal(target.releases.length, 0)
    assert.equal(worker.host.callsOf('notifications.show').length, 0)
    const updates = worker.host.callsOf('statusBar.update') as { text: string; tone: string }[]
    for (const update of updates) {
      assert.doesNotMatch(update.text, /巡检/, 'info never enters the status bar')
      assert.equal(update.tone, 'neutral', 'info never turns the status bar into warning or danger')
    }
  } finally {
    await worker.deactivate()
  }
})

test('permanent ignore survives 24h and concurrent cycles, counts only permanent entries, and revives on state change', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    ...target.chatsByBot['bot-pm'],
    { id: 'chat-old', title: '旧任务', lastActivityAt: NOW - 3 * 24 * 3_600_000, home: false, closed: true },
  ]
  target.worktrees.push({
    worktreeId: 'wt-old',
    path: '/repo/.worktrees/old',
    repo: 'repo',
    branch: 'feat/old',
    agents: [{ orcaSessionId: 'chat-old' }],
  })
  target.probes['/repo/.worktrees/old'] = cleanProbe('/repo/.worktrees/old', 'feat/old')
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertA = before.watchdog.alerts.find((entry) => entry.subKind === 'orphan_downstream_chat')
    const alertB = before.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alertA && alertB)
    assert.equal(alertA.severity, 'warning')
    assert.equal(alertB.severity, 'info')

    // Permanent ignore on A: stored with a state signature, never with a 24h window.
    const permA = await worker.request('taskflow.ignoreWatchdogAlert', {
      alertId: alertA.id,
      permanent: true,
    })
    assert.equal(permA.ok, true)
    assert.equal(permA.watchdog.alerts.some((entry) => entry.id === alertA.id), false)
    assert.equal(permA.watchdog.permanentlyIgnoredCount, 1)
    const storedA = storedWatchdog(worker)[alertA.id]
    assert.equal(typeof storedA?.permanentlyIgnoredSignature, 'string')
    assert.equal(storedA?.ignoredUntil, undefined, 'permanent ignore never mixes with the 24h window')
    assert.equal(storedA?.kind, 'orphan_chat_or_item')

    // A 24h temporary ignore on B is never counted as permanent.
    const tempB = await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alertB.id, hours: 24 })
    assert.equal(tempB.watchdog.permanentlyIgnoredCount, 1)
    assert.equal(tempB.watchdog.alerts.find((entry) => entry.id === alertB.id)?.status, 'ignored')
    assert.equal(storedWatchdog(worker)[alertB.id]?.permanentlyIgnoredSignature, undefined)
    assert.equal(typeof storedWatchdog(worker)[alertB.id]?.ignoredUntil, 'number')

    // Across 24h A stays hidden; B's temporary ignore expires on its own.
    clock.value += 25 * 3_600_000
    const later = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(later.watchdog.alerts.some((entry) => entry.id === alertA.id), false)
    assert.equal(later.watchdog.permanentlyIgnoredCount, 1)
    assert.equal(later.watchdog.alerts.find((entry) => entry.id === alertB.id)?.status, 'open')

    // Full restore clears only permanent ignores, never an active 24h temp ignore.
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alertB.id, hours: 24 })
    const restoredOne = await worker.request('taskflow.restoreWatchdogIgnored', {})
    assert.equal(restoredOne.restoredCount, 1)
    assert.equal(restoredOne.watchdog.permanentlyIgnoredCount, 0)
    assert.ok(restoredOne.watchdog.alerts.some((entry) => entry.id === alertA.id))
    assert.equal(restoredOne.watchdog.alerts.find((entry) => entry.id === alertB.id)?.status, 'ignored')
    assert.equal(typeof storedWatchdog(worker)[alertB.id]?.ignoredUntil, 'number')

    // Permanent ignore both, then full restore reports the real count.
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alertA.id, permanent: true })
    const permB = await worker.request('taskflow.ignoreWatchdogAlert', {
      alertId: alertB.id,
      permanent: true,
    })
    assert.equal(permB.watchdog.permanentlyIgnoredCount, 2)
    assert.equal(storedWatchdog(worker)[alertB.id]?.ignoredUntil, undefined)
    const restoredBoth = await worker.request('taskflow.restoreWatchdogIgnored', undefined)
    assert.equal(restoredBoth.restoredCount, 2)
    assert.equal(restoredBoth.watchdog.permanentlyIgnoredCount, 0)

    // Single undo (the 5s toast) restores just that one alert.
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alertA.id, permanent: true })
    const undo = await worker.request('taskflow.restoreWatchdogIgnored', { alertId: alertA.id })
    assert.equal(undo.restoredCount, 1)
    assert.ok(undo.watchdog.alerts.some((entry) => entry.id === alertA.id))

    // A real state signature change revives a permanently ignored alert on its own.
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alertB.id, permanent: true })
    const hiddenB = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(hiddenB.watchdog.alerts.some((entry) => entry.id === alertB.id), false)
    target.probes['/repo/.worktrees/old'] = {
      ...cleanProbe('/repo/.worktrees/old', 'feat/old'),
      isDirty: true,
      changedFiles: [{ code: 'M', path: 'src/old.ts' }],
    }
    const revived = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.ok(revived.watchdog.alerts.some((entry) => entry.id === alertB.id))
    assert.equal(revived.watchdog.permanentlyIgnoredCount, 0)

    // A concurrent cycle that was already mailing must not overwrite a user's permanent ignore.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    const watchdog = setTimeout(() => release(), 1500)
    const cycle = worker.request('taskflow.runWatchdogNow', {})
    for (let attempt = 0; attempt < 100 && target.handoffs.length === 0; attempt += 1) await delay(5)
    assert.equal(target.handoffs.length, 1, 'the cycle is held inside the handoff it planned')
    const concurrent = await worker.request('taskflow.ignoreWatchdogAlert', {
      alertId: alertA.id,
      permanent: true,
    })
    assert.equal(concurrent.ok, true)
    release()
    const cycleResult = await cycle
    clearTimeout(watchdog)
    target.handoffGate = null
    assert.equal(
      cycleResult.watchdog.alerts.some((entry) => entry.id === alertA.id),
      false,
      'the returned cycle view already hides the concurrently ignored alert',
    )
    assert.equal(cycleResult.watchdog.permanentlyIgnoredCount, 1)
    const afterCycle = storedWatchdog(worker)[alertA.id]
    assert.equal(
      typeof afterCycle?.permanentlyIgnoredSignature,
      'string',
      'the cycle merge preserves the concurrent permanent ignore',
    )
    assert.equal(afterCycle?.ignoredUntil, undefined)
    const finalSnapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(finalSnapshot.watchdog.alerts.some((entry) => entry.id === alertA.id), false)
  } finally {
    await worker.deactivate()
  }
})

test('scenario 3A: a quota escalation routes to its owner executor sub-session and an unowned one never mails the secretary home', async () => {
  const resumeAt = NOW - 2 * 3_600_000
  const quotaMessage = (id: string, runId: string, dispatchId: string) => ({
    id,
    type: 'escalation',
    from_handle: 'bot:项目经理',
    to_handle: `run:${runId}`,
    run_id: runId,
    created_at: new Date(resumeAt + 60_000).toISOString(),
    subject: '额度限流',
    body: `Usage limit reached. resetsAt: ${new Date(resumeAt).toISOString()}`,
    payload: {
      failureKind: 'usageLimit',
      resetsAt: new Date(resumeAt).toISOString(),
      dispatchId,
    },
  })

  // Part A: the dispatch is owned by 项目经理's sub-session via itemsByBot.
  const routed = state()
  routed.bots = [
    { id: 'bot-sec', name: '小秘书', agent: 'pi' },
    { id: 'bot-pm', name: '项目经理', agent: 'pi' },
  ]
  routed.chatsByBot = {
    'bot-sec': [{ id: 'chat-home', title: '小秘书', home: true, closed: false, lastActivityAt: NOW - 1000 }],
    'bot-pm': [
      { id: 'chat-pm', title: '执行任务', home: false, closed: false, lastActivityAt: resumeAt - 60_000 },
    ],
  }
  routed.itemsByBot = {
    'bot-sec': [],
    'bot-pm': [
      {
        uid: 'item-q',
        title: '限流任务',
        status: 'planned',
        chat: { id: 'chat-pm' },
        links: [{ kind: 'dispatch', ref: 'ctx_q' }],
      },
    ],
  }
  routed.workByBot = {}
  routed.worktrees = [
    { worktreeId: 'bot-home', path: '/repo/bots/sec', repo: 'Bots', branch: '', bot: '小秘书', botHome: true },
  ]
  routed.workers = [
    {
      dispatchId: 'ctx_q',
      runId: 'run_42',
      state: 'failed',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 3 * 3_600_000,
    },
  ]
  routed.workerDetails = {}
  routed.inbox = [quotaMessage('msg-quota-1', 'run_42', 'ctx_q')]
  const { worker: routedWorker } = await mount(routed)
  try {
    await settle(routedWorker)
    await routedWorker.request('taskflow.saveSettings', { orchestratorBot: '小秘书' })
    const result = await routedWorker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    assert.equal(routed.handoffs.length, 1)
    assert.equal(routed.handoffs[0]?.bot, '项目经理', 'routed to the owning executor bot')
    assert.equal(routed.handoffs[0]?.chat, 'chat-pm', 'routed to its real sub-session, not Home Chat')
    assert.notEqual(routed.handoffs[0]?.bot, '小秘书', 'never mailed to the secretary Home Chat')
  } finally {
    await routedWorker.deactivate()
  }

  // Part B: no owner at all — an execution-layer exception must never mail the orchestrator home.
  const unowned = state()
  unowned.bots = [{ id: 'bot-sec', name: '小秘书', agent: 'pi' }]
  unowned.chatsByBot = {
    'bot-sec': [{ id: 'chat-home', title: '小秘书', home: true, closed: false, lastActivityAt: NOW - 1000 }],
  }
  unowned.itemsByBot = { 'bot-sec': [] }
  unowned.workByBot = {}
  unowned.worktrees = [
    { worktreeId: 'bot-home', path: '/repo/bots/sec', repo: 'Bots', branch: '', bot: '小秘书', botHome: true },
  ]
  unowned.workers = [
    {
      dispatchId: 'ctx_orphan',
      runId: 'run_orphan',
      state: 'failed',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-x::/repo/.worktrees/orphan',
      startedAt: NOW - 3 * 3_600_000,
    },
  ]
  unowned.workerDetails = {}
  unowned.inbox = [quotaMessage('msg-quota-2', 'run_orphan', 'ctx_orphan')]
  const { worker: unownedWorker } = await mount(unowned)
  try {
    await settle(unownedWorker)
    await unownedWorker.request('taskflow.saveSettings', { orchestratorBot: '小秘书' })
    const result = await unownedWorker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    assert.equal(unowned.handoffs.length, 0, 'no execution-layer mail falls back to the secretary Home Chat')
    assert.equal(unownedWorker.host.callsOf('notifications.show').length, 0)
    const alert = result.watchdog.alerts.find((entry) => entry.subKind === 'quota_resume_overdue')
    assert.ok(alert)
    assert.equal(alert?.status, 'open', 'unroutable execution exception stays visible and never escalates')
    assert.notEqual(alert?.status, 'circuit_broken')
    assert.ok((alert?.routingFallbackReason ?? '').length > 0)
    assert.match(alert?.humanHint ?? '', /手动点击交由编排 Bot 新建对话转派/)
    const refreshed = await unownedWorker.request('taskflow.getSnapshot', { refresh: true })
    const refreshedAlert = refreshed.watchdog.alerts.find((entry) => entry.subKind === 'quota_resume_overdue')
    assert.ok((refreshedAlert?.routingFallbackReason ?? '').length > 0, '15s refresh keeps the fallback reason')
    assert.match(refreshedAlert?.humanHint ?? '', /手动点击交由编排 Bot 新建对话转派/)
  } finally {
    await unownedWorker.deactivate()
  }
})

/* ---------------------------------------------------------------- Round 1 backend fixes */

test('P1-5: a restore that lands mid-cycle is reflected in the returned watchdog view', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    ...target.chatsByBot['bot-pm'],
    { id: 'chat-old', title: '旧任务', lastActivityAt: NOW - 3 * 24 * 3_600_000, home: false, closed: true },
  ]
  target.worktrees.push({
    worktreeId: 'wt-old',
    path: '/repo/.worktrees/old',
    repo: 'repo',
    branch: 'feat/old',
    agents: [{ orcaSessionId: 'chat-old' }],
  })
  target.probes['/repo/.worktrees/old'] = cleanProbe('/repo/.worktrees/old', 'feat/old')
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertA = before.watchdog.alerts.find((entry) => entry.subKind === 'orphan_downstream_chat')
    const alertB = before.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alertA && alertB)
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alertB.id, permanent: true })

    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    const watchdog = setTimeout(() => release(), 1500)
    const cycle = worker.request('taskflow.runWatchdogNow', {})
    for (let attempt = 0; attempt < 100 && target.handoffs.length === 0; attempt += 1) await delay(5)
    assert.equal(target.handoffs.length, 1, 'the cycle is held inside the handoff it planned')
    const restored = await worker.request('taskflow.restoreWatchdogIgnored', { alertId: alertB.id })
    assert.equal(restored.restoredCount, 1)
    release()
    const result = await cycle
    clearTimeout(watchdog)
    target.handoffGate = null
    const restoredAlert = result.watchdog.alerts.find((entry) => entry.id === alertB.id)
    assert.ok(restoredAlert, 'the restored alert is visible immediately in the cycle result')
    assert.notEqual(restoredAlert?.status, 'ignored')
  } finally {
    await worker.deactivate()
  }
})

test('P1-6: worktreePs failure keeps an abandoned retained residual visible', async () => {
  const target = state()
  target.itemsByBot = { 'bot-orch': [], 'bot-pm': [], 'bot-closeout': [] }
  target.workers = [
    {
      dispatchId: 'ctx_residual',
      state: 'abandoned',
      liveness: 'unverifiable',
      terminalState: 'retained',
      retainedReason: 'identity_unproven',
      agent: 'pi',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 3 * 3_600_000,
    },
  ]
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const healthy = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      healthy.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      false,
      'a harmless abandoned residual is silent while worktree evidence is healthy',
    )
    target.worktreePsFails = true
    const degraded = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      degraded.watchdog.alerts.some((alert) => alert.subKind === 'unverifiable_worker'),
      true,
      'a failed worktreePs probe must not assume there is no active agent',
    )
  } finally {
    await worker.deactivate()
  }
})

test('P2-4: restoreWatchdogIgnored counts only live restored alerts and sweeps stale permanent markers', async () => {
  const key = await storageKeyOf()
  const staleId = 'worker_stalled_or_orphan:ctx_gone'
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {
          [staleId]: {
            signature: 'sig-gone',
            kind: 'worker_stalled_or_orphan',
            permanentlyIgnoredSignature: 'perm-gone',
          },
        },
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = orphanWorktreeState()
  target.workerListFails = true
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = before.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alert)
    assert.ok(storedWatchdog(worker)[staleId], 'the failed probe keeps the stale entry until restore')
    await worker.request('taskflow.ignoreWatchdogAlert', { alertId: alert.id, permanent: true })
    const restored = await worker.request('taskflow.restoreWatchdogIgnored', {})
    assert.equal(restored.restoredCount, 1, 'only the live alert is counted')
    assert.equal(
      storedWatchdog(worker)[staleId]?.permanentlyIgnoredSignature,
      undefined,
      'the stale permanent marker is swept',
    )
    assert.equal(storedWatchdog(worker)[alert.id]?.permanentlyIgnoredSignature, undefined)
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------------------------------ 0.6.0 cleanup / MCP / storage */

test('0.6 cleanup calls closeChats on Condition-B chats and closes the non-Home root after reclaim', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  const clock = { value: Date.now() }
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt: clock.value - 1000,
          },
        ],
        decisions: [],
        onboardingOpened: true,
      },
    },
  })
  const { worker } = await mount(target, { now: () => clock.value, host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.ok(
      target.closeChatsCalls.some((call) => call.botId === 'bot-pm' && call.chatIds.includes('chat-pm')),
      'downstream closeChats is attempted for a Condition-B chat',
    )
    const persisted = persistedState(worker) as {
      bindings?: { targetChatId: string; status: string }[]
    }
    assert.equal(
      persisted.bindings?.find((binding) => binding.targetChatId === 'chat-pm')?.status,
      'released',
      'a successful closeChats releases the matching structured binding',
    )
    assert.equal(
      target.closeChatsCalls.some((call) => call.botId === 'bot-orch'),
      false,
      'the root is never closed in the same pass as the unbind handoff',
    )
    clock.value += 11_000
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.ok(
      target.closeChatsCalls.some((call) => call.botId === 'bot-orch' && call.chatIds.includes('chat-root')),
      'closeOrchestratorOnReclaim defaults to true and closes the non-Home root on the next round',
    )
  } finally {
    await worker.deactivate()
  }
})

test('closeOrchestratorOnReclaim can be turned off and a root refusal never blocks the card', async () => {
  const offTarget = state()
  keepRootOpen(offTarget)
  settleDownstreamWorker(offTarget)
  offTarget.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  offTarget.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  const clock = { value: Date.now() }
  const off = await mount(offTarget, { now: () => clock.value })
  try {
    await settle(off.worker)
    await off.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', closeOrchestratorOnReclaim: false })
    await off.worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    offTarget.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await off.worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await off.worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal(
      offTarget.closeChatsCalls.some((call) => call.botId === 'bot-orch'),
      false,
      'turning the setting off never closes the root',
    )
  } finally {
    await off.worker.deactivate()
  }

  const refusedTarget = state()
  keepRootOpen(refusedTarget)
  settleDownstreamWorker(refusedTarget)
  refusedTarget.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  refusedTarget.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  refusedTarget.closeChatOutcomes['chat-root'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const refused = await mount(refusedTarget, { now: () => clock.value })
  try {
    await settle(refused.worker)
    await refused.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await refused.worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    refusedTarget.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await refused.worker.request('taskflow.getSnapshot', { refresh: true })
    clock.value += 11_000
    await refused.worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await refused.worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed', 'a refused root close never blocks card completion')
    assert.match(snapshot.cards[0]?.cleanupOrchestratorNote ?? '', /标签页正被查看/)
  } finally {
    await refused.worker.deactivate()
  }
})

test('a looking refusal keeps cleaning with the hint and 一键重试关闭 advances to reclaimed', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.cleanupState, 'cleaning')
    assert.match(card?.cleanupMessage ?? '', /标签页正被查看，切离后自动完成/)
    assert.equal(card?.cleanupIssues?.[0]?.kind, 'looking')
    assert.equal(card?.cleanupIssues?.[0]?.retryable, true)

    target.closeChatOutcomes['chat-pm'] = { status: 'closed' }
    const retry = await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    assert.equal(retry.ok, true)
    assert.equal(retry.cleanupState, 'reclaimed')
    const after = await worker.request('taskflow.getSnapshot', {})
    assert.equal(after.cards.find((candidate) => candidate.cardId === 'chat-root')?.cleanupState, 'reclaimed')
  } finally {
    await worker.deactivate()
  }
})

test('an open-items refusal retries boundedly with the Chinese reason', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'It has open items.' }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.cleanupState, 'cleaning')
    assert.match(card?.cleanupMessage ?? '', /仍有未关闭 Item/)
    assert.equal(card?.cleanupIssues?.[0]?.category, 'open_items')
  } finally {
    await worker.deactivate()
  }
})

test('an older Orca without bot chats close degrades to the old reclaim and emits one gentle warning', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.closeChatsSupported = false
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    const before = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      before.warnings.filter((warning) => warning.includes('不支持自动关闭会话')).length,
      1,
      'the degradation hint is already stable before any cleanup/watchdog trigger',
    )
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal(
      snapshot.warnings.filter((warning) => warning.includes('不支持自动关闭会话')).length,
      1,
      'the degraded mode shows exactly one gentle snapshot warning',
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const again = await worker.request('taskflow.getSnapshot', {})
    assert.equal(
      again.warnings.filter((warning) => warning.includes('不支持自动关闭会话')).length,
      1,
      'the hint stays deduped across repeated cycles',
    )
    assert.equal(target.closeChatsCalls.length, 0, 'the cached unsupported flag never spawns again')
  } finally {
    await worker.deactivate()
  }
})

async function waitForMcpUrl(runtime: () => WorkerRuntime | null): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const url = runtime()?.mcpUrl
    if (url) return url
    await delay(20)
  }
  throw new Error('the MCP endpoint never started')
}

async function mcpCall(url: string, name: string, args: unknown): Promise<{
  isError?: boolean
  result: { ok: boolean; [key: string]: unknown }
}> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const payload = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] }
  }
  return {
    ...(payload.result.isError ? { isError: true } : {}),
    result: JSON.parse(payload.result.content[0]!.text) as { ok: boolean; [key: string]: unknown },
  }
}

test('the loopback MCP tools persist bindings/decisions, route handoffs and stay idempotent', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-1' }
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)

    const invalid = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: 'x'.repeat(141),
      options: [{ label: 'A' }],
    })
    assert.equal(invalid.isError, true)
    assert.equal(invalid.result.ok, false)

    const dispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: '做调研',
      chatId: 'chat-pm',
      currentAction: '拆解问题',
    })
    assert.equal(dispatch.result.ok, true)
    assert.equal(dispatch.result.chatId, 'chat-pm')
    assert.ok(dispatch.result.messageId)
    assert.equal(target.handoffs.at(-1)?.bot, 'PM')
    assert.equal(target.handoffs.at(-1)?.chat, 'chat-pm')
    const dispatchBody = target.handoffs.at(-1)?.body ?? ''
    assert.match(
      dispatchBody,
      /orca orchestration send --to orca_session_id:chat-root --type handoff/,
      'the dispatched body tells the downstream bot exactly how to return to the origin chat',
    )
    assert.ok(
      dispatchBody.startsWith(buildReturnCommandHint('chat-root')),
      'return/no-reply guidance is at the very head of dispatch before business prose',
    )
    assert.match(dispatchBody, /ORCA_AGENT_SESSION_ID/)
    assert.match(dispatchBody, /orca bot chats --json/)
    const beforeOversizedDispatch = target.handoffs.length
    const oversizedDispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '超长正文',
      body: '字'.repeat(7800),
      chatId: 'chat-pm',
    })
    assert.equal(oversizedDispatch.result.ok, false)
    assert.match(String(oversizedDispatch.result.error), /安全投递上限.*压缩正文或落盘/)
    assert.equal(target.handoffs.length, beforeOversizedDispatch, 'oversized dispatch sends nothing')
    let persisted = persistedState(worker) as {
      bindings?: { sessionId: string; targetChatId: string; targetBot: string; status: string; roleTopic?: string; currentAction?: string }[]
      decisions?: { decisionId: string; status: string; answer?: string; routedToChatId?: string }[]
    }
    assert.equal(persisted.bindings?.length, 1)
    assert.deepEqual(
      {
        sessionId: persisted.bindings?.[0]?.sessionId,
        targetChatId: persisted.bindings?.[0]?.targetChatId,
        targetBot: persisted.bindings?.[0]?.targetBot,
        status: persisted.bindings?.[0]?.status,
        roleTopic: persisted.bindings?.[0]?.roleTopic,
        currentAction: persisted.bindings?.[0]?.currentAction,
      },
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        roleTopic: '调研',
        currentAction: '拆解问题',
      },
    )

    const request = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '要不要合并',
      options: [{ label: '合并', detail: '直接合并' }, { label: '先观察' }],
      recommended: '合并',
      context: '测试背景',
    })
    assert.equal(request.result.ok, true)
    const decisionId = request.result.decisionId as string
    assert.ok(decisionId)
    assert.equal(target.handoffs.at(-1)?.bot, 'Orch')
    assert.equal(target.handoffs.at(-1)?.chat, 'chat-root')
    assert.match(target.handoffs.at(-1)?.body ?? '', /orca bot item set <n> --status needs-you/)
    assert.match(target.handoffs.at(-1)?.body ?? '', new RegExp(decisionId))
    const requestBody = target.handoffs.at(-1)?.body ?? ''
    assert.equal((requestBody.match(/```json/g) ?? []).length, 1, 'decision notification has one JSON payload')
    assert.equal(requestBody.includes('来源下游会话：'), false, 'no duplicate prose list')
    const requestJson = requestBody.match(/```json\n([^\n]+)\n```/)
    assert.ok(requestJson, 'decision notification keeps one compact JSON block')
    const requestPayload = JSON.parse(requestJson![1]!) as Record<string, unknown>
    assert.equal(requestPayload.decisionId, decisionId)
    assert.equal(requestPayload.sourceBot, 'PM')
    assert.equal(requestPayload.sourceChatId, 'chat-pm')
    const handoffsAfterRequest = target.handoffs.length
    const requestAgain = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '要不要合并',
      options: [{ label: '合并', detail: '直接合并' }, { label: '先观察' }],
      recommended: '合并',
      context: '测试背景',
    })
    assert.equal(requestAgain.result.decisionId, decisionId)
    assert.equal(requestAgain.result.idempotent, true)
    assert.equal(target.handoffs.length, handoffsAfterRequest, 'idempotent request does not re-send')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.decisions?.length, 1)
    assert.equal(persisted.decisions?.[0]?.status, 'open')

    const oversizedAnswer = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId,
      answer: 'x'.repeat(2001),
    })
    assert.equal(oversizedAnswer.isError, true)
    assert.match(String(oversizedAnswer.result.error), /安全投递上限.*压缩正文或落盘/)
    const answer = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '先观察' })
    assert.equal(answer.result.ok, true)
    assert.equal(answer.result.status, 'resolved')
    assert.equal(target.handoffs.at(-1)?.bot, 'PM')
    assert.equal(target.handoffs.at(-1)?.chat, 'chat-pm')
    const answerBody = target.handoffs.at(-1)?.body ?? ''
    assert.match(answerBody, /先观察/)
    assert.match(
      answerBody,
      /orca orchestration send --to orca_session_id:chat-root --type handoff/,
      'the answer routed to the downstream bot carries the same targeted return command',
    )
    assert.ok(
      answerBody.startsWith(buildReturnCommandHint('chat-root')),
      'return/no-reply guidance is at the very head of answerDecision before business prose',
    )
    const handoffsAfterAnswer = target.handoffs.length
    const answerAgain = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '先观察' })
    assert.equal(answerAgain.result.alreadyResolved, true)
    assert.equal(target.handoffs.length, handoffsAfterAnswer, 'resolved decisions are idempotent')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.decisions?.[0]?.status, 'resolved')
    assert.equal(persisted.decisions?.[0]?.answer, '先观察')

    target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
    const closed = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm', sessionId: 'chat-root' })
    assert.equal(closed.result.ok, true)
    assert.equal(closed.result.status, 'closed')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.bindings?.[0]?.status, 'released')
    assert.ok(
      target.closeChatsCalls.some((call) => call.botId === 'bot-pm' && call.chatIds.includes('chat-pm')),
    )

    target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'in_progress', chat: { id: 'chat-pm' } }]
    const blocked = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm', sessionId: 'chat-root' })
    assert.equal(blocked.result.ok, false)
    assert.match(String(blocked.result.error), /未关闭 Item/)
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 loopback MCP list_decisions and dismiss_decision enforce ownership, notify-first and persistence', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-mcp' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)

    const first = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '选方案 A 还是 B？',
      options: [{ label: 'A', detail: '直接执行' }, { label: 'B' }],
      recommended: 'A',
      multi: true,
      context: '背'.repeat(600),
      sourceBot: 'PM',
    })
    assert.equal(first.result.ok, true)
    const firstId = first.result.decisionId as string
    const second = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '后续要保留吗？',
      options: [{ label: '保留' }],
      context: '短背景',
      sourceBot: 'PM',
    })
    assert.equal(second.result.ok, true)
    const secondId = second.result.decisionId as string

    const listed = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-root' })
    assert.equal(listed.result.ok, true)
    const decisions = listed.result.decisions as {
      decisionId: string
      ask: string
      options: { label: string; detail?: string }[]
      recommended?: string
      multi?: boolean
      context?: string
      sourceBot: string
      sourceChatId: string
      createdAt: number
    }[]
    assert.deepEqual(
      decisions.map((decision) => decision.decisionId).sort(),
      [firstId, secondId].sort(),
    )
    const listedFirst = decisions.find((decision) => decision.decisionId === firstId)!
    assert.equal(listedFirst.recommended, 'A')
    assert.equal(listedFirst.multi, true)
    assert.equal(listedFirst.sourceBot, 'PM')
    assert.equal(listedFirst.sourceChatId, 'chat-pm')
    assert.equal(typeof listedFirst.createdAt, 'number')
    assert.equal(listedFirst.context?.length, 400, 'list context is capped at 400 chars')
    assert.deepEqual(listedFirst.options[0], { label: 'A', detail: '直接执行' })

    const badList = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-missing' })
    assert.equal(badList.result.ok, false)
    assert.match(String(badList.result.error), /有效的编排会话/)

    // A failed downstream query must never be mistaken for a missing chat and must never fall back
    // to `chat: 'new'`: even though sendHandoff would succeed, both answer and dismiss stay open.
    target.botChatsFail = true
    const handoffsBeforeQueryFailure = target.handoffs.length
    const failedAnswerQuery = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId: secondId,
      answer: '保留',
    })
    assert.equal(failedAnswerQuery.result.ok, false)
    assert.match(String(failedAnswerQuery.result.error), /查询下游会话失败/)
    const failedDismissQuery = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: firstId,
      reason: '查询失败不更新',
      sessionId: 'chat-root',
    })
    assert.equal(failedDismissQuery.result.ok, false)
    assert.match(String(failedDismissQuery.result.error), /查询下游会话失败/)
    assert.equal(target.handoffs.length, handoffsBeforeQueryFailure, 'query failure sends no notification at all')
    const persistedAfterQueryFailure = persistedState(worker) as {
      decisions?: { decisionId: string; status: string }[]
    }
    assert.equal(
      persistedAfterQueryFailure.decisions?.find((decision) => decision.decisionId === firstId)?.status,
      'open',
    )
    assert.equal(
      persistedAfterQueryFailure.decisions?.find((decision) => decision.decisionId === secondId)?.status,
      'open',
    )
    target.botChatsFail = false

    const otherOwnership = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: firstId,
      reason: '越权作废',
      sessionId: 'chat-pm',
    })
    assert.equal(otherOwnership.result.ok, false)
    assert.match(String(otherOwnership.result.error), /归属不一致/)
    let persisted = persistedState(worker) as {
      decisions?: {
        decisionId: string
        status: string
        dismissReason?: string
        dismissedAt?: number
        dismissNotified?: boolean
      }[]
    }
    assert.equal(persisted.decisions?.find((decision) => decision.decisionId === firstId)?.status, 'open')

    target.handoffError = '下游不可达'
    const failedNotify = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: firstId,
      reason: '已被 owner 新消息替代',
      sessionId: 'chat-root',
    })
    assert.equal(failedNotify.result.ok, false)
    assert.match(String(failedNotify.result.error), /通知下游失败/)
    persisted = persistedState(worker) as typeof persisted
    assert.equal(
      persisted.decisions?.find((decision) => decision.decisionId === firstId)?.status,
      'open',
      'a failed downstream notification keeps the decision open',
    )

    target.handoffError = null
    const handoffsBeforeDismiss = target.handoffs.length
    const dismissed = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: firstId,
      reason: '已被 owner 新消息替代',
      sessionId: 'chat-root',
    })
    assert.equal(dismissed.result.ok, true)
    assert.equal(dismissed.result.status, 'dismissed')
    assert.equal(dismissed.result.notified, true)
    assert.equal(target.handoffs.length, handoffsBeforeDismiss + 1)
    const dismissHandoff = target.handoffs.at(-1)!
    assert.equal(dismissHandoff.bot, 'PM')
    assert.equal(dismissHandoff.chat, 'chat-pm')
    assert.match(dismissHandoff.body, /\[task-flow:decision\] 决策已作废\/由 owner 新消息替代/)
    assert.match(dismissHandoff.subject, /决策已作废/)
    persisted = persistedState(worker) as typeof persisted
    const persistedFirst = persisted.decisions?.find((decision) => decision.decisionId === firstId)
    assert.equal(persistedFirst?.status, 'dismissed')
    assert.equal(persistedFirst?.dismissReason, '已被 owner 新消息替代')
    assert.equal(typeof persistedFirst?.dismissedAt, 'number')
    assert.equal(persistedFirst?.dismissNotified, true)

    const dismissedAgain = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: firstId,
      reason: '重复作废',
      sessionId: 'chat-root',
    })
    assert.equal(dismissedAgain.result.ok, true)
    assert.equal(dismissedAgain.result.alreadyDismissed, true)
    assert.equal(dismissedAgain.result.idempotent, true)
    assert.equal(target.handoffs.length, handoffsBeforeDismiss + 1, 'idempotent dismiss never re-sends')

    const answerDismissed = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId: firstId,
      answer: 'A',
    })
    assert.equal(answerDismissed.result.ok, false)
    assert.match(String(answerDismissed.result.error), /已作废/)

    const answered = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId: secondId,
      answer: '保留',
    })
    assert.equal(answered.result.ok, true)
    const dismissResolved = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: secondId,
      reason: '试图作废已解决',
    })
    assert.equal(dismissResolved.result.ok, false)
    assert.match(String(dismissResolved.result.error), /resolved/)

    const third = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '静默作废？',
      options: [{ label: '是' }],
      sourceBot: 'PM',
    })
    const thirdId = third.result.decisionId as string
    const handoffsBeforeSilent = target.handoffs.length
    const silent = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: thirdId,
      reason: '无需通知下游',
      notifyDownstream: false,
    })
    assert.equal(silent.result.ok, true)
    assert.equal(silent.result.notified, false)
    assert.equal(target.handoffs.length, handoffsBeforeSilent, 'notifyDownstream=false sends nothing')
    persisted = persistedState(worker) as typeof persisted
    assert.equal(persisted.decisions?.find((decision) => decision.decisionId === thirdId)?.dismissNotified, false)

    const listAfter = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-root' })
    const remaining = listAfter.result.decisions as { decisionId: string }[]
    assert.equal(remaining.length, 0, 'dismissed/resolved decisions are excluded from the open list')
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 decision notifications and audit dismissReason redact sensitive fields while keeping plain text', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-redact' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '密钥：ASK_SECRET，token=ASK_TOKEN',
      options: [{ label: 'A' }],
      context: '路径：/Users/ask/private token：CTX_TOKEN',
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = requested.result.decisionId as string
    const requestHandoff = target.handoffs.at(-1)!
    assert.equal(requestHandoff.subject.includes('ASK_SECRET'), false, JSON.stringify(requestHandoff))
    assert.equal(requestHandoff.subject.includes('ASK_TOKEN'), false)
    assert.equal(requestHandoff.body.includes('ASK_SECRET'), false)
    assert.equal(requestHandoff.body.includes('ASK_TOKEN'), false)
    assert.equal(requestHandoff.body.includes('CTX_TOKEN'), false)
    assert.equal(requestHandoff.body.includes('/Users/ask/private'), false)
    assert.match(requestHandoff.subject, /已脱敏/)
    assert.match(requestHandoff.body, /已脱敏/)

    const dismissed = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId,
      reason: '密码：REASON_SECRET，路径：/Users/reason/private token：PLAIN_TOKEN',
      sessionId: 'chat-root',
    })
    assert.equal(dismissed.result.ok, true)
    const dismissHandoff = target.handoffs.at(-1)!
    assert.equal(dismissHandoff.subject.includes('ASK_SECRET'), false)
    assert.equal(dismissHandoff.subject.includes('ASK_TOKEN'), false)
    assert.equal(dismissHandoff.body.includes('ASK_SECRET'), false)
    assert.equal(dismissHandoff.body.includes('ASK_TOKEN'), false)
    assert.equal(dismissHandoff.body.includes('REASON_SECRET'), false)
    assert.equal(dismissHandoff.body.includes('PLAIN_TOKEN'), false)
    assert.equal(dismissHandoff.body.includes('/Users/reason/private'), false)
    assert.match(dismissHandoff.body, /原因含敏感信息，已脱敏/)
    const persistedDecision = (
      persistedState(worker) as {
        decisions?: { decisionId: string; dismissReason?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === decisionId)
    assert.equal(persistedDecision?.dismissReason, '原因含敏感信息，已脱敏')

    const secondRequest = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '第二个敏感作废用例',
      options: [{ label: '好' }],
      sourceBot: 'PM',
    })
    assert.equal(secondRequest.result.ok, true)
    const secondId = secondRequest.result.decisionId as string
    const quoted = 'synSecret123'
    const jwtA = ['eyJ', 'headerAAA'].join('') + '.payloadAAA123.signatureAAA123'
    const jwtB = ['eyJ', 'headerBBB'].join('') + '.payloadBBB123.signatureBBB123'
    const sensitiveReason = `token="${quoted}" ${JSON.stringify({ token: quoted })} Authorization: Bearer ${quoted} ${jwtA} ${jwtB}`
    const secondDismiss = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId: secondId,
      reason: sensitiveReason,
      sessionId: 'chat-root',
    })
    assert.equal(secondDismiss.result.ok, true)
    const secondHandoff = target.handoffs.at(-1)!
    for (const text of [secondHandoff.subject, secondHandoff.body]) {
      assert.equal(text.includes(quoted), false)
      assert.equal(text.includes(jwtA), false)
      assert.equal(text.includes(jwtB), false)
      assert.equal(text.includes('Authorization: Bearer'), false)
    }
    const secondPersisted = (
      persistedState(worker) as {
        decisions?: { decisionId: string; dismissReason?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === secondId)
    assert.equal(secondPersisted?.dismissReason, '原因含敏感信息，已脱敏')
  } finally {
    await worker.deactivate()
  }
})

test('R2 C/D: downstream bodies and saved answer redact auth/JSON/JWT secrets while keeping Chinese slash prose intact', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-r2-cd' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const quoted = 'synSecret123'
    const jwtA = ['eyJ', 'headerAAA'].join('') + '.' + 'payloadAAA123' + '.' + 'signatureAAA123'
    const jwtB = ['eyJ', 'headerBBB'].join('') + '.' + 'payloadBBB123' + '.' + 'signatureBBB123'
    const prose = '按开发/测试/上线顺序执行，不得跳过测试。'
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: `${prose} token="${quoted}" ${jwtA} ${jwtB}`,
      options: [{ label: 'A' }],
      context: `Authorization: Bearer ${quoted} and {"token":"${quoted}"}`,
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = requested.result.decisionId as string
    const requestHandoff = target.handoffs.at(-1)!
    for (const text of [requestHandoff.subject, requestHandoff.body]) {
      assert.equal(text.includes(quoted), false)
      assert.equal(text.includes(jwtA), false)
      assert.equal(text.includes(jwtB), false)
      assert.equal(text.includes('Authorization: Bearer'), false)
      assert.match(text, /按开发\/测试\/上线顺序执行，不得跳过测试。/)
    }

    const answerText = `${prose} Authorization: Bearer ${quoted} 路径：/tmp/example.db 文件=/Users/foo/bar.json`
    const answered = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId,
      answer: answerText,
    })
    assert.equal(answered.result.ok, true)
    const answerHandoff = target.handoffs.at(-1)!
    assert.equal(answerHandoff.body.includes(quoted), false)
    assert.equal(answerHandoff.body.includes('/tmp/example.db'), false)
    assert.equal(answerHandoff.body.includes('/Users/foo/bar.json'), false)
    assert.match(answerHandoff.body, /按开发\/测试\/上线顺序执行，不得跳过测试。/)
    const persisted = persistedState(worker) as {
      decisions?: { decisionId: string; answer?: string }
    }
    const saved = persisted.decisions?.find((decision) => decision.decisionId === decisionId)
    assert.ok(saved?.answer)
    assert.equal(saved.answer.includes(quoted), false)
    assert.equal(saved.answer.includes('/tmp/example.db'), false)
    assert.equal(saved.answer.includes('/Users/foo/bar.json'), false)
    assert.match(saved.answer, /按开发\/测试\/上线顺序执行，不得跳过测试。/)
  } finally {
    await worker.deactivate()
  }
})

test('R2 G: malformed chats rows fail closed and dismiss never falls back to a new chat', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-r2-g' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '畸形会话列表不能当成空列表',
      options: [{ label: '好' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = requested.result.decisionId as string
    const handoffsBefore = target.handoffs.length
    target.botChatsMalformed = true
    const dismissed = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId,
      reason: '应查询失败',
      sessionId: 'chat-root',
    })
    assert.equal(dismissed.result.ok, false)
    assert.match(String(dismissed.result.error), /查询下游会话失败/)
    assert.equal(target.handoffs.length, handoffsBefore, 'no chat:new fallback is sent')
    const persisted = persistedState(worker) as {
      decisions?: { decisionId: string; status: string }[]
    }
    assert.equal(
      persisted.decisions?.find((decision) => decision.decisionId === decisionId)?.status,
      'open',
      'decision remains open after malformed query failure',
    )
  } finally {
    await worker.deactivate()
  }
})

test('R4 A legacy v0.14 and fingerprintless v2 open decisions dedupe by derived fingerprint', async () => {
  const at = Date.now() - 60_000
  const oldRow = {
    decisionId: 'dec-older-open',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '确认发版吗？',
    options: [{ label: '确认' }, { label: '暂缓' }],
    recommended: '确认',
    context: '发版背景',
    status: 'open',
    createdAt: at,
    updatedAt: at,
  }
  const input = {
    sessionId: 'chat-root',
    chatId: 'chat-pm',
    ask: '确认发版吗？',
    options: [{ label: '确认' }, { label: '暂缓' }],
    recommended: '确认',
    context: '发版背景',
    sourceBot: 'PM',
  }
  for (const mode of ['legacy', 'v2'] as const) {
    const target = state()
    keepRootOpen(target)
    settleDownstreamWorker(target)
    target.handoffReceipt = { message: '', messageId: `msg-r4-a-${mode}` }
    const storage =
      mode === 'legacy'
        ? {
            [LEGACY_STORAGE_KEY]: {
              onboardingOpened: true,
              cards: {},
              watchdog: {},
              todos: [],
              bindings: [
                {
                  sessionId: 'chat-root',
                  targetChatId: 'chat-pm',
                  targetBot: 'PM',
                  status: 'active',
                  updatedAt: at,
                },
              ],
              decisions: [oldRow],
              discoveredEdges: [],
            },
          }
        : {
            [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
            [STORAGE_SHARD_KEYS.cards]: { cards: {}, todos: [] },
            [STORAGE_SHARD_KEYS.bindings]: [
              {
                sessionId: 'chat-root',
                targetChatId: 'chat-pm',
                targetBot: 'PM',
                status: 'active',
                updatedAt: at,
              },
            ],
            [STORAGE_SHARD_KEYS.edges]: [],
            [STORAGE_SHARD_KEYS.watchdog]: {},
            [STORAGE_SHARD_KEYS.decisions]: [oldRow],
          }
    const host = mockHost({
      settings: { orchestratorBot: 'Orch' },
      storage: storage as never,
    })
    const { worker, runtime } = await mount(target, { mcpPort: 0, host })
    try {
      await settle(worker)
      await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
      const url = await waitForMcpUrl(runtime)
      const handoffsBefore = target.handoffs.length
      const retried = await mcpCall(url, 'taskflow_request_decision', input)
      assert.equal(retried.result.ok, true, `${mode} retry succeeds`)
      assert.equal(retried.result.decisionId, 'dec-older-open', `${mode} reuses old decision id`)
      assert.equal(retried.result.idempotent, true, `${mode} reports idempotent`)
      assert.equal(target.handoffs.length, handoffsBefore, `${mode} sends no extra notification`)
      const persisted = persistedState(worker) as {
        decisions?: { decisionId: string; status: string; ask: string }[]
      }
      const open = (persisted.decisions ?? []).filter((decision) => decision.status === 'open')
      assert.equal(open.length, 1, `${mode} leaves exactly one open decision`)
      assert.equal(open[0]?.decisionId, 'dec-older-open')
      assert.equal(open[0]?.ask, '确认发版吗？')
      if (mode === 'legacy') {
        assert.equal(LEGACY_STORAGE_KEY in worker.host.data().storage, false, 'legacy key still deleted')
      }
    } finally {
      await worker.deactivate()
    }
  }
})

test('R4 B answerDecision rejects unquoted path/instruction join and preserves quoted suffix', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-r4-b' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '是否同意清理临时文件？',
      options: [{ label: '同意' }, { label: '拒绝' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = requested.result.decisionId as string
    const handoffsBefore = target.handoffs.length
    const rejected = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId,
      answer: '同意清理，但文件 /tmp/a.db不要删除。',
    })
    assert.equal(rejected.result.ok, false)
    assert.match(String(rejected.result.error), /引号/)
    assert.match(String(rejected.result.error), /空格|非敏感别名/)
    assert.equal(target.handoffs.length, handoffsBefore, 'ambiguous answer sends nothing')
    const stillOpen = (
      persistedState(worker) as {
        decisions?: { decisionId: string; status: string; answer?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === decisionId)
    assert.equal(stillOpen?.status, 'open')
    assert.equal(stillOpen?.answer, undefined)

    const accepted = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId,
      answer: '同意清理，但文件 "/tmp/a.db" 不要删除。',
    })
    assert.equal(accepted.result.ok, true)
    assert.equal(accepted.result.status, 'resolved')
    assert.equal(target.handoffs.length, handoffsBefore + 1)
    const body = target.handoffs.at(-1)?.body ?? ''
    assert.equal(body.includes('/tmp/a.db'), false)
    assert.ok(body.includes('不要删除。'), 'quoted path preserves the trailing prohibition')
    const saved = (
      persistedState(worker) as {
        decisions?: { decisionId: string; status: string; answer?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === decisionId)
    assert.equal(saved?.status, 'resolved')
    assert.ok(saved?.answer?.includes('不要删除。'))
    assert.equal(saved?.answer?.includes('/tmp/a.db'), false)

    const requestedChinese = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '是否清理配置？',
      options: [{ label: '同意' }, { label: '拒绝' }],
      sourceBot: 'PM',
    })
    assert.equal(requestedChinese.result.ok, true)
    const chineseDecisionId = requestedChinese.result.decisionId as string
    const chineseAnswer = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId: chineseDecisionId,
      answer: '同意清理，文件=/tmp/配置.json。',
    })
    assert.equal(chineseAnswer.result.ok, true)
    const chineseBody = target.handoffs.at(-1)?.body ?? ''
    assert.equal(chineseBody.includes('配置.json'), false)
    assert.equal(chineseBody.includes('/tmp/配置.json'), false)
    assert.ok(chineseBody.includes('文件=[路径已脱敏]'))
  } finally {
    await worker.deactivate()
  }
})

test('R4 C curly-quoted and spaced quoted paths never leak to notifications or re-mounted audit', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-r4-c' }
  const first = await mountWithActiveBinding(target)
  let decisionId = ''
  let persistedStorage: Record<string, unknown> = {}
  try {
    await settle(first.worker)
    await first.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(first.runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '是否清理？访问“/tmp/配置.json”',
      options: [{ label: '好' }],
      context: '文件="/tmp/项目 甲/配置.json"',
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    decisionId = requested.result.decisionId as string
    const requestHandoff = target.handoffs.at(-1)!
    for (const text of [requestHandoff.subject, requestHandoff.body]) {
      assert.equal(text.includes('配置.json'), false)
      assert.equal(text.includes('甲/配置.json'), false)
      assert.match(text, /路径已脱敏/)
    }
    const dismissed = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId,
      reason: '访问“/tmp/配置.json” 文件="/tmp/项目 甲/配置.json" 请确认',
      sessionId: 'chat-root',
    })
    assert.equal(dismissed.result.ok, true)
    const dismissHandoff = target.handoffs.at(-1)!
    for (const text of [dismissHandoff.subject, dismissHandoff.body]) {
      assert.equal(text.includes('配置.json'), false)
      assert.equal(text.includes('甲/配置.json'), false)
      assert.match(text, /路径已脱敏/)
    }
    const saved = (
      persistedState(first.worker) as {
        decisions?: { decisionId: string; ask?: string; context?: string; dismissReason?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === decisionId)
    assert.equal(saved?.ask?.includes('配置.json'), false)
    assert.equal(saved?.context?.includes('甲/配置.json'), false)
    assert.equal(saved?.dismissReason, '原因含敏感信息，已脱敏')
    persistedStorage = JSON.parse(
      JSON.stringify(first.worker.host.data().storage),
    ) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }

  const target2 = state()
  keepRootOpen(target2)
  settleDownstreamWorker(target2)
  target2.handoffReceipt = { message: '', messageId: 'msg-r4-c-remount' }
  const host2 = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: persistedStorage as never,
  })
  const second = await mount(target2, { mcpPort: 0, host: host2 })
  try {
    await settle(second.worker)
    await second.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const remounted = (
      persistedState(second.worker) as {
        decisions?: { decisionId: string; dismissReason?: string; ask?: string; context?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === decisionId)
    assert.equal(remounted?.dismissReason, '原因含敏感信息，已脱敏')
    assert.equal(remounted?.ask?.includes('配置.json'), false)
    assert.equal(remounted?.context?.includes('甲/配置.json'), false)
  } finally {
    await second.worker.deactivate()
  }
})

test('R3 P1-1 distinct sensitive requests stay distinct, true duplicates dedupe and colliding option labels are rejected', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-r3-p11' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const base = {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      options: [{ label: '删除' }, { label: '取消' }],
      recommended: '删除',
      sourceBot: 'PM',
    }
    const first = await mcpCall(url, 'taskflow_request_decision', {
      ...base,
      ask: '是否删除 /tmp/one.db？',
    })
    assert.equal(first.result.ok, true)
    const firstId = first.result.decisionId as string
    assert.ok(firstId)
    const handoffsAfterFirst = target.handoffs.length
    assert.equal(
      target.handoffs.at(-1)?.body.includes('/tmp/one.db'),
      false,
      'request notification redacts the path',
    )

    const second = await mcpCall(url, 'taskflow_request_decision', {
      ...base,
      ask: '是否删除 /tmp/two.db？',
    })
    assert.equal(second.result.ok, true)
    const secondId = second.result.decisionId as string
    assert.ok(secondId)
    assert.notEqual(secondId, firstId, 'two different path requests are not merged')
    assert.notEqual(second.result.idempotent, true, 'second request is not marked idempotent')
    assert.equal(target.handoffs.length, handoffsAfterFirst + 1, 'second request sends its own notification')

    const duplicate = await mcpCall(url, 'taskflow_request_decision', {
      ...base,
      ask: '是否删除 /tmp/two.db？',
    })
    assert.equal(duplicate.result.ok, true)
    assert.equal(duplicate.result.decisionId, secondId)
    assert.equal(duplicate.result.idempotent, true)
    assert.equal(target.handoffs.length, handoffsAfterFirst + 1, 'true duplicate sends no extra notification')

    const persisted = persistedState(worker) as {
      decisions?: { decisionId: string; ask: string; requestFingerprint?: string }[]
    }
    const rows = persisted.decisions ?? []
    assert.equal(rows.length, 2)
    const firstRow = rows.find((row) => row.decisionId === firstId)
    const secondRow = rows.find((row) => row.decisionId === secondId)
    assert.match(firstRow?.requestFingerprint ?? '', /^[0-9a-f]{64}$/)
    assert.match(secondRow?.requestFingerprint ?? '', /^[0-9a-f]{64}$/)
    assert.notEqual(firstRow?.requestFingerprint, secondRow?.requestFingerprint)
    for (const row of [firstRow, secondRow]) {
      assert.equal(row?.ask.includes('/tmp/'), false)
      assert.ok(row?.ask.includes('是否删除'))
      assert.equal((row?.requestFingerprint ?? '').includes('/tmp'), false)
    }

    const handoffsBeforeCollision = target.handoffs.length
    const collision = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '选择要删除的临时文件？',
      options: [{ label: '/tmp/one.db' }, { label: '/tmp/two.db' }],
      recommended: '/tmp/one.db',
      sourceBot: 'PM',
    })
    assert.equal(collision.result.ok, false)
    assert.match(String(collision.result.error), /脱敏后 label 重复/)
    assert.match(String(collision.result.error), /别名|短标签/)
    assert.equal(target.handoffs.length, handoffsBeforeCollision, 'collision creates no notification')
    const afterCollision = persistedState(worker) as { decisions?: { decisionId: string }[] }
    assert.equal(afterCollision.decisions?.length, 2, 'collision creates no decision')
  } finally {
    await worker.deactivate()
  }
})

test('R3 P1-2 final notification bodies and re-mounted audit reasons expose no Chinese-adjacent credentials or Unicode paths', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-r3-p12' }
  const first = await mountWithActiveBinding(target)
  const tokenSecret = 'SYN_TOKEN_ASK'
  const authSecret = 'SYN_AUTH_CTX'
  const reasonToken = 'SYN_TOKEN_REASON'
  const reasonAuth = 'SYN_AUTH_REASON'
  const filePath = '/tmp/配置.json'
  const userPath = '/Users/foo/项目/配置.json'
  const prose = '按开发/测试/上线顺序执行，不得跳过测试。'
  let decisionId = ''
  let persistedStorage: Record<string, unknown> = {}
  let dismissBody = ''
  try {
    await settle(first.worker)
    await first.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(first.runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: `${prose} 请用token="${tokenSecret}"`,
      options: [{ label: '好' }],
      context: `Authorization: Bearer "${authSecret}" 文件=${filePath}`,
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    decisionId = requested.result.decisionId as string
    const requestHandoff = target.handoffs.at(-1)!
    for (const text of [requestHandoff.subject, requestHandoff.body]) {
      assert.equal(text.includes(tokenSecret), false)
      assert.equal(text.includes(authSecret), false)
      assert.equal(text.includes('配置.json'), false)
      assert.equal(text.includes('/tmp/'), false)
      assert.ok(text.includes(prose), 'Chinese slash prose survives in request notification')
      assert.match(text, /已脱敏/)
    }

    const dismissed = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId,
      reason: `请用token="${reasonToken}" Authorization: Bearer "${reasonAuth}" 文件=${filePath} 路径为${userPath} ${prose}`,
      sessionId: 'chat-root',
    })
    assert.equal(dismissed.result.ok, true)
    const dismissHandoff = target.handoffs.at(-1)!
    dismissBody = dismissHandoff.body
    for (const text of [dismissHandoff.subject, dismissHandoff.body]) {
      for (const raw of [tokenSecret, authSecret, reasonToken, reasonAuth, '配置.json', '/Users/foo', '/tmp/']) {
        assert.equal(text.includes(raw), false, `dismiss notification leaks ${raw}`)
      }
      assert.ok(text.includes(prose))
      assert.match(text, /已脱敏/)
    }
    assert.match(dismissHandoff.body, /原因含敏感信息，已脱敏/)
    const saved = (
      persistedState(first.worker) as {
        decisions?: { decisionId: string; ask?: string; context?: string; dismissReason?: string }[]
      }
    ).decisions?.find((row) => row.decisionId === decisionId)
    assert.ok(saved?.ask?.includes(prose))
    assert.equal(saved?.ask?.includes(tokenSecret), false)
    assert.equal(saved?.context?.includes(authSecret), false)
    assert.equal(saved?.context?.includes('配置.json'), false)
    assert.equal(saved?.dismissReason, '原因含敏感信息，已脱敏')
    persistedStorage = JSON.parse(
      JSON.stringify(first.worker.host.data().storage),
    ) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }

  const target2 = state()
  keepRootOpen(target2)
  settleDownstreamWorker(target2)
  target2.handoffReceipt = { message: '', messageId: 'msg-r3-p12-remount' }
  const host2 = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: persistedStorage as never,
  })
  const second = await mount(target2, { mcpPort: 0, host: host2 })
  try {
    await settle(second.worker)
    await second.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const remounted = (
      persistedState(second.worker) as {
        decisions?: { decisionId: string; dismissReason?: string }[]
      }
    ).decisions?.find((row) => row.decisionId === decisionId)
    assert.equal(remounted?.dismissReason, '原因含敏感信息，已脱敏')
    assert.equal(dismissBody.includes(reasonToken), false)
  } finally {
    await second.worker.deactivate()
  }
})

test('v0.15.0 a dismissed decision survives a fresh runtime mount, stays idempotent and rejects answer', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-dismiss-remount' }
  const first = await mountWithActiveBinding(target)
  let decisionId = ''
  let persistedStorage: Record<string, unknown> = {}
  try {
    await settle(first.worker)
    await first.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(first.runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '重启后仍需作废？',
      options: [{ label: '是' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    decisionId = requested.result.decisionId as string
    const dismissed = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId,
      reason: '已由 owner 新消息替代',
      sessionId: 'chat-root',
    })
    assert.equal(dismissed.result.ok, true)
    persistedStorage = JSON.parse(
      JSON.stringify(first.worker.host.data().storage),
    ) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }

  const target2 = state()
  keepRootOpen(target2)
  settleDownstreamWorker(target2)
  target2.handoffReceipt = { message: '', messageId: 'msg-dismiss-remount-2' }
  const host2 = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: persistedStorage as never,
  })
  const second = await mount(target2, { mcpPort: 0, host: host2 })
  try {
    await settle(second.worker)
    await second.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(second.runtime)
    const handoffsBefore = target2.handoffs.length
    const listed = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-root' })
    assert.equal(listed.result.ok, true)
    assert.deepEqual(listed.result.decisions, [], 'dismissed decision remains excluded after restart')
    const again = await mcpCall(url, 'taskflow_dismiss_decision', {
      decisionId,
      reason: '再次作废',
      sessionId: 'chat-root',
    })
    assert.equal(again.result.ok, true)
    assert.equal(again.result.alreadyDismissed, true)
    assert.equal(again.result.idempotent, true)
    assert.equal(target2.handoffs.length, handoffsBefore, 'idempotent dismiss after restart sends nothing')
    const answer = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '是' })
    assert.equal(answer.result.ok, false)
    assert.match(String(answer.result.error), /已作废/)
    const persistedDecision = (
      persistedState(second.worker) as {
        decisions?: { decisionId: string; status: string; dismissReason?: string }[]
      }
    ).decisions?.find((decision) => decision.decisionId === decisionId)
    assert.equal(persistedDecision?.status, 'dismissed')
    assert.equal(persistedDecision?.dismissReason, '已由 owner 新消息替代')
  } finally {
    await second.worker.deactivate()
  }
})

test('mergeBindings keeps plugin storage primary and deduplicates legacy Markdown rows', () => {
  const merged = mergeBindings(
    [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        roleTopic: '调研',
        updatedAt: 1_700_000_000_000,
      },
    ],
    [
      { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'PM', status: 'waiting_user' },
      { sessionId: 'chat-root', targetChatId: 'chat-legacy', targetBot: 'Old', status: 'waiting_bot' },
    ],
  )
  assert.equal(merged.length, 2)
  assert.equal(merged[0]?.status, 'active')
  assert.equal(merged[0]?.roleTopic, '调研')
  assert.equal(merged[1]?.targetChatId, 'chat-legacy')
  assert.equal(merged[1]?.status, 'waiting_bot')
  assert.deepEqual(sanitizeBindings([{ sessionId: 'x' }, { sessionId: 'a', targetChatId: 'b', targetBot: 'T', status: 'bad' }]), [
    { sessionId: 'a', targetChatId: 'b', targetBot: 'T', status: 'active', updatedAt: 0 },
  ])
  assert.deepEqual(sanitizeDecisions([{ decisionId: 'd1' }, { decisionId: 'd2', sessionId: 's', targetChatId: 'c', targetBot: 'T', ask: 'Q', options: [{ label: 'A' }], status: 'resolved', answer: 'A' }]).length, 1)
})


/* ------------------------------------------------------------------ 0.6.0 review fixes */

test('watchdog relay_needs_you notifies the orchestrator and corrects the downstream sub-session', async () => {
  const target = state()
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      number: 7,
      title: '下游误设待你确认',
      status: 'needs_you',
      chat: { id: 'chat-pm' },
      question: {
        eventId: 'evt-1',
        text: '要不要合并',
        decisions: [
          {
            question: '要不要合并',
            replies: [
              { label: '合并', detail: '直接合并', recommended: true },
              { label: '先观察' },
            ],
          },
        ],
      },
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const cycle = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(cycle.ok, true)
    const downgrade = target.handoffs.find(
      (handoff) => handoff.bot === 'PM' && handoff.body.includes('task-flow:downgrade'),
    )
    assert.ok(downgrade, 'the downstream Bot receives the downgrade correction')
    assert.equal(downgrade.chat, 'chat-pm', 'the correction goes to the downstream sub-session')
    assert.notEqual(downgrade.chat, 'chat-root', 'never mis-sent to the orchestrator Home/root chat')
    assert.match(downgrade.body, /orca bot item set 7 --status planned/)
    assert.equal(
      (downgrade.body.match(/orca bot item set /g) ?? []).length,
      1,
      'the correction carries exactly one concrete command',
    )
    const notify = target.handoffs.find((handoff) => handoff.bot === 'Orch')
    assert.ok(notify, 'the orchestrator Bot is notified of the needs-you decision')
    assert.equal(notify.chat, 'chat-root')
    assert.match(notify.body, /要不要合并/)
    const persisted = persistedState(worker) as {
      decisions?: {
        decisionId: string
        status: string
        sessionId: string
        targetChatId: string
        targetBot: string
        requestFingerprint?: string
      }[]
    }
    assert.equal(persisted.decisions?.length, 1)
    assert.equal(persisted.decisions?.[0]?.status, 'open')
    assert.equal(persisted.decisions?.[0]?.sessionId, 'chat-root')
    assert.equal(persisted.decisions?.[0]?.targetChatId, 'chat-pm')
    assert.equal(persisted.decisions?.[0]?.targetBot, 'PM')
    assert.match(persisted.decisions?.[0]?.requestFingerprint ?? '', /^[0-9a-f]{64}$/)
    const decisionId = persisted.decisions?.[0]?.decisionId
    const orchestratorNotices = target.handoffs.filter((handoff) => handoff.bot === 'Orch').length
    const again = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(again.ok, true)
    const persistedAgain = persistedState(worker) as {
      decisions?: { decisionId: string; status: string; requestFingerprint?: string }[]
    }
    assert.equal(persistedAgain.decisions?.length, 1, 'relay retry remains idempotent')
    assert.equal(persistedAgain.decisions?.[0]?.decisionId, decisionId)
    assert.equal(persistedAgain.decisions?.[0]?.requestFingerprint, persisted.decisions?.[0]?.requestFingerprint)
    assert.equal(
      target.handoffs.filter((handoff) => handoff.bot === 'Orch').length,
      orchestratorNotices,
      'relay retry sends no extra orchestrator notice',
    )
  } finally {
    await worker.deactivate()
  }
})

test('watchdog auto_close_chat shows a gentle looking hint and closes on a later cycle', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.workers[0]!.startedAt = NOW - 30 * 60 * 60 * 1000
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 30 * 60 * 60 * 1000,
      home: false,
      closed: false,
    },
  ]
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(first.ok, true)
    const hint = first.watchdog.alerts.find((alert) => alert.subKind === 'orphan_downstream_chat')
    // P0-4: the looking backoff keeps `autoHandled` true, so it never enters the drawer / pill / mobile.
    assert.equal(hint, undefined, 'the looking backoff stays hidden (autoHandled)')
    assert.equal(first.watchdog.counts.warning, 0)
    assert.equal(first.watchdog.counts.total, 0)
    assert.equal(
      first.watchdog.alerts.some((alert) => alert.subKind === 'orphan_downstream_chat'),
      false,
      'looking backoff never enters the view',
    )
    const statusUpdates = worker.host.callsOf('statusBar.update') as { text: string; tone: string }[]
    assert.equal(statusUpdates.at(-1)?.tone, 'neutral', 'a looking hint never raises a top-bar warning')
    const persisted = persistedState(worker) as {
      watchdog?: Record<string, { attempts?: number; softHint?: string; retainedReason?: string }>
    }
    const entry = Object.values(persisted.watchdog ?? {})[0]
    assert.equal(entry?.attempts ?? 0, 0)
    assert.equal(entry?.softHint, 'looking')
    assert.equal(entry?.retainedReason, undefined, 'looking is not a permanent retained lock')
    assert.ok(
      target.closeChatsCalls.some((call) => call.botId === 'bot-pm' && call.chatIds.includes('chat-pm')),
    )

    delete target.closeChatOutcomes['chat-pm']
    clock.value += 16 * 60_000
    const second = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(second.ok, true)
    assert.equal(
      second.watchdog.alerts.some((alert) => alert.subKind === 'orphan_downstream_chat'),
      false,
      'once the tab is left the auto-close succeeds and the hint disappears',
    )
    assert.ok(
      target.closeChatsCalls.filter((call) => call.botId === 'bot-pm' && call.chatIds.includes('chat-pm'))
        .length >= 2,
      'the auto-close retries after the cooldown',
    )
  } finally {
    await worker.deactivate()
  }
})

test('MCP target/session validation, concurrency idempotency and protected close guards', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-pm'].push({ id: 'chat-home', title: 'Home', home: true, closed: false })
  target.handoffReceipt = { message: '', messageId: 'msg-1' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)

    const badSession = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-unknown',
      targetBot: 'PM',
      roleTopic: '调研',
      body: '做调研',
    })
    assert.equal(badSession.result.ok, false)
    assert.match(String(badSession.result.error), /sessionId/)

    const missingBot = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'NoSuchBot',
      roleTopic: '调研',
      body: '做调研',
    })
    assert.equal(missingBot.result.ok, false)
    assert.match(String(missingBot.result.error), /不存在/)

    const selfDispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'Orch',
      roleTopic: '调研',
      body: '做调研',
    })
    assert.equal(selfDispatch.result.ok, false)
    assert.match(String(selfDispatch.result.error), /编排 Bot 自身/)

    const homeDispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: '做调研',
      chatId: 'chat-home',
    })
    assert.equal(homeDispatch.result.ok, false)
    assert.match(String(homeDispatch.result.error), /Home/)
    assert.equal(target.handoffs.length, 0, 'rejected dispatches never send mail')

    const unknownSource = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-unknown',
      ask: '要不要合并',
      options: [{ label: 'A' }],
    })
    assert.equal(unknownSource.result.ok, false)
    assert.match(String(unknownSource.result.error), /活跃绑定/)
    assert.equal(target.handoffs.length, 0)

    const badRequestSession = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-unknown',
      chatId: 'chat-pm',
      ask: '要不要合并',
      options: [{ label: 'A' }],
    })
    assert.equal(badRequestSession.result.ok, false)
    assert.match(String(badRequestSession.result.error), /sessionId/)

    const dispatchArgs = {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: '做调研',
      chatId: 'chat-pm',
      currentAction: '拆解问题',
    }
    const [first, second] = await Promise.all([
      mcpCall(url, 'taskflow_dispatch', dispatchArgs),
      mcpCall(url, 'taskflow_dispatch', dispatchArgs),
    ])
    assert.equal(first.result.ok, true)
    assert.equal(second.result.ok, true)
    assert.equal(target.handoffs.length, 1, 'concurrent duplicate dispatches send one handoff')
    assert.ok(first.result.idempotent === true || second.result.idempotent === true)

    const closeCallsBefore = target.closeChatsCalls.length
    const protectedHome = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-home', bot: 'PM' })
    assert.equal(protectedHome.result.ok, false)
    assert.equal(protectedHome.result.reason, 'protected')
    const protectedRoot = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-root', sessionId: 'chat-root' })
    assert.equal(protectedRoot.result.ok, false)
    assert.equal(protectedRoot.result.reason, 'protected')
    const protectedOrch = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm', bot: 'Orch' })
    assert.equal(protectedOrch.result.ok, false)
    assert.equal(protectedOrch.result.reason, 'protected')
    assert.equal(target.closeChatsCalls.length, closeCallsBefore, 'protected chats are never sent to closeChats')

    target.itemsFailBots = ['bot-pm']
    const unknownItems = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm', sessionId: 'chat-root' })
    assert.equal(unknownItems.result.ok, false)
    assert.equal(unknownItems.result.reason, 'items_unknown')
    assert.equal(target.closeChatsCalls.length, closeCallsBefore, 'unknown items never fall through to closeChats')

    target.itemsFailBots = []
    const closed = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm', sessionId: 'chat-root' })
    assert.equal(closed.result.ok, true)
    assert.equal(closed.result.status, 'closed')
    const persisted = persistedState(worker) as {
      bindings?: { targetChatId: string; status: string }[]
    }
    assert.equal(persisted.bindings?.[0]?.status, 'released')
  } finally {
    await worker.deactivate()
  }
})

test('retryCloseChats refuses an unknown owner Bot explicitly instead of reclaiming silently', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-ghost'],
            },
          },
        },
        watchdog: {},
        todos: [],
        bindings: [],
        decisions: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const retried = await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    assert.equal(retried.cleanupState, 'blocked')
    assert.match(retried.message, /探针失败|无法确定该会话所属的 Bot/)
    assert.equal(target.closeChatsCalls.length, 0)
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { state?: string; closeIssues?: { message?: string }[] } }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'blocked')
    assert.match(cleanup?.closeIssues?.[0]?.message ?? '', /探针失败/)
  } finally {
    await worker.deactivate()
  }
})

test('root auto-close waits for unknown Items to become known before closing', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    clock.value += 11_000
    target.itemsFailBots = ['bot-orch']
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.closeChatsCalls.some((call) => call.botId === 'bot-orch'),
      false,
      'unknown Items are never read as zero: root close is skipped',
    )
    target.itemsFailBots = []
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.ok(
      target.closeChatsCalls.some((call) => call.botId === 'bot-orch' && call.chatIds.includes('chat-root')),
      'once Items are known the root closes on a later round',
    )
  } finally {
    await worker.deactivate()
  }
})

test('structured bindings and decisions are capped and expired resolved decisions are pruned', () => {
  const now = NOW
  const bindings = Array.from({ length: MAX_STORED_BINDINGS + 5 }, (_, index) => ({
    sessionId: 'chat-root',
    targetChatId: `chat-${index}`,
    targetBot: 'PM',
    status: 'active' as const,
    updatedAt: index,
  }))
  const trimmedBindings = trimBindings(bindings)
  assert.equal(trimmedBindings.length, MAX_STORED_BINDINGS)
  assert.equal(trimmedBindings[0]?.updatedAt, MAX_STORED_BINDINGS + 4)
  assert.equal(trimmedBindings.at(-1)?.updatedAt, 5)

  const baseDecision = {
    decisionId: 'd',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '要不要合并',
    options: [{ label: 'A' }],
    createdAt: now - STORED_DECISION_TTL_MS - 10_000,
    updatedAt: now - STORED_DECISION_TTL_MS - 10_000,
  }
  const decisions = [
    ...Array.from({ length: MAX_STORED_DECISIONS + 5 }, (_, index) => ({
      ...baseDecision,
      decisionId: `open-${index}`,
      status: 'open' as const,
      updatedAt: index,
    })),
    { ...baseDecision, decisionId: 'expired-resolved', status: 'resolved' as const, resolvedAt: now - STORED_DECISION_TTL_MS - 1 },
    { ...baseDecision, decisionId: 'recent-resolved', status: 'resolved' as const, resolvedAt: now - 1000, updatedAt: now - 1000 },
  ]
  const trimmedDecisions = trimDecisions(decisions, now)
  assert.equal(
    trimmedDecisions.filter((decision) => decision.status === 'open').length,
    MAX_STORED_DECISIONS + 5,
    'every open decision survives even beyond the old 200 cap',
  )
  assert.equal(trimmedDecisions.some((decision) => decision.decisionId === 'expired-resolved'), false)
  assert.equal(trimmedDecisions.some((decision) => decision.decisionId === 'recent-resolved'), true)
  assert.equal(trimmedDecisions[0]?.decisionId, 'recent-resolved')
})


/* ------------------------------------------------------------------ delivered downstream snapshot */

test('a delivered downstream under an active binding is shown 已交付·待收尾, never 正在 已转交', async () => {
  // 模拟 b27fd1ff：下游把 Item 全部关掉并已交付，但 1:N 绑定仍停在 active，currentAction 还是旧派单摘要。
  const target = state()
  keepRootOpen(target)
  target.itemsByBot['bot-orch'] = [
    { uid: 'item-root', title: '根 Item', status: 'done', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '已交付实现', status: 'done', chat: { id: 'chat-pm' } }]
  target.workers = []
  target.workerDetails = {}
  const clock = { value: Date.now() }
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            currentAction: '已转交产品经理处理',
            updatedAt: clock.value - 60_000,
          },
        ],
        decisions: [],
        onboardingOpened: true,
      },
    },
  })
  const { worker } = await mount(target, { now: () => clock.value, host })
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
    assert.ok(card, 'the orchestrator card is present')
    assert.equal(card!.lane, 'needs_confirm', 'a fully delivered card waits for closeout acceptance')
    assert.equal(card!.subStatus, '已交付·待收尾')
    const pm = card!.participants.find((participant) => participant.chatId === 'chat-pm')
    assert.equal(pm?.isDelivered, true, 'the delivered branch is flagged')
    assert.equal(pm?.activityText, '已交付·待收尾', 'the member chip is overridden')
    assert.doesNotMatch(card!.activityText, /正在\s*已转交/, 'the stale dispatch summary never surfaces as 正在')
    assert.doesNotMatch(pm?.activityText ?? '', /正在/, 'the delivered member no longer shows 正在')
  } finally {
    await worker.deactivate()
  }
})

test('a planned keepalive with a fresh reply is delivered end-to-end; a stale reply is not', async () => {
  // Path 4b: a downstream holds one planned keepalive and sent a fresh reply. Under an active binding
  // that has since been re-created, only a reply fresher than binding.updatedAt counts as delivery.
  const build = async (pmLastActivityAt: number, replyCreatedAt: number): Promise<{
    lane: string
    subStatus: string
    delivered: boolean
    activity: string
    cardActivity: string
  }> => {
    const target = state()
    keepRootOpen(target)
    target.itemsByBot['bot-orch'] = [
      { uid: 'item-root', title: '根 Item', status: 'planned', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
    ]
    target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }]
    target.workers = []
    target.workerDetails = {}
    const clock = { value: Date.now() }
    target.chatsByBot['bot-pm'] = [{ id: 'chat-pm', title: '执行任务', lastActivityAt: pmLastActivityAt, home: false, closed: false }]
    target.inbox = [
      {
        id: 'm-reply',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        subject: '已完成',
        created_at: new Date(replyCreatedAt).toISOString(),
        read: 1,
      },
    ]
    const key = await storageKeyOf()
    const host = mockHost({
      storage: {
        [key]: {
          cards: {},
          watchdog: {},
          todos: [],
          bindings: [
            {
              sessionId: 'chat-root',
              targetChatId: 'chat-pm',
              targetBot: 'PM',
              status: 'active',
              currentAction: '已转交产品经理处理',
              updatedAt: clock.value - 60_000,
            },
          ],
          decisions: [],
          onboardingOpened: true,
        },
      },
    })
    const { worker } = await mount(target, { now: () => clock.value, host })
    try {
      await settle(worker)
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      const card = snapshot.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
      const pm = card?.participants.find((participant) => participant.chatId === 'chat-pm')
      return {
        lane: card?.lane ?? '',
        subStatus: card?.subStatus ?? '',
        delivered: pm?.isDelivered ?? false,
        activity: pm?.activityText ?? '',
        cardActivity: card?.activityText ?? '',
      }
    } finally {
      await worker.deactivate()
    }
  }

  // Fresh: activity after the rebind (updatedAt = now-60s), reply created after updatedAt too.
  const fresh = await build(Date.now() - 30_000, Date.now() - 40_000)
  assert.equal(fresh.lane, 'needs_confirm', 'a fresh reply folds the keepalive into delivered')
  assert.equal(fresh.subStatus, '已交付·待收尾')
  assert.equal(fresh.delivered, true)
  assert.equal(fresh.activity, '已交付·待收尾')

  // Stale: activity older than the rebind (now-120s < updatedAt now-60s) → old reply must not deliver.
  const stale = await build(Date.now() - 120_000, Date.now() - 300_000)
  assert.equal(stale.lane, 'in_progress', 'a stale reply never folds a just-rebound chat into delivered')
  assert.equal(stale.delivered, false)
  assert.doesNotMatch(stale.cardActivity, /已交付·待收尾/)
})

test('the full-scan Orphan Reaper closes a settled detached old chat through closeChats and logs it', async () => {
  const target = state()
  target.chatsByBot['bot-pm'].push({
    id: 'chat-orphan',
    title: '旧孤儿',
    lastActivityAt: NOW - 5 * 60 * 60 * 1000,
    home: false,
    closed: false,
  })
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const cycle = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(cycle.ok, true)
    assert.ok(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-orphan')),
      'the reaper silently closed the detached orphan through bot chats close',
    )
    assert.equal(
      cycle.watchdog.alerts.some(
        (alert) => alert.subKind === 'orphan_downstream_chat' && alert.targetChatId === 'chat-orphan',
      ),
      false,
      'an A-class reaper close never shows in the drawer',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('chat-orphan') && /自动关闭|静默/.test(line)),
      'the silent close leaves a clear plugin log line',
    )
  } finally {
    await worker.deactivate()
  }
})

test('the Orphan Reaper never closes a detached chat that still has an open Item', async () => {
  const target = state()
  target.chatsByBot['bot-pm'].push({
    id: 'chat-busy',
    title: '忙孤儿',
    lastActivityAt: NOW - 5 * 60 * 60 * 1000,
    home: false,
    closed: false,
  })
  target.itemsByBot['bot-pm'].push({
    uid: 'item-busy',
    title: '还要做',
    status: 'in_progress',
    chat: { id: 'chat-busy' },
  })
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-busy')),
      false,
      'a chat with an open Item is never reaped',
    )
  } finally {
    await worker.deactivate()
  }
})

test('P0-3: a closeChats stderr with /Applications never leaks into snapshot.warnings (goes to orca.log)', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.workers[0]!.startedAt = NOW - 30 * 60 * 60 * 1000
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30 * 60 * 60 * 1000, home: false, closed: false },
  ]
  target.closeChatsError =
    'Command failed: /Applications/Orca.app/Contents/Resources/bin/orca bot chats close --bot bot-pm'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: false })
    assert.equal(
      snapshot.warnings.some((line) => line.includes('/Applications') || line.includes('Command failed')),
      false,
      'raw CLI path/command never leaks into snapshot.warnings',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('/Applications')),
      'the raw stderr is still logged to orca.log for diagnosis',
    )
  } finally {
    await worker.deactivate()
  }
})

test('P0-1: the Reaper fails safe when bot item list fails (unknown items are never zero)', async () => {
  const target = state()
  target.chatsByBot['bot-pm'].push({
    id: 'chat-orphan',
    title: '旧孤儿',
    lastActivityAt: NOW - 5 * 60 * 60 * 1000,
    home: false,
    closed: false,
  })
  target.itemsFailBots = ['bot-pm']
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-orphan')),
      false,
      'a failed bot item list makes the Reaper skip that bot',
    )
  } finally {
    await worker.deactivate()
  }
})

test('P1-R2: the Reaper 60s budget rolls back skipped closes and retries them next round (no 15min cooldown lock)', async () => {
  const target = state()
  target.itemsByBot = { 'bot-orch': [], 'bot-pm': [], 'bot-closeout': [] }
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-orphan-a', title: '旧孤儿A', lastActivityAt: NOW - 5 * 60 * 60 * 1000, home: false, closed: false },
    { id: 'chat-orphan-b', title: '旧孤儿B', lastActivityAt: NOW - 6 * 60 * 60 * 1000, home: false, closed: false },
  ]
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    // The first close burns the 60s round budget so the next queued close is skipped.
    target.onCloseChats = () => {
      clock.value += 61_000
    }
    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(first.ok, true)
    const firstAttempted = new Set(target.closeChatsCalls.flatMap((call) => call.chatIds))
    const orphanAttempts = ['chat-orphan-a', 'chat-orphan-b'].filter((chatId) => firstAttempted.has(chatId))
    assert.equal(orphanAttempts.length, 1, 'the 60s budget allows exactly one close before skipping the rest')
    const skipped = orphanAttempts[0] === 'chat-orphan-b' ? 'chat-orphan-a' : 'chat-orphan-b'
    assert.ok(
      worker.logs.some((line) => line.includes('60s 预算')),
      'the budget skip is logged for diagnosis',
    )
    const skippedId = `orphan_chat_or_item:orphan_downstream_chat:${skipped}`
    assert.equal((storedWatchdog(worker)[skippedId]?.attempts as number | undefined) ?? 0, 0, 'the skipped close is not booked as dispatched')
    assert.equal(storedWatchdog(worker)[skippedId]?.lastDispatchedAt, undefined)
    // Next round, still inside the 15-minute cooldown, the skipped close is retried.
    target.onCloseChats = undefined
    clock.value += 5 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.ok(
      target.closeChatsCalls.some((call) => call.chatIds.includes(skipped)),
      'the skipped close continues next round instead of being locked behind the cooldown',
    )
  } finally {
    await worker.deactivate()
  }
})

test('P1-R3: a reclaimed card backfills its residual with background priority and removes it from pendingChatIds', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 10 * 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'reclaimed',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-pm'],
              unboundSent: true,
              orchestratorRootClosed: true,
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  settleDownstreamWorker(target)
  // Keep the orchestrator root a live root even with the downstream Worker settled.
  target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [{ orcaSessionId: 'chat-root' }]
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 1000, home: false, closed: false },
  ]
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const attempt = target.closeChatsCalls.find((call) => call.chatIds.includes('chat-pm'))
    assert.ok(attempt, 'the reclaimed card backfills its residual')
    assert.equal(attempt?.priority, 'background', 'backfill never steals the interactive slot')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
    }
    assert.deepEqual(
      persisted.cards?.['chat-root']?.cleanup?.pendingChatIds,
      [],
      'a closed residual is removed from pendingChatIds',
    )
    const callsAfter = target.closeChatsCalls.length
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(target.closeChatsCalls.length, callsAfter, 'a closed residual is not closed twice')
  } finally {
    await worker.deactivate()
  }
})

test('P1-R3: reclaimed backfill honors unread/active-binding guards and backs off after a refusal', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 10 * 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'reclaimed',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-refused', 'chat-mail', 'chat-bound'],
              unboundSent: true,
              orchestratorRootClosed: true,
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  settleDownstreamWorker(target)
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-refused', title: 'A', status: 'done', chat: { id: 'chat-refused' } },
    { uid: 'item-mail', title: 'B', status: 'done', chat: { id: 'chat-mail' } },
    { uid: 'item-bound', title: 'C', status: 'done', chat: { id: 'chat-bound' } },
  ]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-refused', title: '被拒', lastActivityAt: NOW - 1000, home: false, closed: false },
    { id: 'chat-mail', title: '未读', lastActivityAt: NOW - 1000, home: false, closed: false },
    { id: 'chat-bound', title: '有绑定', lastActivityAt: NOW - 1000, home: false, closed: false },
  ]
  target.inbox = [
    {
      id: 'm-unread',
      from_handle: 'orca_session_id:chat-root',
      to_handle: 'orca_session_id:chat-mail',
      read: 0,
      created_at: new Date(NOW - 1000).toISOString(),
    },
  ]
  target.bindings = [{ sessionId: 'chat-root', targetChatId: 'chat-bound', targetBot: 'PM', status: 'active' }]
  target.closeChatOutcomes['chat-refused'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const refusedCalls = () => target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-refused'))
    assert.equal(refusedCalls().length, 1, 'the refused residual is attempted once')
    assert.equal(refusedCalls()[0]?.priority, 'background')
    const allAttempted = new Set(target.closeChatsCalls.flatMap((call) => call.chatIds))
    assert.equal(allAttempted.has('chat-mail'), false, 'unread mail blocks the backfill (guard ⑤)')
    assert.equal(allAttempted.has('chat-bound'), false, 'an active binding blocks the backfill (guard ⑥)')
    clock.value += 5 * 60_000
    await worker.request('taskflow.getSnapshot', { refresh: true })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(refusedCalls().length, 1, 'a refused residual is not hammered every 15s')
    clock.value += 11 * 60_000
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(refusedCalls().length, 2, 'after the cooldown it can be retried once')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
    }
    assert.deepEqual(
      [...(persisted.cards?.['chat-root']?.cleanup?.pendingChatIds ?? [])].sort(),
      ['chat-bound', 'chat-mail', 'chat-refused'],
      'unclosed residuals stay pending',
    )
  } finally {
    await worker.deactivate()
  }
})

test('taskflow_report relays from plugin:task-flow, writes atomic delivery evidence, stays monotonic and idempotent', async () => {
  const key = await storageKeyOf()
  const target = state()
  keepRootOpen(target)
  target.handoffReceipt = { message: '', messageId: 'msg-report-1' }
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            currentAction: '初始动作',
            dispatchKey: `sha256:${'a'.repeat(64)}`,
            updatedAt: NOW - 120_000,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const bindingOf = (): StoredBinding =>
      (persistedState(worker) as { bindings?: StoredBinding[] }).bindings!.find(
        (b) => b.targetChatId === 'chat-pm',
      )!

    const final = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '任务已完成，交付结果见说明',
      subject: '交付结果',
      kind: 'final',
      sourceBot: 'PM',
    })
    assert.equal(final.result.ok, true)
    assert.equal(final.result.messageId, 'msg-report-1')
    assert.equal(final.result.notified, true)
    assert.equal('dispatchKey' in (final.result.binding as Record<string, unknown>), false)
    const handoff = target.handoffs.at(-1)!
    assert.equal(handoff.bot, 'Orch', 'the recipient is the orchestrator bot, resolved not hardcoded')
    assert.equal(handoff.chat, 'chat-root', 'delivery target is strictly binding.sessionId')
    assert.equal(handoff.type, 'handoff')
    assert.equal(handoff.subject, '[task-flow:report] 来自「PM」：交付结果')
    assert.match(handoff.body, /^最终交付/m, 'the first line carries the final status semantics')
    assert.match(handoff.body, /来源 Bot：PM/)
    assert.match(handoff.body, /任务已完成，交付结果见说明/)
    assert.match(handoff.body, /请直接忠实转达 owner/)
    assert.match(handoff.body, /勿重复派单/)
    let binding = bindingOf()
    assert.ok(typeof binding.deliveredAt === 'number' && binding.deliveredAt >= NOW)
    assert.equal(binding.deliveredMessageId, 'msg-report-1')
    assert.equal(binding.deliveredKind, 'report')
    assert.match(binding.currentAction ?? '', /交付结果/)

    // progress after final: updates currentAction, never wakes orchestration by default, never rolls
    // deliveredAt back or overwrites the delivered final evidence.
    const deliveredAtBefore = binding.deliveredAt
    const beforeProgress = target.handoffs.length
    const progress = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '后台继续补充验证',
      kind: 'progress',
    })
    assert.equal(progress.result.ok, true)
    assert.equal(progress.result.notified, false)
    assert.equal('messageId' in progress.result, false, 'a silent progress never fabricates a messageId')
    assert.equal(target.handoffs.length, beforeProgress, 'progress defaults to no orchestration wake')
    binding = bindingOf()
    assert.equal(binding.deliveredAt, deliveredAtBefore, 'a late progress never rolls deliveredAt back')
    assert.equal(binding.deliveredMessageId, 'msg-report-1', 'progress never overwrites deliveredMessageId')
    assert.equal(binding.deliveredKind, 'report', 'deliveredKind stays report')
    assert.match(binding.currentAction ?? '', /后台继续/)

    // idempotency: an identical silent progress replay stays idempotent and sends nothing
    const replay = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '后台继续补充验证',
      kind: 'progress',
    })
    assert.equal(replay.result.ok, true)
    assert.equal(replay.result.idempotent, true)
    assert.equal(replay.result.notified, false)
    assert.equal('messageId' in replay.result, false)
    assert.equal('dispatchKey' in (replay.result.binding as Record<string, unknown>), false)
    assert.equal(target.handoffs.length, beforeProgress, 'an identical retry does not re-send')

    // a different silent progress also updates the binding without waking orchestration
    const different = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '另一次阶段性进展',
      kind: 'progress',
    })
    assert.equal(different.result.ok, true)
    assert.equal(different.result.notified, false)
    assert.equal(different.result.idempotent, undefined)
    assert.equal(target.handoffs.length, beforeProgress, 'silent progress never sends a handoff')
    assert.match(bindingOf().currentAction ?? '', /另一次阶段性进展/)

    // progress + notify:true wakes orchestration explicitly
    const notifiedProgress = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '需要编排介入的进展',
      kind: 'progress',
      notify: true,
    })
    assert.equal(notifiedProgress.result.ok, true)
    assert.equal(notifiedProgress.result.notified, true)
    assert.equal(notifiedProgress.result.messageId, 'msg-report-1')
    assert.equal(target.handoffs.length, beforeProgress + 1)
    assert.match(target.handoffs.at(-1)!.body, /^阶段进展·后台继续/m)
    assert.match(target.handoffs.at(-1)!.body, /需要编排介入的进展/)

    // explicit notify:false can never silently mute a final delivery
    const finalNoNotify = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '最终交付（显式 notify:false 仍应唤醒）',
      kind: 'final',
      notify: false,
    })
    assert.equal(finalNoNotify.result.ok, true)
    assert.equal(finalNoNotify.result.notified, true, 'final always wakes orchestration')
    assert.equal(target.handoffs.length, beforeProgress + 2)
    assert.equal(bindingOf().deliveredKind, 'report')
    assert.ok((bindingOf().deliveredAt ?? 0) >= (deliveredAtBefore ?? 0))
  } finally {
    await worker.deactivate()
  }
})

test('taskflow_report rejects forged/unbound chats, redacts leaked paths and defaults sourceBot from the binding', async () => {
  const key = await storageKeyOf()
  const target = state()
  keepRootOpen(target)
  target.handoffReceipt = { message: '', messageId: 'msg-blocked-1' }
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            currentAction: '初始动作',
            updatedAt: NOW - 120_000,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const bindingOf = (): StoredBinding =>
      (persistedState(worker) as { bindings?: StoredBinding[] }).bindings!.find(
        (b) => b.targetChatId === 'chat-pm',
      )!
    const sentBefore = target.handoffs.length

    const badSession = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-nope',
      chatId: 'chat-pm',
      body: 'x',
      kind: 'progress',
    })
    assert.equal(badSession.result.ok, false, 'an unknown sessionId is rejected')

    const badChat = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-unbound',
      body: 'x',
      kind: 'progress',
    })
    assert.equal(badChat.result.ok, false, 'a chatId with no active binding is rejected')
    assert.equal(target.handoffs.length, sentBefore, 'a rejected report sends nothing')
    const unchanged = bindingOf()
    assert.equal(unchanged.currentAction, '初始动作', 'a rejected report writes nothing')
    assert.equal(unchanged.deliveredAt, undefined)

    // blocked with a leaked local path: redacted; sourceBot defaults from the bound targetBot.
    const blocked = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '调用失败：运行 /opt/tools/run.sh 报错找不到',
      kind: 'blocked',
    })
    assert.equal(blocked.result.ok, true)
    assert.equal(blocked.result.notified, true)
    const handoff = target.handoffs.at(-1)!
    assert.equal(handoff.subject, '[task-flow:report] 来自「PM」：阻塞·需介入', 'sourceBot defaults from the binding')
    assert.equal(blocked.result.redacted, true, 'report tells the caller the body was redacted')
    assert.doesNotMatch(handoff.body, /\/opt\/tools\/run\.sh/, 'a leaked absolute path is redacted')
    assert.match(handoff.body, /调用失败：运行 \[路径已脱敏\] 报错找不到/, 'prose is preserved around the path')
    assert.match(handoff.body, /注：部分路径或敏感字段已原位脱敏。/)
    assert.match(handoff.body, /^阻塞·需介入/m)
    const binding = bindingOf()
    assert.equal(binding.deliveredAt, undefined, 'blocked does not set deliveredAt')
    assert.equal(binding.deliveredKind, undefined)
    assert.doesNotMatch(binding.currentAction ?? '', /\/opt\/tools\/run\.sh/, 'a leaked path never reaches currentAction')
    assert.match(binding.currentAction ?? '', /调用失败：运行 \[路径已脱敏\] 报错找不到/, 'the summary is the redacted body first line')
  } finally {
    await worker.deactivate()
  }
})

test('taskflow_report redacts leaks from the subject, sourceBot and the persisted currentAction (P1-2)', async () => {
  const key = await storageKeyOf()
  const target = state()
  keepRootOpen(target)
  target.handoffReceipt = { message: '', messageId: 'msg-leak' }
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            currentAction: '初始动作',
            updatedAt: NOW - 120_000,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const bindingOf = (): StoredBinding =>
      (persistedState(worker) as { bindings?: StoredBinding[] }).bindings!.find(
        (b) => b.targetChatId === 'chat-pm',
      )!

    const report = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '交付完成',
      subject: '交付结果 /opt/tools/run.sh',
      kind: 'final',
      sourceBot: 'PM /opt/tools/run.sh',
    })
    assert.equal(report.result.ok, true)
    const handoffsAfterFirst = target.handoffs.length
    const handoff = target.handoffs.at(-1)!
    assert.doesNotMatch(handoff.subject, /\/opt\/tools\/run\.sh/, 'a leaked path in subject/sourceBot is redacted')
    assert.equal(handoff.subject, '[task-flow:report] 来自「PM [路径已脱敏]」：交付结果 [路径已脱敏]', 'both leaked fields are redacted in place')
    assert.doesNotMatch(handoff.body, /\/opt\/tools\/run\.sh/, 'the body never carries the leaked path')
    assert.doesNotMatch(handoff.payload ?? '', /\/opt\/tools\/run\.sh/, 'the payload never carries the leaked path')
    assert.doesNotMatch(JSON.stringify(report.result), /\/opt\/tools\/run\.sh/, 'the tool response never carries the leaked path')
    const reportAgain = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '交付完成',
      subject: '交付结果 /opt/tools/run.sh',
      kind: 'final',
      sourceBot: 'PM /opt/tools/run.sh',
    })
    assert.equal(reportAgain.result.idempotent, true, JSON.stringify(reportAgain.result))
    assert.equal(reportAgain.result.redacted, true, 'idempotent replay keeps the same redacted flag')
    assert.equal(target.handoffs.length, handoffsAfterFirst, 'idempotent replay never re-mails')
    const binding = bindingOf()
    assert.doesNotMatch(binding.currentAction ?? '', /\/opt\/tools\/run\.sh/, 'the persisted currentAction is redacted')
    assert.equal(binding.currentAction, '交付完成', 'the summary comes from the redacted body first line')
  } finally {
    await worker.deactivate()
  }
})

test('a re-dispatch makes an identical body report a fresh send, not an idempotent no-op (P1-3)', async () => {
  const target = state()
  keepRootOpen(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.handoffReceipt = { message: '', messageId: 'msg-round' }
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const bindingOf = (): StoredBinding =>
      (persistedState(worker) as { bindings?: StoredBinding[] }).bindings!.find(
        (b) => b.targetChatId === 'chat-pm',
      )!

    const firstDispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '第一轮',
      body: '做第一轮',
      chatId: 'chat-pm',
    })
    assert.equal(firstDispatch.result.ok, true)
    const firstReport = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '任务已完成',
      kind: 'final',
    })
    assert.equal(firstReport.result.ok, true)
    assert.ok(bindingOf().deliveredAt !== undefined)

    // Re-dispatch the same chat as a new round: the binding's deliveredAt is cleared and the report
    // generation bumps, so an identical later report must be sent and recorded again.
    const secondDispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '第二轮',
      body: '做第二轮',
      chatId: 'chat-pm',
    })
    assert.equal(secondDispatch.result.ok, true)
    assert.equal(bindingOf().deliveredAt, undefined, 'a re-dispatch clears delivery evidence')

    const before = target.handoffs.length
    const secondReport = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '任务已完成',
      kind: 'final',
    })
    assert.equal(secondReport.result.ok, true)
    assert.equal(secondReport.result.idempotent, undefined, 'the same body in a new round is not deduped')
    assert.equal(target.handoffs.length, before + 1, 'a new round re-sends the report')
    assert.ok(bindingOf().deliveredAt !== undefined, 'the new round records fresh delivery evidence')
  } finally {
    await worker.deactivate()
  }
})

test('a failed send writes no binding, records no idempotency, and can be retried (sendHandoff failure)', async () => {
  const key = await storageKeyOf()
  const target = state()
  keepRootOpen(target)
  target.handoffReceipt = { message: '', messageId: 'msg-retry' }
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            currentAction: '初始动作',
            updatedAt: NOW - 120_000,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const bindingOf = (): StoredBinding =>
      (persistedState(worker) as { bindings?: StoredBinding[] }).bindings!.find(
        (b) => b.targetChatId === 'chat-pm',
      )!

    target.handoffError = 'sender terminal missing'
    const failed = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '任务已完成',
      kind: 'final',
    })
    assert.equal(failed.result.ok, false, 'a send failure surfaces as ok:false')
    assert.match(String(failed.result.error), /代发回传失败/)
    const afterFailure = bindingOf()
    assert.equal(afterFailure.deliveredAt, undefined, 'a failed send writes no delivery evidence')
    assert.equal(afterFailure.currentAction, '初始动作', 'a failed send does not touch currentAction')
    const handoffsAfterFailure = target.handoffs.length

    // The same call now succeeds: a failed send never poisoned the idempotency ledger.
    target.handoffError = null
    const retried = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '任务已完成',
      kind: 'final',
    })
    assert.equal(retried.result.ok, true)
    assert.equal(retried.result.idempotent, undefined, 'the retry is a real send, not a deduped no-op')
    assert.equal(target.handoffs.length, handoffsAfterFailure + 1, 'the retry actually sends')
    assert.ok(bindingOf().deliveredAt !== undefined, 'the retry records delivery evidence')
  } finally {
    await worker.deactivate()
  }
})

// --- #28 rework: 解释上下文确定性清洗与角色/时间锚点 ---------------------------------------

test('#28 rework cleanExplanationMarkdown 整块剥离嵌套/多行 Payload，保留正常 Subject/From Markdown', () => {
  const raw = [
    '──── From: plugin:task-flow ────',
    'Subject: 协议邮件主题（应删除）',
    'To: chat-x',
    '',
    '开头正文',
    '[Payload: {',
    '  "a": [1, 2, {"deep": "x]y"}],',
    '  "nested": ["z", [3, 4]]',
    '}]',
    'Subject: 这是正文里的 Markdown 标题行',
    'From: 这是正文里的发件人说明',
    '[Agent mail from bot: x] 夹杂噪声',
    '[Reply: 123] 普通一句话',
    '[tool rg]',
    '结尾正文',
  ].join('\n')
  const cleaned = cleanExplanationMarkdown(raw)
  assert.equal(cleaned.includes('协议邮件主题'), false)
  assert.equal(cleaned.includes('To: chat-x'), false)
  assert.equal(cleaned.includes('[Payload'), false)
  assert.equal(cleaned.includes('}]'), false, '嵌套 JSON 块不残留尾部括号')
  assert.equal(cleaned.includes('[Agent mail'), false)
  assert.equal(cleaned.includes('[Reply'), false)
  assert.equal(cleaned.includes('[tool'), false)
  assert.match(cleaned, /Subject: 这是正文里的 Markdown 标题行/, '正文 Subject: 行保留')
  assert.match(cleaned, /From: 这是正文里的发件人说明/, '正文 From: 行保留')
  assert.match(cleaned, /开头正文/)
  assert.match(cleaned, /普通一句话/)
  assert.match(cleaned, /结尾正文/)
})

test('#28 rework-2 needsYouExplanationEntries 不靠时间戳：默认取最新 assistant，question 位置锚点优先', () => {
  const raw = [
    { kind: 'message', role: 'assistant', text: '更早解释' },
    { kind: 'message', role: 'assistant', text: '紧邻解释' },
    { kind: 'system', role: 'system', text: 'SYSTEM_NOISE' },
    { kind: 'message', role: 'user', text: 'USER_NOISE' },
    { kind: 'question', text: '问题一' },
    { kind: 'message', role: 'assistant', text: '锚点之后的解释' },
    { kind: 'tool', name: 'rg' },
  ]
  const defaults = needsYouExplanationEntries(raw, 10)
  // #38 §2 起 user 发言保留（不再作为噪音丢弃），仅 system/tool/question 被丢弃。
  assert.deepEqual(defaults.entries.map((entry) => entry.markdown), ['更早解释', '紧邻解释', 'USER_NOISE', '锚点之后的解释'])
  assert.equal(defaults.hasMore, false)
  const anchored = needsYouExplanationEntries(raw, 10, { beforeIndex: 4 })
  assert.deepEqual(anchored.entries.map((entry) => entry.markdown), ['更早解释', '紧邻解释', 'USER_NOISE'])
  const bounded = needsYouExplanationEntries(raw, 2)
  assert.deepEqual(bounded.entries.map((entry) => entry.markdown), ['USER_NOISE', '锚点之后的解释'])
  assert.equal(bounded.hasMore, true)
})

test('#28 rework-2 cleanExplanationMarkdown 撇号不吞正文、未闭合引号回退括号、Markdown 链接不误删', () => {
  const apostrophe = cleanExplanationMarkdown("[Reply: it's fine] 后续解释")
  assert.match(apostrophe, /后续解释/)
  const agentMail = cleanExplanationMarkdown("[Agent mail from Don't] 后面这段正文保留")
  assert.match(agentMail, /后面这段正文保留/)
  const unclosed = cleanExplanationMarkdown('[Payload: {"a":"未闭合 ] 后面正文')
  assert.match(unclosed, /后面正文/)
  assert.equal(unclosed.includes('[Payload'), false)
  for (const link of ['[tool docs](https://example.com/x)', '[Reply](#answer)', '[task-flow guide](https://x)', '[tool docs][ref]']) {
    assert.equal(cleanExplanationMarkdown(link), link, `${link} 是 Markdown 链接，不应被当作协议块`)
  }
})

test('#28 rework-2 cleanExplanationMarkdown 只在明确邮件头分隔线内剥 Subject，普通两行标题与引用链接保留', () => {
  const prose = cleanExplanationMarkdown('Subject: 这是一篇普通 Markdown 标题\nFrom: 作者\n\n正文')
  assert.match(prose, /这是一篇普通 Markdown 标题/, '普通 Subject 标题保留')
  assert.match(prose, /From: 作者/, '普通 From 标题保留')
  const envelope = cleanExplanationMarkdown('──── From: plugin:task-flow ────\nSubject: 协议主题\nTo: chat-x\n\n正文解释')
  assert.equal(envelope.includes('协议主题'), false, '明确分隔线后的协议 Subject 仍剥离')
  assert.match(envelope, /正文解释/)
})

/* ------------------------------------------------------------------ v0.10.0 Issue #40 */

test('#40 快路径秒关无 handoff，残留 Item 走最小定向清理并在分页核对归零后关窗', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const cleanupHandoffs = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    )
    assert.equal(cleanupHandoffs.length, 1, 'one minimal targeted cleanup is sent for the open item')
    assert.equal(cleanupHandoffs[0]?.chat, 'chat-pm')
    assert.match(cleanupHandoffs[0]?.body ?? '', /item-pm/)
    assert.equal(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-pm')),
      false,
      'a chat with an open item is not closed before the item is verified gone',
    )
    // The bot closes the item; the next paged scan proves zero and takes the deterministic close path.
    target.itemsByBot['bot-pm'] = [
      { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const closeCall = target.closeChatsCalls.find((call) => call.chatIds.includes('chat-pm'))
    assert.ok(closeCall, 'the chat is closed once the item scan is zero')
    assert.equal(closeCall?.priority, 'background', 'automatic close uses background priority')
    assert.ok((target.itemsFetch['bot-pm'] ?? 0) >= 1, 'items are verified through the paged per-chat probe')
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
  } finally {
    await worker.deactivate()
  }
})

test('#40 部分成功保留已关成果，临时拦截按退避有界重试', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-pm', 'chat-extra'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
    { id: 'chat-extra', title: '附加会话', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    { uid: 'item-extra', title: '附加 Item', status: 'done', chat: { id: 'chat-extra' } },
  ]
  target.closeChatOutcomes['chat-extra'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const clock = { value: Date.now() }
  const { worker, runtime } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const firstCalls = target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-extra'))
    assert.equal(firstCalls.length, 1)
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { targets?: Record<string, { state?: string; attempts?: number; nextRetryAt?: number }> } }>
    }
    const targets = persisted.cards?.['chat-root']?.cleanup?.targets ?? {}
    assert.equal(targets['chat-pm']?.state, 'closed', 'the same-batch success is preserved')
    assert.equal(targets['chat-extra']?.state, 'retrying')
    assert.equal(targets['chat-extra']?.attempts, 1)
    assert.equal(targets['chat-extra']?.nextRetryAt, clock.value + 30_000)
    // Before nextRetryAt no second close attempt is made.
    await runtime()?.refresh()
    assert.equal(
      target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-extra')).length,
      1,
      'a retry waits for nextRetryAt',
    )
    clock.value += 30_000
    target.closeChatOutcomes['chat-extra'] = { status: 'closed' }
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
  } finally {
    await worker.deactivate()
  }
})

test('#40 安全解耦归档置 archivedAt，且无泄漏', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'It is a Home Chat.' }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards[0]
    assert.equal(card?.archived, true)
    assert.equal(card?.cleanupState, 'reclaimed')
    assert.equal(card?.cleanupProgress?.total, 1)
    assert.equal(card?.cleanupProgress?.pending, 0)
    assert.equal(card?.cleanupProgress?.items?.[0]?.state, 'quarantined')
    const leakedText = JSON.stringify({
      message: card?.cleanupMessage,
      reasons: card?.cleanupIssues?.map((issue) => issue.message),
    })
    assert.doesNotMatch(leakedText, /\/Applications|\/Users|Command failed/)
    assert.doesNotMatch(card?.cleanupMessage ?? '', /chat-pm/)
    assert.equal('legacyWindows' in snapshot, false, '遗留窗口字段已移除')
  } finally {
    await worker.deactivate()
  }
})

test('#40 旧 blocked 卡片首次推进自动收敛归档', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'blocked',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-legacy'],
              closeIssues: [
                {
                  chatId: 'chat-legacy',
                  kind: 'manual',
                  reason: 'An automation runs in it.',
                  message: '需人工处理：该会话运行着自动化任务',
                  retryable: false,
                },
              ],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
    { id: 'chat-legacy', title: '锁死窗口', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    { uid: 'item-legacy', title: '遗留 Item', status: 'done', chat: { id: 'chat-legacy' } },
  ]
  target.closeChatOutcomes['chat-legacy'] = { status: 'refused', reason: 'An automation runs in it.' }
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.lane, 'done', 'an old blocked card converges to done/archived')
    assert.equal(card?.archived, true)
    assert.equal(card?.cleanupProgress?.items?.[0]?.state, 'quarantined')
    assert.equal('legacyWindows' in snapshot, false)
  } finally {
    await worker.deactivate()
  }
})

test('#40 unread 只认 to_handle：本会话发出的未读不拦截，入站未读才拦截', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-pm', 'chat-other'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
    { id: 'chat-other', title: '另一会话', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    { uid: 'item-other', title: '另一 Item', status: 'done', chat: { id: 'chat-other' } },
  ]
  target.inbox = [
    {
      id: 'm-outbound',
      from_handle: 'orca_session_id:chat-pm',
      to_handle: 'orca_session_id:chat-root',
      read: 0,
      created_at: new Date(NOW).toISOString(),
    },
    {
      id: 'm-inbound',
      from_handle: 'orca_session_id:chat-root',
      to_handle: 'orca_session_id:chat-other',
      read: 0,
      created_at: new Date(NOW).toISOString(),
    },
  ]
  const clock = { value: Date.now() }
  const { worker, runtime } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { targets?: Record<string, { state?: string }> } }>
    }
    const targets = persisted.cards?.['chat-root']?.cleanup?.targets ?? {}
    assert.equal(targets['chat-pm']?.state, 'closed', 'from_handle-only unread is not this chat unread')
    assert.notEqual(targets['chat-other']?.state, 'closed', 'to_handle unread blocks closing that chat')
  } finally {
    await worker.deactivate()
  }
})

test('#40 无状态转换的重复刷新不写盘、不抖动 updatedAt', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 1000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-extra'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
    { id: 'chat-extra', title: '附加会话', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    { uid: 'item-extra', title: '附加 Item', status: 'done', chat: { id: 'chat-extra' } },
  ]
  target.closeChatOutcomes['chat-extra'] = { status: 'refused', reason: 'Someone is looking at it.' }
  const clock = { value: Date.now() }
  const { worker, runtime } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const before = worker.host.callsOf('storage.set').length
    const persistedBefore = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { updatedAt?: number } }>
    }
    const updatedBefore = persistedBefore.cards?.['chat-root']?.cleanup?.updatedAt
    clock.value += 1000
    await runtime()?.refresh()
    const after = worker.host.callsOf('storage.set').length
    const persistedAfter = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { updatedAt?: number } }>
    }
    assert.equal(after, before, 'a quiet retry wait writes no storage')
    assert.equal(persistedAfter.cards?.['chat-root']?.cleanup?.updatedAt, updatedBefore)
  } finally {
    await worker.deactivate()
  }
})

test('#40 closeChatsSupported=false 降级不误记隔离', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-pm'],
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
  ]
  target.closeChatsSupported = false
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal('legacyWindows' in snapshot, false)
    const persisted = persistedState(worker) as { legacyChats?: Record<string, unknown> }
    assert.deepEqual(persisted.legacyChats ?? {}, {})
  } finally {
    await worker.deactivate()
  }
})

test('#40 MCP close_downstream 复用就绪度：needs-you / 入站未读 / waiting Agent 全部拒绝并中文脱敏', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'needs-you', chat: { id: 'chat-pm' } },
  ]
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)

    const needsYou = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm' })
    assert.equal(needsYou.result.ok, false)
    assert.match(String(needsYou.result.error), /待你拍板/)

    target.itemsByBot['bot-pm'] = [
      { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    ]
    target.inbox = [
      {
        id: 'm-unread',
        from_handle: 'orca_session_id:chat-root',
        to_handle: 'orca_session_id:chat-pm',
        read: 0,
        created_at: new Date(NOW).toISOString(),
      },
    ]
    const unread = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm' })
    assert.equal(unread.result.ok, false)
    assert.match(String(unread.result.error), /未读/)

    target.inbox = []
    target.worktrees = target.worktrees.map((worktree) =>
      worktree.worktreeId === 'wt-pm'
        ? { ...worktree, agents: [{ orcaSessionId: 'chat-pm', state: 'waiting' }] }
        : worktree,
    )
    await delay(50)
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const waiting = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm' })
    assert.equal(waiting.result.ok, false)
    assert.match(String(waiting.result.error ?? waiting.result.message ?? ''), /运行中|等待/)
    assert.doesNotMatch(JSON.stringify(waiting.result), /\/Applications|\/Users|Command failed/)
  } finally {
    await worker.deactivate()
  }
})

test('#40 P0-1 Watchdog 孤儿连续 3 轮同因硬拒后停止自动重试', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.workers[0]!.startedAt = NOW - 30 * 60 * 60 * 1000
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 30 * 60 * 60 * 1000,
      home: false,
      closed: false,
    },
  ]
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'An automation runs in it.' }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const alertId = 'orphan_chat_or_item:orphan_downstream_chat:chat-pm'
    const closeCount = (): number =>
      target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-pm')).length
    for (let round = 1; round <= 3; round += 1) {
      if (round > 1) clock.value += 16 * 60_000
      await worker.request('taskflow.runWatchdogNow', {})
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      assert.equal(snapshot.watchdog.counts.total, 0, `round ${round}: paused/hard-refused orphan never counts`)
      if (round < 3) {
        assert.equal(closeCount(), round, `round ${round}: auto-close attempted once per cycle`)
      } else {
        const entry = storedWatchdog(worker)[alertId]
        assert.equal(typeof entry?.legacyPausedAt, 'number')
        assert.equal(entry?.realFailures ?? 0, 0, 'hard refusals never degrade through realFailures')
        assert.doesNotMatch(String(entry?.retainedReason ?? ''), /refused:/)
        // C2: the silent pass is invisible — no legacy-window record, no warning, only a plugin log line.
        assert.equal('legacyWindows' in snapshot, false, 'no legacy-window record is ever produced')
        assert.ok(
          worker.logs.some((line) => line.includes('静默放过')),
          'the silent pass writes one plugin log line',
        )
        assert.ok(
          !snapshot.warnings.some((warning) => warning.includes('收尾失败')),
          'a silently-passed orphan never surfaces a「收尾失败」warning',
        )
      }
    }
    assert.equal(closeCount(), 3)
    clock.value += 16 * 60_000
    const fourth = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(closeCount(), 3, 'a paused orphan is never auto-retried on the 4th round')
    assert.equal(fourth.watchdog.counts.total, 0)
  } finally {
    await worker.deactivate()
  }
})

test('B1 孤儿连续硬拒在静默放过前复核最新就绪度：item 探针转 unknown 时不放过', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.workers[0]!.startedAt = NOW - 30 * 60 * 60 * 1000
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 30 * 60 * 60 * 1000,
      home: false,
      closed: false,
    },
  ]
  target.closeChatOutcomes['chat-pm'] = { status: 'refused', reason: 'An automation runs in it.' }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const alertId = 'orphan_chat_or_item:orphan_downstream_chat:chat-pm'
    const closeCount = (): number =>
      target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-pm')).length
    for (let round = 1; round <= 2; round += 1) {
      if (round > 1) clock.value += 16 * 60_000
      await worker.request('taskflow.runWatchdogNow', {})
    }
    assert.equal(closeCount(), 2, 'two hard refusals bank the streak')
    assert.equal(storedWatchdog(worker)[alertId]?.hardRefusalCount, 2)
    assert.equal(storedWatchdog(worker)[alertId]?.legacyPausedAt, undefined)
    // 3rd round: the paged per-chat item probe now fails (unknown) even though the snapshot still looks
    // settled. The silent pass must NOT happen — an unknown item probe can never prove「safe to let go」.
    target.itemsForChatUnknown.add('chat-pm')
    clock.value += 16 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(closeCount(), 3, 'the 3rd refusal is still attempted and counted')
    assert.equal(storedWatchdog(worker)[alertId]?.hardRefusalCount, 3)
    assert.equal(
      storedWatchdog(worker)[alertId]?.legacyPausedAt,
      undefined,
      'an unknown item probe blocks the silent pass (复核不通过则不放过)',
    )
    assert.ok(
      !worker.logs.some((line) => line.includes('静默放过')),
      'no silent-pass log while the item probe is unknown',
    )
    // 4th round: it keeps retrying instead of being silently archived while the probe stays unknown.
    clock.value += 16 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(closeCount(), 4, 'an unconfirmed orphan keeps retrying, never silently archived')
    assert.equal(storedWatchdog(worker)[alertId]?.legacyPausedAt, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('B1 chatAlerts 在 inbox 探针失败时不生成 auto_close（与 orphanReaper 对齐）', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.workers[0]!.startedAt = NOW - 30 * 60 * 60 * 1000
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 30 * 60 * 60 * 1000,
      home: false,
      closed: false,
    },
  ]
  // The inbound-inbox probe fails this round: an empty unread set proves nothing, so no auto-close may fire.
  target.inboxFails = true
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const closeCount = (): number =>
      target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-pm')).length
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(closeCount(), 0, 'no auto_close_chat is generated while the inbox probe is unknown')
    const closeAlerts = target.closeChatsCalls.filter((call) => call.chatIds.includes('chat-pm'))
    assert.equal(closeAlerts.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#40 P1-2 下游持 planned 保活 Item 时 moveCard(done) 不弹脏态并进入精准关项归零关窗', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  // A clean main worktree never opens the optional 2A child-worktree dialog, so only the safety
  // red-line pre-check decides whether the planned keepalive Item blocks the drag.
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false, 'a normal planned keepalive Item is not a dirty modal blocker')
    assert.equal(answer.inspection?.isClean, true)
    assert.equal(
      target.closeChatsCalls.some((call) => call.chatIds.includes('chat-pm')),
      false,
      'the chat is not closed while the planned Item is still open',
    )
    const cleanupHandoffs = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    )
    assert.equal(cleanupHandoffs.length, 1)
    assert.equal(cleanupHandoffs[0]?.chat, 'chat-pm')
    assert.match(cleanupHandoffs[0]?.body ?? '', /item-pm/)

    target.itemsByBot['bot-pm'] = [
      { uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.cleanupState, 'reclaimed')
    assert.equal(card?.lane, 'done')
    assert.ok(target.closeChatsCalls.some((call) => call.chatIds.includes('chat-pm')))
  } finally {
    await worker.deactivate()
  }
})

test('sanitizeCardStates migrates legacy unbind markers and normalizes pre-scope operation keys', () => {
  const sanitized = sanitizeCardStates({
    'chat-root': {
      cleanup: {
        state: 'reclaimed',
        mode: 'auto_clean',
        startedAt: 100,
        updatedAt: 200,
        pendingChatIds: [],
        targets: {},
        unboundSent: true,
        unboundAt: 1500,
      },
      unbindHandoff: {
        operationKey: 'chat-root::chat-root',
        requestId: 'req-legacy-scope',
        state: 'sending',
        updatedAt: 1400,
      },
    },
    'chat-other': {
      cleanup: {
        state: 'cleaning',
        mode: 'auto_clean',
        startedAt: 100,
        updatedAt: 200,
        pendingChatIds: [],
        targets: {},
      },
      unbindHandoffs: {
        'chat-other::chat-other::target:chat-gone': {
          operationKey: 'chat-other::chat-other::target:chat-gone',
          requestId: 'req-target',
          state: 'skipped',
          updatedAt: 300,
        },
      },
    },
  })
  const migrated = sanitized['chat-root']
  assert.equal(migrated?.cleanup?.unboundSent, true)
  assert.equal(
    migrated?.unbindHandoffs?.['chat-root::chat-root::all']?.state,
    'sent',
    'legacy pre-scope key is normalized and upgraded to sent',
  )
  assert.equal(
    migrated?.unbindHandoffs?.['chat-root::chat-root::all']?.requestId,
    'req-legacy-scope',
  )
  assert.equal(migrated?.unbindHandoff?.state, 'sent')
  const other = sanitized['chat-other']
  assert.equal(Array.isArray(other?.unbindHandoffs), false)
  assert.equal(
    other?.unbindHandoffs?.['chat-other::chat-other::target:chat-gone']?.state,
    'skipped',
  )
  assert.equal(other?.cleanup?.unboundSent, undefined)
})

test('#40 P1-5 sanitizeCardStates 清洗脏 cleanup 字段并零迁移保留老数据', () => {
  const oldCard = {
    archivedAt: 123,
    cleanup: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: 100,
      updatedAt: 200,
      message: '等待 1 个下游会话回收',
      pendingChatIds: ['chat-pm'],
      targets: {
        'chat-pm': {
          chatId: 'chat-pm',
          botName: 'PM',
          state: 'retrying',
          attempts: 2,
          nextRetryAt: 999,
          lastReasonKind: 'looking',
          lastReasonText: '标签页正被查看，切离后自动完成',
          openItemIds: ['item-1'],
        },
      },
    },
  }
  const sanitized = sanitizeCardStates({
    'chat-root': {
      archivedAt: Number.NaN,
      cleanup: {
        state: 'weird',
        mode: 'weird',
        startedAt: Number.NaN,
        updatedAt: -5,
        pendingChatIds: ['chat-pm', 42, '  '],
        targets: {
          ['__proto__']: { chatId: '__proto__', state: 'pending' },
          constructor: { chatId: 'constructor', state: 'pending' },
          'bad/key': { chatId: 'bad/key', state: 'pending' },
          'chat-pm': {
            chatId: 'chat-pm',
            state: 'nope',
            attempts: Number.NaN,
            nextRetryAt: -10,
            quarantinedAt: 'x',
            openItemIds: ['item-1', 7, ' '],
            lastReasonText: 'Command failed: /Users/alice/repo/orca bot chats close',
          },
        },
        isolatedCount: -3,
        isolatedAt: Number.NaN,
        legacyLocked: 'yes',
        archivedNotice: '任务已归档 /Users/alice/private/repo',
      },
    },
    'chat-old': oldCard,
  })
  const dirty = sanitized['chat-root']!
  assert.equal(dirty.archivedAt, undefined)
  assert.equal(dirty.cleanup?.state, 'idle')
  assert.equal(dirty.cleanup?.mode, 'auto_clean')
  assert.equal(dirty.cleanup?.startedAt, 0)
  assert.equal(dirty.cleanup?.updatedAt, 0)
  assert.deepEqual(dirty.cleanup?.pendingChatIds, ['chat-pm'])
  assert.deepEqual(Object.keys(dirty.cleanup?.targets ?? {}), ['chat-pm'])
  const target = dirty.cleanup?.targets?.['chat-pm']
  assert.equal(target?.state, 'pending')
  assert.equal(target?.attempts, undefined)
  assert.equal(target?.nextRetryAt, undefined)
  assert.equal(target?.quarantinedAt, undefined)
  assert.deepEqual(target?.openItemIds, ['item-1'])
  assert.match(target?.lastReasonText ?? '', /[\u4e00-\u9fff]/)
  assert.doesNotMatch(target?.lastReasonText ?? '', /Command failed|\/Users\/alice/)
  const dirtyCleanup = dirty.cleanup as unknown as Record<string, unknown> | undefined
  assert.equal(dirtyCleanup?.isolatedCount, undefined)
  assert.equal(dirtyCleanup?.isolatedAt, undefined)
  assert.equal(dirtyCleanup?.legacyLocked, undefined)
  assert.equal(dirtyCleanup?.archivedNotice, undefined)
  assert.deepEqual(sanitized['chat-old'], oldCard, 'old valid data is preserved losslessly')
})

test('#40 P1-5 loadStored 对脏 cards 调用 sanitizeCardStates 并落盘清洗结果', async () => {
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'todo-dirty': {
            cleanup: {
              state: 'idle',
              mode: 'auto_clean',
              startedAt: 1,
              updatedAt: 1,
              pendingChatIds: [],
              targets: {
                'bad/key': { chatId: 'bad/key', state: 'pending' },
                'chat-pm': {
                  chatId: 'chat-pm',
                  state: 'retrying',
                  attempts: 'bad',
                  nextRetryAt: -1,
                  lastReasonText: 'ENOENT /Users/alice/private/file',
                },
              },
              archivedNotice: 'Command failed /Applications/Orca.app/bin/orca',
            },
          },
        },
        todos: [{ id: 'todo-dirty', title: '脏数据待办', description: '', createdAt: 1, updatedAt: 1 }],
        watchdog: {},
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await worker.request('taskflow.createTodo', { title: '触发一次持久化' })
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { targets?: Record<string, { attempts?: number; lastReasonText?: string }>; archivedNotice?: string } }>
    }
    const cleanup = persisted.cards?.['todo-dirty']?.cleanup
    assert.deepEqual(Object.keys(cleanup?.targets ?? {}), ['chat-pm'])
    assert.equal(cleanup?.targets?.['chat-pm']?.attempts, undefined)
    assert.match(cleanup?.targets?.['chat-pm']?.lastReasonText ?? '', /[\u4e00-\u9fff]/)
    assert.doesNotMatch(cleanup?.targets?.['chat-pm']?.lastReasonText ?? '', /ENOENT|\/Users\/alice/)
    assert.equal(cleanup?.archivedNotice, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('#40 P2-1 retryCloseChats 不支持时快速失败，归一化 targets/旧卡并单次 persist', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    storage: {
      [key]: {
        cards: {
          'todo-retry': {
            cleanup: {
              state: 'blocked',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              blockedBySafety: true,
              pendingChatIds: ['orca_session_id:chat-pm', 'chat-closed', 'chat-quarantined'],
              targets: {
                'orca_session_id:chat-pm': {
                  chatId: 'orca_session_id:chat-pm',
                  state: 'retrying',
                  attempts: 2,
                  nextRetryAt: started + 999_999,
                },
                'chat-closed': { chatId: 'chat-closed', state: 'closed' },
                'chat-quarantined': {
                  chatId: 'chat-quarantined',
                  state: 'quarantined',
                  quarantinedAt: started,
                  attempts: 3,
                },
              },
              isolatedCount: 1,
              archivedNotice: '任务已归档；有 1 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
            },
          },
          'todo-legacy': {
            cleanup: {
              state: 'blocked',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              blockedBySafety: true,
              pendingChatIds: ['chat:chat-old'],
            },
          },
          'todo-unsupported': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-pm'],
            },
          },
        },
        legacyChats: {
          'chat-quarantined': {
            chatId: 'chat-quarantined',
            botName: 'PM',
            reasonKind: 'platform_locked',
            reasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
            source: 'cleanup',
            attempts: 3,
            lastAttemptAt: started,
            quarantinedAt: started,
          },
        },
        todos: [
          { id: 'todo-retry', title: '重试待办', description: '', createdAt: started, updatedAt: started },
          { id: 'todo-legacy', title: '旧卡待办', description: '', createdAt: started, updatedAt: started },
          { id: 'todo-unsupported', title: '不支持待办', description: '', createdAt: started, updatedAt: started },
        ],
        watchdog: {},
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    await settlePolls(target)
    const setsBefore = worker.host.callsOf('storage.set').length
    const retried = await worker.request('taskflow.retryCloseChats', { cardId: 'todo-retry' })
    assert.equal(retried.ok, true)
    assert.equal(
      worker.host.callsOf('storage.set').length,
      setsBefore + 1,
      'card state and legacyChats update land in one persist',
    )
    let persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { pendingChatIds?: string[]; targets?: Record<string, { state?: string; attempts?: number; chatId?: string }> } }>
      legacyChats?: Record<string, unknown>
    }
    let cleanup = persisted.cards?.['todo-retry']?.cleanup
    assert.deepEqual(Object.keys(cleanup?.targets ?? {}).sort(), ['chat-closed', 'chat-pm', 'chat-quarantined'])
    assert.equal(cleanup?.targets?.['chat-pm']?.chatId, 'chat-pm')
    assert.equal(cleanup?.targets?.['chat-pm']?.state, 'pending')
    assert.equal(cleanup?.targets?.['chat-pm']?.attempts, 0)
    assert.equal(cleanup?.targets?.['chat-closed']?.state, 'closed')
    assert.deepEqual(cleanup?.pendingChatIds, ['chat-pm', 'chat-quarantined'])
    assert.equal(persisted.legacyChats?.['chat-quarantined'], undefined)

    const legacyRetry = await worker.request('taskflow.retryCloseChats', { cardId: 'todo-legacy' })
    assert.equal(legacyRetry.ok, true)
    assert.equal(worker.host.callsOf('storage.set').length, setsBefore + 2)
    persisted = persistedState(worker) as typeof persisted
    cleanup = persisted.cards?.['todo-legacy']?.cleanup
    assert.equal(cleanup?.targets?.['chat-old']?.state, 'pending')
    assert.deepEqual(cleanup?.pendingChatIds, ['chat-old'])

    target.closeChatsSupported = false
    const beforeUnsupported = worker.host.callsOf('storage.set').length
    const unsupported = await worker.request('taskflow.retryCloseChats', { cardId: 'todo-unsupported' })
    assert.equal(unsupported.ok, false)
    assert.match(unsupported.message, /不支持自动关闭/)
    assert.equal(target.closeChatsCalls.length, 0)
    assert.equal(worker.host.callsOf('storage.set').length, beforeUnsupported, 'unsupported fails fast with no write')
  } finally {
    await worker.deactivate()
  }
})

test('#40 P2-4 fetchUnreadForChatVia 兼容分支在 inbox 探针失败时按 unknown 处理', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.inboxFails = true
  const cli = fakeCli(target)
  delete (cli as Partial<OrcaCli>).orchestrationInboxForChat
  const { worker, runtime } = await mount(target, { cli, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const result = await mcpCall(url, 'taskflow_close_downstream', { chatId: 'chat-pm' })
    assert.equal(result.result.ok, false)
    assert.match(String(result.result.error ?? ''), /未读/)
    assert.equal(target.closeChatsCalls.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#40 P2-4 MCP close_downstream 就绪度兜底缺失时按 itemsUnknown/unreadUnknown 拒绝', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'].push({
    id: 'orca_session_id:',
    title: '怪会话',
    lastActivityAt: NOW - 2000,
    home: false,
    closed: false,
  })
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const result = await mcpCall(url, 'taskflow_close_downstream', {
      chatId: 'orca_session_id:',
      bot: 'PM',
    })
    assert.equal(result.result.ok, false)
    assert.equal(result.result.reason, 'items_unknown')
    assert.match(String(result.result.error ?? ''), /无法核实该会话的 Item 状态/)
    assert.equal(target.closeChatsCalls.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#40 P2-2 closeOrchestratorRootAfterReclaim 的 result.error 脱敏不入快照', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-pm'] = [{ uid: 'item-pm', title: '执行 Item', status: 'done', chat: { id: 'chat-pm' } }]
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.onCloseChats = (_botId, chatIds) => {
    if (chatIds.includes('chat-root')) {
      target.closeChatsError = 'Command failed: /Applications/Orca.app/bin/orca bot chats close'
    }
  }
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: clock.value, home: false, closed: false },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    clock.value += 11_000
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const note = snapshot.cards[0]?.cleanupOrchestratorNote ?? ''
    assert.match(note, /编排会话未能自动关闭/)
    assert.match(note, /[\u4e00-\u9fff]/)
    assert.doesNotMatch(note, /Command failed|\/Applications\/|\/Users\//)
  } finally {
    await worker.deactivate()
  }
})


/* ------------------------------------------- 0.17.2 deterministic fixes */

test('answering a decision into a new chat writes active binding accepted by taskflow_report', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: 'chat-new-decision', messageId: 'msg-answer-new' }
  const { worker, runtime } = await mountWithActiveBinding(target, {
    roleTopic: '原决策任务',
    dispatchGeneration: 2,
  })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '选哪条路？',
      options: [{ label: 'A' }, { label: 'B' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = requested.result.decisionId as string
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    const answered = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '走 A' })
    assert.equal(answered.result.ok, true)
    assert.equal(answered.result.routedToChatId, 'chat-new-decision')
    assert.equal(target.handoffs.at(-1)?.bot, 'PM')
    assert.equal(target.handoffs.at(-1)?.chat, 'new')
    const persisted = persistedState(worker) as {
      bindings?: (StoredBinding & { dispatchGeneration?: number })[]
    }
    const binding = persisted.bindings?.find(
      (candidate) => candidate.sessionId === 'chat-root' && candidate.targetChatId === 'chat-new-decision',
    )
    assert.ok(binding, 'a new downstream chat gets an active binding')
    assert.equal(binding?.status, 'active')
    assert.equal(binding?.targetBot, 'PM')
    assert.match(binding?.roleTopic ?? '', /原决策任务|选哪条路/)
    assert.ok((binding?.dispatchGeneration ?? 0) > 2, 'dispatch generation advances past the prior binding')

    const handoffsBeforeProgress = target.handoffs.length
    const reported = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-new-decision',
      body: '新会话已开始推进',
      kind: 'progress',
    })
    assert.equal(reported.result.ok, true, 'report accepts the newly bound chat')
    assert.equal(reported.result.notified, false)
    assert.equal(target.handoffs.length, handoffsBeforeProgress, 'default progress stays silent')
    assert.match(String((reported.result.binding as { currentAction?: string }).currentAction), /新会话已开始推进/)
    assert.equal('dispatchKey' in (reported.result.binding as Record<string, unknown>), false)
  } finally {
    await worker.deactivate()
  }
})

test('requestDecision rejects a chatId bound to another session (cross-session forgery)', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-other-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt: NOW,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { mcpPort: 0, host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const before = target.handoffs.length
    const forged = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '伪造跨会话决策',
      options: [{ label: '好' }],
      sourceBot: 'PM',
    })
    assert.equal(forged.result.ok, false)
    assert.match(String(forged.result.error), /活跃绑定/)
    assert.equal(target.handoffs.length, before, 'forged request sends nothing')
  } finally {
    await worker.deactivate()
  }
})

test('dispatch redacts credentials while preserving project paths and exposes no dispatchKey', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: 'chat-pm', messageId: 'msg-dispatch-redact' }
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const body =
      '请在 /workspace/orca-plugins/plugins/task-flow 修复；token=DISPATCH_SECRET，Authorization: Bearer BEARER_SECRET'
    const dispatched = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '凭据脱敏派发',
      body,
      chatId: 'chat-pm',
      currentAction: '检查规范',
    })
    assert.equal(dispatched.result.ok, true)
    const bindingProjection = dispatched.result.binding as Record<string, unknown>
    assert.equal('dispatchKey' in bindingProjection, false, 'dispatchKey never echoes to callers')
    const handoff = target.handoffs.at(-1)!
    assert.ok(handoff.body?.includes('/workspace/orca-plugins/plugins/task-flow'), 'repo path stays intact')
    assert.equal(handoff.body?.includes('DISPATCH_SECRET'), false)
    assert.equal(handoff.body?.includes('BEARER_SECRET'), false)
    const persisted = persistedState(worker) as {
      bindings?: (StoredBinding & { dispatchKey?: string })[]
    }
    const stored = persisted.bindings?.find((candidate) => candidate.targetChatId === 'chat-pm')
    assert.match(stored?.dispatchKey ?? '', /^sha256:[0-9a-f]{64}$/)
  } finally {
    await worker.deactivate()
  }
})

test('dispatchKey is a fixed-length sha256 fingerprint that survives long-body restart, while legacy keys still dedupe', async () => {
  const longBody = `长正文开始 ${'分批执行。'.repeat(600)} 路径：/workspace/orca-plugins`
  const input = {
    sessionId: 'chat-root',
    targetBot: 'PM',
    roleTopic: '长任务',
    body: longBody,
    chatId: 'chat-pm',
    subject: '长正文主题',
    currentAction: '推进长任务',
  }
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: 'chat-pm', messageId: 'msg-long-dispatch' }
  const first = await mount(target, { mcpPort: 0 })
  let persistedStorage: Record<string, unknown> = {}
  try {
    await settle(first.worker)
    await first.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(first.runtime)
    const dispatched = await mcpCall(url, 'taskflow_dispatch', input)
    assert.equal(dispatched.result.ok, true)
    assert.equal('dispatchKey' in (dispatched.result.binding as Record<string, unknown>), false)
    const stored = (
      persistedState(first.worker) as {
        bindings?: (StoredBinding & { dispatchKey?: string })[]
      }
    ).bindings?.find((candidate) => candidate.targetChatId === 'chat-pm')
    assert.match(stored?.dispatchKey ?? '', /^sha256:[0-9a-f]{64}$/)
    assert.ok((stored?.dispatchKey ?? '').length < 100, 'fingerprint is short and fixed-length')
    assert.equal((stored?.dispatchKey ?? '').includes('分批执行'), false, 'fingerprint stores no body text')
    persistedStorage = JSON.parse(JSON.stringify(first.worker.host.data().storage)) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }

  const target2 = state()
  keepRootOpen(target2)
  settleDownstreamWorker(target2)
  target2.handoffReceipt = { message: 'chat-pm', messageId: 'msg-long-dispatch-2' }
  const host2 = mockHost({ settings: { orchestratorBot: 'Orch' }, storage: persistedStorage as never })
  const second = await mount(target2, { mcpPort: 0, host: host2 })
  try {
    await settle(second.worker)
    await second.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(second.runtime)
    const before = target2.handoffs.length
    const retried = await mcpCall(url, 'taskflow_dispatch', input)
    assert.equal(retried.result.ok, true)
    assert.equal(retried.result.idempotent, true, 'long-body retry stays idempotent after remount')
    assert.equal(target2.handoffs.length, before, 'idempotent long-body retry sends no extra handoff')
  } finally {
    await second.worker.deactivate()
  }

  const legacyTarget = state()
  keepRootOpen(legacyTarget)
  settleDownstreamWorker(legacyTarget)
  legacyTarget.handoffReceipt = { message: 'chat-pm', messageId: 'msg-legacy-dispatch' }
  const legacyKey = JSON.stringify(['chat-root', 'pm', '旧任务', '旧正文内容', 'chat-pm', '旧主题', '旧动作'])
  const key = await storageKeyOf()
  const legacyHost = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            roleTopic: '旧任务',
            currentAction: '旧动作',
            dispatchKey: legacyKey,
            updatedAt: NOW,
          },
        ],
      },
    },
  })
  const legacy = await mount(legacyTarget, { mcpPort: 0, host: legacyHost })
  try {
    await settle(legacy.worker)
    await legacy.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(legacy.runtime)
    const before = legacyTarget.handoffs.length
    const retried = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '旧任务',
      body: '旧正文内容',
      chatId: 'chat-pm',
      subject: '旧主题',
      currentAction: '旧动作',
    })
    assert.equal(retried.result.ok, true)
    assert.equal(retried.result.idempotent, true, 'stored legacy plaintext dispatchKey still matches')
    assert.equal(legacyTarget.handoffs.length, before)
    assert.equal('dispatchKey' in (retried.result.binding as Record<string, unknown>), false)
  } finally {
    await legacy.worker.deactivate()
  }
})

test('watchdog relay_reply sends a formal handoff and only marks auto_dispatched after delivery', async () => {
  const alertId = 'reply_arrived_unrelayed:chat-root:reply-wd-1'
  const seedReply = (target: FakeState) => {
    target.inbox = [
      {
        id: 'reply-wd-1',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        subject: '完成了调研',
        read: 0,
        created_at: new Date(NOW - 10 * 60_000).toISOString(),
      },
    ]
  }

  const okTarget = state()
  keepRootOpen(okTarget)
  settleDownstreamWorker(okTarget)
  seedReply(okTarget)
  const okRun = await mount(okTarget)
  try {
    await settle(okRun.worker)
    await okRun.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const result = await okRun.worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    const handoff = okTarget.handoffs.find((entry) => (entry.subject ?? '').includes('回信待转达'))
    assert.ok(handoff, 'relay_reply was dispatched')
    assert.equal(handoff?.type, 'handoff', 'relay uses formal handoff, never status')
    assert.match(handoff?.body ?? '', /补传步骤/)
    const stateEntry = (storedWatchdog(okRun.worker) as Record<string, { attempts?: number }>)[alertId]
    assert.equal(stateEntry?.attempts, 1, 'delivered relay advances the alert state')
  } finally {
    await okRun.worker.deactivate()
  }

  const failTarget = state()
  keepRootOpen(failTarget)
  settleDownstreamWorker(failTarget)
  seedReply(failTarget)
  failTarget.handoffError = 'transient transport failure'
  const failRun = await mount(failTarget)
  try {
    await settle(failRun.worker)
    await failRun.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const result = await failRun.worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    const attempted = failTarget.handoffs.find((entry) => (entry.subject ?? '').includes('回信待转达'))
    assert.equal(attempted?.type, 'handoff')
    const stateEntry = (storedWatchdog(failRun.worker) as Record<string, { attempts?: number; realFailures?: number }>)[alertId]
    assert.equal(stateEntry?.attempts ?? 0, 0, 'failed delivery is never marked as a completed attempt')
    assert.equal(stateEntry?.realFailures, 1, 'failure is recorded for retry/breaker, not auto_dispatched')
  } finally {
    await failRun.worker.deactivate()
  }
})

test('unbind mail is skipped only when binding row and open Items are both confirmed absent', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.itemsByBot['bot-orch'] = [
    { uid: 'item-root', title: '根 Item', status: 'done', chat: { id: 'chat-root' } },
  ]
  target.bindings = []
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    const unbinds = target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'))
    assert.equal(unbinds.length, 0, 'no unbind handoff is sent when both probes confirm absence')
    assert.ok(worker.logs.some((line) => line.includes('跳过解绑通知')), 'the skip is recorded in audit logs')
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: { unboundSent?: boolean }
        unbindHandoff?: { state?: string }
      }>
    }
    assert.notEqual(persisted.cards?.['chat-root']?.cleanup?.unboundSent, true)
    assert.equal(persisted.cards?.['chat-root']?.unbindHandoff?.state, 'skipped')
    await runtime()?.refresh()
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      0,
      'a persisted skip is never re-sent on later polls',
    )
  } finally {
    await worker.deactivate()
  }
})

test('unbind mail is conservatively sent when a binding row remains or the probe fails', async () => {
  const seed = (mode: 'binding' | 'probe-fail'): FakeState => {
    const target = state()
    keepRootOpen(target)
    settleDownstreamWorker(target)
    target.itemsByBot['bot-orch'] = [
      { uid: 'item-root', title: '根 Item', status: 'done', chat: { id: 'chat-root' } },
    ]
    if (mode === 'binding') {
      target.bindings = [
        { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'PM', status: 'active' },
      ]
    } else {
      target.bindings = []
      target.bindingsCheckedFails = true
    }
    return target
  }
  for (const mode of ['binding', 'probe-fail'] as const) {
    const target = seed(mode)
    const { worker, runtime } = await mount(target)
    try {
      await settle(worker)
      await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
      target.chatsByBot['bot-pm'] = [
        { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
      ]
      await runtime()?.refresh()
      const unbinds = target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'))
      assert.equal(unbinds.length, 1, `${mode}: conservative fallback still sends unbind`)
      assert.equal(unbinds[0]?.bot, 'Orch')
      assert.equal(unbinds[0]?.chat, 'chat-root')
    } finally {
      await worker.deactivate()
    }
  }
})

test('R1 P1-4: answerDecision keeps pending state without a real new-chat id, then resumes from the receipt without resending', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  target.handoffReceipt = { message: 'chat-root', messageId: 'msg-request' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '选择承接方案',
      options: [{ label: '方案 X' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = String(requested.result.decisionId)
    const handoffsAfterRequest = target.handoffs.length
    target.handoffReceipt = { message: '', messageId: 'msg-pending-answer' }
    target.inbox = []
    const pending = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '采用方案 X' })
    assert.equal(pending.result.ok, true)
    assert.equal(pending.result.status, 'pending')
    assert.equal(pending.result.routedToChatId, null)
    const persistedPending = (persistedState(worker).decisions as Array<{
      decisionId: string
      status: string
      routedToChatId?: string
      pendingRoute?: { messageId?: string }
    }>).find((row) => row.decisionId === decisionId)
    assert.equal(persistedPending?.status, 'open')
    assert.equal(persistedPending?.routedToChatId, undefined)
    assert.equal(persistedPending?.pendingRoute?.messageId, 'msg-pending-answer')
    const bindingsAfterPending = (persistedState(worker).bindings as StoredBinding[])
    assert.equal(bindingsAfterPending.some((row) => row.targetChatId === 'chat-recovered'), false)

    target.inbox = [
      {
        id: 'msg-pending-answer',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-recovered',
        type: 'handoff',
        read: 0,
        created_at: new Date(NOW).toISOString(),
      },
    ]
    const recovered = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '采用方案 X' })
    assert.equal(recovered.result.ok, true)
    assert.equal(recovered.result.status, 'resolved')
    assert.equal(recovered.result.routedToChatId, 'chat-recovered')
    assert.equal(target.handoffs.length, handoffsAfterRequest + 1, 'receipt recovery never sends a second answer')
    const bindings = persistedState(worker).bindings as StoredBinding[]
    assert.equal(
      bindings.some((row) => row.targetChatId === 'chat-recovered' && row.status === 'active'),
      true,
    )
  } finally {
    await worker.deactivate()
  }
})

test('R1 P1-4: a duplicate answer receipt onto an existing pair never clears delivery evidence', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  target.handoffReceipt = { message: 'chat-root', messageId: 'msg-request' }
  const { worker, runtime } = await mountWithActiveBinding(target, {
    deliveredAt: NOW - 5000,
    deliveredMessageId: 'msg-delivered-old',
    deliveredKind: 'handoff',
    dispatchKey: 'sha256:old-evidence',
    lastRequestId: 'req-old',
    dispatchGeneration: 7,
    currentAction: '既有动作',
  })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '重复回执测试',
      options: [{ label: '继续' }],
      sourceBot: 'PM',
    })
    const decisionId = String(requested.result.decisionId)
    target.handoffReceipt = { message: 'chat-pm', messageId: 'msg-duplicate' }
    const answered = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '继续' })
    assert.equal(answered.result.ok, true)
    const binding = (persistedState(worker).bindings as StoredBinding[]).find(
      (row) => row.targetChatId === 'chat-pm',
    )
    assert.equal(binding?.deliveredAt, NOW - 5000)
    assert.equal(binding?.deliveredMessageId, 'msg-delivered-old')
    assert.equal(binding?.deliveredKind, 'handoff')
    assert.equal(binding?.dispatchKey, 'sha256:old-evidence')
    assert.equal(binding?.lastRequestId, 'req-old')
    assert.equal(binding?.currentAction, '既有动作')
    assert.equal((binding as StoredBinding & { dispatchGeneration?: number })?.dispatchGeneration, 7)
    assert.equal(binding?.pendingDecisionRoute, undefined, 'confirmed decision clears the temporary recovery copy')
  } finally {
    await worker.deactivate()
  }
})

test('R2 P1-2: placeholder receipt chat ids stay pending and never create a literal new binding', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  target.handoffReceipt = { message: 'chat-root', messageId: 'msg-request' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '占位符回执测试',
      options: [{ label: '方案 X' }],
      sourceBot: 'PM',
    })
    const decisionId = String(requested.result.decisionId)
    const handoffsAfterRequest = target.handoffs.length
    target.handoffReceipt = { message: 'new', messageId: 'msg-placeholder-answer' }
    target.inbox = []
    const pending = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '采用方案 X' })
    assert.equal(pending.result.status, 'pending')
    assert.equal(pending.result.routedToChatId, null)
    const persistedDecisions = persistedState(worker).decisions as Array<{
      decisionId: string
      status: string
      pendingRoute?: { messageId?: string }
    }>
    const row = persistedDecisions.find((entry) => entry.decisionId === decisionId)
    assert.equal(row?.status, 'open')
    assert.equal(row?.pendingRoute?.messageId, 'msg-placeholder-answer')
    const afterPendingBindings = persistedState(worker).bindings as StoredBinding[]
    assert.equal(afterPendingBindings.some((entry) => entry.targetChatId === 'new'), false)

    target.inbox = [
      {
        id: 'msg-placeholder-answer',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-recovered-new',
        type: 'handoff',
        read: 0,
        created_at: new Date(NOW).toISOString(),
      },
    ]
    const recovered = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '采用方案 X' })
    assert.equal(recovered.result.ok, true)
    assert.equal(recovered.result.status, 'resolved')
    assert.equal(recovered.result.routedToChatId, 'chat-recovered-new')
    assert.equal(target.handoffs.length, handoffsAfterRequest + 1, 'placeholder receipt never resends')
  } finally {
    await worker.deactivate()
  }
})

test('R2 P1-2: missing chat id and message id without request lookup returns manual non-retryable result', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
  ]
  target.handoffReceipt = { message: 'chat-root', messageId: 'msg-request' }
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '人工核对测试',
      options: [{ label: '方案 X' }],
      sourceBot: 'PM',
    })
    const decisionId = String(requested.result.decisionId)
    target.handoffReceipt = { message: 'new' }
    target.inbox = []
    const manual = await mcpCall(url, 'taskflow_answer_decision', { decisionId, answer: '采用方案 X' })
    assert.equal(manual.result.ok, false)
    assert.equal(manual.result.status, 'needs_manual')
    assert.equal(manual.result.needsManual, true)
    assert.equal(manual.result.retryable, false)
    assert.match(String(manual.result.error ?? ''), /人工核对/)
    const row = (persistedState(worker).decisions as Array<{ decisionId: string; status: string }>).find(
      (entry) => entry.decisionId === decisionId,
    )
    assert.equal(row?.status, 'open', 'manual verification leaves the decision open')
  } finally {
    await worker.deactivate()
  }
})

test('R2 P2-2: duplicate receipt onto a released pair keeps released status and currentAction', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: 'chat-pm', messageId: 'msg-released-dup' }
  const key = await storageKeyOf()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [
          {
            decisionId: 'dec-released-pair',
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            ask: '已释放绑定复核',
            options: [{ label: '继续' }],
            status: 'open',
            createdAt: NOW - 5000,
            updatedAt: NOW - 5000,
          },
        ],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'released',
            currentAction: '既有动作',
            updatedAt: NOW - 5000,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { mcpPort: 0, host })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const answered = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId: 'dec-released-pair',
      answer: '继续',
    })
    assert.equal(answered.result.ok, true)
    const binding = (persistedState(worker).bindings as StoredBinding[]).find(
      (row) => row.targetChatId === 'chat-pm',
    )
    assert.equal(binding?.status, 'released', 'duplicate receipt must not revive a released binding')
    assert.equal(binding?.currentAction, '既有动作')
    assert.equal(binding?.pendingDecisionRoute, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('R1 P2-1: an already-relayed unread reply never re-wakes after the cooldown', async () => {
  const alertId = 'reply_arrived_unrelayed:chat-root:reply-wd-dedup'
  let clock = NOW
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.inbox = [
    {
      id: 'reply-wd-dedup',
      from_handle: 'orca_session_id:chat-pm',
      to_handle: 'orca_session_id:chat-root',
      type: 'reply',
      subject: '完成了调研',
      read: 0,
      created_at: new Date(NOW - 10 * 60_000).toISOString(),
    },
  ]
  const { worker } = await mount(target, { now: () => clock })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(first.ok, true)
    const firstHandoffs = target.handoffs.filter((entry) => (entry.subject ?? '').includes('回信待转达'))
    assert.equal(firstHandoffs.length, 1)
    const firstState = (storedWatchdog(worker) as Record<string, { attempts?: number; relayDeliveredAt?: number }>)[alertId]
    assert.equal(firstState?.attempts, 1)
    assert.equal(typeof firstState?.relayDeliveredAt, 'number')

    clock += 16 * 60_000
    await worker.request('taskflow.runWatchdogNow', {})
    const secondHandoffs = target.handoffs.filter((entry) => (entry.subject ?? '').includes('回信待转达'))
    assert.equal(secondHandoffs.length, 1, 'the same unread message is never re-woken every cooldown')
    const secondState = (storedWatchdog(worker) as Record<string, { attempts?: number; relayDeliveredAt?: number }>)[alertId]
    assert.equal(secondState?.attempts, 1)
    assert.equal(secondState?.relayDeliveredAt, firstState?.relayDeliveredAt)
  } finally {
    await worker.deactivate()
  }
})

test('R1 P1-7: unbind probes fail safe on a wrong target file or an Item-probe exception', async () => {
  const run = async (mode: 'wrong-file' | 'item-throw') => {
    const target = state()
    keepRootOpen(target)
    settleDownstreamWorker(target)
    target.itemsByBot['bot-orch'] = [
      { uid: 'item-root', title: '根 Item', status: 'done', chat: { id: 'chat-root' } },
    ]
    target.bindings = []
    if (mode === 'item-throw') target.botItemsForChatThrows = true
    const { worker, runtime } = await mount(target)
    try {
      await settle(worker)
      await worker.request('taskflow.saveSettings', {
        orchestratorBot: 'Orch',
        ...(mode === 'wrong-file' ? { bindingFilePath: '/other/session-bindings.md' } : {}),
      })
      await worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
      target.chatsByBot['bot-pm'] = [
        { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
      ]
      await runtime()?.refresh()
      const unbinds = target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'))
      assert.equal(unbinds.length, 1, `${mode}: conservative fallback still sends unbind`)
      if (mode === 'wrong-file') {
        assert.equal(
          target.bindingsCheckedPaths.some((path) => path === '/other/session-bindings.md'),
          false,
          'a global bindingFilePath is never trusted as the target Bot file',
        )
      }
    } finally {
      await worker.deactivate()
    }
  }
  await run('wrong-file')
  await run('item-throw')
})


test('R1 P1-3: requestDecision rejects an explicit sourceBot that differs from the active binding targetBot', async () => {
  const target = state()
  keepRootOpen(target)
  const { worker, runtime } = await mountWithActiveBinding(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const forged = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '伪造来源',
      options: [{ label: '继续' }],
      sourceBot: 'OtherBot',
    })
    assert.equal(forged.result.ok, false)
    assert.match(String(forged.result.error), /targetBot|sourceBot/)
    assert.equal(target.handoffs.length, 0, 'a forged sourceBot is rejected before any handoff')
    const bound = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '合法来源',
      options: [{ label: '继续' }],
    })
    assert.equal(bound.result.ok, true)
    const payload = JSON.parse(String(target.handoffs.at(-1)?.payload)) as { sourceBot?: string }
    assert.equal(payload.sourceBot, 'PM', 'omitted sourceBot comes from the active binding')
    const handoffsAfterBound = target.handoffs.length
    const duplicateForged = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '合法来源',
      options: [{ label: '继续' }],
      sourceBot: 'OtherBot',
    })
    assert.equal(duplicateForged.result.ok, false, 'a duplicate request cannot bypass sourceBot ownership')
    assert.equal(target.handoffs.length, handoffsAfterBound)
  } finally {
    await worker.deactivate()
  }
})


test('R1 P1-6: a historical 512-char truncated dispatchKey never dedups a changed long-body dispatch', async () => {
  const longBody = `超长正文 ${'逐条执行。'.repeat(700)}`
  const oldLegacyKey = JSON.stringify(['chat-root', 'pm', '长任务', longBody, 'chat-a', '主题', '动作'])
  const key = await storageKeyOf()
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-a', title: '旧承接', lastActivityAt: NOW - 2000, home: false, closed: false },
    { id: 'chat-b', title: '新承接', lastActivityAt: NOW - 2000, home: false, closed: false },
  ]
  target.handoffReceipt = { message: 'chat-b', messageId: 'msg-new-dispatch' }
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-a',
            targetBot: 'PM',
            status: 'active',
            roleTopic: '长任务',
            currentAction: '动作',
            dispatchKey: oldLegacyKey.slice(0, 512),
            updatedAt: NOW,
          },
        ],
      },
    },
  })
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const before = target.handoffs.length
    const dispatched = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '长任务',
      body: longBody,
      chatId: 'chat-b',
      subject: '主题',
      currentAction: '动作',
    })
    assert.equal(dispatched.result.ok, true)
    assert.equal(dispatched.result.idempotent, undefined, 'a truncated legacy prefix never dedups a changed tail')
    assert.equal(target.handoffs.length, before + 1, 'the changed dispatch really sends')
    assert.equal(dispatched.result.chatId, 'chat-b')
  } finally {
    await worker.deactivate()
  }
})


test('R3 P1-1: requestId lookup ignores fuzzy inbox payloads/run ids and only accepts completed exact receipts', async () => {
  const fuzzyInbox = {
    async orchestrationInbox() {
      return [
        {
          id: 'msg-unrelated',
          to_handle: 'orca_session_id:chat-other',
          run_id: 'req-123',
          payload: { note: 'see req-1234' },
        },
      ]
    },
    async orchestrationRequestShow(requestId: string) {
      return { ok: true, requestId, state: 'completed', interpretation: '', chatId: 'chat-real' }
    },
  } as unknown as OrcaCli
  assert.equal(
    await resolveNewChatId(fuzzyInbox, { ok: true, message: '', requestId: 'req-123' } as never),
    'chat-real',
    'unrelated payload text and run_id never override the exact completed receipt',
  )
  const pendingShow = {
    async orchestrationInbox() {
      return []
    },
    async orchestrationRequestShow(requestId: string) {
      return { ok: true, requestId, state: 'pending', interpretation: '', chatId: 'chat-pending' }
    },
  } as unknown as OrcaCli
  assert.equal(
    await resolveNewChatId(pendingShow, { ok: true, message: '', requestId: 'req-123' } as never),
    '',
    'a pending receipt with a chatId is not accepted',
  )
})

test('R2 P1-2: resolveNewChatId rejects placeholders and resolves from requestId request-show chatId', async () => {
  const inboxCli = {
    async orchestrationInbox() {
      return [{ id: 'msg-inbox', to_handle: 'orca_session_id:new' }]
    },
  } as unknown as OrcaCli
  assert.equal(await resolveNewChatId(inboxCli, { ok: true, message: 'new' }), '')
  assert.equal(await resolveNewChatId(inboxCli, { ok: true, message: 'orca_session_id:chat:new' }), '')
  assert.equal(
    await resolveNewChatId(inboxCli, { ok: true, message: 'orca_session_id:new', messageId: 'msg-inbox' }),
    '',
  )
  const showCli = {
    async orchestrationInbox() {
      return []
    },
    async orchestrationRequestShow(requestId: string) {
      return { ok: true, requestId, state: 'completed', interpretation: '', chatId: 'chat-from-show' }
    },
  } as unknown as OrcaCli
  assert.equal(
    await resolveNewChatId(showCli, {
      ok: true,
      message: '',
      requestId: 'req-show',
    } as never),
    'chat-from-show',
  )
})


test('minimal cleanup persists itemIds fingerprint/sent time across restart and enforces 5m/15m backoff/change rules', async () => {
  const installPlanned = (target: FakeState, items: RawItem[]): void => {
    keepRootOpen(target)
    settleDownstreamWorker(target)
    target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
    target.itemsByBot['bot-pm'] = items
  }
  const planned = [{ uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } }]
  const cleanupMailsOf = (target: FakeState): number =>
    target.handoffs.filter(
      (handoff) =>
        handoff.chat === 'chat-pm' && (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    ).length
  const clock = { value: Date.now() }

  const target = state()
  installPlanned(target, planned)
  const first = await mount(target, { now: () => clock.value, mcpPort: 0 })
  let persistedStorage: Record<string, unknown> = {}
  let firstSendAt = 0
  try {
    await settle(first.worker)
    await first.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await first.worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(cleanupMailsOf(target), 1)
    const persisted = persistedState(first.worker) as {
      cards?: Record<string, {
        cleanup?: {
          targets?: Record<string, {
            attempts?: number
            cleanupItemFingerprint?: string
            cleanupSentAt?: number
            nextRetryAt?: number
          }>
        }
      }>
    }
    const record = persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-pm']
    assert.equal(record?.attempts, 1)
    assert.match(record?.cleanupItemFingerprint ?? '', /^[0-9a-f]{40}$/)
    firstSendAt = record?.cleanupSentAt ?? 0
    assert.ok(firstSendAt > 0)
    assert.equal(record?.nextRetryAt, firstSendAt + 5 * 60_000)
    clock.value = firstSendAt + 60_000
    await first.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(cleanupMailsOf(target), 1, 'the same itemIds set is never re-sent inside 60s')
    persistedStorage = JSON.parse(JSON.stringify(first.worker.host.data().storage)) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }

  const target2 = state()
  installPlanned(target2, planned)
  const host2 = mockHost({ settings: { orchestratorBot: 'Orch' }, storage: persistedStorage as never })
  const second = await mount(target2, { host: host2, now: () => clock.value, mcpPort: 0 })
  try {
    await settle(second.worker)
    await second.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await second.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      cleanupMailsOf(target2),
      0,
      'a new runtime reads the persisted fingerprint/sentAt and does not reset the counter to spam',
    )
    clock.value = firstSendAt + 5 * 60_000 - 1
    await second.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(cleanupMailsOf(target2), 0, 'the 5-minute backoff still holds after restart')
    clock.value = firstSendAt + 5 * 60_000
    await second.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(cleanupMailsOf(target2), 1, 'the 2nd send is allowed when the 5-minute window elapses')
    const afterSecond = persistedState(second.worker) as {
      cards?: Record<string, { cleanup?: { targets?: Record<string, { attempts?: number; nextRetryAt?: number }> } }>
    }
    assert.equal(afterSecond.cards?.['chat-root']?.cleanup?.targets?.['chat-pm']?.attempts, 2)
    clock.value += 1_000
    await second.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(cleanupMailsOf(target2), 1, 'same items wait the 15-minute window after the 2nd send')

    target2.itemsByBot['bot-pm'] = [
      { uid: 'item-pm-2', title: '执行 Item 2', status: 'planned', chat: { id: 'chat-pm' } },
    ]
    await second.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(cleanupMailsOf(target2), 2, 'a changed itemIds set may send immediately')
    assert.match(target2.handoffs.at(-1)?.body ?? '', /item-pm-2/)
    const afterThird = persistedState(second.worker) as {
      cards?: Record<string, { cleanup?: { targets?: Record<string, { attempts?: number; cleanupSentAt?: number }> } }>
    }
    const third = afterThird.cards?.['chat-root']?.cleanup?.targets?.['chat-pm']
    assert.equal(third?.attempts, 3)
    clock.value = (third?.cleanupSentAt ?? clock.value) + 60_000
    await second.worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(cleanupMailsOf(target2), 2, 'the max-attempts cap allows no 4th minimal cleanup send')
  } finally {
    await second.worker.deactivate()
  }
})

test('orphan cleanup skip survives restart via persisted card markers', async () => {
  const key = await storageKeyOf()
  const clock = { value: Date.now() }
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', closeoutBot: 'Closeout' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'blocked',
              mode: 'delegate_closeout_then_clean',
              startedAt: clock.value - 1000,
              updatedAt: clock.value - 1000,
              pendingChatIds: [],
              closeoutChatId: 'chat-closeout',
              closeoutTier: 'A',
              orphanCleanupSentAt: { 'chat-closeout': clock.value - 1000 },
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [],
      },
    },
  })
  const target = dirtyCloseoutTarget()
  target.handoffReceipt = { message: 'chat-closeout-new', messageId: 'msg-closeout-retry' }
  const { worker } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', closeoutBot: 'Closeout' })
    target.handoffs.length = 0
    const retried = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(retried.cleanupState, 'closing_out')
    assert.equal(
      target.handoffs.filter((handoff) => handoff.chat === 'chat-closeout').length,
      0,
      'a persisted orphan marker suppresses cleanup mail to the same target after restart',
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: {
          closeoutChatId?: string
          orphanCleanupSentAt?: Record<string, number>
        }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.closeoutChatId, 'chat-closeout-new')
    assert.equal(cleanup?.orphanCleanupSentAt?.['chat-closeout'], clock.value - 1000)
  } finally {
    await worker.deactivate()
  }
})


test('report keeps 0.17.2 pending fingerprint compatibility and silent progress never touches pending queue', async () => {
  const key = await storageKeyOf()
  const body = '升级前遗留的回传'
  const legacyFingerprint = createHash('sha256')
    .update(JSON.stringify(['report', 'chat-root', 'chat-pm', 0, 'final', '', body]))
    .digest('hex')
    .slice(0, 40)
  const legacyUuid = '11111111-2222-4333-8444-555555555555'
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {},
        pendingRequests: [
          {
            operation: 'report',
            fingerprint: legacyFingerprint,
            requestId: legacyUuid,
            updatedAt: NOW,
          },
        ],
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt: NOW,
          },
        ],
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  target.handoffReceipt = { message: '', messageId: 'msg-upgrade-report' }
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const handoffsBefore = target.handoffs.length
    const silent = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body,
      kind: 'progress',
    })
    assert.equal(silent.result.ok, true)
    assert.equal(silent.result.notified, false)
    assert.equal(target.handoffs.length, handoffsBefore, 'silent progress sends nothing')
    let pending = (
      worker.host.data().storage[STORAGE_SHARD_KEYS.cards] as {
        pendingRequests?: Array<{ requestId?: string }>
      }
    ).pendingRequests
    assert.equal(pending?.[0]?.requestId, legacyUuid, 'silent progress leaves the legacy pending row untouched')

    const final = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body,
    })
    assert.equal(final.result.ok, true)
    assert.equal(final.result.notified, true)
    assert.equal(
      target.handoffs.at(-1)?.requestId,
      legacyUuid,
      'final reuses the 0.17.2 pending request id instead of minting a new UUID',
    )
    pending = (
      worker.host.data().storage[STORAGE_SHARD_KEYS.cards] as {
        pendingRequests?: Array<{ requestId?: string }>
      }
    ).pendingRequests
    assert.equal(pending, undefined, 'the completed report clears the pending row')
  } finally {
    await worker.deactivate()
  }
})

test('retryCloseChats preserves exhausted waiting_items minimal-cleanup counters while resetting refusal counters', async () => {
  const key = await storageKeyOf()
  const clock = { value: Date.now() }
  const sentAt = clock.value - 1_000
  const fingerprint = minimalCleanupFingerprint(['item-pm'])
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: clock.value - 60_000,
              updatedAt: clock.value - 60_000,
              pendingChatIds: ['chat-pm', 'chat-extra'],
              targets: {
                'chat-pm': {
                  chatId: 'chat-pm',
                  botName: 'PM',
                  state: 'waiting_items',
                  attempts: 3,
                  cleanupSentAt: sentAt,
                  cleanupItemFingerprint: fingerprint,
                  openItemIds: ['item-pm'],
                  nextRetryAt: sentAt + 60_000,
                  lastReasonKind: 'open_items',
                  lastReasonText: '仍有 1 个未关闭 Item',
                },
                'chat-extra': {
                  chatId: 'chat-extra',
                  state: 'retrying',
                  attempts: 2,
                  nextRetryAt: clock.value + 999_999,
                  lastReasonKind: 'looking',
                  lastReasonText: '标签页正被查看，切离后自动完成',
                },
              },
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [],
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  const { worker } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const cleanupBefore = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    ).length
    await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    const cleanupAfter = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    ).length
    assert.equal(cleanupAfter, cleanupBefore, 'an exhausted waiting_items target never sends a 4th minimal cleanup')
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: {
          targets?: Record<string, {
            state?: string
            attempts?: number
            cleanupSentAt?: number
            cleanupItemFingerprint?: string
          }>
        }
      }>
    }
    const targets = persisted.cards?.['chat-root']?.cleanup?.targets
    assert.equal(targets?.['chat-pm']?.attempts, 3, 'exhausted waiting target keeps attempts=3')
    assert.equal(targets?.['chat-pm']?.cleanupSentAt, sentAt, 'exhausted waiting target keeps cleanupSentAt')
    assert.equal(targets?.['chat-pm']?.cleanupItemFingerprint, fingerprint, 'exhausted waiting target keeps fingerprint')
    assert.equal(targets?.['chat-extra']?.attempts, 0, 'the genuine close-refusal counter resets on retry')
  } finally {
    await worker.deactivate()
  }
})

test('retryCloseChats keeps blocked_safety minimal-cleanup evidence after an item probe failure and never sends a 4th cleanup', async () => {
  const key = await storageKeyOf()
  const clock = { value: Date.now() }
  const sentAt = clock.value - 1_000
  const nextRetryAt = sentAt + 60_000
  const fingerprint = minimalCleanupFingerprint(['item-pm'])
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: clock.value - 60_000,
              updatedAt: clock.value - 60_000,
              pendingChatIds: ['chat-pm'],
              targets: {
                'chat-pm': {
                  chatId: 'chat-pm',
                  botName: 'PM',
                  state: 'waiting_items',
                  attempts: 3,
                  cleanupSentAt: sentAt,
                  cleanupItemFingerprint: fingerprint,
                  openItemIds: ['item-pm'],
                  nextRetryAt,
                  lastReasonKind: 'open_items',
                  lastReasonText: '仍有 1 个未关闭 Item',
                },
              },
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [],
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  const { worker } = await mount(target, { host, now: () => clock.value })
  const cleanupMails = (): number =>
    target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:cleanup]')).length
  const cleanupTarget = (): {
    state?: string
    attempts?: number
    cleanupSentAt?: number
    cleanupItemFingerprint?: string
    openItemIds?: string[]
    nextRetryAt?: number
  } | undefined => {
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: {
          targets?: Record<string, {
            state?: string
            attempts?: number
            cleanupSentAt?: number
            cleanupItemFingerprint?: string
            openItemIds?: string[]
            nextRetryAt?: number
          }>
        }
      }>
    }
    return persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-pm']
  }
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    assert.equal(cleanupMails(), 0)

    // The item probe fails transiently: null/unknown must block without erasing known openItemIds
    // or the already-exhausted minimal-cleanup evidence/backoff.
    target.itemsForChatUnknown.add('chat-pm')
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const blocked = cleanupTarget()
    assert.equal(blocked?.state, 'blocked_safety')
    assert.deepEqual(blocked?.openItemIds, ['item-pm'], 'an unknown probe never erases known openItemIds')
    assert.equal(blocked?.attempts, 3)
    assert.equal(blocked?.cleanupSentAt, sentAt)
    assert.equal(blocked?.cleanupItemFingerprint, fingerprint)
    assert.equal(blocked?.nextRetryAt, nextRetryAt)

    // Probe recovers with the same item set; one-click retry must resume waiting, never mail a 4th time.
    target.itemsForChatUnknown.delete('chat-pm')
    await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    assert.equal(cleanupMails(), 0, 'retry after blocked_safety never sends a 4th minimal cleanup')
    const afterRetry = cleanupTarget()
    assert.equal(afterRetry?.attempts, 3)
    assert.equal(afterRetry?.cleanupSentAt, sentAt)
    assert.equal(afterRetry?.cleanupItemFingerprint, fingerprint)
    assert.equal(afterRetry?.nextRetryAt, nextRetryAt)
    assert.deepEqual(afterRetry?.openItemIds, ['item-pm'])
  } finally {
    await worker.deactivate()
  }
})

test('a residual target inside its backoff window keeps nextRetryAt and never reports missing lastTurn', async () => {
  const key = await storageKeyOf()
  const clock = { value: Date.now() }
  const nextRetryAt = clock.value + 30_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: clock.value - 60_000,
              updatedAt: clock.value - 60_000,
              pendingChatIds: ['chat-pm'],
              targets: {
                'chat-pm': {
                  chatId: 'chat-pm',
                  botName: 'PM',
                  state: 'retrying',
                  attempts: 1,
                  nextRetryAt,
                  requiresSettledTurn: true,
                },
              },
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: clock.value - 5000,
      lastTurn: { state: 'settled', outcome: 'success', at: clock.value - 5000 },
      home: false,
      closed: false,
    },
  ]
  const { worker, runtime } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: {
          state?: string
          message?: string
          targets?: Record<string, {
            state?: string
            nextRetryAt?: number
            lastReasonKind?: string
            lastReasonText?: string
          }>
        }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    const record = cleanup?.targets?.['chat-pm']
    assert.equal(cleanup?.state, 'cleaning')
    assert.equal(record?.state, 'retrying')
    assert.equal(record?.nextRetryAt, nextRetryAt, 'the not-yet-due backoff window is preserved')
    assert.equal(record?.lastReasonKind, undefined, 'the skipped probe is not misreported as missing lastTurn')
    assert.equal(record?.lastReasonText, undefined)
    assert.doesNotMatch(cleanup?.message ?? '', /运行中或等待回复的 Agent/)
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [],
      'no close is dispatched before nextRetryAt',
    )

    clock.value += 30_000
    await runtime()?.refresh()
    assert.deepEqual(
      target.closeChatsCalls.map((call) => ({ botId: call.botId, chatIds: call.chatIds })),
      [{ botId: 'bot-pm', chatIds: ['chat-pm'] }],
      'once the backoff window expires the settled target retries and closes',
    )
  } finally {
    await worker.deactivate()
  }
})

test('retryCloseChats preserves legacy 0.17.2 waiting_items attempts and nextRetryAt without resending', async () => {
  const key = await storageKeyOf()
  const clock = { value: Date.now() }
  const nextRetryAt = clock.value + 30_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: clock.value - 120_000,
              updatedAt: clock.value - 120_000,
              pendingChatIds: ['chat-pm'],
              targets: {
                'chat-pm': {
                  chatId: 'chat-pm',
                  botName: 'PM',
                  state: 'waiting_items',
                  attempts: 3,
                  nextRetryAt,
                  lastReasonKind: 'open_items',
                  lastReasonText: '仍有 1 个未关闭 Item',
                },
              },
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [],
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.worktrees.find((worktree) => worktree.worktreeId === 'wt-pm')!.isMainWorktree = true
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  const { worker } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const cleanupBefore = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    ).length
    await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    const cleanupAfter = target.handoffs.filter((handoff) =>
      (handoff.subject ?? '').includes('[task-flow:cleanup]'),
    ).length
    assert.equal(cleanupAfter, cleanupBefore, 'legacy waiting_items retry never sends a 4th minimal cleanup')
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: {
          targets?: Record<string, {
            state?: string
            attempts?: number
            nextRetryAt?: number
            cleanupSentAt?: number
            cleanupItemFingerprint?: string
          }>
        }
      }>
    }
    const targetRecord = persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-pm']
    assert.equal(targetRecord?.state, 'waiting_items')
    assert.equal(targetRecord?.attempts, 3, 'legacy waiting_items attempts=3 is preserved')
    assert.equal(targetRecord?.nextRetryAt, nextRetryAt, 'legacy waiting_items nextRetryAt backoff is preserved')
    assert.equal(targetRecord?.cleanupSentAt, undefined)
    assert.equal(targetRecord?.cleanupItemFingerprint, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('taskflow_report keeps same-body silent/woken modes independent in both orders and blocked ignores notify:false', async () => {
  const runOrder = async (order: 'silent-first' | 'notify-first'): Promise<void> => {
    const key = await storageKeyOf()
    const host = mockHost({
      settings: { orchestratorBot: 'Orch' },
      storage: {
        [key]: {
          cards: {},
          watchdog: {},
          todos: [],
          onboardingOpened: true,
          decisions: [],
          bindings: [
            {
              sessionId: 'chat-root',
              targetChatId: 'chat-pm',
              targetBot: 'PM',
              status: 'active',
              updatedAt: NOW,
            },
          ],
        },
      },
    })
    const target = state()
    keepRootOpen(target)
    target.handoffReceipt = { message: '', messageId: 'msg-same-body' }
    const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
    try {
      await settle(worker)
      await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
      const url = await waitForMcpUrl(runtime)
      const body = '同一份正文'
      const report = (notify: boolean) =>
        mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body,
          kind: 'progress',
          ...(notify ? { notify: true } : {}),
        })
      if (order === 'silent-first') {
        const silent = await report(false)
        assert.equal(silent.result.ok, true)
        assert.equal(silent.result.notified, false)
        assert.equal(silent.result.idempotent, undefined)
        assert.equal(target.handoffs.length, 0)
        const woken = await report(true)
        assert.equal(woken.result.ok, true)
        assert.equal(woken.result.notified, true)
        assert.equal(woken.result.idempotent, undefined, 'silent ledger entry never swallows the woken send')
        assert.equal(woken.result.messageId, 'msg-same-body')
        assert.equal(target.handoffs.length, 1)
        const silentReplay = await report(false)
        assert.equal(silentReplay.result.ok, true)
        assert.equal(silentReplay.result.notified, false)
        assert.equal(silentReplay.result.idempotent, true)
        assert.equal(target.handoffs.length, 1)
        const wokenReplay = await report(true)
        assert.equal(wokenReplay.result.ok, true)
        assert.equal(wokenReplay.result.notified, true)
        assert.equal(wokenReplay.result.idempotent, true)
        assert.equal(target.handoffs.length, 1)
        target.handoffReceipt = { message: '', messageId: 'msg-blocked-false' }
        const blocked = await mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body: '阻塞但显式 notify:false',
          kind: 'blocked',
          notify: false,
        })
        assert.equal(blocked.result.ok, true)
        assert.equal(blocked.result.notified, true, 'blocked always wakes even with explicit notify:false')
        assert.equal(blocked.result.messageId, 'msg-blocked-false')
        assert.equal(target.handoffs.length, 2)
      } else {
        const woken = await report(true)
        assert.equal(woken.result.ok, true)
        assert.equal(woken.result.notified, true)
        assert.equal(woken.result.idempotent, undefined)
        assert.equal(target.handoffs.length, 1)
        const silent = await report(false)
        assert.equal(silent.result.ok, true)
        assert.equal(silent.result.notified, false)
        assert.equal(silent.result.idempotent, undefined, 'woken ledger entry never swallows the silent progress')
        assert.equal(target.handoffs.length, 1, 'silent progress after woken sends nothing')
        const wokenReplay = await report(true)
        assert.equal(wokenReplay.result.ok, true)
        assert.equal(wokenReplay.result.notified, true)
        assert.equal(wokenReplay.result.idempotent, true)
        assert.equal(target.handoffs.length, 1)
      }
    } finally {
      await worker.deactivate()
    }
  }
  await runOrder('silent-first')
  await runOrder('notify-first')
})

test('dispatch final body accepts exactly 8000 UTF-16 units and rejects 8001 without changing bindings', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-dispatch-length' }
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const hint = buildReturnCommandHint('chat-root')
    const overhead = hint.length + 2
    const bodyForTotal = (total: number): string => {
      const units = total - overhead
      assert.ok(units > 0 && units <= 8000)
      const emoji = '😀'.repeat(Math.floor(units / 2))
      return emoji + (units % 2 === 1 ? 'a' : '')
    }
    const rejectedBody = bodyForTotal(8001)
    const before = target.handoffs.length
    const rejected = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '长度上限',
      body: rejectedBody,
      chatId: 'chat-pm',
    })
    assert.equal(rejected.isError, true)
    assert.equal(rejected.result.ok, false)
    assert.match(String(rejected.result.error), /安全投递上限.*压缩正文或落盘/)
    assert.equal(target.handoffs.length, before, 'oversized dispatch sends nothing')
    assert.deepEqual(
      (persistedState(worker) as { bindings?: unknown[] }).bindings,
      [],
      'rejected dispatch leaves bindings unchanged',
    )

    const acceptedBody = bodyForTotal(8000)
    const accepted = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '长度上限',
      body: acceptedBody,
      chatId: 'chat-pm',
    })
    assert.equal(accepted.result.ok, true)
    assert.equal(target.handoffs.at(-1)?.body.length, 8000, 'exactly 8000 UTF-16 units is accepted')
    assert.equal((persistedState(worker) as { bindings?: unknown[] }).bindings?.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('answerDecision measures post-redaction body in UTF-16 units and rejects 8001 without mutating decision/bindings', async () => {
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.handoffReceipt = { message: '', messageId: 'msg-request-answer-length' }
  const { worker, runtime } = await mount(target, { mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const dispatched = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '决策长度前置派单',
      body: '前置派单',
      chatId: 'chat-pm',
    })
    assert.equal(dispatched.result.ok, true)
    const context = '😀'.repeat(2000)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '选哪条',
      options: [{ label: '合并' }],
      context,
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    const decisionId = requested.result.decisionId as string
    const storedDecision = (persistedState(worker) as {
      decisions?: { targetChatId?: string; ask?: string; options?: { label: string }[] }[]
    }).decisions?.[0]
    assert.ok(storedDecision)
    target.chatsByBot['bot-pm'] = []
    const expectedBody = (answer: string): string =>
      [
        buildReturnCommandHint('chat-root'),
        '',
        `[task-flow:decision] owner 已拍板 ${decisionId}`,
        '',
        `问题：${storedDecision!.ask}`,
        '选项：',
        ...(storedDecision!.options ?? []).map((option) => `- ${option.label}`),
        `owner 的决定：${answer}`,
        `原下游会话 ${storedDecision!.targetChatId} 已关闭或不存在，本会话为新建承接会话；背景：${context}`,
      ].join('\n')
    const answerForUnits = (units: number): string => {
      assert.ok(units > 0 && units <= 4000)
      const emoji = '😀'.repeat(Math.floor(units / 2))
      return emoji + (units % 2 === 1 ? 'a' : '')
    }
    const unitsForTotal = (total: number): number => total - expectedBody('').length
    const answer8001 = answerForUnits(unitsForTotal(8001))
    assert.equal(expectedBody(answer8001).length, 8001)
    const handoffsBefore = target.handoffs.length
    const bindingsBefore = JSON.stringify((persistedState(worker) as { bindings?: unknown[] }).bindings)
    const decisionsBefore = JSON.stringify((persistedState(worker) as { decisions?: unknown[] }).decisions)
    const rejected = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId,
      answer: answer8001,
    })
    assert.equal(rejected.isError, true)
    assert.equal(rejected.result.ok, false)
    assert.match(String(rejected.result.error), /拍板结果正文总长度超过安全投递上限（8000 字）.*压缩正文或落盘/)
    assert.equal(target.handoffs.length, handoffsBefore, 'oversized answer sends nothing')
    assert.equal(
      JSON.stringify((persistedState(worker) as { bindings?: unknown[] }).bindings),
      bindingsBefore,
      'rejected answer leaves bindings unchanged',
    )
    assert.equal(
      JSON.stringify((persistedState(worker) as { decisions?: unknown[] }).decisions),
      decisionsBefore,
      'rejected answer leaves the open decision unchanged',
    )

    target.handoffReceipt = { message: 'chat-new-answer', messageId: 'msg-answer-8000' }
    const answer8000 = answerForUnits(unitsForTotal(8000))
    assert.equal(expectedBody(answer8000).length, 8000)
    const accepted = await mcpCall(url, 'taskflow_answer_decision', {
      decisionId,
      answer: answer8000,
    })
    assert.equal(accepted.result.ok, true)
    assert.equal(target.handoffs.at(-1)?.body.length, 8000, 'exactly 8000 post-redaction UTF-16 units is accepted')
    assert.equal(
      (persistedState(worker) as { decisions?: { status?: string }[] }).decisions?.[0]?.status,
      'resolved',
    )
  } finally {
    await worker.deactivate()
  }
})

test('two cards sharing one orphan target keep isolated persisted orphan markers at runtime', async () => {
  const key = await storageKeyOf()
  const clock = { value: Date.now() }
  const otherMarkerAt = clock.value - 1000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', closeoutBot: 'Closeout' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'blocked',
              mode: 'delegate_closeout_then_clean',
              startedAt: clock.value - 2000,
              updatedAt: clock.value - 2000,
              pendingChatIds: [],
              closeoutChatId: 'chat-shared-orphan',
              closeoutTier: 'A',
            },
          },
          'chat-other': {
            cleanup: {
              state: 'blocked',
              mode: 'delegate_closeout_then_clean',
              startedAt: clock.value - 2000,
              updatedAt: clock.value - 2000,
              pendingChatIds: [],
              closeoutChatId: 'chat-shared-orphan',
              closeoutTier: 'A',
              orphanCleanupSentAt: { 'chat-shared-orphan': otherMarkerAt },
            },
          },
        },
        watchdog: {},
        todos: [],
        onboardingOpened: true,
        decisions: [],
        bindings: [],
      },
    },
  })
  const target = dirtyCloseoutTarget()
  target.handoffReceipt = { message: 'chat-closeout-new', messageId: 'msg-two-card-orphan' }
  const { worker } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', closeoutBot: 'Closeout' })
    target.handoffs.length = 0
    const result = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'A',
    })
    assert.equal(result.cleanupState, 'closing_out')
    assert.equal(
      target.handoffs.filter((handoff) => handoff.chat === 'chat-shared-orphan').length,
      1,
      'card A marker never suppresses card B cleanup mail to the same orphan chat',
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { orphanCleanupSentAt?: Record<string, number> } }>
    }
    assert.equal(
      persisted.cards?.['chat-root']?.cleanup?.orphanCleanupSentAt?.['chat-shared-orphan'],
      clock.value,
      'the sending card persists its own marker',
    )
    assert.equal(
      persisted.cards?.['chat-other']?.cleanup?.orphanCleanupSentAt?.['chat-shared-orphan'],
      otherMarkerAt,
      'the other card marker stays untouched',
    )
  } finally {
    await worker.deactivate()
  }
})

test('cards persist trims oldest orphan markers to stay within 256KiB while preserving pending rows', async () => {
  const now = Date.now()
  const cards: Record<string, unknown> = {}
  const markerIds: string[] = []
  const allMarkers = (): Array<{ cardId: string; key: string; sentAt: number }> => {
    const out: Array<{ cardId: string; key: string; sentAt: number }> = []
    for (const [cardId, rawCard] of Object.entries(cards)) {
      const cleanup = (rawCard as { cleanup?: { orphanCleanupSentAt?: Record<string, number> } }).cleanup
      for (const [key, sentAt] of Object.entries(cleanup?.orphanCleanupSentAt ?? {})) {
        out.push({ cardId, key, sentAt })
      }
    }
    return out
  }
  const base = now - 10_000_000
  const addMarkers = (cardId: string, timestampBase: number): void => {
    const markers: Record<string, number> = {}
    for (let index = 0; index < 16; index += 1) {
      const key = `${cardId}-orphan-${String(index).padStart(2, '0')}-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`
      markers[key] = timestampBase + index
      markerIds.push(key)
    }
    cards[cardId] = {
      cleanup: {
        state: 'blocked',
        mode: 'auto_clean',
        startedAt: now - 60_000,
        updatedAt: now - 60_000,
        orphanCleanupSentAt: markers,
      },
    }
  }
  addMarkers('chat-root', base)
  const pendingRow = {
    operation: 'report',
    fingerprint: 'a'.repeat(40),
    requestId: '99999999-2222-4333-8444-555555555555',
    notification: {
      bot: 'Orch',
      chat: 'chat-root',
      subject: '待恢复预算行',
      body: '预算内保留',
      type: 'handoff',
      payload: '{}',
    },
    updatedAt: now,
  }
  const envelopeBytes = (cardMap: Record<string, unknown>): number =>
    Buffer.byteLength(
      JSON.stringify({
        [STORAGE_SHARD_KEYS.cards]: { cards: cardMap, todos: [], pendingRequests: [pendingRow] },
      }),
      'utf8',
    )
  let filler = 0
  while (envelopeBytes(cards) < MAX_CARDS_SHARD_BYTES + 2_000) {
    addMarkers(`filler-${String(filler).padStart(3, '0')}`, base + 10_000 + filler * 1_000)
    filler += 1
  }
  const rootMarkers = (
    cards['chat-root'] as { cleanup: { orphanCleanupSentAt: Record<string, number> } }
  ).cleanup
  cards['chat-root'] = {
    cleanup: {
      ...rootMarkers,
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: now - 60_000,
      updatedAt: now - 60_000,
      pendingChatIds: ['chat-pm'],
      targets: { 'chat-pm': { chatId: 'chat-pm', state: 'pending' } },
    },
  }
  const seededBytes = envelopeBytes(cards)
  assert.ok(seededBytes > MAX_CARDS_SHARD_BYTES)
  const totalMarkersBefore = allMarkers().length
  assert.ok(totalMarkersBefore > 16)
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: {
        cards,
        todos: [],
        pendingRequests: [pendingRow],
      },
      [STORAGE_SHARD_KEYS.bindings]: [],
      [STORAGE_SHARD_KEYS.edges]: [],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  const { worker } = await mount(target, { host, now: () => now })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    target.itemsByBot['bot-pm'] = [
      { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
    ]
    await worker.request('taskflow.retryCloseChats', { cardId: 'chat-root' })
    const persistedCards = worker.host.data().storage[STORAGE_SHARD_KEYS.cards] as {
      cards?: Record<string, { cleanup?: { orphanCleanupSentAt?: Record<string, number> } }>
      todos?: unknown[]
      pendingRequests?: unknown[]
    }
    const persistedBytes = Buffer.byteLength(
      JSON.stringify({ [STORAGE_SHARD_KEYS.cards]: persistedCards }),
      'utf8',
    )
    assert.ok(persistedBytes <= MAX_CARDS_SHARD_BYTES, `persisted cards shard is within budget (${persistedBytes})`)
    assert.deepEqual(persistedCards.pendingRequests, [pendingRow], 'pending recovery rows are strictly preserved')
    const markersAfter: Record<string, number> = {}
    for (const rawCard of Object.values(persistedCards.cards ?? {})) {
      for (const [key, sentAt] of Object.entries(rawCard.cleanup?.orphanCleanupSentAt ?? {})) {
        markersAfter[key] = sentAt
      }
    }
    assert.ok(Object.keys(markersAfter).length < totalMarkersBefore, 'oldest orphan markers were trimmed')
    const sortedBefore = allMarkers().sort(
      (left, right) => left.sentAt - right.sentAt || left.cardId.localeCompare(right.cardId) || left.key.localeCompare(right.key),
    )
    const oldestKey = sortedBefore[0]!.key
    const newestKey = sortedBefore.at(-1)!.key
    assert.equal(markersAfter[oldestKey], undefined, 'the oldest marker is dropped first')
    assert.ok(newestKey in markersAfter, 'the newest marker is retained')
  } finally {
    await worker.deactivate()
  }
})

test('a missing mid keeps its unverified path and blocking evidence across at least three full scans', async () => {
  const clock = { value: Date.now() }
  const seeded = await seedReleasedBridgeHost({
    cleanup: {
      state: 'blocked',
      mode: 'auto_clean',
      startedAt: clock.value - 60_000,
      updatedAt: clock.value - 60_000,
      pendingChatIds: [],
      targets: {},
      blockedBySafety: true,
      unboundSent: true,
      unboundAt: clock.value - 59_000,
      message: '仍有运行中或等待回复的 Agent',
    },
    edges: [{ parent: 'chat-pm', child: 'chat-gc1', updatedAt: clock.value - 50_000, source: 'inbox' }],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-pm'] = []
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: clock.value - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: clock.value - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host, now: () => clock.value })
  try {
    await settle(worker)
    for (let round = 0; round < 4; round += 1) {
      await runtime()?.refresh(true)
      await settlePolls(target)
    }
    assert.equal(
      target.closeChatsCalls.flatMap((call) => call.chatIds).includes('chat-gc1'),
      false,
      'no full-scan round may drop the unverified path and close the grandchild',
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          targets?: Record<string, { state?: string; requiresSettledTurn?: boolean; lastReasonText?: string }>
        }
      }>
      discoveredEdges?: Array<{ parent: string; child: string }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.state, 'blocked')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(cleanup?.targets?.['chat-gc1']?.state, 'blocked_safety')
    assert.equal(cleanup?.targets?.['chat-gc1']?.requiresSettledTurn, true)
    assert.match(cleanup?.targets?.['chat-gc1']?.lastReasonText ?? '', /无法核验桥接路径会话/)
    assert.ok(
      (persisted.discoveredEdges ?? []).some(
        (edge) => edge.parent === 'chat-pm' && edge.child === 'chat-gc1',
      ),
      'the path edge is retained while its mid is unverifiable',
    )
  } finally {
    await worker.deactivate()
  }
})

test('old registered targets reassigned to another root are skipped without releasing foreign bindings', async () => {
  const clock = { value: Date.now() }
  const seeded = await seedReleasedBridgeHost({
    cleanup: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: clock.value - 60_000,
      updatedAt: clock.value - 60_000,
      pendingChatIds: ['chat-gc1', 'chat-other-root'],
      targets: {
        'chat-gc1': {
          chatId: 'chat-gc1',
          botName: 'Expert',
          state: 'pending',
          requiresSettledTurn: true,
        },
        'chat-other-root': {
          chatId: 'chat-other-root',
          state: 'pending',
        },
      },
    },
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'released',
        updatedAt: clock.value - 50_000,
      },
      {
        sessionId: 'chat-other-root',
        targetChatId: 'chat-gc1',
        targetBot: 'Expert',
        status: 'active',
        updatedAt: clock.value - 49_000,
      },
    ],
    edges: [{ parent: 'chat-pm', child: 'chat-gc1', updatedAt: clock.value - 48_000, source: 'inbox' }],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-orch']!.push({
    id: 'chat-other-root',
    title: '另一个根',
    lastActivityAt: clock.value - 1000,
    lastTurn: { state: 'settled', outcome: 'success', at: clock.value - 1000 },
    home: false,
    closed: false,
  })
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: clock.value - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: clock.value - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host, now: () => clock.value })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closedIds.includes('chat-gc1'), false, 'reassigned grandchild is never closed')
    assert.equal(closedIds.includes('chat-other-root'), false, 'another root target is never closed')
    const persisted = persistedState(worker) as {
      bindings?: Array<{ sessionId: string; targetChatId: string; status: string }>
      cards?: Record<string, { archivedAt?: number; cleanup?: { targets?: Record<string, unknown> } }>
    }
    assert.equal(
      persisted.bindings?.find(
        (row) => row.sessionId === 'chat-other-root' && row.targetChatId === 'chat-gc1',
      )?.status,
      'active',
      'the foreign binding is never released by this root cleanup',
    )
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc1'], undefined)
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('a binding-less grandchild shared with another root emits no close', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              targets: {},
            },
          },
          'chat-other-root': {},
        },
        todos: [],
      },
      [STORAGE_SHARD_KEYS.bindings]: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'released',
          updatedAt: started,
        },
      ],
      [STORAGE_SHARD_KEYS.edges]: [
        { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
        { parent: 'chat-other-root', child: 'chat-gc1', updatedAt: started + 2, source: 'inbox' },
      ],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '中间任务',
      lastActivityAt: NOW - 2000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 2000 },
      home: false,
      closed: false,
    },
  ]
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '共享孙任务',
      lastActivityAt: NOW - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '共享孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closedIds.includes('chat-gc1'), false, 'cross-root shared grandchild emits no close')
    assert.ok(closedIds.includes('chat-pm'), 'the unshared mid branch still progresses')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { archivedAt?: number; cleanup?: { targets?: Record<string, unknown> } }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc1'], undefined)
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('without orchestratorBot config every known root is protected from cleanup', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    settings: {},
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              targets: {},
            },
          },
          'chat-other-root': {},
        },
        todos: [],
      },
      [STORAGE_SHARD_KEYS.bindings]: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'released',
          updatedAt: started,
        },
      ],
      [STORAGE_SHARD_KEYS.edges]: [
        { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
        { parent: 'chat-other-root', child: 'chat-gc1', updatedAt: started + 2, source: 'inbox' },
      ],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  settleDownstreamItem(target)
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-orch']!.push({
    id: 'chat-other-root',
    title: '另一个根',
    lastActivityAt: NOW - 1000,
    lastTurn: { state: 'settled', outcome: 'success', at: NOW - 1000 },
    home: false,
    closed: false,
  })
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '中间任务',
      lastActivityAt: NOW - 2000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 2000 },
      home: false,
      closed: false,
    },
  ]
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '共享孙任务',
      lastActivityAt: NOW - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '共享孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closedIds = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closedIds.includes('chat-gc1'), false, 'shared grandchild is rejected')
    assert.equal(closedIds.includes('chat-other-root'), false, 'known root is protected without config')
    assert.ok(closedIds.includes('chat-pm'), 'the cleanup itself still runs')
  } finally {
    await worker.deactivate()
  }
})

test('a shared-tree-first overlapping active binding + edge target needs a settled turn on first cleanup and old pending rescans', async () => {
  const buildState = (): FakeState => {
    const target = state()
    keepRootOpen(target)
    settleDownstreamWorker(target)
    target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
    target.chatsByBot['bot-pm'] = [
      {
        id: 'chat-pm',
        title: '中间任务',
        lastActivityAt: NOW - 2000,
        lastTurn: { state: 'settled', outcome: 'success', at: NOW - 2000 },
        home: false,
        closed: false,
      },
    ]
    target.chatsByBot['bot-exp'] = [
      {
        id: 'chat-gc1',
        title: '孙任务',
        lastActivityAt: NOW - 3000,
        home: false,
        closed: false,
      },
    ]
    target.itemsByBot['bot-orch'] = [
      {
        uid: 'item-root',
        title: '根 Item',
        status: 'done',
        chat: { id: 'chat-root' },
        links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
      },
    ]
    target.itemsByBot['bot-pm'] = [
      {
        uid: 'item-pm',
        title: 'PM Item',
        status: 'done',
        chat: { id: 'chat-pm' },
        links: [{ kind: 'dispatch', ref: 'ctx_gc1' }],
      },
    ]
    target.itemsByBot['bot-exp'] = [
      { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
    ]
    target.workers.push({
      dispatchId: 'ctx_gc1',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-gc1::/repo/.worktrees/gc1',
      startedAt: NOW - 50_000,
      terminal: 'term-gc1',
      terminalState: 'active',
    })
    target.workerDetails.ctx_gc1 = {
      worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gc1' }] },
      dispatch: { status: 'succeeded' },
    }
    return target
  }
  const makeHost = async (cleanup?: Record<string, unknown>): Promise<MockHost> => {
    const key = await storageKeyOf()
    const started = Date.now() - 60_000
    return mockHost({
      settings: { orchestratorBot: 'Orch' },
      storage: {
        [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
        [STORAGE_SHARD_KEYS.cards]: {
          cards: cleanup ? { 'chat-root': { cleanup } } : {},
          todos: [],
        },
        [STORAGE_SHARD_KEYS.bindings]: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt: started,
          },
        ],
        [STORAGE_SHARD_KEYS.edges]: [
          { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
        ],
        [STORAGE_SHARD_KEYS.watchdog]: {},
        [STORAGE_SHARD_KEYS.decisions]: [],
      } as never,
    })
  }

  const firstTarget = buildState()
  const first = await mount(firstTarget, { host: await makeHost() })
  try {
    await settle(first.worker)
    await first.worker.request('taskflow.executeCleanup', { cardId: 'chat-root', mode: 'auto_clean' })
    await first.runtime()?.refresh()
    const persisted = persistedState(first.worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: { state?: string; targets?: Record<string, { state?: string; requiresSettledTurn?: boolean }> }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.targets?.['chat-gc1']?.requiresSettledTurn, true)
    assert.equal(cleanup?.targets?.['chat-gc1']?.state, 'blocked_safety')
    assert.equal(cleanup?.state, 'blocked')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(
      firstTarget.closeChatsCalls.flatMap((call) => call.chatIds).includes('chat-gc1'),
      false,
      'first cleanup never closes the shared-tree overlap with missing lastTurn',
    )
  } finally {
    await first.worker.deactivate()
  }

  const started = Date.now() - 60_000
  const oldPendingHost = await makeHost({
    state: 'cleaning',
    mode: 'auto_clean',
    startedAt: started,
    updatedAt: started,
    pendingChatIds: ['chat-gc1'],
    targets: {
      'chat-gc1': {
        chatId: 'chat-gc1',
        botName: 'Expert',
        state: 'pending',
        attempts: 0,
      },
    },
  })
  const secondTarget = buildState()
  const second = await mount(secondTarget, { host: oldPendingHost })
  try {
    await settle(second.worker)
    await second.runtime()?.refresh()
    const persisted = persistedState(second.worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: { state?: string; targets?: Record<string, { state?: string; requiresSettledTurn?: boolean }> }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.targets?.['chat-gc1']?.requiresSettledTurn, true)
    assert.equal(cleanup?.targets?.['chat-gc1']?.state, 'blocked_safety')
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
    assert.equal(
      secondTarget.closeChatsCalls.flatMap((call) => call.chatIds).includes('chat-gc1'),
      false,
      'old pending overlap rescan never closes with missing lastTurn',
    )
  } finally {
    await second.worker.deactivate()
  }
})

test('missing mid plus an unexpired retry backoff keeps nextRetryAt and emits no close', async () => {
  const clock = { value: Date.now() }
  const nextRetryAt = clock.value + 30_000
  const seeded = await seedReleasedBridgeHost({
    cleanup: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: clock.value - 60_000,
      updatedAt: clock.value - 60_000,
      pendingChatIds: ['chat-gc1'],
      targets: {
        'chat-gc1': {
          chatId: 'chat-gc1',
          botName: 'Expert',
          state: 'retrying',
          attempts: 1,
          nextRetryAt,
          requiresSettledTurn: true,
        },
      },
      unboundSent: true,
      unboundAt: clock.value - 59_000,
    },
    edges: [{ parent: 'chat-pm', child: 'chat-gc1', updatedAt: clock.value - 50_000, source: 'inbox' }],
  })
  const target = state()
  openGrandchildrenUnderClosedDownstream(target)
  target.chatsByBot['bot-pm'] = []
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: clock.value - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: clock.value - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host: seeded.host, now: () => clock.value })
  try {
    await settle(worker)
    await runtime()?.refresh()
    assert.equal(
      target.closeChatsCalls.flatMap((call) => call.chatIds).includes('chat-gc1'),
      false,
      'missing mid + backoff never emits close',
    )
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        archivedAt?: number
        cleanup?: {
          state?: string
          targets?: Record<string, { state?: string; nextRetryAt?: number; lastReasonText?: string }>
        }
      }>
    }
    const cleanup = persisted.cards?.['chat-root']?.cleanup
    assert.equal(cleanup?.targets?.['chat-gc1']?.state, 'retrying')
    assert.equal(cleanup?.targets?.['chat-gc1']?.nextRetryAt, nextRetryAt)
    assert.equal(cleanup?.targets?.['chat-gc1']?.lastReasonText, undefined)
    assert.equal(persisted.cards?.['chat-root']?.archivedAt, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('reclaimed old pending without target records keeps unverified bridge paths across four full scans', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 10 * 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'reclaimed',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-dc06', 'chat-strict', 'chat-ok'],
              targets: {
                'chat-strict': {
                  chatId: 'chat-strict',
                  state: 'pending',
                  requiresSettledTurn: true,
                },
              },
              unboundSent: true,
              orchestratorRootClosed: true,
            },
          },
        },
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'released',
            updatedAt: started,
          },
        ],
        discoveredEdges: [
          { parent: 'chat-pm', child: 'chat-dc06', updatedAt: started + 1, source: 'inbox' },
          { parent: 'ghost-a', child: 'ghost-b', updatedAt: started + 2, source: 'inbox' },
        ],
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-pm'] = []
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-dc06',
      title: 'dc06',
      lastActivityAt: NOW - 1000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 1000 },
      home: false,
      closed: false,
    },
    { id: 'chat-strict', title: 'strict', lastActivityAt: NOW - 1000, home: false, closed: false },
    {
      id: 'chat-ok',
      title: 'ok',
      lastActivityAt: NOW - 1000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 1000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-dc06', title: 'dc06 Item', status: 'done', chat: { id: 'chat-dc06' } },
    { uid: 'item-strict', title: 'strict Item', status: 'done', chat: { id: 'chat-strict' } },
    { uid: 'item-ok', title: 'ok Item', status: 'done', chat: { id: 'chat-ok' } },
  ]
  detachBridgeItemLinks(target)
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    for (let round = 0; round < 4; round += 1) {
      await runtime()?.refresh(true)
      await settlePolls(target)
    }
    const closed = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closed.includes('chat-dc06'), false, 'missing-mid pending never enters close candidates')
    assert.equal(closed.includes('chat-strict'), false, 'requiresSettledTurn without lastTurn never closes')
    assert.ok(closed.includes('chat-ok'), 'the backfill path still closes ordinary settled pending targets')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { pendingChatIds?: string[] } }>
      discoveredEdges?: Array<{ parent: string; child: string }>
    }
    const pending = persisted.cards?.['chat-root']?.cleanup?.pendingChatIds ?? []
    assert.ok(pending.includes('chat-dc06'), 'unverified pending stays pending')
    assert.ok(pending.includes('chat-strict'), 'strict-gated pending stays pending')
    const edges = persisted.discoveredEdges ?? []
    assert.ok(
      edges.some((edge) => edge.parent === 'chat-pm' && edge.child === 'chat-dc06'),
      'the unverified path edge is retained across at least four full scans',
    )
    assert.equal(
      edges.some((edge) => edge.parent === 'ghost-a' && edge.child === 'ghost-b'),
      false,
      'a normal dirty edge with no unverified bridge path is still reaped',
    )
  } finally {
    await worker.deactivate()
  }
})

test('old pending containing the root never closes it and never releases a foreign active binding', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', closeOrchestratorOnReclaim: false },
    storage: {
      [key]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-root'],
              targets: {
                'chat-root': { chatId: 'chat-root', state: 'pending' },
              },
            },
          },
        },
        bindings: [
          {
            sessionId: 'chat-other-root',
            targetChatId: 'chat-root',
            targetBot: 'Orch',
            status: 'active',
            updatedAt: started,
          },
        ],
        watchdog: {},
        todos: [],
        onboardingOpened: true,
      },
    },
  })
  const target = state()
  keepRootOpen(target)
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closed = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.equal(closed.includes('chat-root'), false, 'the root is never a downstream close target')
    const persisted = persistedState(worker) as {
      cards?: Record<string, { cleanup?: { targets?: Record<string, unknown> } }>
      bindings?: Array<{ sessionId: string; targetChatId: string; status: string }>
    }
    assert.equal(
      persisted.bindings?.find(
        (row) => row.sessionId === 'chat-other-root' && row.targetChatId === 'chat-root',
      )?.status,
      'active',
      'a foreign binding pointing at the root is never released',
    )
    assert.equal(persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-root'], undefined)
  } finally {
    await worker.deactivate()
  }
})

test('unpersisted other root trees sharing a grandchild block close with and without orchestratorBot config', async () => {
  const buildState = (): FakeState => {
    const target = state()
    target.bots = [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-exp', name: 'Expert', agent: 'pi' },
    ]
    target.chatsByBot = {
      'bot-orch': [
        {
          id: '3ad6',
          title: '根任务',
          lastActivityAt: NOW - 1000,
          lastTurn: { state: 'settled', outcome: 'success', at: NOW - 1000 },
          home: false,
          closed: false,
        },
        {
          id: 'other',
          title: '另一任务',
          lastActivityAt: NOW - 2000,
          lastTurn: { state: 'settled', outcome: 'success', at: NOW - 2000 },
          home: false,
          closed: false,
        },
      ],
      'bot-exp': [
        {
          id: 'dc06',
          title: '孙任务',
          lastActivityAt: NOW - 4000,
          lastTurn: { state: 'settled', outcome: 'success', at: NOW - 4000 },
          home: false,
          closed: false,
        },
        {
          id: 'ae75',
          title: '另一孙任务',
          lastActivityAt: NOW - 5000,
          lastTurn: { state: 'settled', outcome: 'success', at: NOW - 5000 },
          home: false,
          closed: false,
        },
      ],
      'bot-closeout': [],
    }
    target.itemsByBot = {
      'bot-orch': [
        { uid: 'item-root', title: '根 Item', status: 'done', chat: { id: '3ad6' } },
        {
          uid: 'item-other',
          title: '另一根 Item',
          status: 'in_progress',
          chat: { id: 'other' },
          links: [{ kind: 'dispatch', ref: 'ctx_dc06' }],
        },
      ],
      'bot-exp': [
        { uid: 'item-dc06', title: '孙 Item', status: 'done', chat: { id: 'dc06' } },
        { uid: 'item-ae75', title: '另一孙 Item', status: 'done', chat: { id: 'ae75' } },
      ],
      'bot-closeout': [],
    }
    target.workers = [
      {
        dispatchId: 'ctx_dc06',
        state: 'succeeded',
        liveness: 'exited',
        agent: 'pi',
        workspace: 'wt-dc::/repo/.worktrees/dc',
        startedAt: NOW - 6000,
        terminal: 'term-dc',
        terminalState: 'active',
      },
    ]
    target.workerDetails = {
      ctx_dc06: {
        worker: { effects: [{ kind: 'terminal', sessionId: 'dc06' }] },
        dispatch: { status: 'succeeded' },
      },
    }
    target.worktrees.find((worktree) => worktree.botHome === true)!.agents = [
      { orcaSessionId: '3ad6' },
      { orcaSessionId: 'other' },
    ]
    return target
  }
  const makeHost = async (settings: Record<string, unknown>): Promise<MockHost> => {
    const key = await storageKeyOf()
    const started = Date.now() - 60_000
    return mockHost({
      settings,
      storage: {
        [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
        [STORAGE_SHARD_KEYS.cards]: {
          cards: {
            '3ad6': {
              cleanup: {
                state: 'cleaning',
                mode: 'auto_clean',
                startedAt: started,
                updatedAt: started,
                pendingChatIds: ['dc06', 'ae75'],
                targets: {
                  dc06: {
                    chatId: 'dc06',
                    state: 'pending',
                    requiresSettledTurn: true,
                  },
                  ae75: {
                    chatId: 'ae75',
                    state: 'pending',
                    requiresSettledTurn: true,
                  },
                },
              },
            },
          },
          todos: [],
        },
        [STORAGE_SHARD_KEYS.bindings]: [],
        [STORAGE_SHARD_KEYS.edges]: [],
        [STORAGE_SHARD_KEYS.watchdog]: {},
        [STORAGE_SHARD_KEYS.decisions]: [],
      } as never,
    })
  }

  for (const [label, settings] of [
    ['configured orchestrator', { orchestratorBot: 'Orch' }],
    ['no orchestrator config', {}],
  ] as Array<[string, Record<string, unknown>]>) {
    const target = buildState()
    const { worker, runtime } = await mount(target, { host: await makeHost(settings) })
    try {
      await settle(worker)
      await runtime()?.refresh()
      const closed = target.closeChatsCalls.flatMap((call) => call.chatIds)
      assert.equal(closed.includes('dc06'), false, `${label}: shared grandchild never closes`)
      assert.equal(closed.includes('other'), false, `${label}: the other root is protected`)
      assert.ok(closed.includes('ae75'), `${label}: an unrelated settled target still converges`)
    } finally {
      await worker.deactivate()
    }
  }
})

test('a closed mid fallback isolated tree does not reject legitimate bridged grandchildren', async () => {
  const key = await storageKeyOf()
  const started = Date.now() - 60_000
  const host = mockHost({
    settings: {},
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: {
        cards: {
          '3ad6': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: [],
              targets: {},
            },
          },
        },
        todos: [],
      },
      [STORAGE_SHARD_KEYS.bindings]: [
        {
          sessionId: '3ad6',
          targetChatId: '4d31',
          targetBot: 'PM',
          status: 'released',
          updatedAt: started,
        },
      ],
      [STORAGE_SHARD_KEYS.edges]: [
        { parent: '4d31', child: 'dc06', updatedAt: started + 1, source: 'inbox' },
        { parent: '4d31', child: 'ae75', updatedAt: started + 2, source: 'inbox' },
      ],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  target.bots = [
    { id: 'bot-orch', name: 'Orch', agent: 'pi' },
    { id: 'bot-pm', name: 'PM', agent: 'pi' },
    { id: 'bot-exp', name: 'Expert', agent: 'pi' },
  ]
  target.chatsByBot = {
    'bot-orch': [
      {
        id: '3ad6',
        title: '根任务',
        lastActivityAt: NOW - 1000,
        lastTurn: { state: 'settled', outcome: 'success', at: NOW - 1000 },
        home: false,
        closed: false,
      },
    ],
    'bot-pm': [
      {
        id: '4d31',
        title: '中间任务',
        lastActivityAt: NOW - 3000,
        lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
        home: false,
        closed: true,
      },
    ],
    'bot-exp': [
      {
        id: 'dc06',
        title: '孙任务',
        lastActivityAt: NOW - 4000,
        lastTurn: { state: 'settled', outcome: 'success', at: NOW - 4000 },
        home: false,
        closed: false,
      },
      {
        id: 'ae75',
        title: '另一孙任务',
        lastActivityAt: NOW - 5000,
        lastTurn: { state: 'settled', outcome: 'success', at: NOW - 5000 },
        home: false,
        closed: false,
      },
    ],
    'bot-closeout': [],
  }
  target.itemsByBot = {
    'bot-orch': [{ uid: 'item-root', title: '根 Item', status: 'done', chat: { id: '3ad6' } }],
    'bot-pm': [
      {
        uid: 'item-mid',
        title: '中间 Item',
        status: 'done',
        chat: { id: '4d31' },
        links: [
          { kind: 'dispatch', ref: 'ctx_dc06' },
          { kind: 'dispatch', ref: 'ctx_ae75' },
        ],
      },
    ],
    'bot-exp': [
      { uid: 'item-dc06', title: '孙 Item', status: 'done', chat: { id: 'dc06' } },
      { uid: 'item-ae75', title: '另一孙 Item', status: 'done', chat: { id: 'ae75' } },
    ],
    'bot-closeout': [],
  }
  target.workers = [
    {
      dispatchId: 'ctx_dc06',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-dc::/repo/.worktrees/dc',
      startedAt: NOW - 6000,
      terminal: 'term-dc',
      terminalState: 'active',
    },
    {
      dispatchId: 'ctx_ae75',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-ae::/repo/.worktrees/ae',
      startedAt: NOW - 7000,
      terminal: 'term-ae',
      terminalState: 'active',
    },
  ]
  target.workerDetails = {
    ctx_dc06: {
      worker: { effects: [{ kind: 'terminal', sessionId: 'dc06' }] },
      dispatch: { status: 'succeeded' },
    },
    ctx_ae75: {
      worker: { effects: [{ kind: 'terminal', sessionId: 'ae75' }] },
      dispatch: { status: 'succeeded' },
    },
  }
  const { worker, runtime } = await mount(target, { host })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const closed = target.closeChatsCalls.flatMap((call) => call.chatIds)
    assert.ok(closed.includes('dc06'), 'the legitimate grandchild closes despite the fallback tree')
    assert.ok(closed.includes('ae75'), 'the sibling legitimate grandchild closes too')
  } finally {
    await worker.deactivate()
  }
})

test('a retrying bridge target gains requiresSettledTurn, persists it, and keeps retry state', async () => {
  const clock = { value: Date.now() }
  const started = clock.value - 60_000
  const nextRetryAt = clock.value + 30_000
  const key = await storageKeyOf()
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    storage: {
      [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
      [STORAGE_SHARD_KEYS.cards]: {
        cards: {
          'chat-root': {
            cleanup: {
              state: 'cleaning',
              mode: 'auto_clean',
              startedAt: started,
              updatedAt: started,
              pendingChatIds: ['chat-gc1'],
              targets: {
                'chat-gc1': {
                  chatId: 'chat-gc1',
                  botName: 'Expert',
                  state: 'retrying',
                  attempts: 2,
                  nextRetryAt,
                },
              },
            },
          },
        },
        todos: [],
      },
      [STORAGE_SHARD_KEYS.bindings]: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          updatedAt: started,
        },
      ],
      [STORAGE_SHARD_KEYS.edges]: [
        { parent: 'chat-pm', child: 'chat-gc1', updatedAt: started + 1, source: 'inbox' },
      ],
      [STORAGE_SHARD_KEYS.watchdog]: {},
      [STORAGE_SHARD_KEYS.decisions]: [],
    } as never,
  })
  const target = state()
  keepRootOpen(target)
  settleDownstreamWorker(target)
  target.bots.push({ id: 'bot-exp', name: 'Expert', agent: 'pi' })
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '中间任务',
      lastActivityAt: NOW - 2000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 2000 },
      home: false,
      closed: false,
    },
  ]
  target.chatsByBot['bot-exp'] = [
    {
      id: 'chat-gc1',
      title: '孙任务',
      lastActivityAt: NOW - 3000,
      lastTurn: { state: 'settled', outcome: 'success', at: NOW - 3000 },
      home: false,
      closed: false,
    },
  ]
  target.itemsByBot['bot-orch'] = [
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'done',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: 'PM Item',
      status: 'done',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_gc1' }],
    },
  ]
  target.itemsByBot['bot-exp'] = [
    { uid: 'item-gc1', title: '孙 Item', status: 'done', chat: { id: 'chat-gc1' } },
  ]
  target.workers.push({
    dispatchId: 'ctx_gc1',
    state: 'succeeded',
    liveness: 'exited',
    agent: 'pi',
    workspace: 'wt-gc1::/repo/.worktrees/gc1',
    startedAt: NOW - 50_000,
    terminal: 'term-gc1',
    terminalState: 'active',
  })
  target.workerDetails.ctx_gc1 = {
    worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gc1' }] },
    dispatch: { status: 'succeeded' },
  }
  const { worker, runtime } = await mount(target, { host, now: () => clock.value })
  try {
    await settle(worker)
    await runtime()?.refresh()
    const persisted = persistedState(worker) as {
      cards?: Record<string, {
        cleanup?: {
          targets?: Record<string, { state?: string; attempts?: number; nextRetryAt?: number; requiresSettledTurn?: boolean }>
        }
      }>
    }
    const record = persisted.cards?.['chat-root']?.cleanup?.targets?.['chat-gc1']
    assert.equal(record?.requiresSettledTurn, true, 'the added marker is persisted')
    assert.equal(record?.state, 'retrying')
    assert.equal(record?.attempts, 2)
    assert.equal(record?.nextRetryAt, nextRetryAt)
    assert.equal(
      target.closeChatsCalls.flatMap((call) => call.chatIds).includes('chat-gc1'),
      false,
      'the backoff window is still respected',
    )
  } finally {
    await worker.deactivate()
  }
})
