import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { mockHost, mountWorker, type MockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { createOrcaCli, type OrcaCli } from '../src/orca-cli.ts'
import {
  createWorkerRuntime,
  MAX_CARDS_SHARD_BYTES,
  STORAGE_SHARD_KEYS,
  type RuntimeDeps,
  type WorkerRuntime,
} from '../src/runtime.ts'
import {
  classifyCloseRefusalV2,
  CLOSE_REFUSAL_REASON_TEXT,
  reasonTextForCategory,
} from '../src/cleanup-policy.ts'
import { classifyCloseRefusal, conditionBSatisfied, type ChatCleanupFacts } from '../src/cleanup-orchestrator.ts'
import {
  buildGraph,
  flowStatusOfNode,
  hasDeliveredEvidence,
  isNonBlockingHelper,
  propagateDispatchOwners,
  type GraphInput,
} from '../src/graph-builder.ts'
import {
  isPermanentDeliveryFailure,
  mergeAgentRows,
  closeoutReplySeen,
  sanitizeBotChoicesForWire,
} from '../src/runtime.ts'
import {
  applyWatchdogState,
  recordHardRefusalForAlert,
  scanWatchdog,
  watchdogSignature,
  watchdogStateSignature,
  type WatchdogScanInput,
} from '../src/watchdog.ts'
import type {
  RawAgent,
  RawBot,
  RawChat,
  RawInboxMessage,
  RawItem,
  RawWorker,
  RawWorktree,
  SessionNode,
  StoredBinding,
  StoredDecision,
} from '../src/protocol.ts'

const NOW = Date.parse('2024-05-01T12:00:00.000Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE

function node(patch: Partial<SessionNode> & { chatId: string }): SessionNode {
  return {
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - 30 * MINUTE,
    items: [],
    itemsKnown: true,
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  }
}

/* ---------------------------------------------------------- 17 canonical close refusals */

const CANONICAL_REFUSALS: Array<[string, ReturnType<typeof classifyCloseRefusalV2>]> = [
  ['PM has no such chat here.', 'manual'],
  ['It is a Home Chat.', 'manual'],
  ['It is a worker.', 'safety'],
  ['It belongs to a group chat.', 'manual'],
  ["It is a teammate's chat.", 'manual'],
  ['A teammate has it open.', 'manual'],
  ['It answers a conversation in another app, such as Slack.', 'manual'],
  ['An automation runs in it.', 'hard_platform'],
  ['It has running workers, unread mail or an unanswered request.', 'hard_platform'],
  ['It is working, has a message waiting, or waits for an answer.', 'safety'],
  ['Someone is looking at it.', 'looking'],
  ['It is the chat you are asking from.', 'manual'],
  ['It has open items.', 'open_items'],
  ['Orca could not read its items. Try again.', 'temporary'],
  ['Orca cannot tell yet whether it is working. Try again.', 'temporary'],
  ['It changed while it was being closed. Try again.', 'temporary'],
  ['Its agent stopped, but Orca could not close the chat. Try again.', 'temporary'],
]

test('v0.16: all 17 real bot chats close refusal reasons map to a known category and preserve raw text', () => {
  assert.equal(CANONICAL_REFUSALS.length, 17)
  for (const [reason, expected] of CANONICAL_REFUSALS) {
    assert.equal(classifyCloseRefusalV2(reason), expected, reason)
    const classified = classifyCloseRefusal(reason)
    assert.equal(classified.category, expected, reason)
    assert.equal(classified.reasonText, reason)
    assert.equal(classified.message, reason)
  }
  for (const category of ['looking', 'temporary', 'open_items', 'hard_platform', 'safety', 'manual', 'unknown'] as const) {
    assert.ok(CLOSE_REFUSAL_REASON_TEXT[category].length > 0)
    assert.equal(reasonTextForCategory(category), CLOSE_REFUSAL_REASON_TEXT[category])
  }
  // Only an empty original reason falls back to the categorized Chinese text.
  assert.equal(classifyCloseRefusal('').reasonText, reasonTextForCategory('unknown'))
})

test('v0.16: temporary canonical refusals never count as hard refusals in the watchdog stop-loss streak', () => {
  for (const reason of [
    'Orca could not read its items. Try again.',
    'Orca cannot tell yet whether it is working. Try again.',
    'It changed while it was being closed. Try again.',
    'Its agent stopped, but Orca could not close the chat. Try again.',
  ]) {
    const next = recordHardRefusalForAlert({}, reason, NOW)
    assert.equal(next.hardRefusalCount, undefined, reason)
  }
})

/* ------------------------------------------------------------------ lastTurn */

test('v0.16: lastTurn open keeps a long-silent downstream in progress, settled decides by outcome', () => {
  const planned = node({
    chatId: 'chat-pm',
    items: [
      { itemId: 'i1', number: 1, title: '保活', status: 'planned', chatId: 'chat-pm', workerCount: 0, activeWorkerCount: 0 },
    ],
  })
  assert.equal(hasDeliveredEvidence(planned, { now: NOW, lastTurn: { state: 'open' } }), false)
  assert.equal(hasDeliveredEvidence(planned, { now: NOW, lastTurn: { state: 'settled', outcome: 'success' } }), true)
  assert.equal(
    hasDeliveredEvidence(planned, { now: NOW, lastTurn: { state: 'settled', outcome: 'failure' } }),
    false,
  )
  assert.equal(
    hasDeliveredEvidence(planned, { now: NOW, lastTurn: { state: 'settled', outcome: 'cancellation' } }),
    false,
  )
  // Missing lastTurn falls back to the 15-minute silence rule.
  assert.equal(hasDeliveredEvidence(planned, { now: NOW }), true)
  // An open turn vetoes even rootItemDone and a stale persisted deliveredAt.
  assert.equal(
    hasDeliveredEvidence(planned, {
      now: NOW,
      lastTurn: { state: 'open' },
      rootItemDone: true,
      replyArrived: true,
      binding: {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        updatedAt: new Date(NOW - 2 * MINUTE).toISOString(),
        deliveredAt: NOW - MINUTE,
      } as never,
    }),
    false,
  )
  // Open lastTurn surfaces as working before waiting/planned fallbacks.
  assert.equal(
    flowStatusOfNode(
      node({
        chatId: 'chat-waiting',
        items: [
          { itemId: 'i2', number: 1, title: '等待', status: 'planned', chatId: 'chat-waiting', workerCount: 0, activeWorkerCount: 0 },
        ],
      }),
      { now: NOW, lastTurn: { state: 'open' }, binding: { status: 'waiting_bot' } as never },
    ),
    'working',
  )

  const empty = node({ chatId: 'chat-helper', items: [] })
  assert.equal(isNonBlockingHelper(empty, { now: NOW, lastTurn: { state: 'open' } }), false)
  assert.equal(isNonBlockingHelper(empty, { now: NOW, lastTurn: { state: 'settled', outcome: 'success' } }), true)
  assert.equal(isNonBlockingHelper(empty, { now: NOW, lastTurn: { state: 'settled', outcome: 'failure' } }), false)
  assert.equal(isNonBlockingHelper(empty, { now: NOW }), true)
})

test('v0.16: Condition B honors lastTurn open/settled before activity/grace fallbacks', () => {
  const facts = (lastTurn?: RawChat['lastTurn']): ChatCleanupFacts => ({
    openItemsCount: 0,
    activeWorkerCount: 0,
    hasWorkingAgent: false,
    lastActivityAt: null,
    ...(lastTurn ? { lastTurn } : {}),
  })
  const startedAt = NOW - 10 * MINUTE
  assert.equal(conditionBSatisfied(facts({ state: 'open' }), startedAt, NOW), false)
  assert.equal(
    conditionBSatisfied(facts({ state: 'settled', outcome: 'failure', at: NOW - MINUTE }), startedAt, NOW),
    true,
  )
  assert.equal(conditionBSatisfied(facts(), NOW - 5_000, NOW), false, 'grace not reached yet')
  assert.equal(conditionBSatisfied(facts(), NOW - HOUR, NOW), true, 'missing lastTurn falls back to grace')
  // A previous round's settled turn (earlier than startedAt or without at) must not bypass grace.
  const recentStart = NOW - 5_000
  assert.equal(
    conditionBSatisfied(facts({ state: 'settled', outcome: 'success', at: NOW - HOUR }), recentStart, NOW),
    false,
    'settled before cleanup started falls back to grace',
  )
  assert.equal(
    conditionBSatisfied(facts({ state: 'settled', outcome: 'success' }), recentStart, NOW),
    false,
    'settled without timestamp falls back to grace',
  )
  assert.equal(
    conditionBSatisfied(facts({ state: 'settled', outcome: 'success', at: NOW - 1_000 }), recentStart, NOW),
    true,
  )
})

test('v0.16: closeoutReplySeen treats an open lastTurn as unfinished and settled as a strong reply', () => {
  const cleanup = {
    state: 'closing_out' as const,
    startedAt: NOW - 5 * MINUTE,
    closeoutChatId: 'chat-closeout',
    closeoutTier: 'A' as const,
    closeoutBaselineLastSaid: '旧回执',
    pendingChatIds: [],
    attempts: 0,
  }
  const chat = (lastTurn: RawChat['lastTurn']): RawChat => ({
    id: 'chat-closeout',
    title: '收尾',
    lastActivityAt: NOW - MINUTE,
    lastSaid: '新回执',
    lastTurn,
  })
  assert.equal(closeoutReplySeen(chat({ state: 'open' }), cleanup, []), false)
  assert.equal(closeoutReplySeen(chat({ state: 'settled', outcome: 'failure' }), cleanup, []), false)
  assert.equal(closeoutReplySeen(chat({ state: 'settled', outcome: 'success' }), cleanup, []), true)
  assert.equal(
    closeoutReplySeen(chat(undefined), cleanup, [{ orcaSessionId: 'chat-closeout', state: 'working' }]),
    false,
  )
})

/* ------------------------------------------------------------------ followedBy lineage */

test('v0.16: followedBy forward edges propagate multi-hop dispatch ownership', () => {
  const owners = new Map<string, string>([['ctx_a', 'chat-pm']])
  propagateDispatchOwners(
    owners,
    [{ dispatchId: 'ctx_a' }, { dispatchId: 'ctx_b' }, { dispatchId: 'ctx_c' }],
    {
      ctx_a: { dispatch: { followedBy: 'ctx_b' } },
      ctx_b: { dispatch: { followedBy: 'ctx_c' } },
    },
  )
  assert.equal(owners.get('ctx_b'), 'chat-pm')
  assert.equal(owners.get('ctx_c'), 'chat-pm')
})

/* ------------------------------------------------------------------ worktree truncation */

test('v0.16: truncated worktree ps never lets the graph treat missing rows as zero active work', () => {
  const base: GraphInput = {
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [
        { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
        { id: 'chat-hidden', title: '悬浮任务', lastActivityAt: NOW - 3000, home: false, closed: false },
      ],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [{ uid: 'i2', title: '悬浮任务', status: 'in_progress', chat: { id: 'chat-hidden' } }],
      'bot-pm': [{ uid: 'i1', title: '任务', status: 'in_progress', chat: { id: 'chat-pm' } }],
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
      {
        worktreeId: 'bot-home',
        path: '/repo/bots/orch',
        repo: 'Bots',
        branch: '',
        bot: 'Orch',
        botHome: true,
        agents: [{ orcaSessionId: 'chat-root' }],
      },
    ],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
  }
  const complete = buildGraph(base)
  assert.equal(
    complete.trees.some((tree) => tree.nodes.some((row) => row.chatId === 'chat-hidden')),
    false,
    'a complete probe filters an unattached chat away',
  )
  const truncated = buildGraph({ ...base, worktreePsTruncated: true })
  assert.equal(
    truncated.trees.some((tree) => tree.nodes.some((row) => row.chatId === 'chat-hidden')),
    true,
    'a truncated probe must not treat missing worktree rows as no active chat',
  )
})

/* ------------------------------------------------------------------ delivery / agents */

test('v0.16: permanent delivery failure prefers structured error codes and keeps legacy English fallback', () => {
  assert.equal(isPermanentDeliveryFailure({ code: 'bot_chat_not_found', message: 'gone' }), true)
  assert.equal(isPermanentDeliveryFailure('', 'session_caller_unknown'), true)
  assert.equal(isPermanentDeliveryFailure({ errorObject: { code: 'session_caller_provider_id' } }), true)
  assert.equal(isPermanentDeliveryFailure('session_caller_not_live: chat closed'), true)
  assert.equal(isPermanentDeliveryFailure('no_active_sender_terminal: could not determine caller'), false)
  assert.equal(isPermanentDeliveryFailure('command timed out after 30000ms'), false)
  assert.equal(isPermanentDeliveryFailure(''), false)
})

test('v0.16: mergeAgentRows dedupes by session/pane and prefers the working row', () => {
  const base: RawAgent[] = [
    { orcaSessionId: 'chat-a', state: 'idle', updatedAt: NOW - 10 },
    { orcaSessionId: 'chat-b', state: 'idle', updatedAt: NOW },
  ]
  const extra: RawAgent[] = [
    { orcaSessionId: 'chat-a', state: 'working', updatedAt: NOW - 20 },
    { orcaSessionId: 'chat-c', state: 'working' },
  ]
  const merged = mergeAgentRows(base, extra)
  assert.equal(merged.find((row) => row.orcaSessionId === 'chat-a')?.state, 'working')
  assert.equal(merged.find((row) => row.orcaSessionId === 'chat-b')?.state, 'idle')
  assert.equal(merged.find((row) => row.orcaSessionId === 'chat-c')?.state, 'working')
  assert.equal(merged.length, 3)

  // Sparse working row merges missing paneKey/worktreeId/workspace from idle row; alias paneKey never duplicates.
  const sparse = mergeAgentRows(
    [
      {
        orcaSessionId: 'chat-d',
        paneKey: 'pane-d',
        state: 'idle',
        worktreeId: 'wt-d',
        workspace: '/repo/wt-d',
        updatedAt: NOW - 10,
      },
    ],
    [
      { orcaSessionId: 'chat-d', state: 'working', updatedAt: NOW - 20 },
      { orcaSessionId: 'pane-d', state: 'working', updatedAt: NOW - 30 },
    ],
  )
  assert.equal(sparse.length, 1, 'alias rows collapse to one canonical row')
  assert.equal(sparse[0]?.state, 'working')
  assert.equal(sparse[0]?.paneKey, 'pane-d')
  assert.equal(sparse[0]?.worktreeId, 'wt-d')
  assert.equal(sparse[0]?.workspace, '/repo/wt-d')
})

/* ------------------------------------------------------------------ watchdog mail payload */

const failedWorker: RawWorker = {
  dispatchId: 'ctx_pm',
  taskId: 'task_1',
  state: 'failed',
  liveness: 'live',
  agent: 'pi',
  terminal: 'term-pm',
  startedAt: NOW - 2 * HOUR,
}

function quotaPayload(resumeAt: number): Record<string, unknown> {
  return {
    failureKind: 'usageLimitReached',
    dispatchId: 'ctx_pm',
    taskId: 'task_1',
    continuesAt: new Date(resumeAt).toISOString(),
  }
}

function watchdogInput(patch: Partial<WatchdogScanInput> = {}): WatchdogScanInput {
  return {
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
    ],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 2 * MINUTE },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
    orchestratorChatIds: [],
    sessions: [
      {
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        title: '执行任务',
        depth: 1,
        closed: false,
        home: false,
        lastActivityAt: NOW - HOUR,
        rootChatId: 'chat-root',
        rootClosed: false,
        rootReclaimed: false,
        activeWorkerCount: 0,
        itemStatuses: [],
        itemTitles: [],
      },
    ],
    workers: [failedWorker],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    worktrees: [],
    gitProbes: {},
    ...patch,
  }
}

