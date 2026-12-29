import assert from 'node:assert/strict'
import { test } from 'node:test'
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
  recordHardRefusalForAlert,
  scanWatchdog,
  type WatchdogScanInput,
} from '../src/watchdog.ts'
import type { RawAgent, RawChat, RawInboxMessage, RawWorker, SessionNode } from '../src/protocol.ts'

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

test('v0.16: all 17 real bot chats close refusal reasons map to a known category and Chinese text', () => {
  assert.equal(CANONICAL_REFUSALS.length, 17)
  for (const [reason, expected] of CANONICAL_REFUSALS) {
    assert.equal(classifyCloseRefusalV2(reason), expected, reason)
    const classified = classifyCloseRefusal(reason)
    assert.ok(classified.reasonText.length > 0)
    assert.doesNotMatch(classified.reasonText, /It is |Orca |Try again|has no such|teammate/i)
  }
  for (const category of ['looking', 'temporary', 'open_items', 'hard_platform', 'safety', 'manual', 'unknown'] as const) {
    assert.ok(CLOSE_REFUSAL_REASON_TEXT[category].length > 0)
    assert.equal(reasonTextForCategory(category), CLOSE_REFUSAL_REASON_TEXT[category])
  }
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
