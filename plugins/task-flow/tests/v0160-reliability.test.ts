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
  hasDeliveredEvidence,
  isNonBlockingHelper,
  propagateDispatchOwners,
  type GraphInput,
} from '../src/graph-builder.ts'
import { isPermanentDeliveryFailure, mergeAgentRows, closeoutReplySeen } from '../src/runtime.ts'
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
  assert.equal(conditionBSatisfied(facts({ state: 'settled', outcome: 'failure' }), startedAt, NOW), true)
  assert.equal(conditionBSatisfied(facts(), NOW - 5_000, NOW), false, 'grace not reached yet')
  assert.equal(conditionBSatisfied(facts(), NOW - HOUR, NOW), true, 'missing lastTurn falls back to grace')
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

test('v0.16: followedBy resumes a quota chain but never suppresses an unverifiable red line', () => {
  const resumeAt = NOW - 10 * MINUTE
  const quotaInput = watchdogInput({
    inbox: [quotaMessage(resumeAt, { payload: JSON.stringify(quotaPayload(resumeAt)) })],
    workers: [failedWorker, { dispatchId: 'ctx_next', state: 'working', liveness: 'live', startedAt: NOW - 5 * MINUTE }],
    workerDetails: { ctx_pm: { dispatch: { followedBy: 'ctx_next' } } },
  })
  assert.equal(
    scanWatchdog(quotaInput, { now: NOW, staleHours: 4 }).filter((alert) => alert.subKind === 'quota_resume_overdue').length,
    0,
    'followedBy is a valid explicit resume chain',
  )

  const unverifiable = watchdogInput({
    workers: [
      {
        dispatchId: 'ctx_old',
        state: 'succeeded',
        liveness: 'unverifiable',
        startedAt: NOW - 2 * HOUR,
      },
    ],
    workerDetails: { ctx_old: { dispatch: { followedBy: 'ctx_next' } } },
  })
  const redLines = scanWatchdog(unverifiable, { now: NOW, staleHours: 4 }).filter(
    (alert) => alert.subKind === 'unverifiable_worker',
  )
  assert.equal(redLines.length, 1, 'followedBy must not be folded into handedOnWorker')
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