function quotaMessage(resumeAt: number, patch: Partial<RawInboxMessage> = {}): RawInboxMessage {
  return {
    id: 'msg-q',
    from_handle: 'orca_session_id:chat-pm',
    to_handle: 'orca_session_id:chat-root',
    type: 'escalation',
    subject: '额度用尽',
    body: 'quota paused',
    created_at: new Date(resumeAt - 30 * MINUTE).toISOString(),
    ...patch,
  }
}

test('v0.16: senderPayload wins over the host botRequest envelope, supports string payloads, and keeps marker fallback', () => {
  const resumeAt = NOW - 10 * MINUTE
  const sender = quotaPayload(resumeAt)
  const wrapped = quotaMessage(resumeAt, {
    payload: JSON.stringify({
      botRequest: {
        failureKind: 'usageLimitReached',
        dispatchId: 'ctx_evil',
        taskId: 'task_evil',
        continuesAt: new Date(resumeAt).toISOString(),
      },
      senderPayload: sender,
    }),
  })
  const alerts = scanWatchdog(watchdogInput({ inbox: [wrapped] }), { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'quota_resume_overdue',
  )
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.dispatchId, 'ctx_pm', 'top-level botRequest must not hijack the payload')

  const stringSender = quotaMessage(resumeAt, {
    payload: JSON.stringify({
      botRequest: { dispatchId: 'ctx_evil' },
      senderPayload: JSON.stringify(sender),
    }),
  })
  const stringAlerts = scanWatchdog(watchdogInput({ inbox: [stringSender] }), { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'quota_resume_overdue',
  )
  assert.equal(stringAlerts.length, 1)
  assert.equal(stringAlerts[0]?.dispatchId, 'ctx_pm')

  const legacyMarker = quotaMessage(resumeAt, { body: JSON.stringify(sender) })
  const markerAlerts = scanWatchdog(watchdogInput({ inbox: [legacyMarker] }), { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'quota_resume_overdue',
  )
  assert.equal(markerAlerts.length, 1)
  assert.equal(markerAlerts[0]?.dispatchId, 'ctx_pm')
})

test('v0.16: followedBy resumes a quota chain but never suppresses B unverifiable or self-loop red lines', () => {
  const resumeAt = NOW - 10 * MINUTE
  const ctxNext = { dispatchId: 'ctx_next', state: 'working', liveness: 'live', startedAt: NOW - 5 * MINUTE }
  const quotaInput = watchdogInput({
    inbox: [quotaMessage(resumeAt, { payload: JSON.stringify(quotaPayload(resumeAt)) })],
    workers: [failedWorker, ctxNext],
    workerDetails: { ctx_pm: { dispatch: { followedBy: 'ctx_next' } } },
  })
  assert.equal(
    scanWatchdog(quotaInput, { now: NOW, staleHours: 4 }).filter((alert) => alert.subKind === 'quota_resume_overdue').length,
    0,
    'followedBy is a valid explicit resume chain from A to B',
  )

  // Inverse edge: A.followedBy=B must not make A look like a later resume of B's own quota interruption.
  const targetB = { ...failedWorker, dispatchId: 'ctx_b' }
  const predecessorA = { dispatchId: 'ctx_a', state: 'succeeded', liveness: 'live', startedAt: NOW - 2 * HOUR }
  const inverse = watchdogInput({
    inbox: [
      quotaMessage(resumeAt, {
        payload: JSON.stringify({ ...quotaPayload(resumeAt), dispatchId: 'ctx_b' }),
      }),
    ],
    workers: [predecessorA, targetB],
    workerDetails: { ctx_a: { dispatch: { followedBy: 'ctx_b' } } },
  })
  assert.equal(
    scanWatchdog(inverse, { now: NOW, staleHours: 4 }).filter((alert) => alert.subKind === 'quota_resume_overdue').length,
    1,
    'a predecessor followedBy edge must not suppress B quota_resume_overdue',
  )

  // Self-loop: B.followedBy=B must not suppress B quota_resume_overdue.
  const selfLoop = watchdogInput({
    inbox: [
      quotaMessage(resumeAt, {
        payload: JSON.stringify({ ...quotaPayload(resumeAt), dispatchId: 'ctx_b' }),
      }),
    ],
    workers: [targetB],
    workerDetails: { ctx_b: { dispatch: { followedBy: 'ctx_b' } } },
  })
  assert.equal(
    scanWatchdog(selfLoop, { now: NOW, staleHours: 4 }).filter((alert) => alert.subKind === 'quota_resume_overdue').length,
    1,
    'a self-loop followedBy edge must not suppress B quota_resume_overdue',
  )

  // B unverifiable red line: A.followedBy=B must not fold B into handedOnWorker or suppress B's red line.
  const unverifiableB = watchdogInput({
    workers: [
      {
        dispatchId: 'ctx_b',
        state: 'succeeded',
        liveness: 'unverifiable',
        startedAt: NOW - 2 * HOUR,
      },
    ],
    workerDetails: { ctx_a: { dispatch: { followedBy: 'ctx_b' } } },
  })
  const redLines = scanWatchdog(unverifiableB, { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'unverifiable_worker' && alert.dispatchId === 'ctx_b',
  )
  assert.equal(redLines.length, 1, 'followedBy must not be folded into handedOnWorker for B')
})

test('v0.16: pure botRequest envelopes are ignored and never block legitimate body JSON fallback', () => {
  const resumeAt = NOW - 10 * MINUTE
  const fakeOnly = quotaMessage(resumeAt, {
    subject: 'ordinary mail',
    body: 'nothing structured here',
    payload: JSON.stringify({
      botRequest: {
        failureKind: 'usageLimitReached',
        dispatchId: 'ctx_evil',
        taskId: 'task_evil',
        continuesAt: new Date(resumeAt).toISOString(),
      },
    }),
  })
  const fakeAlerts = scanWatchdog(watchdogInput({ inbox: [fakeOnly] }), { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'quota_resume_overdue',
  )
  assert.equal(fakeAlerts.length, 0, 'only botRequest must not be scanned as a payload')

  const fallbackBody = quotaMessage(resumeAt, {
    payload: JSON.stringify({ botRequest: { dispatchId: 'ctx_evil', continuesAt: 'bogus' } }),
    body: JSON.stringify(quotaPayload(resumeAt)),
  })
  const fallbackAlerts = scanWatchdog(watchdogInput({ inbox: [fallbackBody] }), { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'quota_resume_overdue',
  )
  assert.equal(fallbackAlerts.length, 1)
  assert.equal(fallbackAlerts[0]?.dispatchId, 'ctx_pm')
})

test('v0.16: incomplete worktree probe or open lastTurn blocks auto_close_chat', () => {
  const base = watchdogInput({
    sessions: [
      {
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        title: '执行任务',
        depth: 1,
        closed: false,
        home: false,
        lastActivityAt: NOW - 5 * HOUR,
        rootChatId: 'chat-root',
        rootClosed: true,
        rootReclaimed: false,
        activeWorkerCount: 0,
        itemStatuses: [],
        itemTitles: [],
        itemsKnown: true,
      },
    ],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 6 * HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 5 * HOUR },
    ],
  })
  const baseline = scanWatchdog(base, { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.remediationMode === 'auto_close_chat',
  )
  assert.equal(baseline.length, 1)

  const probeTruncated = scanWatchdog({ ...base, probeFailures: { worktreePs: true } }, { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.remediationMode === 'auto_close_chat',
  )
  assert.equal(probeTruncated.length, 0, 'incomplete worktree probe blocks auto_close_chat')

  const openTurn = scanWatchdog(
    {
      ...base,
      chats: [
        { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 6 * HOUR },
        {
          id: 'chat-pm',
          title: '执行任务',
          lastActivityAt: NOW - 5 * HOUR,
          lastTurn: { state: 'open' },
        },
      ],
    },
    { now: NOW, staleHours: 4 },
  ).filter((alert) => alert.remediationMode === 'auto_close_chat')
  assert.equal(openTurn.length, 0, 'open lastTurn blocks auto_close_chat')

  for (const [label, patch] of [
    ['workerList failure', { probeFailures: { workerList: true } }],
    ['worktree truncation', { worktreePsTruncated: true }],
    ['supplement probe failure', { supplementProbeFailed: true }],
  ] as const) {
    const blocked = scanWatchdog({ ...base, ...patch }, { now: NOW, staleHours: 4 }).filter(
      (alert) => alert.remediationMode === 'auto_close_chat',
    )
    assert.equal(blocked.length, 0, `${label} blocks auto_close_chat`)
  }
})

/* ------------------------------------------------------------------ snapshot choices cap */

test('v0.16: graph keeps working agents when worktree rows are empty but agents were supplemented', () => {
  const base: GraphInput = {
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [],
      'bot-pm': [{ uid: 'i1', title: '任务', status: 'in_progress', chat: { id: 'chat-pm' } }],
    },
    workByBot: {},
    worktrees: [],
    workers: [],
    workerDetails: {},
    agents: [{ orcaSessionId: 'chat-pm', state: 'working' }],
    inbox: [],
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        updatedAt: NOW - 1000,
      },
    ],
    gitProbes: {},
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
  }
  const graph = buildGraph(base)
  assert.ok(graph.trees.some((tree) => tree.nodes.some((row) => row.chatId === 'chat-pm')))
})

test('v0.16: bot choices are whitelisted read-only enum fields within the wire byte cap', () => {
  assert.deepEqual(sanitizeBotChoicesForWire({ codeWork: 'workers', questions: 'needs-you' }), {
    codeWork: 'workers',
    questions: 'needs-you',
  })
  assert.equal(sanitizeBotChoicesForWire({ codeWork: 'self', questions: 'chat', injected: 'x'.repeat(5000) }) !== undefined, true)
  assert.deepEqual(sanitizeBotChoicesForWire({ codeWork: 'self', questions: 'chat' }), {
    codeWork: 'self',
    questions: 'chat',
  })
  assert.equal(sanitizeBotChoicesForWire({ codeWork: 'evil' } as never), undefined)
  assert.equal(sanitizeBotChoicesForWire({ injected: true } as never), undefined)
  assert.equal(sanitizeBotChoicesForWire(null), undefined)
})

test('v0.16: supplemented agents without worktreeId survive the botHome filter when working', () => {
  const graph = buildGraph({
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
    },
    itemsByBot: { 'bot-orch': [], 'bot-pm': [] },
    workByBot: {},
    worktrees: [
      {
        worktreeId: 'bot-home',
        path: '/repo/bots/orch',
        repo: 'Bots',
        branch: '',
        bot: 'Orch',
        botHome: true,
        agents: [],
      },
    ],
    workers: [],
    workerDetails: {},
    agents: [{ orcaSessionId: 'chat-root', state: 'working' }],
    inbox: [],
    bindings: [],
    gitProbes: {},
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
  })
  assert.ok(graph.trees.some((tree) => tree.nodes.some((row) => row.chatId === 'chat-root')))
})

/* ------------------------------------------------------------------ R2 reliability regressions */

const R2_ROOT = mkdtempSync(join(tmpdir(), 'task-flow-r2-reliability-'))
after(() => rmSync(R2_ROOT, { recursive: true, force: true }))
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const R2_DELAY = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function r2WaitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await R2_DELAY(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function r2Settle(worker: TestWorker): Promise<void> {
  await r2WaitUntil(() => worker.host.callsOf('statusBar.update').length >= 2, 'initial startup refresh')
}

function r2EmptyCli(): OrcaCli {
  return {
    async botList() {
      return []
    },
    async repoList() {
      return []
    },
    async botChats() {
      return []
    },
    async botItems() {
      return []
    },
    async botWork() {
      return []
    },
    async worktreePs() {
      return []
    },
    async orchestrationInbox() {
      return []
    },
    async orchestrationInboxForChat() {
      return { ok: true, messages: [], unknown: false }
    },
    async openEditor() {
      return true
    },
    async orchestrationWorkerList() {
      return []
    },
    async orchestrationWorkerShow() {
      return null
    },
    async agentList() {
      return []
    },
    async agentRead() {
      return { ok: true, entries: [], limited: false, state: null }
    },
    async agentSend() {
      return { ok: true, requestId: 'req-send' }
    },
    async agentWait() {
      return { ok: true, status: 'done' }
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path: string) {
      return {
        path,
        isRepo: true,
        branch: 'main',
        hasUpstream: true,
        aheadCount: 0,
        isDirty: false,
        changedFiles: [],
      }
    },
    async readBindings() {
      return []
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    closeChatsSupported() {
      return true
    },
    botItemsFailedBots() {
      return new Set<string>()
    },
    probeFailures() {
      return { workerList: false, inbox: false, worktreePs: false }
    },
    lastError() {
      return null
    },
  } as unknown as OrcaCli
}

type R2Hooks = {
  beforeSet?: (key: string, value: unknown) => unknown | Promise<unknown>
}

async function r2MountRuntime(options: {
  storage?: Record<string, unknown>
  hooks?: R2Hooks
  now?: () => number
  cli?: OrcaCli
  settings?: Record<string, unknown>
} = {}): Promise<{
  worker: TestWorker
  runtime: () => WorkerRuntime | null
  host: MockHost
}> {
  const hooks = options.hooks ?? {}
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', ...(options.settings ?? {}) },
    ...(options.storage ? { storage: options.storage as never } : {}),
  })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      const wrappedStorage = {
        get: async (key: string) => orca.storage.get(key),
        set: async (key: string, value: unknown) => {
          if (hooks.beforeSet) {
            const outcome = await hooks.beforeSet(key, value)
            if (outcome && typeof outcome === 'object' && 'ok' in (outcome as object)) {
              return outcome as never
            }
          }
          await orca.storage.set(key, value as never)
        },
        delete: async (key: string) => orca.storage.delete(key),
        keys: () => orca.storage.keys(),
        onDidChange: (handler: (change: { key: string }) => void) => orca.storage.onDidChange(handler),
      }
      const proxy = new Proxy({} as OrcaWorkerApi, {
        get(_target, property) {
          if (property === 'storage') return wrappedStorage
          const value = Reflect.get(orca, property)
          return typeof value === 'function' ? value.bind(orca) : value
        },
      })
      runtime = createWorkerRuntime(proxy as OrcaWorkerApi, {
        cli: options.cli ?? r2EmptyCli(),
        now: options.now ?? (() => Date.now()),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: R2_ROOT },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {} as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
        mcpPort: 0,
      } satisfies RuntimeDeps)
    },
    deactivate: async () => {
      await runtime?.dispose()
    },
  }
  const worker = await mountWorker(module, { host })
  return { worker, runtime: () => runtime, host }
}

async function r2McpUrl(runtime: () => WorkerRuntime | null): Promise<string> {
  let url: string | null = null
  await r2WaitUntil(() => {
    url = runtime()?.mcpUrl ?? null
    return url !== null
  }, 'runtime MCP url')
  return url!
}

async function r2McpCall(
  url: string,
  name: string,
  args: unknown,
): Promise<{ isError?: boolean; result: { ok: boolean; [key: string]: unknown } }> {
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

const R2_BOTS: RawBot[] = [
  { id: 'bot-orch', name: 'Orch', agent: 'pi' },
  { id: 'bot-pm', name: 'PM', agent: 'pi' },
]

function r2SeedStorage(
  bindings: StoredBinding[] = [
    {
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'PM',
      status: 'active',
      updatedAt: Date.now() - 60_000,
    },
  ],
  cardsExtra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
    [STORAGE_SHARD_KEYS.cards]: { cards: {}, todos: [], ...cardsExtra },
    [STORAGE_SHARD_KEYS.bindings]: bindings,
    [STORAGE_SHARD_KEYS.edges]: [],
    [STORAGE_SHARD_KEYS.watchdog]: {},
    [STORAGE_SHARD_KEYS.decisions]: [],
  }
}

function r2ReportCli(
  sendHandoff: (input: { bot?: string; chat?: string; subject?: string; body?: string; payload?: string; requestId?: string }) => Promise<unknown>,
  extra: Record<string, unknown> = {},
): OrcaCli {
  return {
    ...r2EmptyCli(),
    async botList() {
      return R2_BOTS
    },
    async botChats(botId: string) {
      if (botId === 'bot-orch') {
        return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
      }
      return [{ id: 'chat-pm', title: 'PM 会话', closed: false, home: false }]
    },
    async sendHandoff(input: { bot?: string; chat?: string; subject?: string; body?: string; payload?: string; requestId?: string }) {
      return await sendHandoff(input)
    },
    async orchestrationRequestShow(requestId: string) {
      return { ok: true, requestId, state: 'absent' }
    },
    ...extra,
  } as unknown as OrcaCli
}

function r2Persisted(host: MockHost): Record<string, unknown> {
  return JSON.parse(JSON.stringify(host.data().storage)) as Record<string, unknown>
}

test('v0.16 R2 P1-4/P1-5: pending persists before send, survives bindings failure and restart, clears after commit', async () => {
  const requestIds: string[] = []
  const cli = r2ReportCli(async (input) => {
    requestIds.push(String(input.requestId ?? ''))
    return {
      ok: true,
      message: 'chat-root',
      messageId: 'msg-ok',
      requestId: requestIds.length === 1 ? 'host-first' : 'host-second',
    }
  })
  const first = await r2MountRuntime({
    storage: r2SeedStorage(),
    cli,
    hooks: {
      beforeSet: (key) => (key === STORAGE_SHARD_KEYS.bindings ? { ok: false } : undefined),
    },
  })
  let persisted: Record<string, unknown> = {}
  let firstId = ''
  try {
    await r2Settle(first.worker)
    const url = await r2McpUrl(first.runtime)
    const failed = await r2McpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: 'R2 pending persistence report',
    })
    assert.equal(failed.result.ok, false)
    assert.equal(requestIds.length, 1)
    firstId = requestIds[0]!
    assert.match(firstId, UUID_RE)
    persisted = r2Persisted(first.host)
    const cards = persisted[STORAGE_SHARD_KEYS.cards] as {
      pendingRequests?: Array<{ requestId: string }>
    }
    assert.equal(
      cards.pendingRequests?.some((row) => row.requestId === firstId),
      true,
      'pending id stays persisted when the bindings commit fails',
    )
  } finally {
    await first.worker.deactivate()
  }

  const second = await r2MountRuntime({ storage: persisted, cli })
  try {
    await r2Settle(second.worker)
    const url = await r2McpUrl(second.runtime)
    const ok = await r2McpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: 'R2 pending persistence report',
    })
    assert.equal(ok.result.ok, true)
    assert.equal(requestIds.length, 2)
    assert.equal(requestIds[1], firstId, 'restart retry reuses the pre-persisted request id')
    const cards = r2Persisted(second.host)[STORAGE_SHARD_KEYS.cards] as {
      pendingRequests?: unknown[]
    }
    assert.equal(cards.pendingRequests, undefined, 'pending clears only after bindings commit')
    const bindings = r2Persisted(second.host)[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    assert.equal(bindings.find((row) => row.targetChatId === 'chat-pm')?.lastRequestId, 'host-second')
  } finally {
    await second.worker.deactivate()
  }
})

test('v0.16 R3 P2-1: pre-persist failure aborts send, rolls back placeholders, and never locks the 64 cap', async () => {
  let sends = 0
  let failCards = true
  const cli = r2ReportCli(async () => {
    sends += 1
    return { ok: true, message: 'chat-root', messageId: `msg-${sends}` }
  })
  const mounted = await r2MountRuntime({
    storage: r2SeedStorage(),
    cli,
    hooks: {
      beforeSet: (key) => (failCards && key === STORAGE_SHARD_KEYS.cards ? { ok: false } : undefined),
    },
  })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    const report = (body: string) =>
      r2McpCall(url, 'taskflow_report', { sessionId: 'chat-root', chatId: 'chat-pm', body })
    for (let index = 0; index < 64; index += 1) {
      const failed = await report(`R3 pre-persist failure ${index}`)
      assert.equal(failed.result.ok, false)
    }
    assert.equal(sends, 0, 'a pending row that cannot be persisted never reaches the host')
    failCards = false
    const recovered = await report('R3 pre-persist recovered 65')
    assert.equal(recovered.result.ok, true, 'recovered storage accepts the 65th request without pending_limit')
    assert.equal(sends, 1)
    const cards = r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as { pendingRequests?: unknown[] }
    assert.equal(cards.pendingRequests, undefined)
  } finally {
    await mounted.worker.deactivate()
  }
})

test('v0.16 R2 P1-2/P1-5: absent/query failure keeps the id, completed replays same id, new body mints a new id', async () => {
  const ids: string[] = []
  let mode: 'absent' | 'query_fail' | 'completed' = 'absent'
  let replayArmed = false
  const cli = r2ReportCli(
    async (input) => {
      ids.push(String(input.requestId ?? ''))
      if (mode === 'completed') {
        if (!replayArmed) {
          replayArmed = true
          return { ok: false, message: 'command timed out after 30000ms' }
        }
        return { ok: true, message: 'chat-root', messageId: 'msg-completed', requestId: 'host-completed' }
      }
      return { ok: false, message: 'command timed out after 30000ms' }
    },
    {
      async orchestrationRequestShow(requestId: string) {
        if (mode === 'absent') return { ok: true, requestId, state: 'absent' }
        if (mode === 'query_fail') return { ok: false, error: 'query failed' }
        return { ok: true, requestId, state: 'completed' }
      },
    },
  )
  const mounted = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    const report = (body: string) =>
      r2McpCall(url, 'taskflow_report', { sessionId: 'chat-root', chatId: 'chat-pm', body })
    assert.equal((await report('R2 request-show body A')).result.ok, false)
    assert.equal(ids.length, 1)
    const id1 = ids[0]!
    assert.match(id1, UUID_RE)

    mode = 'query_fail'
    assert.equal((await report('R2 request-show body A')).result.ok, false)
    assert.equal(ids[1], id1, 'query failure keeps the original id')

    mode = 'completed'
    assert.equal((await report('R2 request-show body A')).result.ok, true)
    assert.equal(ids.length, 4)
    assert.equal(ids[2], id1)
    assert.equal(ids[3], id1, 'completed only replays through the same request id')
    const bindings = r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    assert.equal(bindings.find((row) => row.targetChatId === 'chat-pm')?.lastRequestId, 'host-completed')

    mode = 'absent'
    assert.equal((await report('R2 request-show body B')).result.ok, false)
    assert.equal(ids.length, 5)
    assert.notEqual(ids[4], id1, 'a changed body gets a new fingerprint and id')
  } finally {
    await mounted.worker.deactivate()
  }
})

test('v0.16 R3 P1-1/P2-3: dispatch generation survives six-key restart and new dispatch mints a new report id', async () => {
  const reportIds: string[] = []
  const cli = r2ReportCli(async (input) => {
    let payload: { kind?: string } = {}
    try {
      payload = JSON.parse(String(input.payload ?? '{}')) as { kind?: string }
    } catch {
      payload = {}
    }
    if (payload.kind === 'dispatch') {
      return { ok: true, message: 'chat-pm', messageId: 'msg-dispatch', requestId: 'host-dispatch' }
    }
    reportIds.push(String(input.requestId ?? ''))
    return { ok: false, message: 'command timed out after 30000ms' }
  })
  const first = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  let persisted: Record<string, unknown> = {}
  let firstReportId = ''
  try {
    await r2Settle(first.worker)
    const url = await r2McpUrl(first.runtime)
    const dispatch = await r2McpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '第一轮',
      body: '派单内容 A',
      chatId: 'chat-pm',
    })
    assert.equal(dispatch.result.ok, true)
    const failed = await r2McpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: '同一回传正文',
    })
    assert.equal(failed.result.ok, false)
    assert.equal(reportIds.length, 1)
    firstReportId = reportIds[0]!
    assert.match(firstReportId, UUID_RE)
    persisted = r2Persisted(first.host)
    assert.deepEqual(
      Object.keys(persisted).sort(),
      Object.values(STORAGE_SHARD_KEYS).sort(),
      'restart storage keeps exactly the six legacy keys',
    )
  } finally {
    await first.worker.deactivate()
  }

  const second = await r2MountRuntime({ storage: persisted, cli })
  try {
    await r2Settle(second.worker)
    const url = await r2McpUrl(second.runtime)
    const report = () =>
      r2McpCall(url, 'taskflow_report', {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        body: '同一回传正文',
      })
    assert.equal((await report()).result.ok, false)
    assert.equal(reportIds.length, 2)
    assert.equal(reportIds[1], firstReportId, 'same dispatch after restart reuses the exact same UUID')
    const dispatch = await r2McpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '第二轮',
      body: '派单内容 B',
      chatId: 'chat-pm',
    })
    assert.equal(dispatch.result.ok, true)
    assert.equal((await report()).result.ok, false)
    assert.equal(reportIds.length, 3)
    assert.notEqual(reportIds[2], firstReportId, 'a new dispatch round mints a different UUID for the same report text')
  } finally {
    await second.worker.deactivate()
  }
})

test('v0.16 R3 P1-2/P2-3: decision retry after restart reuses exact UUID and send params', async () => {
  const handoffs: Array<{ requestId?: string; subject?: string; body?: string; payload?: string; bot?: string; chat?: string }> = []
  let fail = true
  const cli = r2ReportCli(async (input) => {
    handoffs.push(input)
    if (fail) return { ok: false, message: 'command timed out after 30000ms' }
    return { ok: true, message: 'chat-root', messageId: 'msg-decision', requestId: 'host-decision' }
  })
  const first = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  let persisted: Record<string, unknown> = {}
  let firstDecisionId = ''
  try {
    await r2Settle(first.worker)
    const url = await r2McpUrl(first.runtime)
    const requested = await r2McpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: 'R3 重试决策',
      options: [{ label: '好' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, false)
    assert.equal(handoffs.length, 1)
    firstDecisionId = (JSON.parse(String(handoffs[0]!.payload)) as { decisionId: string }).decisionId
    assert.match(firstDecisionId, /^dec-/)
    persisted = r2Persisted(first.host)
    const cards = persisted[STORAGE_SHARD_KEYS.cards] as {
      pendingRequests?: Array<{ requestId: string; decisionId?: string; notification?: { subject?: string } }>
    }
    assert.equal(cards.pendingRequests?.length, 1)
    assert.equal(cards.pendingRequests?.[0]?.decisionId, firstDecisionId)
    assert.equal(typeof cards.pendingRequests?.[0]?.notification?.subject, 'string')
  } finally {
    await first.worker.deactivate()
  }

  fail = false
  const second = await r2MountRuntime({ storage: persisted, cli })
  try {
    await r2Settle(second.worker)
    const url = await r2McpUrl(second.runtime)
    const ok = await r2McpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: 'R3 重试决策',
      options: [{ label: '好' }],
      sourceBot: 'PM',
    })
    assert.equal(ok.result.ok, true)
    assert.equal(ok.result.decisionId, firstDecisionId)
    assert.equal(handoffs.length, 2)
    assert.equal(handoffs[1]!.requestId, handoffs[0]!.requestId)
    assert.equal(handoffs[1]!.subject, handoffs[0]!.subject)
    assert.equal(handoffs[1]!.body, handoffs[0]!.body)
    assert.equal(handoffs[1]!.payload, handoffs[0]!.payload)
    assert.equal(handoffs[1]!.bot, handoffs[0]!.bot)
    assert.equal(handoffs[1]!.chat, handoffs[0]!.chat)
    const persistedDecisions = r2Persisted(second.host)[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
    assert.equal(persistedDecisions.find((row) => row.decisionId === firstDecisionId)?.status, 'open')
  } finally {
    await second.worker.deactivate()
  }

})

test('v0.16 R2 P1-2/P2-4: execFile timeout (killed true, empty stderr) stays unknown, keeps id, success returns real id', async () => {
  const killedTimeout = (): never => {
    throw Object.assign(new Error(''), { killed: true, code: null, stderr: '' })
  }
  const timeoutCli = createOrcaCli({
    execFile: async () => killedTimeout(),
    orcaCli: '/fake/orca',
    exists: () => true,
    isExecutable: () => true,
    onWarning: () => {},
    onLog: () => {},
  })
  const timedOut = await timeoutCli.sendHandoff({
    bot: 'Orch',
    chat: 'chat-root',
    subject: 's',
    body: 'b',
    requestId: 'req-timeout',
  })
  assert.equal(timedOut.ok, false)
  assert.equal(timedOut.errorCode, 'timeout')
  assert.match(String(timedOut.message), /超时/)
  await assert.rejects(() => timeoutCli.agentList({ state: 'working' }), /agent list 失败/)
  const wpTimeoutCli = createOrcaCli({
    execFile: async (_file, args) => {
      if (args[0] === 'worktree' && args[1] === 'ps') return killedTimeout()
      if (args[0] === 'orchestration' && args[1] === 'worker-list') return killedTimeout()
      return { stdout: JSON.stringify({ ok: true }), stderr: '', code: 0 }
    },
    orcaCli: '/fake/orca',
    exists: () => true,
    isExecutable: () => true,
    onWarning: () => {},
    onLog: () => {},
  })
  assert.deepEqual(await wpTimeoutCli.worktreePs(100), [])
  assert.equal(wpTimeoutCli.probeFailures().worktreePs, true)
  assert.deepEqual(await wpTimeoutCli.orchestrationWorkerList(), [])
  assert.equal(wpTimeoutCli.probeFailures().workerList, true)

  let sendCount = 0
  const seenArgs: string[][] = []
  const cli = createOrcaCli({
    execFile: async (_file, args) => {
      if (args[0] === 'bot' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            bots: [
              { id: 'bot-orch', name: 'Orch', agent: 'pi' },
              { id: 'bot-pm', name: 'PM', agent: 'pi' },
            ],
          }),
          stderr: '',
          code: 0,
        }
      }
      if (args[0] === 'bot' && args[1] === 'chats') {
        const botId = args.includes('bot-orch') ? 'bot-orch' : args[args.length - 2]
        return {
          stdout: JSON.stringify({
            chats:
              botId === 'bot-orch'
                ? [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
                : [{ id: 'chat-pm', title: 'PM', closed: false, home: false }],
          }),
          stderr: '',
          code: 0,
        }
      }
      if (args[0] === 'orchestration' && args[1] === 'send') {
        sendCount += 1
        seenArgs.push(args)
        if (sendCount === 1) return killedTimeout()
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { chatId: 'chat-root', messageId: 'msg-real', requestId: 'host-real-id' },
          }),
          stderr: '',
          code: 0,
        }
      }
      if (args[0] === 'orchestration' && args[1] === 'request-show') {
        return { stdout: JSON.stringify({ requestId: args[args.length - 2], state: 'absent' }), stderr: '', code: 0 }
      }
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return { stdout: JSON.stringify({ worktrees: [], truncated: false }), stderr: '', code: 0 }
      }
      if (args[0] === 'orchestration' && args[1] === 'inbox') {
        return { stdout: JSON.stringify({ messages: [] }), stderr: '', code: 0 }
      }
      if (args[0] === 'orchestration' && args[1] === 'worker') {
        return { stdout: JSON.stringify({ workers: [] }), stderr: '', code: 0 }
      }
      return { stdout: JSON.stringify({ ok: true }), stderr: '', code: 0 }
    },
    orcaCli: '/fake/orca',
    exists: () => true,
    isExecutable: () => true,
    onWarning: () => {},
    onLog: () => {},
  })
  const mounted = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    const report = () =>
      r2McpCall(url, 'taskflow_report', {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        body: 'R2 real adapter timeout',
      })
    assert.equal((await report()).result.ok, false)
    assert.equal(sendCount, 1)
    const retryFlagAt = (args: string[]): string => {
      const index = args.indexOf('--retry-request')
      return index >= 0 ? String(args[index + 1] ?? '') : ''
    }
    const firstRequestId = retryFlagAt(seenArgs[0]!)
    assert.match(firstRequestId, UUID_RE)
    assert.equal((await report()).result.ok, true)
    assert.equal(sendCount, 2)
    assert.equal(retryFlagAt(seenArgs[1]!), firstRequestId)
    const bindings = r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    assert.equal(bindings.find((row) => row.targetChatId === 'chat-pm')?.lastRequestId, 'host-real-id')
  } finally {
    await mounted.worker.deactivate()
  }
})

test('v0.16 R2 P2-2: mergeAgentRows preserves the real orcaSessionId in both input orders', () => {
  const paneIdle: RawAgent = {
    orcaSessionId: 'pane-d',
    paneKey: 'pane-d',
    state: 'idle',
    updatedAt: NOW - 10,
  }
  const chatWorking: RawAgent = {
    orcaSessionId: 'chat-d',
    paneKey: 'pane-d',
    state: 'working',
    updatedAt: NOW - 20,
  }
  const forward = mergeAgentRows([paneIdle], [chatWorking])
  const reverse = mergeAgentRows([chatWorking], [paneIdle])
  assert.equal(forward.length, 1)
  assert.equal(reverse.length, 1)
  assert.equal(forward[0]?.orcaSessionId, 'chat-d')
  assert.equal(reverse[0]?.orcaSessionId, 'chat-d')
  assert.equal(reverse[0]?.state, 'working')
})

test('v0.16 R2 P1-7/P2-1: agent wait ignores late out-of-order results, clears on completion, and keeps unproven silent', async () => {
  const waitResolvers = new Map<string, (result: Record<string, unknown>) => void>()
  let sendSeq = 0
  const item: RawItem = {
    uid: 'item-needs',
    number: 7,
    title: '待确认',
    status: 'needs_you',
    version: 2,
    chat: { id: 'chat-pm' },
    question: {
      eventId: 'evt-r2',
      text: '继续？',
      decisions: [{ question: '继续？', replies: [{ label: '是' }, { label: '否' }] }],
    },
  }
  let chatLastTurn: RawChat['lastTurn'] | undefined
  const cli = {
    ...r2ReportCli(async () => ({ ok: true, message: 'chat-root' })),
    async botChats(botId: string) {
      if (botId === 'bot-orch') {
        return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
      }
      return [
        {
          id: 'chat-pm',
          title: 'PM 会话',
          closed: false,
          home: false,
          ...(chatLastTurn ? { lastTurn: chatLastTurn } : {}),
        },
      ]
    },
    async botItems(botId: string) {
      return botId === 'bot-pm' ? [item] : []
    },
    async agentSend() {
      sendSeq += 1
      return { ok: true, requestId: `req-r2-${sendSeq}` }
    },
    async agentWait(requestId: string) {
      return await new Promise<Record<string, unknown>>((resolve) => {
        waitResolvers.set(requestId, resolve)
      })
    },
  } as unknown as OrcaCli
  const mounted = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  try {
    await r2Settle(mounted.worker)
    const answer = () =>
      mounted.worker.request('taskflow.answerNeedsYou', {
        chatId: 'chat-pm',
        itemNumber: 7,
        itemVersion: 2,
        answers: [{ questionIndex: 0, optionIndexes: [0] }],
      })
    const warningsOf = async (): Promise<string[]> => {
      const snapshot = (await mounted.worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings?: string[]
      }
      return snapshot.warnings ?? []
    }

    assert.equal(((await answer()) as { ok: boolean }).ok, true)
    await r2WaitUntil(() => waitResolvers.has('req-r2-1'), 'agent wait for first send')
    assert.equal(((await answer()) as { ok: boolean }).ok, true)
    await r2WaitUntil(() => waitResolvers.has('req-r2-2'), 'agent wait for second send')

    // The superseded first request arrives late: it must not raise a timed_out warning.
    waitResolvers.get('req-r2-1')!({ ok: false, status: 'timed_out', stage: 'working' })
    await R2_DELAY(30)
    assert.equal((await warningsOf()).some((line) => line.includes('timed_out')), false)

    waitResolvers.get('req-r2-2')!({ ok: false, status: 'timed_out', stage: 'working' })
    await r2WaitUntil(async () => (await warningsOf()).some((line) => line.includes('timed_out')), 'timed_out warning')

    // Natural settled/success refresh for the same chat retires the stale timed_out alert without a third send.
    chatLastTurn = { state: 'settled', outcome: 'success', at: Date.now() + 1 }
    await r2WaitUntil(
      async () => (await warningsOf()).every((line) => !line.includes('timed_out')),
      'timed_out warning cleared by natural settled refresh',
    )
    assert.equal(sendSeq, 2, 'natural settlement does not need another answer send')

    assert.equal(((await answer()) as { ok: boolean }).ok, true)
    await r2WaitUntil(() => waitResolvers.has('req-r2-3'), 'agent wait for third send')
    waitResolvers.get('req-r2-3')!({ ok: false, status: 'unproven', reason: 'receipt_unavailable' })
    await R2_DELAY(30)
    const finalWarnings = await warningsOf()
    assert.equal(
      finalWarnings.some((line) => /unproven|receipt_unavailable/.test(line)),
      false,
      'unproven/receipt_unavailable is log-only, never a user-visible alert',
    )
  } finally {
    await mounted.worker.deactivate()
  }
})

test('v0.16 R3 P1-2/P2-3: relay_needs_you retry after restart with changed sourceBot reuses exact UUID and params', async () => {
  const handoffs: Array<{ bot?: string; chat?: string; subject?: string; body?: string; payload?: string; requestId?: string }> = []
  let orchFail = true
  let permanentError = false
  let hugeRelay = false
  let pmName = 'PM'
  const now = Date.now()
  const legalReplies = Array.from({ length: 8 }, (_, index) => ({
    label: `${String.fromCharCode(65 + index)}${'标'.repeat(79)}`,
    detail: '详'.repeat(200),
  }))
  const hugeReplies = Array.from({ length: 80 }, (_, index) => ({
    label: `${index}-${'标'.repeat(70)}`,
    detail: '详'.repeat(200),
  }))
  const makeCli = () =>
    ({
      ...r2ReportCli(async (input) => {
        handoffs.push(input)
        if (input.bot === 'Orch' && permanentError) {
          return { ok: false, message: 'bot chat missing', errorCode: 'bot_chat_not_found' }
        }
        if (input.bot === 'Orch' && orchFail) {
          return { ok: false, message: 'command timed out after 30000ms' }
        }
        return {
          ok: true,
          message: input.chat ?? 'chat-root',
          messageId: `msg-${handoffs.length}`,
          requestId: 'host-relay',
        }
      }),
      async botList() {
        return R2_BOTS.map((bot) => (bot.id === 'bot-pm' ? { ...bot, name: pmName } : bot))
      },
      async botItems(botId: string) {
        if (botId === 'bot-pm') {
          return [
            {
              uid: 'item-pm',
              number: 7,
              title: '下游误设待你确认',
              status: 'needs_you',
              chat: { id: 'chat-pm' },
              question: {
                eventId: 'evt-1',
                text: '中'.repeat(2000),
                decisions: [
                  {
                    question: hugeRelay ? '超限决策' : '要不要合并',
                    replies: hugeRelay ? hugeReplies : legalReplies,
                  },
                ],
              },
            },
          ]
        }
        return [{ uid: 'item-root', title: '根 Item', status: 'in_progress', chat: { id: 'chat-root' } }]
      },
      async worktreePs() {
        return [
          {
            worktreeId: 'wt-pm',
            path: '/repo/wt-pm',
            repo: 'repo',
            branch: 'feat/pm',
            agents: [{ orcaSessionId: 'chat-pm' }],
          },
          { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
        ]
      },
      async orchestrationWorkerList() {
        return [
          {
            dispatchId: 'ctx_pm',
            state: 'working',
            liveness: 'live',
            agent: 'pi',
            workspace: 'wt-pm::/repo/wt-pm',
            startedAt: now - 5000,
            terminal: 'term-pm',
          },
        ]
      },
      async orchestrationWorkerShow() {
        return { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }
      },
    }) as unknown as OrcaCli

  const first = await r2MountRuntime({ storage: r2SeedStorage(), cli: makeCli() })
  let persisted: Record<string, unknown> = {}
  let firstOrch: (typeof handoffs)[number] | undefined
  let firstDecisionId = ''
  try {
    await r2Settle(first.worker)
    await first.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const firstCycle = (await first.worker.request('taskflow.runWatchdogNow', {})) as { ok: boolean }
    assert.equal(firstCycle.ok, true)
    firstOrch = handoffs.find((row) => row.bot === 'Orch')
    assert.ok(firstOrch, 'first relay attempt reached the orchestrator and timed out')
    firstDecisionId = (JSON.parse(String(firstOrch.payload)) as { decisionId: string }).decisionId
    assert.match(firstDecisionId, /^dec-/)
    assert.ok(
      Buffer.byteLength(String(firstOrch.body)) > 10 * 1024,
      'legal large relay decision is still a substantial single-compact-JSON notification',
    )
    persisted = r2Persisted(first.host)
    const firstWatchdog = persisted[STORAGE_SHARD_KEYS.watchdog] as Record<
      string,
      { realFailures?: number; unreachableFailures?: number }
    >
    assert.equal(
      Object.values(firstWatchdog).some((row) => row.realFailures === 1 && (row.unreachableFailures ?? 0) === 0),
      true,
      'a transient timeout counts as realFailures, not unreachableFailures',
    )
  } finally {
    await first.worker.deactivate()
  }

  orchFail = false
  pmName = 'PM-变更后的展示名'
  const second = await r2MountRuntime({ storage: persisted, cli: makeCli() })
  try {
    await r2Settle(second.worker)
    await second.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const secondCycle = (await second.worker.request('taskflow.runWatchdogNow', {})) as { ok: boolean }
    assert.equal(secondCycle.ok, true)
    const orchRows = handoffs.filter((row) => row.bot === 'Orch')
    assert.ok(orchRows.length >= 2)
    const secondOrch = orchRows[1]!
    assert.equal(secondOrch.requestId, firstOrch.requestId)
    assert.equal(secondOrch.subject, firstOrch.subject)
    assert.equal(secondOrch.body, firstOrch.body)
    assert.equal(secondOrch.payload, firstOrch.payload)
    const secondPayload = JSON.parse(String(secondOrch.payload)) as { decisionId: string; sourceBot?: string }
    assert.equal(secondPayload.decisionId, firstDecisionId)
    assert.equal(secondPayload.sourceBot, 'PM', 'retry keeps the original sourceBot instead of the mutable display name')
    const persistedDecisions = r2Persisted(second.host)[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
    assert.equal(persistedDecisions.find((row) => row.decisionId === firstDecisionId)?.status, 'open')
  } finally {
    await second.worker.deactivate()
  }

  // Structured permanent target-unreachable failure increments its own counter and keeps realFailures at 0.
  permanentError = true
  const third = await r2MountRuntime({ storage: r2SeedStorage(), cli: makeCli() })
  try {
    await r2Settle(third.worker)
    await third.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await third.worker.request('taskflow.runWatchdogNow', {})
    const thirdWatchdog = r2Persisted(third.host)[STORAGE_SHARD_KEYS.watchdog] as Record<
      string,
      { realFailures?: number; unreachableFailures?: number; retainedReason?: string }
    >
    const rows = Object.values(thirdWatchdog)
    assert.equal(
      rows.some(
        (row) =>
          row.unreachableFailures === 1 &&
          (row.realFailures ?? 0) === 0 &&
          row.retainedReason === 'target_unreachable',
      ),
      true,
      'structured permanent failure counts in unreachableFailures without touching realFailures',
    )
  } finally {
    await third.worker.deactivate()
  }

  // Relay true oversize notification must fail closed: no host send and no partial pending placeholder.
  permanentError = false
  hugeRelay = true
  const handoffsBeforeHuge = handoffs.length
  const fourth = await r2MountRuntime({ storage: r2SeedStorage(), cli: makeCli() })
  try {
    await r2Settle(fourth.worker)
    await fourth.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await fourth.worker.request('taskflow.runWatchdogNow', {})
    assert.equal(handoffs.length, handoffsBeforeHuge, 'oversized relay decision never reaches the host')
    const fourthCards = r2Persisted(fourth.host)[STORAGE_SHARD_KEYS.cards] as { pendingRequests?: unknown[] }
    assert.equal(fourthCards.pendingRequests, undefined, 'oversized relay leaves no partial pending placeholder')
  } finally {
    await fourth.worker.deactivate()
  }
})

test('v0.16 R3 P2-3: runtime guards on real adapter supplement failure and renders unreachable copy separately', async () => {
  const now = Date.now()
  let closeCalls = 0
  let probes = { workerList: false, inbox: false, worktreePs: false }
  const makeOrphanCli = (extra: Record<string, unknown> = {}) =>
    ({
      ...r2ReportCli(async () => ({ ok: true, message: 'chat-root' })),
      async botChats(botId: string) {
        if (botId === 'bot-orch') {
          return [{ id: 'chat-root', title: '根任务', closed: true, home: false, lastActivityAt: now - 6 * 3600_000 }]
        }
        return [{ id: 'chat-pm', title: '执行任务', closed: false, home: false, lastActivityAt: now - 5 * 3600_000 }]
      },
      async botItems() {
        return []
      },
      async botWork() {
        return []
      },
      async worktreePs() {
        return []
      },
      async orchestrationWorkerList() {
        return []
      },
      async closeChats() {
        closeCalls += 1
        return { ok: true, supported: true, chats: [] }
      },
      probeFailures() {
        return { ...probes }
      },
      ...extra,
    }) as unknown as OrcaCli

  const mounted = await r2MountRuntime({
    storage: r2SeedStorage([]),
    cli: makeOrphanCli(),
    settings: { orchestratorBot: 'Orch', watchdogStaleHours: 4 },
  })
  try {
    await r2Settle(mounted.worker)
    await mounted.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogStaleHours: 4 })
    probes = { workerList: false, inbox: false, worktreePs: false }
    await mounted.worker.request('taskflow.runWatchdogNow', {})
    assert.ok(closeCalls > 0, 'baseline complete probes reach closeChats for the orphan chat')
    const baselineCalls = closeCalls
    for (const patch of [
      { workerList: true, inbox: false, worktreePs: false },
      { workerList: false, inbox: false, worktreePs: true },
    ]) {
      probes = patch
      await mounted.worker.request('taskflow.runWatchdogNow', {})
    }
    assert.equal(closeCalls, baselineCalls, 'incomplete probe rounds never issue closeChats')
  } finally {
    await mounted.worker.deactivate()
  }

  // Real adapter supplement failure: worktree ps is NOT truncated; a floating active chat triggers the
  // real agent-list supplement, which fails through the adapter (no probe flag is hand-set).
  let adapterFail = false
  let agentListCalls = 0
  const adapter = createOrcaCli({
    execFile: async (_file, args) => {
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return {
          stdout: JSON.stringify({ ok: true, worktrees: [], truncated: false }),
          stderr: '',
          code: 0,
        }
      }
      if (args[0] === 'agent' && args[1] === 'list') {
        agentListCalls += 1
        if (adapterFail) throw Object.assign(new Error(''), { killed: true, code: null, stderr: '' })
        return { stdout: JSON.stringify({ ok: true, agents: [] }), stderr: '', code: 0 }
      }
      return { stdout: JSON.stringify({ ok: true }), stderr: '', code: 0 }
    },
    orcaCli: '/fake/orca',
    exists: () => true,
    isExecutable: () => true,
    onWarning: () => {},
    onLog: () => {},
  })
  let adapterCloseCalls = 0
  const adapterCli = makeOrphanCli({
    worktreePs: (...args: Parameters<OrcaCli['worktreePs']>) => adapter.worktreePs(...args),
    agentList: (...args: Parameters<OrcaCli['agentList']>) => adapter.agentList(...args),
    probeFailures: () => adapter.probeFailures(),
    async closeChats() {
      adapterCloseCalls += 1
      return { ok: true, supported: true, chats: [] }
    },
  })
  const adapterMounted = await r2MountRuntime({
    storage: r2SeedStorage([]),
    cli: adapterCli,
    settings: { orchestratorBot: 'Orch', watchdogStaleHours: 4 },
  })
  try {
    await r2Settle(adapterMounted.worker)
    await adapterMounted.worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch', watchdogStaleHours: 4 })
    adapterFail = false
    await adapterMounted.worker.request('taskflow.runWatchdogNow', {})
    assert.ok(adapterCloseCalls > 0, 'complete real adapter probes still reach closeChats')
    assert.equal(adapter.probeFailures().worktreePs, false, 'worktree ps is complete, not truncated')
    assert.ok(agentListCalls > 0, 'the floating active chat actually triggers agent list supplement')
    const baselineAdapterCalls = adapterCloseCalls
    const baselineAgentListCalls = agentListCalls
    adapterFail = true
    await adapterMounted.worker.request('taskflow.runWatchdogNow', {})
    assert.ok(agentListCalls > baselineAgentListCalls, 'failing run actually called the agent list adapter')
    assert.equal(adapter.probeFailures().worktreePs, false, 'failure is the supplement path, not a truncated probe')
    assert.equal(
      adapterCloseCalls,
      baselineAdapterCalls,
      'real adapter supplement failure yields zero closeChats delta',
    )
  } finally {
    await adapterMounted.worker.deactivate()
  }

  // P2-3: target_unreachable renders its own copy, never the terminal-protection wording.
  const scan = scanWatchdog(
    {
      ...watchdogInput({
        sessions: [
          {
            chatId: 'chat-pm',
            botId: 'bot-pm',
            botName: 'PM',
            title: '执行任务',
            depth: 1,
            closed: false,
            home: false,
            lastActivityAt: NOW - 5 * HOUR,
            rootChatId: 'chat-root',
            rootClosed: true,
            rootReclaimed: false,
            activeWorkerCount: 0,
            itemStatuses: [],
            itemTitles: [],
            itemsKnown: true,
          },
        ],
      }),
      workers: [],
    },
    { now: NOW, staleHours: 4 },
  )
  const alert = scan.find((row) => row.remediationMode === 'auto_close_chat')
  assert.ok(alert)
  const state = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      retainedReason: 'target_unreachable',
      retainedSignature: watchdogStateSignature(alert),
      realFailures: 0,
      unreachableFailures: 3,
    },
  }
  const rendered = applyWatchdogState([alert], state, NOW)[0]!
  assert.equal(rendered.lastActionMessage, '自动处置目标不可达，已停止自动重试')
  assert.match(String(rendered.humanHint), /目标会话已关闭或不存在/)
  assert.doesNotMatch(String(rendered.humanHint), /终端受平台保护/)
  assert.equal(state[alert.id].realFailures, 0)
  assert.equal(state[alert.id].unreachableFailures, 3)
})

test('v0.16 R4 P1-1: large legal decision notification persists and sends identical bytes across restart', async () => {
  const handoffs: Array<{
    requestId?: string
    subject?: string
    body?: string
    payload?: string
    bot?: string
    chat?: string
  }> = []
  let fail = true
  const cli = r2ReportCli(async (input) => {
    handoffs.push(input)
    if (fail) return { ok: false, message: 'command timed out after 30000ms' }
    return { ok: true, message: 'chat-root', messageId: 'msg-big', requestId: 'host-big' }
  })
  const options = Array.from({ length: 8 }, (_, index) => ({
    label: `${String.fromCharCode(65 + index)}${'标'.repeat(79)}`,
    detail: '详'.repeat(200),
  }))
  const base = {
    sessionId: 'chat-root',
    chatId: 'chat-pm',
    ask: '决'.repeat(140),
    options,
    context: '中'.repeat(2000),
  }
  const first = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  let persisted: Record<string, unknown> = {}
  let firstDecisionId = ''
  try {
    await r2Settle(first.worker)
    const url = await r2McpUrl(first.runtime)
    const requested = await r2McpCall(url, 'taskflow_request_decision', {
      ...base,
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, false)
    assert.equal(handoffs.length, 1)
    assert.ok(
      Buffer.byteLength(String(handoffs[0]!.body)) > 10 * 1024,
      'the legal 2000-Chinese-char + 8-option decision remains a large single-copy notification',
    )
    firstDecisionId = (JSON.parse(String(handoffs[0]!.payload)) as { decisionId: string }).decisionId
    persisted = r2Persisted(first.host)
    const cards = persisted[STORAGE_SHARD_KEYS.cards] as {
      pendingRequests?: Array<{
        requestId: string
        notification?: { subject: string; body: string; payload: string }
      }>
    }
    assert.equal(cards.pendingRequests?.length, 1)
    const notification = cards.pendingRequests![0]!.notification
    assert.ok(notification)
    assert.equal(notification.subject, handoffs[0]!.subject)
    assert.equal(notification.body, handoffs[0]!.body)
    assert.equal(notification.payload, handoffs[0]!.payload)
    const notificationBytes = Buffer.byteLength(JSON.stringify(notification), 'utf8')
    assert.ok(notificationBytes > 10 * 1024 && notificationBytes <= 64 * 1024)
    assert.ok(
      Buffer.byteLength(JSON.stringify({ [STORAGE_SHARD_KEYS.cards]: cards }), 'utf8') <= MAX_CARDS_SHARD_BYTES,
      'single legal notification fits the complete cards shard budget',
    )
  } finally {
    await first.worker.deactivate()
  }

  fail = false
  const second = await r2MountRuntime({ storage: persisted, cli })
  try {
    await r2Settle(second.worker)
    const url = await r2McpUrl(second.runtime)
    const ok = await r2McpCall(url, 'taskflow_request_decision', {
      ...base,
      sourceBot: 'PM',
    })
    assert.equal(ok.result.ok, true)
    assert.equal(ok.result.decisionId, firstDecisionId)
    assert.equal(handoffs.length, 2)
    assert.equal(handoffs[1]!.requestId, handoffs[0]!.requestId)
    assert.equal(handoffs[1]!.subject, handoffs[0]!.subject)
    assert.equal(handoffs[1]!.body, handoffs[0]!.body)
    assert.equal(handoffs[1]!.payload, handoffs[0]!.payload)
    assert.equal(
      Buffer.byteLength(String(handoffs[1]!.body)),
      Buffer.byteLength(String(handoffs[0]!.body)),
      'send bytes stay identical after restart',
    )
  } finally {
    await second.worker.deactivate()
  }
})

test('v0.16 R4 P1-1/P2-1: requestDecision aggregate cards budget fails closed while preserving earlier pending rows', async () => {
  let handoffs = 0
  const cli = r2ReportCli(async () => {
    handoffs += 1
    return { ok: false, message: 'command timed out after 30000ms' }
  })
  const mounted = await r2MountRuntime({ storage: r2SeedStorage(), cli })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    let rejected: { result: { ok?: boolean; error?: string } } | undefined
    let acceptedCount = 0
    let firstPendingSnapshot = ''
    let firstPendingId = ''
    for (let index = 0; index < 40; index += 1) {
      const response = await r2McpCall(url, 'taskflow_request_decision', {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        ask: `预算问题 ${index}`,
        options: [{ label: '好' }],
        context: '中'.repeat(2000),
        sourceBot: 'PM',
      })
      if (String(response.result.error ?? '').includes('预算')) {
        rejected = response
        break
      }
      assert.equal(response.result.ok, false)
      acceptedCount += 1
      if (acceptedCount === 1) {
        const initialCards = r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as {
          pendingRequests?: Array<{ requestId: string }>
        }
        const initialRow = initialCards.pendingRequests?.[0]
        firstPendingSnapshot = JSON.stringify(initialRow)
        firstPendingId = initialRow?.requestId ?? ''
      }
    }
    assert.ok(rejected, 'a new pending row past the cards shard budget is rejected explicitly')
    assert.match(String(rejected!.result.error), /256 KiB 预算/)
    assert.equal(handoffs, acceptedCount, 'the rejected request never reaches the host')
    const cards = r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as {
      pendingRequests?: Array<{ requestId: string; notification?: { body?: string } }>
    }
    assert.equal(cards.pendingRequests?.length, acceptedCount, 'no existing pending row is evicted')
    assert.ok((cards.pendingRequests?.length ?? 0) > 0)
    assert.ok((cards.pendingRequests?.length ?? 0) < 64, 'the budget, not the 64-entry cap, rejected the row')
    assert.equal(
      JSON.stringify(cards.pendingRequests?.find((row) => row.requestId === firstPendingId)),
      firstPendingSnapshot,
      'the first pending row stays intact',
    )
    assert.ok(
      Buffer.byteLength(JSON.stringify({ [STORAGE_SHARD_KEYS.cards]: cards }), 'utf8') <= MAX_CARDS_SHARD_BYTES,
      'persisted cards shard stays within the complete 256 KiB UTF-8 budget',
    )
  } finally {
    await mounted.worker.deactivate()
  }
})

test('v0.16 R4 P1-2: request_mismatch in normal and replay branches keeps pending and stops auto replay', async () => {
  // Normal branch: the first send itself returns request_mismatch; pending must survive and keep its id.
  {
    const ids: string[] = []
    let showCalls = 0
    let mode: 'mismatch' | 'ok' = 'mismatch'
    const cli = r2ReportCli(
      async (input) => {
        ids.push(String(input.requestId ?? ''))
        if (mode === 'mismatch') return { ok: false, message: 'request mismatch', errorCode: 'request_mismatch' }
        return { ok: true, message: 'chat-root', messageId: 'msg-ok', requestId: 'host-ok' }
      },
      {
        async orchestrationRequestShow(requestId: string) {
          showCalls += 1
          return { ok: true, requestId, state: 'absent' }
        },
      },
    )
    const mounted = await r2MountRuntime({ storage: r2SeedStorage(), cli })
    try {
      await r2Settle(mounted.worker)
      const url = await r2McpUrl(mounted.runtime)
      const request = () =>
        r2McpCall(url, 'taskflow_request_decision', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          ask: '正常分支 mismatch',
          options: [{ label: '好' }],
          sourceBot: 'PM',
        })
      assert.equal((await request()).result.ok, false)
      assert.equal(ids.length, 1)
      const firstId = ids[0]!
      assert.equal(showCalls, 0, 'request_mismatch never triggers request-show replay')
      const pendingAfterFirst = (
        r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as {
          pendingRequests?: Array<{ requestId: string }>
        }
      ).pendingRequests
      assert.equal(pendingAfterFirst?.length, 1)
      assert.equal(pendingAfterFirst?.[0]?.requestId, firstId)
      assert.equal((await request()).result.ok, false)
      assert.equal(ids[1], firstId, 'the second call reuses the same UUID after mismatch')
      assert.equal(showCalls, 0)
      mode = 'ok'
      assert.equal((await request()).result.ok, true)
      assert.equal(ids[2], firstId, 'the third call still reuses the original UUID, never a fresh one')
      assert.equal(showCalls, 0)
      const pendingAfterOk = (
        r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as {
          pendingRequests?: unknown[]
        }
      ).pendingRequests
      assert.equal(pendingAfterOk, undefined)
    } finally {
      await mounted.worker.deactivate()
    }
  }

  // Replay branch: timeout -> request-show completed -> replay returns request_mismatch; no third auto send.
  {
    const ids: string[] = []
    let sendCalls = 0
    let showCalls = 0
    const cli = r2ReportCli(
      async (input) => {
        sendCalls += 1
        ids.push(String(input.requestId ?? ''))
        if (sendCalls === 1) return { ok: false, message: 'command timed out after 30000ms' }
        if (sendCalls === 2) return { ok: false, message: 'request mismatch', errorCode: 'request_mismatch' }
        return { ok: true, message: 'chat-root', messageId: 'msg-replay-ok', requestId: 'host-replay-ok' }
      },
      {
        async orchestrationRequestShow(requestId: string) {
          showCalls += 1
          return { ok: true, requestId, state: 'completed' }
        },
      },
    )
    const mounted = await r2MountRuntime({ storage: r2SeedStorage(), cli })
    try {
      await r2Settle(mounted.worker)
      const url = await r2McpUrl(mounted.runtime)
      const request = () =>
        r2McpCall(url, 'taskflow_request_decision', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          ask: '重放分支 mismatch',
          options: [{ label: '好' }],
          sourceBot: 'PM',
        })
      assert.equal((await request()).result.ok, false)
      assert.equal(sendCalls, 2, 'one initial send plus one replay attempt')
      assert.equal(showCalls, 1)
      const firstId = ids[0]!
      assert.equal(ids[1], firstId)
      const pendingAfterMismatch = (
        r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as {
          pendingRequests?: Array<{ requestId: string }>
        }
      ).pendingRequests
      assert.equal(pendingAfterMismatch?.length, 1, 'replay mismatch must not delete the pending row')
      assert.equal(pendingAfterMismatch?.[0]?.requestId, firstId)

      assert.equal((await request()).result.ok, true)
      assert.equal(sendCalls, 3, 'mismatch stops automatic replay; only a later manual retry sends')
      assert.equal(showCalls, 1, 'the later retry reuses the pending id without another automatic replay')
      assert.equal(ids[2], firstId, 'the retry keeps the original UUID instead of minting a new one')
    } finally {
      await mounted.worker.deactivate()
    }
  }
})

test('v0.16 R2 P2-5: pending queue cap never silently evicts and refuses new entries until terminal pruning', async () => {
  const now = Date.now()
  const pending = Array.from({ length: 64 }, (_, index) => ({
    operation: 'handoff',
    fingerprint: `old-${index}`,
    requestId: `id-${index}`,
    updatedAt: now - index,
  }))
  let pruneFailedId = ''
  let handoffs = 0
  const cli = r2ReportCli(
    async () => {
      handoffs += 1
      return { ok: false, message: 'command timed out after 30000ms' }
    },
    {
      async orchestrationRequestShow(requestId: string) {
        if (pruneFailedId && requestId === pruneFailedId) {
          return { ok: true, requestId, state: 'failed' }
        }
        return { ok: true, requestId, state: 'absent' }
      },
    },
  )
  const mounted = await r2MountRuntime({
    storage: r2SeedStorage(undefined, { pendingRequests: pending }),
    cli,
  })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    const request = () =>
      r2McpCall(url, 'taskflow_request_decision', {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        ask: '上限测试决策',
        options: [{ label: '好' }],
        sourceBot: 'PM',
      })
    const rejected = await request()
    assert.equal(rejected.result.ok, false)
    assert.match(String(rejected.result.error), /上限|64/)
    assert.equal(handoffs, 0, 'capacity refusal happens before any host send')
    const kept = (r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as { pendingRequests?: Array<{ requestId: string }> })
      .pendingRequests
    assert.equal(kept?.length, 64)
    assert.ok(kept?.some((row) => row.requestId === 'id-0'), 'no silent eviction at the 64 cap')

    pruneFailedId = 'id-0'
    const pruned = await request()
    assert.equal(pruned.result.ok, false)
    assert.equal(handoffs, 1, 'terminal entry pruning makes room for the new request')
    const after = (r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.cards] as { pendingRequests?: Array<{ requestId: string }> })
      .pendingRequests
    assert.equal(after?.length, 64)
    assert.equal(after?.some((row) => row.requestId === 'id-0'), false)
    assert.equal(after?.some((row) => row.requestId.startsWith('id-') && row.requestId !== 'id-0'), true)
  } finally {
    await mounted.worker.deactivate()
  }
})

test('R1 P1-5: answerDecision persists bindings before decisions and recovers pending delivery after either shard fails', async () => {
  const makeCli = (
    handoffs: Array<{ chat?: string }>,
  ): OrcaCli =>
    r2ReportCli(
      async (input: { chat?: string }) => {
        handoffs.push(input)
        if (input.chat === 'new') return { ok: true, message: 'chat-recovered', messageId: 'msg-answer' }
        return { ok: true, message: 'chat-root', messageId: 'msg-request' }
      },
      {
        async botChats(botId: string) {
          if (botId === 'bot-pm') return [{ id: 'chat-pm', title: 'PM', closed: true, home: false }]
          return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
        },
      },
    )

  for (const failShard of ['bindings', 'decisions'] as const) {
    const handoffs: Array<{ chat?: string }> = []
    const writes: string[] = []
    let fail = false
    const cli = makeCli(handoffs)
    const first = await r2MountRuntime({
      storage: r2SeedStorage(),
      cli,
      hooks: {
        beforeSet: (key) => {
          if (!fail) return undefined
          if (key === STORAGE_SHARD_KEYS.bindings || key === STORAGE_SHARD_KEYS.decisions) writes.push(key)
          if (key === STORAGE_SHARD_KEYS[failShard]) return { ok: false }
          return undefined
        },
      },
    })
    let persisted: Record<string, unknown> = {}
    let decisionId = ''
    try {
      await r2Settle(first.worker)
      const url = await r2McpUrl(first.runtime)
      const requested = await r2McpCall(url, 'taskflow_request_decision', {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        ask: `拍板分片失败 ${failShard}`,
        options: [{ label: '继续' }],
        sourceBot: 'PM',
      })
      assert.equal(requested.result.ok, true)
      decisionId = String(requested.result.decisionId)
      fail = true
      writes.length = 0
      const failed = await r2McpCall(url, 'taskflow_answer_decision', {
        decisionId,
        answer: '继续执行',
      })
      assert.equal(failed.result.ok, false, `${failShard}: a shard failure never reports success`)
      if (failShard === 'bindings') {
        assert.equal(writes[0], STORAGE_SHARD_KEYS.bindings, 'bindings is attempted first')
        assert.equal(writes.includes(STORAGE_SHARD_KEYS.decisions), true, 'a recoverable pending decision is stored after')
      } else {
        assert.equal(writes[0], STORAGE_SHARD_KEYS.bindings, 'bindings is attempted before decisions')
        assert.equal(writes[1], STORAGE_SHARD_KEYS.decisions, 'decisions is the second shard for the resolved write')
      }
      persisted = r2Persisted(first.host)
      const pendingDecision = (persisted[STORAGE_SHARD_KEYS.decisions] as Array<{
        decisionId: string
        status: string
        pendingRoute?: { answer?: string }
      }>).find((row) => row.decisionId === decisionId)
      assert.equal(pendingDecision?.status, 'open', `${failShard}: the decision is never falsely resolved`)
      const pendingBinding = (persisted[STORAGE_SHARD_KEYS.bindings] as Array<{
        targetChatId: string
        pendingDecisionRoute?: { decisionId?: string }
      }>).find((row) => row.targetChatId === 'chat-recovered')
      if (failShard === 'decisions') {
        assert.equal(pendingBinding?.pendingDecisionRoute?.decisionId, decisionId, 'binding shard carries recovery credentials')
      }
    } finally {
      await first.worker.deactivate()
    }

    fail = false
    const handoffsBeforeRecovery = handoffs.length
    const second = await r2MountRuntime({ storage: persisted, cli })
    try {
      await r2Settle(second.worker)
      const url = await r2McpUrl(second.runtime)
      const recovered = await r2McpCall(url, 'taskflow_answer_decision', {
        decisionId,
        answer: '继续执行',
      })
      assert.equal(recovered.result.ok, true, `${failShard}: retry resumes after restart`)
      assert.equal(recovered.result.status, 'resolved')
      assert.equal(recovered.result.routedToChatId, 'chat-recovered')
      assert.equal(handoffs.length, handoffsBeforeRecovery, `${failShard}: recovery never blindly re-sends`)
    } finally {
      await second.worker.deactivate()
    }
  }
})

test('v0.16 R2 P1-1/P2-2: decisions write failure keeps in-memory pending and same-process retry never resends', async () => {
  const sends: string[] = []
  let failDecisions = false
  let inboxMessages: Array<Record<string, unknown>> = []
  const cli = r2ReportCli(
    async (input) => {
      sends.push(String(input.requestId ?? ''))
      return { ok: true, message: '', messageId: 'msg-cross-fail', requestId: 'host-cross-fail' }
    },
    {
      async botChats(botId: string) {
        if (botId === 'bot-orch') return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
        return [{ id: 'chat-pm', title: 'PM 会话', closed: false, home: false }]
      },
      async orchestrationInbox() {
        return inboxMessages
      },
    },
  )
  const storage = r2SeedStorage()
  const stamp = Date.now() - 1000
  storage[STORAGE_SHARD_KEYS.decisions] = [
    {
      decisionId: 'dec-cross-fail',
      sessionId: 'chat-root',
      targetChatId: 'chat-missing',
      targetBot: 'PM',
      ask: '跨失败重试',
      options: [{ label: '方案' }],
      status: 'open',
      createdAt: stamp,
      updatedAt: stamp,
    },
  ]
  const mounted = await r2MountRuntime({
    storage,
    cli,
    hooks: {
      beforeSet: (key) =>
        failDecisions && key === STORAGE_SHARD_KEYS.decisions ? { ok: false } : undefined,
    },
  })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    failDecisions = true
    const first = await r2McpCall(url, 'taskflow_answer_decision', {
      decisionId: 'dec-cross-fail',
      answer: '方案',
    })
    assert.equal(first.result.ok, false)
    assert.equal(first.result.retryable, true)
    assert.equal(first.result.pending, true)
    assert.equal(sends.length, 1)
    const pendingId = sends[0]!
    const afterFail = r2Persisted(mounted.host)
    const cardsAfterFail = afterFail[STORAGE_SHARD_KEYS.cards] as {
      pendingRequests?: Array<{ requestId: string }>
    }
    assert.equal(
      cardsAfterFail.pendingRequests?.some((row) => row.requestId === pendingId),
      true,
      'deferClear keeps the original pending request id after the decisions write fails',
    )
    const decisionAfterFail = (afterFail[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]).find(
      (row) => row.decisionId === 'dec-cross-fail',
    )
    assert.equal(decisionAfterFail?.status, 'open')

    failDecisions = false
    inboxMessages = [
      {
        id: 'msg-cross-fail',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-recovered-cross',
        type: 'handoff',
        read: 0,
        created_at: new Date().toISOString(),
      },
    ]
    const second = await r2McpCall(url, 'taskflow_answer_decision', {
      decisionId: 'dec-cross-fail',
      answer: '方案',
    })
    assert.equal(second.result.ok, true)
    assert.equal(second.result.status, 'resolved')
    assert.equal(second.result.routedToChatId, 'chat-recovered-cross')
    assert.equal(sends.length, 1, 'same-process retry reuses the in-memory pending receipt and never resends')
    const persisted = r2Persisted(mounted.host)
    const decision = (persisted[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]).find(
      (row) => row.decisionId === 'dec-cross-fail',
    )
    assert.equal(decision?.status, 'resolved')
    assert.equal(decision?.pendingRoute, undefined)
    const binding = (persisted[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]).find(
      (row) => row.targetChatId === 'chat-recovered-cross',
    )
    assert.equal(binding?.status, 'active')
    assert.equal(binding?.pendingDecisionRoute, undefined)
    const cards = persisted[STORAGE_SHARD_KEYS.cards] as { pendingRequests?: Array<{ requestId: string }> }
    assert.equal(
      cards.pendingRequests?.some((row) => row.requestId === pendingId) ?? false,
      false,
      'pending request clears once recovery credentials are durable',
    )
  } finally {
    await mounted.worker.deactivate()
  }
})

test('v0.16 R2 P1-2: missing message id resolves from request-show chatId and rejects new placeholder', async () => {
  const sends: string[] = []
  const cli = r2ReportCli(
    async (input) => {
      sends.push(String(input.requestId ?? ''))
      return { ok: true, message: 'new', requestId: 'host-show' }
    },
    {
      async botChats(botId: string) {
        if (botId === 'bot-orch') return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
        return [{ id: 'chat-pm', title: 'PM 会话', closed: false, home: false }]
      },
      async orchestrationRequestShow(requestId: string) {
        return { ok: true, requestId, state: 'completed', interpretation: '', chatId: 'chat-via-show' }
      },
    },
  )
  const storage = r2SeedStorage()
  const stamp = Date.now() - 1000
  storage[STORAGE_SHARD_KEYS.decisions] = [
    {
      decisionId: 'dec-request-show',
      sessionId: 'chat-root',
      targetChatId: 'chat-missing',
      targetBot: 'PM',
      ask: '回查测试',
      options: [{ label: '方案' }],
      status: 'open',
      createdAt: stamp,
      updatedAt: stamp,
    },
  ]
  const mounted = await r2MountRuntime({ storage, cli })
  try {
    await r2Settle(mounted.worker)
    const url = await r2McpUrl(mounted.runtime)
    const answered = await r2McpCall(url, 'taskflow_answer_decision', {
      decisionId: 'dec-request-show',
      answer: '方案',
    })
    assert.equal(answered.result.ok, true)
    assert.equal(answered.result.status, 'resolved')
    assert.equal(answered.result.routedToChatId, 'chat-via-show')
    assert.equal(sends.length, 1)
    const bindings = r2Persisted(mounted.host)[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    assert.equal(bindings.some((row) => row.targetChatId === 'new'), false)
    assert.equal(bindings.some((row) => row.targetChatId === 'chat-via-show'), true)
  } finally {
    await mounted.worker.deactivate()
  }
})
