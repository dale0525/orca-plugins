import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyWatchdogState,
  buildDelegationToOrchestrator,
  collectWatchdogInput,
  isHarmlessAbandonedResidual,
  isLegacyPausedAlert,
  legacyRecordFromPausedAlert,
  ORPHAN_HARD_REFUSAL_LIMIT,
  planWatchdogActions,
  pruneWatchdogState,
  recordHardRefusalForAlert,
  scanWatchdog,
  watchdogSignature,
  watchdogStateSignature,
  watchdogView,
  WATCHDOG_COOLDOWN_MS,
  WATCHDOG_ESCALATE_MARKER,
  WATCHDOG_IGNORE_MS,
  WATCHDOG_MARKER,
  type WatchdogPlanInput,
  type WatchdogScanInput,
  type WatchdogSession,
  type WatchdogState,
} from '../src/watchdog.ts'
import type {
  BindingRow,
  BoardCard,
  GitProbe,
  RawAgent,
  RawBot,
  RawChat,
  RawInboxMessage,
  RawItem,
  RawWork,
  RawWorker,
  RawWorkerShow,
  RawWorktree,
  SessionNode,
  SessionRelationTree,
  WatchdogAlert,
  WatchdogDispatchOwner,
} from '../src/protocol.ts'
import { NO_REPLY_HINT } from '../src/protocol.ts'

const NOW = Date.parse('2024-05-01T12:00:00.000Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function cleanProbe(path: string): GitProbe {
  return {
    path,
    isRepo: true,
    branch: 'feat/x',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
  }
}

function session(patch: Partial<WatchdogSession> & { chatId: string }): WatchdogSession {
  return {
    botId: null,
    botName: null,
    title: patch.chatId,
    depth: 1,
    closed: false,
    home: false,
    lastActivityAt: NOW - 2 * MINUTE,
    rootChatId: 'chat-root',
    rootClosed: false,
    rootReclaimed: false,
    activeWorkerCount: 0,
    itemStatuses: [],
    itemTitles: [],
    ...patch,
  }
}

function input(patch: Partial<WatchdogScanInput> = {}): WatchdogScanInput {
  return {
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
    ],
    chats: [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 2 * MINUTE }],
    orchestratorChatIds: [],
    sessions: [],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    worktrees: [],
    gitProbes: {},
    ...patch,
  }
}

function scan(target: WatchdogScanInput, staleHours = 4) {
  return scanWatchdog(target, { now: NOW, staleHours })
}

const bySubKind = (alerts: { subKind: string }[], subKind: string) =>
  alerts.filter((alert) => alert.subKind === subKind)

/* ------------------------------------------------------------------ quota resume */

function quotaBody(resumeAt: number, patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    failureKind: 'usageLimitReached',
    dispatchId: 'ctx_pm',
    taskId: 'task_1',
    continuesAt: new Date(resumeAt).toISOString(),
    ...patch,
  })
}

function quotaInbox(resumeAt: number, patch: Partial<RawInboxMessage> = {}): RawInboxMessage {
  return {
    id: 'msg-1',
    from_handle: 'orca_session_id:chat-pm',
    to_handle: 'orca_session_id:chat-root',
    type: 'escalation',
    subject: '额度用尽，等待恢复',
    body: quotaBody(resumeAt),
    created_at: new Date(resumeAt - 30 * MINUTE).toISOString(),
    ...patch,
  }
}

const failedWorker: RawWorker = {
  dispatchId: 'ctx_pm',
  taskId: 'task_1',
  state: 'failed',
  liveness: 'live',
  agent: 'pi',
  terminal: 'term-pm',
  startedAt: NOW - 2 * HOUR,
}

test('a quota-interrupted dispatch past its resume time with no follow-up is a critical resume alert', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE)],
    workers: [failedWorker],
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
  })
  const alerts = bySubKind(scan(target), 'quota_resume_overdue')
  assert.equal(alerts.length, 1)
  const alert = alerts[0]!
  assert.equal(alert.kind, 'quota_resume_overdue')
  assert.equal(alert.severity, 'critical')
  assert.equal(alert.remediationMode, 'auto_orchestrator_resume')
  assert.equal(alert.dispatchId, 'ctx_pm')
  assert.equal(alert.targetChatId, 'chat-root')
  assert.equal(alert.status, 'open')
  assert.equal(alert.attempts, 0)
  assert.equal(alert.maxAttempts, 2)
  assert.equal(alert.detectedAt, NOW)
})

test('the three-minute resume buffer keeps a just-resumed dispatch out of the alert list', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 2 * MINUTE)],
    workers: [failedWorker],
    sessions: [session({ chatId: 'chat-pm' })],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('a dispatch started after the resume time counts as resumed', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [
      failedWorker,
      {
        dispatchId: 'ctx_pm_retry',
        taskId: 'task_1',
        state: 'working',
        liveness: 'live',
        startedAt: resumeAt + MINUTE,
      },
    ],
    sessions: [session({ chatId: 'chat-pm' })],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('a reply the coordinating session got after the resume time counts as resumed', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [
      quotaInbox(resumeAt),
      {
        id: 'msg-2',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'status',
        subject: '继续跑',
        body: '已续跑',
        created_at: new Date(resumeAt + 2 * MINUTE).toISOString(),
      },
    ],
    workers: [failedWorker],
    sessions: [session({ chatId: 'chat-pm' })],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('an unverifiable worker is a red line: escalate only, never an automatic re-dispatch', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE)],
    workers: [{ ...failedWorker, liveness: 'unverifiable' }],
    sessions: [session({ chatId: 'chat-pm' })],
  })
  const alerts = bySubKind(scan(target), 'quota_resume_overdue')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
  assert.equal(alerts[0]?.severity, 'critical')
})

test('a resume time parsed out of prose is enough to flag the interruption', () => {
  const resumeAt = NOW - 20 * MINUTE
  const target = input({
    inbox: [
      {
        id: 'msg-prose',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'escalation',
        subject: '额度限流',
        body: [
          'usage limit reached; resetsAt ' + new Date(resumeAt).toISOString(),
          'dispatch ctx_pm task task_1 stopped before finishing.',
        ].join('\n'),
        created_at: new Date(resumeAt - HOUR).toISOString(),
      },
    ],
    workers: [failedWorker],
    sessions: [session({ chatId: 'chat-pm' })],
  })
  const alerts = bySubKind(scan(target), 'quota_resume_overdue')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.dispatchId, 'ctx_pm')
})

test('a non-quota escalation is not read as an interrupted resume', () => {
  const target = input({
    inbox: [
      {
        id: 'msg-3',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'escalation',
        subject: '权限不足',
        body: '需要 owner 授权',
        created_at: new Date(NOW - HOUR).toISOString(),
      },
    ],
    workers: [failedWorker],
    sessions: [session({ chatId: 'chat-pm' })],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

/* ------------------------------------------------------------------ workers */

const settledDetail: RawWorkerShow = {
  dispatch: { status: 'succeeded', completedAt: new Date(NOW - 5 * MINUTE).toISOString() },
  worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] },
}

test('a settled reclaimable worker is a warning the plugin may release on its own', () => {
  const target = input({
    workers: [
      {
        dispatchId: 'ctx_done',
        state: 'succeeded',
        liveness: 'exited',
        terminalState: 'reclaimable',
        startedAt: NOW - 20 * MINUTE,
      },
    ],
    workerDetails: { ctx_done: settledDetail },
  })
  const alerts = bySubKind(scan(target), 'reclaimable_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.kind, 'worker_stalled_or_orphan')
  assert.equal(alerts[0]?.severity, 'warning')
  assert.equal(alerts[0]?.remediationMode, 'auto_release_worker')
  assert.equal(alerts[0]?.dispatchId, 'ctx_done')
})

test('a live worker with no output for 15 minutes is a stalled red line', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_stuck', state: 'working', liveness: 'live', startedAt: NOW - 30 * MINUTE },
    ],
    workerDetails: { ctx_stuck: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 20 * MINUTE }],
  })
  const alerts = bySubKind(scan(target), 'stalled_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
})

test('a live worker that spoke two minutes ago is not stalled', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_busy', state: 'working', liveness: 'live', startedAt: NOW - 30 * MINUTE },
    ],
    workerDetails: { ctx_busy: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2 * MINUTE }],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [])
})

test('a worker whose liveness cannot be verified is a red line, never a blind kill', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_unknown', state: 'working', liveness: 'unverifiable', startedAt: NOW - MINUTE },
    ],
  })
  const alerts = bySubKind(scan(target), 'unverifiable_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
})

// A succeeded worker whose terminal a follow-up dispatch took over is historical, not a live unknown.
// Its `worker-show --full` result (captured from a real 1.4.305 install) carries the handoff evidence
// that `worker-list` omits: `handedOnTo`, `liveness.reason='handed_on'`, `resource.state='transferred'`.
function handedOnDetail(owner = 'ctx_next'): RawWorkerShow {
  return {
    dispatch: { status: 'completed', completedAt: new Date(NOW - 5 * MINUTE).toISOString() },
    worker: { dispatchId: 'ctx_old', state: 'succeeded' },
    projection: {
      liveness: { verdict: 'unverifiable', reason: 'handed_on' },
      resource: { state: 'transferred', terminalState: null },
    },
    handedOnTo: owner,
  }
}

test('a succeeded worker whose terminal a follow-up took over is history, not a live-unknown red line', () => {
  const target = input({
    workers: [{ dispatchId: 'ctx_old', state: 'succeeded', liveness: 'unverifiable' }],
    workerDetails: { ctx_old: handedOnDetail('ctx_next') },
  })
  assert.deepEqual(bySubKind(scan(target), 'unverifiable_worker'), [])
})

test('the handed_on liveness reason alone proves the handoff', () => {
  const target = input({
    workers: [{ dispatchId: 'ctx_old', state: 'succeeded', liveness: 'unverifiable' }],
    workerDetails: {
      ctx_old: { projection: { liveness: { verdict: 'unverifiable', reason: 'handed_on' } } },
    },
  })
  assert.deepEqual(bySubKind(scan(target), 'unverifiable_worker'), [])
})

test('a transferred resource alone proves the handoff', () => {
  const target = input({
    workers: [{ dispatchId: 'ctx_old', state: 'succeeded', liveness: 'unverifiable' }],
    workerDetails: {
      ctx_old: { projection: { resource: { state: 'transferred' } } },
    },
  })
  assert.deepEqual(bySubKind(scan(target), 'unverifiable_worker'), [])
})

test('a succeeded worker still flags an unknown when its detail shows no handoff evidence', () => {
  const target = input({
    workers: [{ dispatchId: 'ctx_stuck', state: 'succeeded', liveness: 'unverifiable' }],
    workerDetails: {
      ctx_stuck: {
        dispatch: { status: 'completed', completedAt: new Date(NOW - 5 * MINUTE).toISOString() },
        projection: { liveness: { verdict: 'unverifiable' }, resource: { state: 'owned' } },
        handedOnTo: null,
      },
    },
  })
  const alerts = bySubKind(scan(target), 'unverifiable_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
})

test('a succeeded worker with no worker-show detail is never assumed handed on', () => {
  const target = input({
    workers: [{ dispatchId: 'ctx_stuck', state: 'succeeded', liveness: 'unverifiable' }],
  })
  assert.equal(bySubKind(scan(target), 'unverifiable_worker').length, 1)
})

for (const state of ['ready', 'in_progress', 'failed', 'dispatched']) {
  test(`a ${state} worker with unverifiable liveness stays a red line even with a handoff-looking detail`, () => {
    const target = input({
      workers: [{ dispatchId: 'ctx_x', state, liveness: 'unverifiable' }],
      workerDetails: { ctx_x: handedOnDetail('ctx_next') },
    })
    const alerts = bySubKind(scan(target), 'unverifiable_worker')
    assert.equal(alerts.length, 1)
    assert.equal(alerts[0]?.severity, 'critical')
  })
}

test('a succeeded release_unknown worker stays a red line even with handoff evidence', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_x', state: 'succeeded', liveness: 'unverifiable', terminalState: 'release_unknown' },
    ],
    workerDetails: { ctx_x: handedOnDetail('ctx_next') },
  })
  assert.equal(bySubKind(scan(target), 'unverifiable_worker').length, 1)
})

/* ------------------------------------------------------------------ chats and items */

test('a downstream chat whose root task is closed is an orphan the orchestrator should clean up', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'warning')
  assert.equal(alerts[0]?.remediationMode, 'auto_orchestrator_cleanup')
  assert.equal(alerts[0]?.targetChatId, 'chat-pm')
  assert.equal(alerts[0]?.routingChatId, 'chat-pm')
  assert.equal(alerts[0]?.routingBotName, 'PM')
  assert.equal(alerts[0]?.targetBotName, 'PM')
})

test('a silent downstream chat with only a planned keepalive item is an orphan after the stale window', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        lastActivityAt: NOW - 5 * HOUR,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
  const alerts = bySubKind(scan(target, 4), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.remediationMode, 'auto_orchestrator_cleanup')
})

test('a downstream chat inside the stale window is left alone', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-pm', lastActivityAt: NOW - 2 * HOUR, itemStatuses: ['planned'] }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target, 4), 'orphan_downstream_chat'), [])
})

test('a downstream chat with an in-progress item is not treated as a silent orphan', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-pm', lastActivityAt: NOW - 5 * HOUR, itemStatuses: ['in_progress'] }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target, 4), 'orphan_downstream_chat'), [])
})

test('a closed root is never itself reported as an orphan downstream chat', () => {
  const target = input({
    sessions: [session({ chatId: 'chat-root', depth: 0, rootClosed: true })],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
})

test('a binding row that still points at a closed chat asks the orchestrator to unbind', () => {
  const target = input({
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE },
      { id: 'chat-gone', title: '旧任务', closed: true },
    ],
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    bindings: [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-gone', subject: '旧任务' }],
  })
  const alerts = bySubKind(scan(target), 'stale_binding')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.remediationMode, 'auto_orchestrator_unbind')
  assert.equal(alerts[0]?.routingChatId, 'chat-root')
  assert.match(alerts[0]?.detail ?? '', /chat-gone/)
})

test('a needs-you item on a downstream bot asks the orchestrator to downgrade it', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', itemStatuses: ['needs_you'], itemTitles: ['要不要合并'] }),
    ],
  })
  const alerts = bySubKind(scan(target), 'downstream_needs_you')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'warning')
  assert.equal(alerts[0]?.remediationMode, 'auto_orchestrator_downgrade')
  assert.equal(alerts[0]?.targetChatId, 'chat-pm')
})

test('an in-progress item with no live worker and a silent tree is a ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        activeWorkerCount: 0,
        lastActivityAt: NOW - 20 * MINUTE,
      }),
    ],
  })
  const alerts = bySubKind(scan(target), 'ghost_in_progress')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
})

test('an in-progress item with a live worker is real work, not a ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        activeWorkerCount: 1,
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'ghost_in_progress'), [])
})

/* ------------------------------------------------------------------ worktrees */

function worktree(patch: Partial<RawWorktree> = {}): RawWorktree {
  return {
    worktreeId: 'wt-1',
    path: '/repo/.worktrees/old',
    repo: 'repo',
    branch: 'feat/old',
    isMainWorktree: false,
    botHome: false,
    agents: [{ orcaSessionId: 'chat-old' }],
    ...patch,
  }
}

test('a clean orphan worktree is reported with a clean verdict and never deleted automatically', () => {
  const target = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': cleanProbe('/repo/.worktrees/old') },
  })
  const alerts = bySubKind(scan(target), 'orphan_worktree')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.kind, 'orphan_worktree')
  // Issue #8 4A: a leftover worktree is drawer-only info, never an escalation.
  assert.equal(alerts[0]?.severity, 'info')
  assert.equal(alerts[0]?.remediationMode, 'drawer_only')
  assert.equal(alerts[0]?.worktreePath, '/repo/.worktrees/old')
  assert.match(alerts[0]?.detail ?? '', /干净/)
})

test('a dirty orphan worktree says what is unsaved and still stays on the red line', () => {
  const target = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: {
      '/repo/.worktrees/old': {
        ...cleanProbe('/repo/.worktrees/old'),
        isDirty: true,
        hasUpstream: false,
        aheadCount: 2,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
  })
  const alerts = bySubKind(scan(target), 'orphan_worktree')
  assert.equal(alerts.length, 1)
  // Issue #8 4A: even a dirty leftover worktree stays drawer-only.
  assert.equal(alerts[0]?.severity, 'info')
  assert.equal(alerts[0]?.remediationMode, 'drawer_only')
  assert.match(alerts[0]?.detail ?? '', /未提交改动/)
  assert.match(alerts[0]?.detail ?? '', /未推送提交/)
  assert.match(alerts[0]?.detail ?? '', /无上游分支/)
})

test('the main worktree, a bot home and a worktree with a live worker are never orphans', () => {
  const target = input({
    worktrees: [
      worktree({ worktreeId: 'wt-main', path: '/repo', isMainWorktree: true }),
      worktree({ worktreeId: 'wt-home', path: '/home/bot', botHome: true }),
      worktree({ worktreeId: 'wt-busy', path: '/repo/.worktrees/busy' }),
    ],
    chats: [
      { id: 'chat-old', title: '旧任务', closed: true },
      { id: 'chat-busy', title: '忙任务', closed: false },
    ],
    workers: [
      { dispatchId: 'ctx_busy', state: 'working', liveness: 'live', workspace: 'wt-busy::/repo/.worktrees/busy' },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])
})

test('a recently active worktree with an open session is not an orphan yet', () => {
  const target = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: false, lastActivityAt: NOW - HOUR }],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])
})

test('a worktree Orca never opened a session in is not this plugin business', () => {
  const target = input({
    worktrees: [worktree({ agents: [] })],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])
})

/* ------------------------------------------------------------------ collect */

test('collectWatchdogInput folds the graph into the flat session list the probes read', () => {
  const node = (patch: Partial<SessionNode> & { chatId: string }): SessionNode => ({
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - MINUTE,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node({ chatId: 'chat-pm' })
  const tree: SessionRelationTree = { root, nodes: [root, child], driftAlerts: [], generatedAt: NOW }
  const card = {
    cardId: 'chat-root',
    cleanupState: 'reclaimed',
    archived: false,
  } as BoardCard

  const collected = collectWatchdogInput({
    orchestratorBot: 'Orch',
    bots: [{ id: 'bot-orch', name: 'Orch' }],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - MINUTE }],
    },
    worktrees: [],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    trees: [tree],
    cards: [card],
  })
  assert.equal(collected.orchestratorBot, 'Orch')
  assert.deepEqual(collected.chats.map((chat) => chat.id), ['chat-root', 'chat-pm'])
  const downstream = collected.sessions.find((entry) => entry.chatId === 'chat-pm')
  assert.ok(downstream)
  assert.equal(downstream?.rootChatId, 'chat-root')
  assert.equal(downstream?.rootReclaimed, true)
})

/* ------------------------------------------------------------------ state machine */

const alertsOf = (target: WatchdogScanInput, staleHours = 4) => scan(target, staleHours)

function orphanInput(): WatchdogScanInput {
  return input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
}

test('an auto-dispatchable alert sends one structured watchdog handoff and records the attempt', () => {
  const alerts = alertsOf(orphanInput())
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const handoffs = plan.actions.filter((action) => action.kind === 'send_handoff')
  assert.equal(handoffs.length, 1)
  const handoff = handoffs[0]!
  if (handoff.kind !== 'send_handoff') return
  assert.equal(handoff.bot, 'PM', 'the cleanup goes straight to the bot that owns the open Item')
  assert.equal(handoff.chat, 'chat-pm')
  assert.match(handoff.subject, new RegExp(`\\${WATCHDOG_MARKER}`))
  assert.match(handoff.body, /自治处置成功请静默闭环/)
  assert.equal(plan.alerts[0]?.attempts, 1)
  assert.equal(plan.alerts[0]?.status, 'auto_dispatched')
  assert.equal(plan.state[alerts[0]!.id]?.lastDispatchedAt, NOW)
})

test('the fifteen-minute cooldown keeps a second watchdog handoff from being mailed', () => {
  const alerts = alertsOf(orphanInput())
  const first = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const second = planWatchdogActions({
    now: NOW + 5 * MINUTE,
    alerts,
    state: first.state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(second.actions, [])
  assert.equal(second.alerts[0]?.attempts, 1)
})

test('a second failed attempt trips the two-strike breaker into one escalation and one notification', () => {
  const alerts = alertsOf(orphanInput())
  const first = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const second = planWatchdogActions({
    now: NOW + 16 * MINUTE,
    alerts,
    state: first.state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.equal(second.actions.filter((action) => action.kind === 'send_handoff').length, 1)
  assert.equal(second.alerts[0]?.attempts, 2)

  const third = planWatchdogActions({
    now: NOW + 40 * MINUTE,
    alerts,
    state: second.state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.equal(third.alerts[0]?.status, 'circuit_broken')
  const escalations = third.actions.filter(
    (action) => action.kind === 'send_handoff' && action.subject.includes(WATCHDOG_ESCALATE_MARKER),
  )
  assert.equal(escalations.length, 1)
  assert.equal(third.actions.filter((action) => action.kind === 'notify').length, 1)

  // Repeating the scan must not spam the orchestrator or the owner.
  const fourth = planWatchdogActions({
    now: NOW + 90 * MINUTE,
    alerts,
    state: third.state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(fourth.actions, [])
})

test('a red-line alert only ever gets a single escalation, even with auto dispatch on', () => {
  // Issue #8 4A: `orphan_worktree` is drawer-only now, so the red-line fixture is a real red line.
  const alerts = alertsOf(
    input({
      workers: [
        { dispatchId: 'ctx_unknown', state: 'working', liveness: 'unverifiable', startedAt: NOW - MINUTE },
      ],
    }),
  )
  const first = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.equal(first.actions.filter((action) => action.kind === 'release_worker').length, 0)
  const handoffs = first.actions.filter((action) => action.kind === 'send_handoff')
  assert.equal(handoffs.length, 1)
  const handoff = handoffs[0]!
  if (handoff.kind !== 'send_handoff') return
  assert.match(handoff.subject, new RegExp(`\\${WATCHDOG_ESCALATE_MARKER}`))
  assert.equal(handoff.chat, undefined, 'no chat to address: the handoff goes to the orchestrator home')
  assert.equal(first.alerts[0]?.status, 'escalated')

  const second = planWatchdogActions({
    now: NOW + HOUR,
    alerts,
    state: first.state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.deepEqual(second.actions, [])
})

test('a reclaimable worker is left to Orca autoReleaseAt (log only), never force-released', () => {
  const alerts = alertsOf(
    input({
      workers: [
        { dispatchId: 'ctx_done', state: 'succeeded', liveness: 'exited', terminalState: 'reclaimable' },
      ],
    }),
  )
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  // P0-2: no worker-release (cross-coordinator risk); just a log-only silent hand-off.
  assert.equal(plan.actions.some((action) => action.kind === 'release_worker'), false)
  assert.deepEqual(
    plan.actions.map((action) => action.kind),
    ['log'],
  )
  assert.equal(plan.alerts[0]?.autoHandled, true)
  assert.equal(plan.alerts[0]?.status, 'auto_dispatched')
})

test('auto dispatch off leaves every alert open and mails nothing', () => {
  const alerts = alertsOf(orphanInput())
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: false,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(plan.actions, [])
  assert.equal(plan.alerts[0]?.status, 'open')
  assert.equal(plan.alerts[0]?.attempts, 0)
})

test('an alert the person ignored for 24 hours is silent, then speaks again afterwards', () => {
  const alerts = alertsOf(orphanInput())
  const id = alerts[0]!.id
  const ignored = applyWatchdogState(alerts, {
    [id]: { signature: watchdogSignature(alerts[0]!), attempts: 0, ignoredUntil: NOW + 24 * HOUR },
  }, NOW)
  assert.equal(ignored[0]?.status, 'ignored')
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: { [id]: { signature: watchdogSignature(alerts[0]!), attempts: 0, ignoredUntil: NOW + 24 * HOUR } },
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(plan.actions, [])

  const after = planWatchdogActions({
    now: NOW + 25 * HOUR,
    alerts,
    state: { [id]: { signature: watchdogSignature(alerts[0]!), attempts: 0, ignoredUntil: NOW + 24 * HOUR } },
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.equal(after.actions.filter((action) => action.kind === 'send_handoff').length, 1)
})

test('the ignore state lifts by itself when the alert changes shape', () => {
  const reclaimable = alertsOf(
    input({
      workers: [
        { dispatchId: 'ctx_done', state: 'succeeded', liveness: 'exited', terminalState: 'reclaimable' },
      ],
    }),
  )
  // The same worker is later seen working but silent: same alert id, different finding.
  const stalled = alertsOf(
    input({
      workers: [{ dispatchId: 'ctx_done', state: 'working', liveness: 'live', startedAt: NOW - HOUR }],
    }),
  )
  assert.equal(reclaimable[0]?.id, stalled[0]?.id, 'the fingerprint is keyed on the worker')
  const state: WatchdogState = {
    [reclaimable[0]!.id]: {
      signature: watchdogSignature(reclaimable[0]!),
      attempts: 0,
      ignoredUntil: NOW + 24 * HOUR,
    },
  }
  const applied = applyWatchdogState(stalled, state, NOW)
  assert.equal(applied[0]?.status, 'open')
})

test('state for an alert that disappeared is pruned on the next scan', () => {
  const alerts = alertsOf(orphanInput())
  const state: WatchdogState = {
    [alerts[0]!.id]: { signature: watchdogSignature(alerts[0]!), attempts: 2, escalatedAt: NOW },
    'worker_stalled_or_orphan:ctx-gone': { signature: 'gone', attempts: 1 },
  }
  const pruned = pruneWatchdogState(state, [alerts[0]!.id])
  assert.deepEqual(Object.keys(pruned), [alerts[0]!.id])
  assert.deepEqual(pruneWatchdogState(state, []), {})
})

test('the scan itself is pure: same input, same alerts, nothing mutated', () => {
  const target = orphanInput()
  const snapshot = clone(target)
  const first = scan(target)
  const second = scan(target)
  assert.deepEqual(first, second)
  assert.deepEqual(target, snapshot)
})

/* ------------------------------------------------------------------ orphan worktree probes */

test('an orphan worktree nobody probed is never reported as clean', () => {
  const target = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
  })
  const alerts = bySubKind(scan(target), 'orphan_worktree')
  assert.equal(alerts.length, 1)
  assert.doesNotMatch(alerts[0]?.detail ?? '', /干净/)
  assert.match(alerts[0]?.detail ?? '', /Git 状态未探测/)
  assert.match(alerts[0]?.detail ?? '', /待人工核查/)
})

test('a failed Git probe is reported as unverified, never as clean', () => {
  const target = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: {
      '/repo/.worktrees/old': {
        ...cleanProbe('/repo/.worktrees/old'),
        isRepo: false,
        error: 'fatal: not a git repository',
      },
    },
  })
  const alerts = bySubKind(scan(target), 'orphan_worktree')
  assert.equal(alerts.length, 1)
  assert.doesNotMatch(alerts[0]?.detail ?? '', /干净/)
  assert.match(alerts[0]?.detail ?? '', /探测失败/)
  assert.match(alerts[0]?.detail ?? '', /待人工核查/)
})

test('an unverifiable worker keeps its worktree off the orphan list', () => {
  const target = input({
    worktrees: [worktree({ path: '/repo/.worktrees/unknown' })],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    workers: [
      {
        dispatchId: 'ctx_unknown',
        state: 'working',
        liveness: 'unverifiable',
        workspace: 'wt-1::/repo/.worktrees/unknown',
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])
})

test('a worktree whose agent pane is still open is never an orphan', () => {
  const target = input({
    worktrees: [worktree({ agents: [{ orcaSessionId: 'chat-old', state: 'ready' }] })],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])
})

test('a worktree the agent list reports as recently updated is never an orphan', () => {
  const target = input({
    worktrees: [worktree({ agents: [{ orcaSessionId: 'chat-old' }] })],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    agents: [
      {
        orcaSessionId: 'chat-old',
        state: 'ready',
        worktreeId: 'wt-1',
        updatedAt: NOW - 5 * MINUTE,
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])
})

/* ------------------------------------------------------------------ watchdog mail and cooldowns */

function watchdogNudge(resumeAt: number): RawInboxMessage {
  return {
    id: 'msg-watchdog',
    from_handle: 'orca_session_id:chat-orch',
    to_handle: 'orca_session_id:chat-root',
    type: 'handoff',
    subject: `${WATCHDOG_MARKER} 自治处置：额度恢复未续跑：ctx_pm`,
    body: `${WATCHDOG_MARKER} 自治处置：额度恢复未续跑：ctx_pm\n\n请核实后重新派发。`,
    created_at: new Date(resumeAt + MINUTE).toISOString(),
  }
}

function quotaInterrupted(): WatchdogScanInput {
  const resumeAt = NOW - 10 * MINUTE
  return input({
    inbox: [quotaInbox(resumeAt), watchdogNudge(resumeAt)],
    workers: [failedWorker],
    // Issue #8 3A: the execution-layer nudge needs a real executor sub-session to route to.
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
  })
}

test('the watchdog own nudge never counts as the coordinator resuming the task', () => {
  const alerts = bySubKind(scan(quotaInterrupted()), 'quota_resume_overdue')
  assert.equal(alerts.length, 1, 'the alert must not clear itself by mailing itself')

  const orchestrator = { botName: 'Orch', chatId: 'chat-orch-home' }
  const first = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(first.actions.filter((action) => action.kind === 'send_handoff').length, 1)
  assert.equal(first.alerts[0]?.attempts, 1)

  // The nudge the first cycle mailed is now in the inbox: it still is not a resume.
  const nudged = quotaInterrupted()
  nudged.inbox = [...nudged.inbox, watchdogNudge(NOW - 5 * MINUTE)]
  const again = bySubKind(scan(nudged), 'quota_resume_overdue')
  assert.equal(again.length, 1, 'the second scan still sees the overdue resume')

  const second = planWatchdogActions({
    now: NOW + 16 * MINUTE,
    alerts: again,
    state: first.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(second.alerts[0]?.attempts, 2)
  const broken = planWatchdogActions({
    now: NOW + 32 * MINUTE,
    alerts: again,
    state: second.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(broken.alerts[0]?.status, 'circuit_broken')
  const escalations = broken.actions.filter(
    (action) => action.kind === 'send_handoff' && action.subject.includes(WATCHDOG_ESCALATE_MARKER),
  )
  assert.equal(escalations.length, 1)
  const escalation = escalations[0]!
  if (escalation.kind !== 'send_handoff') return
  assert.match(escalation.body, /已自动催办 2 次/)
})

test('the second automatic attempt keeps its own cooldown before the breaker trips', () => {
  const alerts = alertsOf(orphanInput())
  const orchestrator = { botName: 'Orch', chatId: 'chat-orch-home' }
  const first = planWatchdogActions({ now: NOW, alerts, state: {}, autoDispatch: true, orchestrator })
  const second = planWatchdogActions({
    now: NOW + 16 * MINUTE,
    alerts,
    state: first.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(second.alerts[0]?.attempts, 2)
  assert.equal(second.alerts[0]?.status, 'auto_dispatched')
  assert.equal(
    second.actions.filter((action) => action.kind === 'send_handoff').length,
    1,
    'the second attempt is mailed, not turned into a breaker',
  )

  const duringCooldown = planWatchdogActions({
    now: NOW + 20 * MINUTE,
    alerts,
    state: second.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.deepEqual(duringCooldown.actions, [], 'nothing is mailed inside the second cooldown')
  assert.equal(duringCooldown.alerts[0]?.status, 'auto_dispatched')
  assert.equal(
    applyWatchdogState(alerts, duringCooldown.state, NOW + 20 * MINUTE)[0]?.status,
    'auto_dispatched',
    'the drawer shows the same status the plan decided',
  )

  const afterCooldown = planWatchdogActions({
    now: NOW + 32 * MINUTE,
    alerts,
    state: second.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(afterCooldown.alerts[0]?.status, 'circuit_broken')
  const escalations = afterCooldown.actions.filter(
    (action) => action.kind === 'send_handoff' && action.subject.includes(WATCHDOG_ESCALATE_MARKER),
  )
  assert.equal(escalations.length, 1)
  const escalation = escalations[0]!
  if (escalation.kind !== 'send_handoff') return
  assert.match(escalation.body, /已自动催办 2 次/)
  assert.doesNotMatch(escalation.body, /0 次/)
})

/* ------------------------------------------------------------------ stalled workers */

test('a live worker whose agent row just updated is never a stall', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_busy', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: { ctx_busy: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 50 * MINUTE }],
    agents: [
      { orcaSessionId: 'chat-pm', state: 'working', worktreeId: 'wt-1', updatedAt: NOW - 2 * MINUTE },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [])
})

test('a live worker with no timestamp at all is not reported as a stall', () => {
  const target = input({
    workers: [{ dispatchId: 'ctx_quiet', state: 'working', liveness: 'live' }],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [])
})

test('a worker with a release_unknown terminal is a red line, never an automatic release', () => {
  const target = input({
    workers: [
      {
        dispatchId: 'ctx_release_unknown',
        state: 'succeeded',
        liveness: 'live',
        terminalState: 'release_unknown',
        startedAt: NOW - HOUR,
      },
    ],
  })
  const alerts = bySubKind(scan(target), 'unverifiable_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
  assert.deepEqual(bySubKind(scan(target), 'reclaimable_worker'), [])
})

/* ------------------------------------------------------------------ orphan chat and item edges */

test('a downstream session with no open item is never an orphan by the keepalive rule', () => {
  const target = input({
    sessions: [session({ chatId: 'chat-pm', itemStatuses: [], lastActivityAt: NOW - 10 * HOUR })],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
})

test('a downstream tree that still runs a worker is not orphaned by its closed upstream', () => {
  const target = input({
    sessions: [session({ chatId: 'chat-pm', rootClosed: true, activeWorkerCount: 1 })],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
})

test('without an orchestrator bot there is no orchestration chain to police', () => {
  const target = input({
    orchestratorBot: '',
    sessions: [
      session({
        chatId: 'chat-pm',
        itemStatuses: ['needs_you', 'in_progress'],
        itemTitles: ['待确认', '进行中'],
        lastActivityAt: NOW - HOUR,
      }),
    ],
  })
  const alerts = scan(target)
  assert.deepEqual(bySubKind(alerts, 'downstream_needs_you'), [])
  assert.deepEqual(bySubKind(alerts, 'ghost_in_progress'), [])
})

test('collect drops finished items, so a done item never keeps a session alive', () => {
  const node = (patch: Partial<SessionNode> & { chatId: string }): SessionNode => ({
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - 10 * HOUR,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node({
    chatId: 'chat-pm',
    items: [
      { uid: 'i1', title: '已交付', status: 'done' },
      { uid: 'i2', title: '已取消', status: 'canceled' },
      { uid: 'i3', title: '保活', status: 'planned' },
    ] as SessionNode['items'],
  })
  const tree: SessionRelationTree = { root, nodes: [root, child], driftAlerts: [], generatedAt: NOW }
  const collected = collectWatchdogInput({
    orchestratorBot: 'Orch',
    bots: [{ id: 'bot-orch', name: 'Orch' }],
    chatsByBot: { 'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE }] },
    worktrees: [],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    trees: [tree],
    cards: [],
  })
  const downstream = collected.sessions.find((entry) => entry.chatId === 'chat-pm')
  assert.deepEqual(downstream?.itemStatuses, ['planned'])
  assert.deepEqual(downstream?.itemTitles, ['保活'])
  // The one open item is a planned keepalive and the session has been silent for 10 hours.
  assert.equal(bySubKind(scan(collected), 'orphan_downstream_chat').length, 1)
})

test('a bound keepalive downstream waiting on a person is never an orphan', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botName: 'PM',
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
        lastActivityAt: NOW - 30 * HOUR,
      }),
    ],
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'waiting_user', subject: '等 owner 拍板' }],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
  assert.equal(
    bySubKind(scan(target, 168), 'orphan_downstream_chat').length,
    0,
    'no silent threshold turns an actively bound chat into an orphan',
  )
})

test('a bound keepalive whose upstream already closed is still cleaned up', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        itemStatuses: ['planned'],
        rootClosed: true,
        lastActivityAt: NOW - HOUR,
      }),
    ],
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'waiting_user' }],
  })
  assert.equal(bySubKind(scan(target), 'orphan_downstream_chat').length, 1)
})

test('a released binding does not keep a silent keepalive chat alive', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        itemStatuses: ['planned'],
        lastActivityAt: NOW - 10 * HOUR,
      }),
    ],
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'released' }],
  })
  assert.equal(bySubKind(scan(target), 'orphan_downstream_chat').length, 1)
})

test('the default stale threshold is a day, not four hours', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        itemStatuses: ['planned'],
        lastActivityAt: NOW - 10 * HOUR,
      }),
    ],
  })
  assert.equal(bySubKind(scan(target, 4), 'orphan_downstream_chat').length, 1, 'the old default fired at four hours')
  assert.deepEqual(bySubKind(scan(target, 24), 'orphan_downstream_chat'), [], 'a day of waiting is normal')
})

test('an alert is only a breaker once its escalation actually landed', () => {
  const alerts = alertsOf(orphanInput())
  const id = alerts[0]!.id
  const signature = watchdogSignature(alerts[0]!)
  // Two delivered nudges, then the escalation mail is refused: the persisted history has attempts but
  // no `escalatedAt`, and the drawer must not show「已熔断需确认」.
  const noEscalation = applyWatchdogState(alerts, { [id]: { signature, attempts: 2 } }, NOW)
  assert.notEqual(noEscalation[0]?.status, 'circuit_broken')
  assert.equal(noEscalation[0]?.status, 'auto_dispatched')

  const escalated = applyWatchdogState(alerts, { [id]: { signature, attempts: 2, escalatedAt: NOW } }, NOW)
  assert.equal(escalated[0]?.status, 'circuit_broken')
})

/* ------------------------------------------------------------------ view filtering */

function viewAlert(patch: Partial<WatchdogAlert> & { id: string }): WatchdogAlert {
  return {
    kind: 'orphan_chat_or_item',
    subKind: 'orphan_downstream_chat',
    severity: 'warning',
    title: patch.id,
    detail: 'detail',
    remediationMode: 'auto_orchestrator_cleanup',
    // Issue #8 3A: execution-layer autonomy needs a real executor Bot sub-session; without it the
    // planner refuses to fall back to the orchestrator home chat.
    targetBotName: 'PM',
    routingBotName: 'PM',
    routingChatId: 'chat-pm',
    detectedAt: NOW,
    attempts: 0,
    maxAttempts: 2,
    status: 'open',
    ...patch,
  }
}

test('the view hides an auto-dispatched alert from the list and the counts', () => {
  const view = watchdogView(
    [
      viewAlert({ id: 'open-warning', status: 'open' }),
      viewAlert({ id: 'auto-critical', status: 'auto_dispatched', severity: 'critical', attempts: 1 }),
      viewAlert({ id: 'broken-warning', status: 'circuit_broken' }),
      viewAlert({
        id: 'escalated-critical',
        status: 'escalated',
        severity: 'critical',
        remediationMode: 'escalate_only',
      }),
      viewAlert({ id: 'ignored-warning', status: 'ignored' }),
    ],
    { enabled: true, lastScanAt: NOW },
  )
  // Issue #8 4A: the view is always sorted critical > warning > info.
  assert.deepEqual(view.alerts.map((alert) => alert.id), [
    'escalated-critical',
    'broken-warning',
    'ignored-warning',
    'open-warning',
  ])
  assert.equal(view.counts.total, 4)
  assert.equal(view.counts.critical, 1, 'the hidden auto-dispatched critical is not counted')
  assert.equal(view.counts.warning, 3)
  assert.equal(view.counts.info, 0)
  assert.equal(view.lastScanAt, NOW)
})

test('a view with only auto-dispatched alerts is empty, so the pill disappears', () => {
  const view = watchdogView(
    [
      viewAlert({ id: 'a', status: 'auto_dispatched' }),
      viewAlert({ id: 'b', status: 'auto_dispatched', severity: 'critical' }),
    ],
    { enabled: true, lastScanAt: NOW },
  )
  assert.deepEqual(view.alerts, [])
  assert.deepEqual(view.counts, { total: 0, critical: 0, warning: 0, info: 0 })
})

/* ------------------------------------------------------------------ split routing + relay probe */

/** A shared orchestrator root plus one live PM downstream session. */
function rootAndPm(): WatchdogSession[] {
  return [
    session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
    session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root' }),
  ]
}

test('an execution-layer needs-you alert is routed to the downstream Bot, not the secretary', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['needs_you'],
        itemTitles: ['要不要合并'],
      }),
    ],
  })
  const alerts = bySubKind(scan(target), 'downstream_needs_you')
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const relay = plan.actions.find((action) => action.kind === 'relay_needs_you')
  assert.ok(relay && relay.kind === 'relay_needs_you')
  if (relay?.kind !== 'relay_needs_you') return
  assert.equal(relay.orchestratorBot, 'Orch', 'the decision is relayed to the orchestrator')
  assert.equal(relay.bot, 'PM', 'the downgrade correction goes to the downstream Bot')
  assert.equal(relay.chatId, 'chat-pm')
  assert.equal(relay.itemTitle, '要不要合并')
})

test('a quota resume alert routes to the downstream Bot that owns the worker', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE)],
    workers: [failedWorker],
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    sessions: rootAndPm(),
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
  })
  const alerts = bySubKind(scan(target), 'quota_resume_overdue')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.routingBotName, 'PM')
  assert.equal(alerts[0]?.routingChatId, 'chat-pm')
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const handoff = plan.actions.find((action) => action.kind === 'send_handoff')
  if (handoff?.kind !== 'send_handoff') return assert.fail('expected a handoff')
  assert.equal(handoff.bot, 'PM')
  assert.equal(handoff.chat, 'chat-pm')
})

test('a downstream reply left unread on the orchestrator is a relay alert routed to the secretary', () => {
  const target = input({
    sessions: rootAndPm(),
    inbox: [
      {
        id: 'reply-1',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        subject: '完成了调研',
        body: '结论见附件',
        read: 0,
        created_at: new Date(NOW - 10 * MINUTE).toISOString(),
      },
    ],
    chats: [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR }],
  })
  const alerts = bySubKind(scan(target), 'reply_arrived_unrelayed')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.remediationMode, 'auto_orchestrator_relay')
  assert.equal(alerts[0]?.routingChatId, 'chat-root')
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  // A-class: the relay is a silent `relay_reply` status note, never a visible send_handoff / notify.
  assert.equal(plan.actions.filter((action) => action.kind === 'send_handoff').length, 0)
  assert.equal(plan.actions.filter((action) => action.kind === 'notify').length, 0)
  const relay = plan.actions.find((action) => action.kind === 'relay_reply')
  if (relay?.kind !== 'relay_reply') return assert.fail('expected a silent relay_reply')
  assert.equal(relay.bot, 'Orch', 'the secretary must补传, not the downstream bot')
  assert.equal(relay.chat, 'chat-root')
})

test('an un-relayed reply only fires past the 3 minute silence, and only for unread mail', () => {
  const withinWindow = input({
    sessions: rootAndPm(),
    inbox: [
      {
        id: 'reply-young',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        read: 0,
        created_at: new Date(NOW - MINUTE).toISOString(),
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(withinWindow), 'reply_arrived_unrelayed'), [])

  const alreadyRead = input({
    sessions: rootAndPm(),
    inbox: [
      {
        id: 'reply-read',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        read: 1,
        created_at: new Date(NOW - 10 * MINUTE).toISOString(),
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(alreadyRead), 'reply_arrived_unrelayed'), [])
})

/* ------------------------------------------------------------------ 0.5.0 review fixes */

test('a breaker escalation always goes back to the orchestrator, never the downstream bot', () => {
  const alert: WatchdogAlert = {
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-pm',
    kind: 'orphan_chat_or_item',
    subKind: 'orphan_downstream_chat',
    severity: 'warning',
    title: '残留下游会话：PM',
    detail: '需要清理',
    remediationMode: 'auto_orchestrator_cleanup',
    targetChatId: 'chat-pm',
    targetBotName: 'PM',
    routingChatId: 'chat-pm',
    routingBotName: 'PM',
    escalateChatId: 'chat-root',
    detectedAt: NOW,
    attempts: 2,
    maxAttempts: 2,
    status: 'open',
  }
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {
      [alert.id]: {
        signature: watchdogSignature(alert),
        attempts: 2,
        lastDispatchedAt: NOW - 40 * MINUTE,
      },
    },
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.equal(plan.alerts[0]?.status, 'circuit_broken')
  const escalation = plan.actions.find((action) => action.kind === 'send_handoff')
  if (escalation?.kind !== 'send_handoff') return assert.fail('expected one escalation handoff')
  assert.match(escalation.subject, new RegExp(`\\${WATCHDOG_ESCALATE_MARKER}`))
  assert.equal(escalation.bot, 'Orch', 'escalations are orchestration-layer, not downstream')
  assert.equal(escalation.chat, 'chat-root')
})

test('a red-line escalation also targets the orchestrator at its root chat', () => {
  const alert: WatchdogAlert = {
    id: 'worker_stalled_or_orphan:ctx_pm',
    kind: 'worker_stalled_or_orphan',
    subKind: 'unverifiable_worker',
    severity: 'critical',
    title: 'Worker 存活未知',
    detail: '红线',
    remediationMode: 'escalate_only',
    targetChatId: 'chat-pm',
    routingChatId: 'chat-pm',
    routingBotName: 'PM',
    escalateChatId: 'chat-root',
    dispatchId: 'ctx_pm',
    detectedAt: NOW,
    attempts: 0,
    maxAttempts: 2,
    status: 'open',
  }
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const escalation = plan.actions.find((action) => action.kind === 'send_handoff')
  if (escalation?.kind !== 'send_handoff') return assert.fail('expected one escalation handoff')
  assert.equal(escalation.bot, 'Orch')
  assert.equal(escalation.chat, 'chat-root')
})

test('a reply relay keeps the downstream source chat and names it in the relay step', () => {
  const target = input({
    sessions: rootAndPm(),
    inbox: [
      {
        id: 'reply-src',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        subject: '完成了调研',
        read: 0,
        created_at: new Date(NOW - 10 * MINUTE).toISOString(),
      },
    ],
    chats: [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR }],
  })
  const alert = bySubKind(scan(target), 'reply_arrived_unrelayed')[0]
  assert.ok(alert)
  assert.equal(alert.sourceChatId, 'chat-pm', 'the downstream source is kept separately from the root')
  assert.equal(alert.escalateChatId, 'chat-root')
  assert.equal(alert.routingChatId, 'chat-root')
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const handoff = plan.actions.find((action) => action.kind === 'relay_reply')
  if (handoff?.kind !== 'relay_reply') return assert.fail('expected a silent relay_reply')
  assert.match(handoff.body, /下游会话 chat-pm 的回信/)
  assert.doesNotMatch(handoff.body, /下游会话 chat-root 的回信/, 'the relay step names the real source')
})

test('a downstream needs-you downgrade asks to reply to the orchestrator, never to itself', () => {
  const target = input({
    sessions: rootAndPm(),
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
    ],
    orchestratorChatIds: ['chat-root'],
  })
  const alert: WatchdogAlert = {
    id: 'orphan_chat_or_item:downstream_needs_you:chat-pm',
    kind: 'orphan_chat_or_item',
    subKind: 'downstream_needs_you',
    severity: 'warning',
    title: '下游误设待你确认',
    detail: '需要改回 planned',
    remediationMode: 'auto_orchestrator_downgrade',
    targetChatId: 'chat-pm',
    routingChatId: 'chat-pm',
    routingBotName: 'PM',
    escalateChatId: 'chat-root',
    detectedAt: NOW,
    attempts: 0,
    maxAttempts: 2,
    status: 'open',
  }
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const relay = plan.actions.find((action) => action.kind === 'relay_needs_you')
  if (relay?.kind !== 'relay_needs_you') return assert.fail('expected a relay_needs_you action')
  assert.equal(relay.bot, 'PM', 'the downgrade correction goes downstream')
  assert.equal(relay.orchestratorBot, 'Orch', 'the decision is relayed to the orchestrator')
  assert.equal(relay.sessionId, 'chat-root')
  assert.equal(relay.chatId, 'chat-pm')
})

test('a quota resume in an independent session routes to the downstream bot matched by coordinator', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE, { to_handle: 'orca_session_id:chat-pm' })],
    workers: [failedWorker],
    workerDetails: {
      ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-independent' }] } },
    },
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root' }),
    ],
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR }],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.routingBotName, 'PM')
  assert.equal(alert.routingChatId, 'chat-pm')
  assert.equal(alert.escalateChatId, 'chat-root')
})

/* ------------------------------------------------------------------ 0.5.3 manual delegation */

const unverifiable: WatchdogAlert = {
  id: 'worker_stalled_or_orphan:ctx_pm',
  kind: 'worker_stalled_or_orphan',
  subKind: 'unverifiable_worker',
  severity: 'critical',
  title: 'Worker 存活未知：ctx_pm',
  detail: 'dispatch ctx_pm 的存活状态无法核实',
  humanHint: '通常是 Orca 重启或进程脱管导致无法核实存活。',
  remediationMode: 'escalate_only',
  dispatchId: 'ctx_pm',
  detectedAt: NOW,
  attempts: 0,
  maxAttempts: 2,
  status: 'open',
}

test('a manual delegation is pure orchestration-layer text and never carries a watchdog marker', () => {
  const cases: { alert: WatchdogAlert; subject: string; needles: string[] }[] = [
    {
      alert: unverifiable,
      subject: '排查并结案存活未知的 Worker ctx_pm',
      needles: ['ctx_pm', '转派给对应执行 Bot', '不强杀未知进程', '不删未提交代码', '不要删除任何代码或 worktree'],
    },
    {
      alert: viewAlert({
        id: 'worker_stalled_or_orphan:ctx_pm',
        kind: 'worker_stalled_or_orphan',
        subKind: 'stalled_worker',
        severity: 'critical',
        title: 'Worker 疑似僵死：ctx_pm',
        detail: 'dispatch ctx_pm 仍为 working，但已 40 分钟没有输出',
        remediationMode: 'escalate_only',
        dispatchId: 'ctx_pm',
      }),
      subject: '排查疑似僵死的 Worker ctx_pm',
      needles: ['ctx_pm', '40 分钟没有输出', '转派给对应执行 Bot', '不强杀未知进程'],
    },
    {
      alert: viewAlert({
        id: 'orphan_worktree:/repo/.worktrees/pm',
        kind: 'orphan_worktree',
        subKind: 'orphan_worktree',
        title: '残留 Worktree：feat/pm',
        detail: '/repo/.worktrees/pm 存在未推送提交 2 个',
        remediationMode: 'escalate_only',
        worktreePath: '/repo/.worktrees/pm',
      }),
      subject: '核查残留 Worktree /repo/.worktrees/pm',
      needles: ['/repo/.worktrees/pm', '严禁盲目丢弃本地改动', '转派给对应执行 Bot'],
    },
    {
      alert: viewAlert({
        id: 'orphan_chat_or_item:ghost_in_progress:chat-pm',
        subKind: 'ghost_in_progress',
        severity: 'critical',
        title: '假忙 Item：PM',
        detail: '会话 chat-pm 的 Item 处于 in_progress 但没有活跃 Worker',
        remediationMode: 'escalate_only',
        targetChatId: 'chat-pm',
        targetBotName: 'PM',
      }),
      subject: '核查假忙状态 Item（PM）',
      needles: ['chat-pm', '改回 planned 或 done', '转派给对应执行 Bot'],
    },
    {
      alert: viewAlert({
        id: 'quota_resume_overdue:ctx_pm',
        kind: 'quota_resume_overdue',
        subKind: 'quota_resume_overdue',
        severity: 'critical',
        title: '额度恢复未续跑：ctx_pm',
        detail: '额度限流已恢复，之后没有新的派发',
        remediationMode: 'escalate_only',
        dispatchId: 'ctx_pm',
      }),
      subject: '排查额度恢复后未续跑的 Worker ctx_pm',
      needles: ['ctx_pm', '转派给对应执行 Bot', '无损结案'],
    },
    {
      alert: viewAlert({ id: 'orphan_chat_or_item:stale_binding:chat-x:chat-y', title: '失效绑定：chat-y' }),
      subject: '协助处理巡检异常：失效绑定：chat-y',
      needles: ['转派给对应执行 Bot', '安全前提下由执行 Bot 处置闭环'],
    },
  ]
  const forbidden = ['worker-show', 'worker-read', 'worker-stop', 'worker-abandon', '--retry-of', 'git status', 'git commit']
  for (const { alert, subject, needles } of cases) {
    const delegation = buildDelegationToOrchestrator(alert)
    assert.equal(delegation.subject, subject)
    assert.match(delegation.body, /请勿直接执行底层 Worker\/Git CLI 命令/)
    for (const needle of needles) assert.ok(delegation.body.includes(needle), `${alert.subKind} 缺 ${needle}`)
    for (const token of forbidden) {
      assert.equal(delegation.body.includes(token), false, `${alert.subKind} 不得指挥编排 Bot 执行 ${token}`)
    }
    const text = `${delegation.subject}\n${delegation.body}`
    assert.equal(text.includes(WATCHDOG_MARKER), false, `${alert.subKind} 不得带 watchdog 静默标记`)
    assert.equal(text.includes(WATCHDOG_ESCALATE_MARKER), false, `${alert.subKind} 不得带升级标记`)
  }
})

test('A1 auto delegation states its read-only boundary and still carries no watchdog marker', () => {
  const worker = buildDelegationToOrchestrator(unverifiable, { mode: 'auto' })
  assert.match(worker.subject, /连续 2 个巡检周期/)
  assert.match(worker.body, /ctx_pm/)
  assert.match(worker.body, /只读核查/)
  assert.match(worker.body, /没有任何残留未提交\/未推送改动/)
  assert.match(worker.body, /转派给对应执行 Bot/)
  assert.match(worker.body, /不强杀未知进程/)
  assert.match(worker.body, /不删未提交代码/)
  assert.match(worker.body, /严禁删除任何代码或 worktree/)
  assert.match(worker.body, /让我拍板/)

  const breaker = buildDelegationToOrchestrator(
    viewAlert({
      id: 'orphan_chat_or_item:orphan_downstream_chat:chat-pm',
      title: '残留下游会话：PM',
      detail: '下游会话 chat-pm 需要清理',
      status: 'circuit_broken',
    }),
    { mode: 'auto' },
  )
  assert.match(breaker.subject, /已熔断/)
  assert.match(breaker.body, /只读排查/)
  assert.match(breaker.body, /转派给对应执行 Bot/)
  assert.match(breaker.body, /严禁删除任何代码、分支或 worktree/)
  const forbidden = ['worker-show', 'worker-read', 'worker-stop', 'worker-abandon', '--retry-of', 'git status', 'git commit']
  for (const delegation of [worker, breaker]) {
    for (const token of forbidden) {
      assert.equal(delegation.body.includes(token), false, `auto delegation 不得指挥编排 Bot 执行 ${token}`)
    }
    const text = `${delegation.subject}\n${delegation.body}`
    assert.equal(text.includes(WATCHDOG_MARKER), false)
    assert.equal(text.includes(WATCHDOG_ESCALATE_MARKER), false)
  }
})

test('a delegated alert is hidden, never re-dispatched and reappears only after its window', () => {
  const state: WatchdogState = {
    [unverifiable.id]: {
      signature: watchdogSignature(unverifiable),
      delegatedUntil: NOW + HOUR,
      delegatedChatId: 'chat-new',
    },
  }
  const applied = applyWatchdogState([unverifiable], state, NOW)
  assert.equal(applied[0]?.status, 'delegated')
  assert.deepEqual(watchdogView(applied, { enabled: true, lastScanAt: null }).alerts, [])
  assert.deepEqual(watchdogView(applied, { enabled: true, lastScanAt: null }).counts, {
    total: 0,
    critical: 0,
    warning: 0,
    info: 0,
  })

  // Inside the window neither a re-dispatch nor an escalation is planned, with auto-delegate on too.
  const plan = planWatchdogActions({
    now: NOW + MINUTE,
    alerts: [unverifiable],
    state,
    autoDispatch: true,
    autoDelegate: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch' },
  })
  assert.deepEqual(plan.actions, [])
  assert.equal(plan.alerts[0]?.status, 'delegated')

  // Once the window expires the finding is visible again for a person to decide.
  const later = applyWatchdogState([unverifiable], state, NOW + 25 * HOUR)
  assert.equal(later[0]?.status, 'open')
  assert.equal(watchdogView(later, { enabled: true, lastScanAt: null }).counts.total, 1)
})

/* ------------------------------------------------------------------ 0.5.3 A1 auto delegation */

function planA1(
  alerts: WatchdogAlert[],
  state: WatchdogState = {},
  patch: Partial<Pick<WatchdogPlanInput, 'now' | 'autoDispatch' | 'autoDelegate' | 'countCycle' | 'orchestrator'>> = {},
) {
  return planWatchdogActions({
    now: NOW,
    alerts,
    state,
    autoDispatch: true,
    autoDelegate: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch' },
    ...patch,
  })
}

const autoDelegations = (plan: { actions: { kind: string }[] }) =>
  plan.actions.filter((action) => action.kind === 'auto_delegate')

test('A1 waits two real cycles, and only a cycle counts towards the debounce', () => {
  const first = planA1([unverifiable])
  assert.equal(first.state[unverifiable.id]?.seenCycles, 1)
  assert.deepEqual(autoDelegations(first), [])
  // A red line waiting for its second cycle stays visible instead of firing the old escalation.
  assert.equal(first.alerts[0]?.status, 'open')
  assert.deepEqual(first.actions, [])

  // A 15s refresh re-applies the history and must never bump the counter.
  const refreshed = applyWatchdogState(first.alerts, first.state, NOW + 30_000)
  assert.equal(first.state[unverifiable.id]?.seenCycles, 1)
  const stillFirst = planA1(refreshed, first.state, { countCycle: false })
  assert.equal(stillFirst.state[unverifiable.id]?.seenCycles, 1)
  assert.deepEqual(autoDelegations(stillFirst), [])

  const second = planA1(refreshed, first.state)
  const delegations = autoDelegations(second)
  assert.equal(delegations.length, 1, 'the second cycle delegates exactly once')
  assert.equal(second.state[unverifiable.id]?.autoDelegated, true)
  assert.equal(second.state[unverifiable.id]?.autoDelegatedAt, NOW)
  assert.equal(second.state[unverifiable.id]?.delegatedUntil, NOW + WATCHDOG_IGNORE_MS)
  assert.equal(second.alerts[0]?.status, 'delegated')
  const action = delegations[0] as { kind: string; bot: string; subject: string; body: string }
  assert.equal(action.bot, 'Orch')
  assert.match(action.subject, /连续 2 个巡检周期/)
  assert.doesNotMatch(action.subject, /\[task-flow:/)
})

test('A1 delegates at most one alert per cycle, so a restart storm cannot open a burst of chats', () => {
  const second: WatchdogAlert = {
    ...unverifiable,
    id: 'worker_stalled_or_orphan:ctx_other',
    title: 'Worker 存活未知：ctx_other',
    dispatchId: 'ctx_other',
  }
  const first = planA1([unverifiable, second])
  const plan = planA1(first.alerts, first.state)
  assert.equal(autoDelegations(plan).length, 1, 'the single slot is used by the first alert')
  const waiting = plan.alerts.find((alert) => alert.id === second.id)
  assert.equal(waiting?.status, 'open', 'the second waits visibly for the next cycle')
  assert.equal(plan.state[second.id]?.autoDelegated, undefined)
})

test('A1 never auto-delegates an orphan worktree, however long it has been seen', () => {
  // Issue #8 4A: an orphan worktree is a drawer-only info card: no escalation, no delegation, no notify.
  const worktree = viewAlert({
    id: 'orphan_worktree:/repo/.worktrees/pm',
    kind: 'orphan_worktree',
    subKind: 'orphan_worktree',
    severity: 'info',
    title: '残留 Worktree：feat/pm',
    detail: '/repo/.worktrees/pm 干净',
    remediationMode: 'drawer_only',
    worktreePath: '/repo/.worktrees/pm',
  })
  const state: WatchdogState = { [worktree.id]: { signature: watchdogSignature(worktree), seenCycles: 5 } }
  const plan = planA1([worktree], state)
  assert.deepEqual(plan.actions, [])
  assert.equal(plan.alerts[0]?.status, 'open')
})

test('A1 replaces the breaker escalation instead of mailing the orchestrator twice', () => {
  const broken = viewAlert({
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-pm',
    title: '残留下游会话：PM',
    detail: '下游会话 chat-pm 需要清理',
  })
  const state: WatchdogState = {
    [broken.id]: {
      signature: watchdogSignature(broken),
      attempts: 2,
      lastDispatchedAt: NOW - 40 * MINUTE,
      seenCycles: 2,
    },
  }
  const plan = planA1([broken], state)
  assert.equal(autoDelegations(plan).length, 1)
  assert.deepEqual(
    plan.actions.filter((action) => action.kind === 'send_handoff'),
    [],
    'no second, older escalation for the same breaker',
  )
  assert.deepEqual(
    plan.actions.filter((action) => action.kind === 'notify'),
    [],
    'the owner is not notified for a finding that was just delegated',
  )
  assert.equal(plan.alerts[0]?.status, 'delegated')

  // The fingerprint is never auto-delegated twice, even once its 24h window has passed.
  const reapplied = applyWatchdogState(plan.alerts, plan.state, NOW + 25 * HOUR)
  const later = planA1(reapplied, plan.state, { now: NOW + 25 * HOUR })
  assert.deepEqual(autoDelegations(later), [])
})

test('A1 stays off when the switch is off or no orchestrator is configured', () => {
  const seen: WatchdogState = { [unverifiable.id]: { signature: watchdogSignature(unverifiable), seenCycles: 4 } }
  const off = planA1([unverifiable], seen, { autoDelegate: false })
  assert.deepEqual(autoDelegations(off), [])
  assert.equal(off.alerts[0]?.status, 'escalated', 'the old red-line escalation is back')

  const noOrchestrator = planA1([unverifiable], seen, { orchestrator: null })
  assert.deepEqual(autoDelegations(noOrchestrator), [])
})

/* ------------------------------------------------------------------ 0.5.3 review: A1 owns the finding */

const breaker = (id: string): WatchdogAlert =>
  viewAlert({ id, title: `残留下游会话：${id}`, detail: `${id} 需要清理` })

function breakerState(alert: WatchdogAlert, patch: Partial<WatchdogState[string]> = {}) {
  return {
    signature: watchdogSignature(alert),
    attempts: 2,
    lastDispatchedAt: NOW - 40 * MINUTE,
    seenCycles: 2,
    ...patch,
  }
}

test('a breaker deferred by the single-slot budget is never escalated by the old path', () => {
  const first = breaker('orphan_chat_or_item:orphan_downstream_chat:chat-a')
  const second = breaker('orphan_chat_or_item:orphan_downstream_chat:chat-b')
  const state: WatchdogState = {
    [first.id]: breakerState(first),
    [second.id]: breakerState(second),
  }
  const plan = planA1([first, second], state)
  assert.equal(autoDelegations(plan).length, 1, 'the single slot goes to the first finding')
  assert.deepEqual(
    plan.actions.filter((action) => action.kind === 'send_handoff'),
    [],
    'no second, older escalation for the breaker that is waiting for its turn',
  )
  assert.deepEqual(plan.actions.filter((action) => action.kind === 'notify'), [])
  const waiting = plan.alerts.find((alert) => alert.id === second.id)
  assert.equal(waiting?.status, 'circuit_broken', 'it stays visible as a breaker for a person to act on')
})

test('a breaker inside the 2-cycle debounce is never escalated by the old path', () => {
  const broken = breaker('orphan_chat_or_item:orphan_downstream_chat:chat-pm')
  // `seenCycles` counts this cycle too, so 0 in history is the first cycle that ever saw it.
  const state: WatchdogState = { [broken.id]: breakerState(broken, { seenCycles: 0 }) }
  const plan = planA1([broken], state)
  assert.deepEqual(autoDelegations(plan), [])
  assert.deepEqual(plan.actions, [], 'no auto delegation and no old escalation')
  assert.equal(plan.alerts[0]?.status, 'circuit_broken')
})

test('an auto-delegated finding never gets the old escalation, even after its 24h window', () => {
  const broken = breaker('orphan_chat_or_item:orphan_downstream_chat:chat-pm')
  const state: WatchdogState = {
    [broken.id]: breakerState(broken, {
      seenCycles: 3,
      autoDelegated: true,
      autoDelegatedAt: NOW - 25 * HOUR,
      delegatedUntil: NOW - HOUR,
    }),
  }
  const plan = planA1([broken], state)
  assert.deepEqual(plan.actions, [], 'a second message for the same finding is exactly what A1 prevents')
  assert.equal(plan.alerts[0]?.status, 'circuit_broken')
  const applied = applyWatchdogState(plan.alerts, plan.state, NOW)
  assert.equal(applied[0]?.status, 'circuit_broken', 'it is back in the drawer, not re-escalated')
  assert.equal(watchdogView(applied, { enabled: true, lastScanAt: null }).counts.total, 1)

  const worker: WatchdogAlert = { ...unverifiable }
  const workerState: WatchdogState = {
    [worker.id]: {
      signature: watchdogSignature(worker),
      attempts: 0,
      seenCycles: 3,
      autoDelegated: true,
      autoDelegatedAt: NOW - 25 * HOUR,
      delegatedUntil: NOW - HOUR,
    },
  }
  const workerPlan = planA1([worker], workerState)
  assert.deepEqual(workerPlan.actions, [], 'a red line auto-delegated once is never escalated either')
  assert.equal(workerPlan.alerts[0]?.status, 'open')
  assert.equal(applyWatchdogState(workerPlan.alerts, workerPlan.state, NOW)[0]?.status, 'open')
})

/* ------------------------------------------------------------------ 0.5.3 review: every breaker says why */

test('every sub-kind that can break its circuit carries a plain-language hint', () => {
  const cases: { name: string; subKind: string; target: WatchdogScanInput }[] = [
    {
      name: 'stale binding',
      subKind: 'stale_binding',
      target: input({
        chats: [
          { id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE },
          { id: 'chat-gone', title: '旧任务', closed: true },
        ],
        sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
        bindings: [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-gone', subject: '旧任务' }],
      }),
    },
    {
      name: 'downstream needs-you',
      subKind: 'downstream_needs_you',
      target: input({
        sessions: [
          session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', itemStatuses: ['needs_you'], itemTitles: ['要不要合并'] }),
        ],
      }),
    },
    {
      name: 'orphan downstream chat',
      subKind: 'orphan_downstream_chat',
      target: input({
        sessions: [
          session({
            chatId: 'chat-pm',
            botId: 'bot-pm',
            botName: 'PM',
            rootClosed: true,
            itemStatuses: ['planned'],
            itemTitles: ['保活'],
          }),
        ],
      }),
    },
    {
      name: 'un-relayed reply',
      subKind: 'reply_arrived_unrelayed',
      target: input({
        sessions: rootAndPm(),
        chats: [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR }],
        inbox: [
          {
            id: 'reply-1',
            from_handle: 'orca_session_id:chat-pm',
            to_handle: 'orca_session_id:chat-root',
            type: 'reply',
            subject: '完成了调研',
            read: 0,
            created_at: new Date(NOW - 10 * MINUTE).toISOString(),
          },
        ],
      }),
    },
    {
      name: 'quota resume overdue',
      subKind: 'quota_resume_overdue',
      target: input({ inbox: [quotaInbox(NOW - 10 * MINUTE)], workers: [failedWorker] }),
    },
  ]
  for (const { name, subKind, target } of cases) {
    const alert = bySubKind(scan(target), subKind)[0]
    assert.ok(alert, `${name} 应当产出 ${subKind} 告警`)
    assert.equal(
      typeof alert.humanHint === 'string' && alert.humanHint.trim().length > 0,
      true,
      `${name} 缺少一句人话 humanHint`,
    )
    assert.doesNotMatch(alert.humanHint ?? '', /undefined|null/)
  }

  // The red-line quota branch (a worker whose liveness nobody can verify) carries its own wording.
  const redLine = bySubKind(
    scan(
      input({
        inbox: [quotaInbox(NOW - 10 * MINUTE)],
        workers: [{ ...failedWorker, liveness: 'unverifiable' }],
      }),
    ),
    'quota_resume_overdue',
  )[0]
  assert.ok(redLine)
  assert.equal(redLine.remediationMode, 'escalate_only')
  assert.match(redLine.humanHint ?? '', /插件不会自动重派/)
})

test('a deleted ghost or a confirmed non-Git folder is never reported as an orphan worktree', () => {
  const ghost = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': { ...cleanProbe('/repo/.worktrees/old'), isRepo: false, missing: true } },
  })
  assert.deepEqual(bySubKind(scan(ghost), 'orphan_worktree'), [], 'a ghost deleted from disk is not an orphan')

  const nonGit = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': { ...cleanProbe('/repo/.worktrees/old'), isRepo: false } },
  })
  assert.deepEqual(bySubKind(scan(nonGit), 'orphan_worktree'), [], 'a confirmed non-Git folder is not「无上游分支」')
})

/* ------------------------------------------------------------------ 0.5.11: settled downstream */

test('a settled downstream chat is never a leftover, whatever Orca reports for closed', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        rootReclaimed: true,
        itemsKnown: true,
        itemStatuses: [],
        itemTitles: [],
        activeWorkerCount: 0,
        hasWorkingAgent: false,
        closed: false,
      }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
})

test('an unknown item list is never read as zero open items', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootReclaimed: true,
        itemsKnown: false,
        itemStatuses: [],
      }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
})

test('a downstream chat with a working agent is busy, not a leftover', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
        hasWorkingAgent: true,
      }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_downstream_chat'), [])
})

test('a real leftover is routed straight to its downstream bot, never to a closed root chat', () => {
  const target = input({
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR, closed: true },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.targetChatId, 'chat-pm')
  assert.equal(alerts[0]?.routingBotName, 'PM', 'one hop to the bot that owns the open item')
  assert.equal(alerts[0]?.routingChatId, 'chat-pm')
  assert.equal(alerts[0]?.escalateChatId, undefined, 'a closed root is never an escalation target')

  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  const handoff = plan.actions.find((action) => action.kind === 'send_handoff')
  if (handoff?.kind !== 'send_handoff') return assert.fail('expected one cleanup handoff')
  assert.equal(handoff.bot, 'PM')
  assert.equal(handoff.chat, 'chat-pm')
})

test('an open root chat stays the escalation target while the cleanup goes downstream', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.equal(alerts[0]?.routingChatId, 'chat-pm')
  assert.equal(alerts[0]?.escalateChatId, 'chat-root', 'an open root chat is a valid escalation target')
})

test('collect derives itemsKnown and hasWorkingAgent from the probes it already has', () => {
  const node = (patch: Partial<SessionNode> & { chatId: string }): SessionNode => ({
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - HOUR,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node({
    chatId: 'chat-pm',
    items: [
      { uid: 'i1', title: '已完成', status: 'done' },
      { uid: 'i2', title: '已中止', status: 'canceled' },
      { uid: 'i3', title: '已取消', status: 'cancelled' },
    ] as SessionNode['items'],
  })
  const tree: SessionRelationTree = { root, nodes: [root, child], driftAlerts: [], generatedAt: NOW }
  const collect = (patch: { unknownItemBots?: Set<string>; agents?: RawAgent[] }) =>
    collectWatchdogInput({
      orchestratorBot: 'Orch',
      bots: [{ id: 'bot-orch', name: 'Orch' }],
      chatsByBot: { 'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE }] },
      worktrees: [],
      workers: [],
      workerDetails: {},
      agents: patch.agents ?? [],
      inbox: [],
      bindings: [],
      gitProbes: {},
      trees: [tree],
      cards: [],
      unknownItemBots: patch.unknownItemBots,
    })
  const found = collect({}).sessions.find((entry) => entry.chatId === 'chat-pm')
  assert.equal(found?.itemsKnown, true)
  assert.equal(found?.hasWorkingAgent, false)
  assert.deepEqual(found?.itemStatuses, [], 'done, canceled and cancelled are all finished')
  const unknown = collect({ unknownItemBots: new Set(['bot-pm']) }).sessions.find(
    (entry) => entry.chatId === 'chat-pm',
  )
  assert.equal(unknown?.itemsKnown, false, 'a failed bot item list makes the item state unknown')
  const busy = collect({
    agents: [{ orcaSessionId: 'chat-pm', state: 'working' }],
  }).sessions.find((entry) => entry.chatId === 'chat-pm')
  assert.equal(busy?.hasWorkingAgent, true)
})

/* ------------------------------------------------------------------ 0.5.11: rule self-consistency */

test('a released binding never asks the orchestrator to unbind it again', () => {
  const target = input({
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE },
      { id: 'chat-gone', title: '旧任务', closed: true },
    ],
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    bindings: [{ sessionId: 'chat-root', status: 'released', targetChatId: 'chat-gone', subject: '旧任务' }],
  })
  assert.deepEqual(bySubKind(scan(target), 'stale_binding'), [])
})

test('a stale binding whose owner chat is closed is never routed into that closed chat', () => {
  const target = input({
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE, closed: true },
      { id: 'chat-gone', title: '旧任务', closed: true },
    ],
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    bindings: [{ sessionId: 'chat-root', status: 'waiting_bot', targetChatId: 'chat-gone' }],
  })
  const alerts = bySubKind(scan(target), 'stale_binding')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.routingChatId, undefined, 'a closed chat is never a routing target')
  // A-class: the stale binding is released straight from plugin storage, never mailed anywhere,
  // even when the owner chat is closed and no orchestrator home is known.
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.equal(plan.actions.filter((action) => action.kind === 'send_handoff').length, 0)
  assert.equal(plan.actions.filter((action) => action.kind === 'notify').length, 0)
  const release = plan.actions.find((action) => action.kind === 'release_binding')
  assert.ok(release && release.kind === 'release_binding')
  if (release?.kind !== 'release_binding') return
  assert.equal(release.targetChatId, 'chat-gone')
  assert.equal(plan.alerts[0]?.status, 'auto_dispatched')
})

test('an in-progress item with a working agent of its own is not a ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        hasWorkingAgent: true,
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'ghost_in_progress'), [])
})

test('an in-progress item whose linked worktree agent is working is not a ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
    worktrees: [
      {
        worktreeId: 'wt-pm',
        path: '/repo/.worktrees/pm',
        repo: 'repo',
        agents: [{ parentPaneKey: 'structured-agent-session-chat-pm:term-1', state: 'working' }],
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'ghost_in_progress'), [])
})

test('an in-progress item whose linked worktree agent moved a minute ago is not a ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
    worktrees: [
      {
        worktreeId: 'wt-pm',
        path: '/repo/.worktrees/pm',
        repo: 'repo',
        agents: [
          {
            parentPaneKey: 'structured-agent-session-chat-pm:term-1',
            state: 'idle',
            updatedAt: NOW - MINUTE,
          },
        ],
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'ghost_in_progress'), [])
})

test('an in-progress item whose own agent row moved a minute ago is not a ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
    agents: [{ orcaSessionId: 'chat-pm', state: 'idle', updatedAt: NOW - MINUTE }],
  })
  assert.deepEqual(bySubKind(scan(target), 'ghost_in_progress'), [])
})

test('a reply to a reclaimed root card is never chased', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch', rootReclaimed: true }),
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root' }),
    ],
    inbox: [
      {
        id: 'reply-late',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-root',
        type: 'reply',
        read: 0,
        created_at: new Date(NOW - 10 * MINUTE).toISOString(),
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'reply_arrived_unrelayed'), [])
})

test('a quota resume whose root task already closed is history, not a finding', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE)],
    workers: [failedWorker],
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch', closed: true }),
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root' }),
    ],
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR }],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

/* ------------------------------------------------------------------ 0.5.11: reused terminals */

const reusedDetail = (patch: Partial<NonNullable<RawWorkerShow['dispatch']>> = {}, extra: Partial<RawWorkerShow> = {}): RawWorkerShow => ({
  worker: { effects: [{ kind: 'terminal', id: 'structworker_1', action: 'reused' }] },
  dispatch: {
    processIncarnation: 'structured:chat-pm',
    assigneePaneKey: 'structured-agent-session-chat-pm:term-1',
    ...patch,
  },
  ...extra,
})

test('a reused terminal is traced to its session through the process incarnation', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_follow', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: { ctx_follow: reusedDetail({ assigneePaneKey: null }) },
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 50 * MINUTE }],
    agents: [{ orcaSessionId: 'chat-pm', state: 'working', updatedAt: NOW - 10_000 }],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [])
})

test('a reused terminal is traced through its assignee pane key when no incarnation is reported', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_follow', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: { ctx_follow: reusedDetail({ processIncarnation: null }) },
    agents: [
      {
        orcaSessionId: 'chat-other',
        paneKey: 'structured-agent-session-chat-pm:term-1',
        state: 'working',
        updatedAt: NOW - 10_000,
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [])
})

test('a reused terminal whose heartbeat or projection is fresh is not stalled', () => {
  const variants: Partial<RawWorkerShow>[] = [
    { dispatch: { ...reusedDetail().dispatch, lastHeartbeatAt: NOW - MINUTE } },
    { dispatch: { ...reusedDetail().dispatch, progressUpdatedAt: NOW - 2 * MINUTE } },
    { projection: { evidence: { lastObservedAt: NOW - 3 * MINUTE } } },
    { projection: { liveness: { verdict: 'live', observedAt: NOW - 4 * MINUTE } } },
  ]
  for (const extra of variants) {
    const target = input({
      workers: [
        { dispatchId: 'ctx_follow', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
      ],
      workerDetails: { ctx_follow: { ...reusedDetail(), ...extra } },
    })
    assert.deepEqual(
      bySubKind(scan(target), 'stalled_worker'),
      [],
      `a fresh activity stamp keeps the worker out of the red line: ${JSON.stringify(extra)}`,
    )
  }
})

test('a reused terminal with no activity evidence at all is still a real stall', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_follow', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: { ctx_follow: reusedDetail() },
  })
  const alerts = bySubKind(scan(target), 'stalled_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.targetChatId, 'chat-pm')
})

/* ------------------------------------------------------------------ 0.5.11: debounce and hints */

const redLine = (patch: Partial<WatchdogAlert>): WatchdogAlert =>
  viewAlert({
    kind: 'worker_stalled_or_orphan',
    severity: 'critical',
    remediationMode: 'escalate_only',
    ...patch,
  })

test('a ghost red line needs two real cycles before it escalates', () => {
  const ghost = redLine({
    id: 'orphan_chat_or_item:ghost_in_progress:chat-pm',
    subKind: 'ghost_in_progress',
    title: '假忙 Item：PM',
    detail: '会话 chat-pm 的 Item 处于 in_progress 但没有活跃 Worker',
  })
  const orchestrator = { botName: 'Orch', chatId: null }
  const first = planWatchdogActions({ now: NOW, alerts: [ghost], state: {}, autoDispatch: true, orchestrator })
  assert.deepEqual(first.actions, [], 'the first cycle only records the finding')
  assert.equal(first.alerts[0]?.status, 'open')
  assert.equal(first.state[ghost.id]?.seenCycles, 1)

  const second = planWatchdogActions({
    now: NOW + 5 * MINUTE,
    alerts: [ghost],
    state: first.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(second.actions.filter((action) => action.kind === 'send_handoff').length, 1)
  assert.equal(second.alerts[0]?.status, 'escalated')
})

test('a stalled worker red line needs two real cycles before it escalates', () => {
  const stalled = redLine({
    id: 'worker_stalled_or_orphan:ctx_stuck',
    subKind: 'stalled_worker',
    title: 'Worker 疑似僵死：ctx_stuck',
    detail: 'dispatch ctx_stuck 仍为 working，但已 40 分钟没有输出',
    dispatchId: 'ctx_stuck',
  })
  const orchestrator = { botName: 'Orch', chatId: null }
  const first = planWatchdogActions({ now: NOW, alerts: [stalled], state: {}, autoDispatch: true, orchestrator })
  assert.deepEqual(first.actions, [])
  assert.equal(first.alerts[0]?.status, 'open')

  // A 15s refresh re-applies the persisted history and never reaches the planner at all, so the
  // cycle count stays where it was (and the drawer keeps showing the finding for a person).
  const refreshed = applyWatchdogState(first.alerts, first.state, NOW + 30_000)
  assert.equal(first.state[stalled.id]?.seenCycles, 1)

  const second = planWatchdogActions({
    now: NOW + 5 * MINUTE,
    alerts: refreshed,
    state: first.state,
    autoDispatch: true,
    orchestrator,
  })
  assert.equal(second.actions.filter((action) => action.kind === 'send_handoff').length, 1)
  assert.equal(second.alerts[0]?.status, 'escalated')
})

test('every watchdog nudge and escalation tells the bot not to reply', () => {
  const handoffPlan = planWatchdogActions({
    now: NOW,
    alerts: alertsOf(orphanInput()),
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  const handoff = handoffPlan.actions.find((action) => action.kind === 'send_handoff')
  if (handoff?.kind !== 'send_handoff') return assert.fail('expected one watchdog handoff')
  assert.ok(handoff.body.includes(NO_REPLY_HINT), 'the nudge carries the no-reply hint')

  const escalationPlan = planWatchdogActions({
    now: NOW,
    alerts: [redLine({ id: 'worker_stalled_or_orphan:ctx_x', subKind: 'unverifiable_worker', dispatchId: 'ctx_x', title: 'Worker 存活未知：ctx_x', detail: '红线' })],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  const escalation = escalationPlan.actions.find((action) => action.kind === 'send_handoff')
  if (escalation?.kind !== 'send_handoff') return assert.fail('expected one escalation handoff')
  assert.ok(escalation.body.includes(NO_REPLY_HINT), 'the escalation carries the no-reply hint')
})

test('a person pressing retry is not held back by the two-cycle debounce', () => {
  const ghost = redLine({
    id: 'orphan_chat_or_item:ghost_in_progress:chat-pm',
    subKind: 'ghost_in_progress',
    title: '假忙 Item：PM',
    detail: '会话 chat-pm 的 Item 处于 in_progress 但没有活跃 Worker',
  })
  const first = planWatchdogActions({
    now: NOW,
    alerts: [ghost],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.deepEqual(first.actions, [], 'the first real cycle still only records it')
  const manual = planWatchdogActions({
    now: NOW + MINUTE,
    alerts: [ghost],
    state: first.state,
    autoDispatch: true,
    countCycle: false,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.equal(manual.actions.filter((action) => action.kind === 'send_handoff').length, 1, 'an explicit retry acts now')
  assert.equal(manual.alerts[0]?.status, 'escalated')
})

/* --------------------------------------------------- 0.5.11 round 2: closed-root worker routing */

test('a worker alert under a closed root chat never escalates into that closed chat', () => {
  const cases: { subKind: string; worker: RawWorker }[] = [
    {
      subKind: 'stalled_worker',
      worker: { dispatchId: 'ctx_stuck', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    },
    {
      subKind: 'unverifiable_worker',
      worker: { dispatchId: 'ctx_stuck', state: 'working', liveness: 'unverifiable', startedAt: NOW - MINUTE },
    },
    {
      subKind: 'reclaimable_worker',
      worker: {
        dispatchId: 'ctx_stuck',
        state: 'succeeded',
        liveness: 'exited',
        terminalState: 'reclaimable',
        startedAt: NOW - MINUTE,
      },
    },
  ]
  for (const { subKind, worker } of cases) {
    const target = input({
      chats: [
        { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR, closed: true },
        { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
      ],
      sessions: [
        session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch', closed: true }),
        session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root' }),
      ],
      workers: [worker],
      workerDetails: { ctx_stuck: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    })
    const alerts = bySubKind(scan(target), subKind)
    assert.equal(alerts.length, 1, `${subKind} is still reported`)
    assert.equal(alerts[0]?.escalateChatId, undefined, `${subKind} must not target the closed root chat`)
  }
})

/* --------------------------------------------------- 0.5.11 round 2: reused terminal session id */

test('a non-structured process incarnation never becomes a session id and falls back to the pane key', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_pty', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: {
      ctx_pty: {
        worker: { effects: [{ kind: 'terminal', id: 'structworker_2', action: 'reused' }] },
        dispatch: {
          processIncarnation: 'pty:12345',
          assigneePaneKey: 'structured-agent-session-chat-pm:term-1',
        },
      },
    },
    agents: [{ orcaSessionId: 'chat-pm', state: 'working', updatedAt: NOW - 10_000 }],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [], 'the pane key still finds the live session')

  const polluted = input({
    workers: [
      { dispatchId: 'ctx_pty', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: {
      ctx_pty: {
        worker: { effects: [{ kind: 'terminal', id: 'structworker_2', action: 'reused' }] },
        dispatch: { processIncarnation: 'pty:12345' },
      },
    },
  })
  const alerts = bySubKind(scan(polluted), 'stalled_worker')
  assert.equal(alerts.length, 1, 'a worker with no session evidence is still a stall')
  assert.equal(alerts[0]?.targetChatId, undefined, 'a pty incarnation is never a chat id')
})

/* --------------------------------------------------- 0.5.11 round 2: shared worktree evidence */

test('a working agent of another session in the main worktree never hides a real ghost', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        lastActivityAt: NOW - 40 * MINUTE,
        workspacePaths: ['/repo'],
      }),
    ],
    worktrees: [
      {
        worktreeId: 'wt-main',
        path: '/repo',
        repo: 'repo',
        isMainWorktree: true,
        agents: [{ orcaSessionId: 'chat-other', state: 'working', updatedAt: NOW - MINUTE }],
      },
    ],
    agents: [{ orcaSessionId: 'chat-other', state: 'working', worktreeId: 'wt-main', updatedAt: NOW - MINUTE }],
  })
  const alerts = bySubKind(scan(target), 'ghost_in_progress')
  assert.equal(alerts.length, 1, 'another session busy in the main worktree is not this session activity')
})

test('a shared worktree counts only this session agents, never another session working agent', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
    worktrees: [
      {
        worktreeId: 'wt-shared',
        path: '/repo/.worktrees/shared',
        repo: 'repo',
        agents: [
          {
            orcaSessionId: 'chat-pm',
            parentPaneKey: 'structured-agent-session-chat-pm:term-1',
            state: 'exited',
            updatedAt: NOW - 30 * MINUTE,
          },
          { orcaSessionId: 'chat-other', state: 'working', updatedAt: NOW - MINUTE },
        ],
      },
    ],
    agents: [{ orcaSessionId: 'chat-other', state: 'working', worktreeId: 'wt-shared', updatedAt: NOW - MINUTE }],
  })
  const alerts = bySubKind(scan(target), 'ghost_in_progress')
  assert.equal(alerts.length, 1, 'the exited own agent is not busy evidence')
})

test('a parent pane key matches case-insensitively', () => {
  const target = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['in_progress'],
        itemTitles: ['写代码'],
        lastActivityAt: NOW - 40 * MINUTE,
      }),
    ],
    worktrees: [
      {
        worktreeId: 'wt-child',
        path: '/repo/.worktrees/child',
        repo: 'repo',
        agents: [{ parentPaneKey: 'STRUCTURED-AGENT-SESSION-Chat-PM:term-1', state: 'working' }],
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'ghost_in_progress'), [])
})

/* --------------------------------------------------- 0.5.11 round 2: timestamps */

test('a reused terminal whose projection stage was observed recently is not stalled', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_follow', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE },
    ],
    workerDetails: {
      ctx_follow: {
        ...reusedDetail(),
        projection: { stage: { activity: 'generating', observedAt: NOW - 2 * MINUTE } },
      },
    },
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [])
})

test('a zero timestamp is never read as epoch activity', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_follow', state: 'working', liveness: 'live' },
    ],
    workerDetails: {
      ctx_follow: {
        worker: { effects: [{ kind: 'terminal', id: 'structworker_3', action: 'reused' }] },
        dispatch: { processIncarnation: 'structured:chat-pm', lastHeartbeatAt: 0, progressUpdatedAt: 0 },
        projection: { evidence: { lastObservedAt: 0 }, liveness: { observedAt: 0 } },
      },
    },
    chats: [{ id: 'chat-pm', title: '执行任务' }],
  })
  assert.deepEqual(bySubKind(scan(target), 'stalled_worker'), [], 'zero is「unknown」, not 1970')
})

/* --------------------------------------------------- 0.5.11 round 2: quota root guards */

test('a quota resume whose downstream root is closed is history', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE)],
    workers: [failedWorker],
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    sessions: [
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootClosed: true }),
    ],
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR }],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('a quota resume whose coordinator chat is closed and has no tree is history', () => {
  const target = input({
    inbox: [quotaInbox(NOW - 10 * MINUTE)],
    workers: [failedWorker],
    workerDetails: {},
    orchestratorChatIds: ['chat-root'],
    chats: [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR, closed: true }],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

/* ------------------------------------------------------------------ Issue #8 Step 1B */

function abandonedResidualWorker(patch: Partial<RawWorker> = {}): RawWorker {
  return {
    dispatchId: 'ctx_old',
    state: 'abandoned',
    liveness: 'unverifiable',
    terminalState: 'retained',
    retainedReason: 'identity_unproven',
    workspace: 'wt-1::/repo/.worktrees/old',
    startedAt: NOW - 3 * HOUR,
    ...patch,
  }
}

/* ---------------------------------------------------------------- 1A */

test('1A: an abandoned retained(identity_unproven) worker with no active agent is silent and does not hold its worktree', () => {
  const target = input({
    workers: [abandonedResidualWorker()],
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': cleanProbe('/repo/.worktrees/old') },
  })
  const worker = target.workers[0]!
  assert.equal(isHarmlessAbandonedResidual(target, worker, undefined), true)
  assert.deepEqual(bySubKind(scan(target), 'unverifiable_worker'), [])
  const orphans = bySubKind(scan(target), 'orphan_worktree')
  assert.equal(orphans.length, 1, 'a harmless residual must not block its worktree from the orphan list')
  assert.equal(orphans[0]?.severity, 'info')
})

test('1A: an abandoned residual whose worktree still has a working agent is not silent', () => {
  const target = input({
    workers: [abandonedResidualWorker()],
    worktrees: [worktree({ agents: [{ orcaSessionId: 'chat-old', state: 'working' }] })],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
  })
  assert.equal(isHarmlessAbandonedResidual(target, target.workers[0]!, undefined), false)
  const alerts = bySubKind(scan(target), 'unverifiable_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
})

test('1A: a non-abandoned unverifiable worker and any release_unknown stay red lines', () => {
  const nonAbandoned = input({
    workers: [abandonedResidualWorker({ state: 'working', startedAt: NOW - MINUTE })],
  })
  assert.equal(bySubKind(scan(nonAbandoned), 'unverifiable_worker').length, 1)
  const releaseUnknown = input({
    workers: [abandonedResidualWorker({ terminalState: 'release_unknown' })],
  })
  const alerts = bySubKind(scan(releaseUnknown), 'unverifiable_worker')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'critical')
})

test('1A: projection attention.requiresAction=false also proves an abandoned retained residual is harmless', () => {
  const viaWorkerProjection = input({
    workers: [abandonedResidualWorker({ retainedReason: null, projection: { attention: { requiresAction: false } } })],
  })
  assert.equal(
    isHarmlessAbandonedResidual(viaWorkerProjection, viaWorkerProjection.workers[0]!, undefined),
    true,
  )
  assert.deepEqual(bySubKind(scan(viaWorkerProjection), 'unverifiable_worker'), [])

  const viaDetail = input({
    workers: [abandonedResidualWorker({ retainedReason: null })],
    workerDetails: {
      ctx_old: { projection: { attention: { requiresAction: false } } } as unknown as RawWorkerShow,
    },
  })
  assert.equal(
    isHarmlessAbandonedResidual(viaDetail, viaDetail.workers[0]!, viaDetail.workerDetails.ctx_old),
    true,
  )
})

test('1A: worker-list projection handed_on / transferred suppresses without a worker-show detail', () => {
  for (const projection of [{ liveness: { reason: 'handed_on' } }, { resource: { state: 'transferred' } }]) {
    const target = input({
      workers: [{ dispatchId: 'ctx_h', state: 'succeeded', liveness: 'unverifiable', projection }],
    })
    assert.deepEqual(bySubKind(scan(target), 'unverifiable_worker'), [])
  }
})

/* ---------------------------------------------------------------- 2B */

test('2B: a helper whose real startedAt comes from dispatchedAt clears the quota alert', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [
      failedWorker,
      {
        dispatchId: 'ctx_next',
        taskId: 'task_1',
        state: 'working',
        liveness: 'live',
        dispatchedAt: new Date(resumeAt + MINUTE).toISOString(),
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('2B: item link startedAt + dispatchOwners start time counts as a real helper start', () => {
  const resumeAt = NOW - 10 * MINUTE
  const items: RawItem[] = [
    {
      uid: 'i1',
      title: '任务',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [
        { kind: 'dispatch', ref: 'ctx_pm', startedAt: resumeAt - 5 * MINUTE },
        { kind: 'dispatch', ref: 'ctx_next', startedAt: resumeAt + MINUTE },
      ],
    },
  ]
  const owners: Record<string, WatchdogDispatchOwner> = {
    ctx_next: {
      dispatchId: 'ctx_next',
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      chatOpen: true,
      rootChatId: 'chat-root',
      startedAt: resumeAt + MINUTE,
    },
  }
  const target = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [failedWorker, { dispatchId: 'ctx_next', taskId: 'task_2', state: 'working', liveness: 'live' }],
    itemsByBot: { 'bot-pm': items },
    dispatchOwners: owners,
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR }],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('2B: explicit retryOf / handedOnTo chains clear the quota alert', () => {
  const resumeAt = NOW - 10 * MINUTE
  const retry = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [failedWorker, { dispatchId: 'ctx_next', taskId: 'task_9', state: 'working', liveness: 'live' }],
    workerDetails: { ctx_next: { dispatch: { retryOfDispatchId: 'ctx_pm' } } },
  })
  assert.deepEqual(bySubKind(scan(retry), 'quota_resume_overdue'), [])
  const handed = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [failedWorker],
    workerDetails: { ctx_pm: { handedOnTo: 'ctx_next' } },
  })
  assert.deepEqual(bySubKind(scan(handed), 'quota_resume_overdue'), [])
})

test('2B: a closed owning item or a later helper on the same item / task clears the quota alert', () => {
  const resumeAt = NOW - 10 * MINUTE
  const closedItem: RawItem = {
    uid: 'i1',
    title: '任务',
    status: 'done',
    chat: { id: 'chat-pm' },
    links: [{ kind: 'dispatch', ref: 'ctx_pm', startedAt: resumeAt - HOUR }],
  }
  const closed = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [failedWorker],
    itemsByBot: { 'bot-pm': [closedItem] },
  })
  assert.deepEqual(bySubKind(scan(closed), 'quota_resume_overdue'), [])

  const openItem: RawItem = {
    uid: 'i2',
    title: '任务',
    status: 'in_progress',
    chat: { id: 'chat-pm' },
    links: [
      { kind: 'dispatch', ref: 'ctx_pm' },
      { kind: 'dispatch', ref: 'ctx_next' },
    ],
  }
  const takenOver = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [
      failedWorker,
      { dispatchId: 'ctx_next', taskId: 'task_2', state: 'succeeded', liveness: 'exited', startedAt: resumeAt + MINUTE },
    ],
    itemsByBot: { 'bot-pm': [openItem] },
  })
  assert.deepEqual(bySubKind(scan(takenOver), 'quota_resume_overdue'), [])

  const sameTask = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [
      failedWorker,
      { dispatchId: 'ctx_next', taskId: 'task_1', state: 'succeeded', liveness: 'exited', startedAt: resumeAt + MINUTE },
    ],
  })
  assert.deepEqual(bySubKind(scan(sameTask), 'quota_resume_overdue'), [])
})

test('2B: a to_handle=run:<id> quota mail resolves its coordinator and sees a reply in a deeper subtree', () => {
  const resumeAt = NOW - 10 * MINUTE
  const owners: Record<string, WatchdogDispatchOwner> = {
    ctx_pm: {
      dispatchId: 'ctx_pm',
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      chatOpen: true,
      rootChatId: 'chat-root',
    },
  }
  const target = input({
    inbox: [
      quotaInbox(resumeAt, { to_handle: 'run:run-123' }),
      {
        id: 'msg-reply',
        from_handle: 'orca_session_id:chat-pm',
        to_handle: 'orca_session_id:chat-sub',
        type: 'reply',
        subject: '续跑完成',
        body: '已处理 ctx_pm',
        created_at: new Date(resumeAt + 2 * MINUTE).toISOString(),
      },
    ],
    workers: [failedWorker],
    dispatchOwners: owners,
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root', depth: 1, parentChatId: 'chat-root' }),
      session({ chatId: 'chat-sub', botId: 'bot-sub', botName: 'Sub', rootChatId: 'chat-root', depth: 2, parentChatId: 'chat-pm' }),
    ],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-sub', title: '子任务', lastActivityAt: NOW - HOUR },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('2B: same-run later helper downgrades to a drawer-only info card with coveringDispatchId', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [quotaInbox(resumeAt, { run_id: 'run-1' })],
    workers: [
      { ...failedWorker, runId: 'run-1', workspace: 'wt::/repo/a' },
      {
        dispatchId: 'ctx_next',
        taskId: 'task_2',
        state: 'working',
        liveness: 'live',
        runId: 'run-1',
        startedAt: resumeAt + MINUTE,
        workspace: 'wt::/repo/a',
      },
    ],
  })
  const alerts = bySubKind(scan(target), 'quota_resume_overdue')
  assert.equal(alerts.length, 1)
  const alert = alerts[0]!
  assert.equal(alert.severity, 'info')
  assert.equal(alert.remediationMode, 'drawer_only')
  assert.equal(alert.coveringDispatchId, 'ctx_next')
  assert.match(alert.detail, /同任务树已有后续运行\/成功助手（ctx_next）/)
  assert.match(alert.humanHint ?? '', /已暂停自动催办/)
})

test('2B: a weak-evidence info card expires once the covering activity is older than the window', () => {
  const resumeAt = NOW - 30 * HOUR
  const target = input({
    inbox: [quotaInbox(resumeAt, { run_id: 'run-1' })],
    workers: [
      { ...failedWorker, runId: 'run-1', startedAt: resumeAt - HOUR },
      {
        dispatchId: 'ctx_next',
        taskId: 'task_2',
        state: 'working',
        liveness: 'live',
        runId: 'run-1',
        startedAt: resumeAt + MINUTE,
      },
    ],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

test('2B: weak evidence prefers a helper in the same normalized workspace (Windows paths fold)', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [quotaInbox(resumeAt, { run_id: 'run-1' })],
    workers: [
      { ...failedWorker, runId: 'run-1', workspace: 'wt::D:\\Repo\\A' },
      {
        dispatchId: 'ctx_other',
        taskId: 'task_2',
        state: 'working',
        liveness: 'live',
        runId: 'run-1',
        startedAt: resumeAt + 5 * MINUTE,
        workspace: 'wt::/repo/other',
      },
      {
        dispatchId: 'ctx_same',
        taskId: 'task_3',
        state: 'working',
        liveness: 'live',
        runId: 'run-1',
        startedAt: resumeAt + MINUTE,
        workspace: 'wt::d:/repo/a',
      },
    ],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.equal(alert?.severity, 'info')
  assert.equal(alert?.coveringDispatchId, 'ctx_same')
})

test('2B: released + requiresAction=false alone never clears or downgrades an overdue quota resume', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [quotaInbox(resumeAt, { body: quotaBody(resumeAt, { dispatchId: 'ctx_rel' }) })],
    workers: [
      {
        dispatchId: 'ctx_rel',
        taskId: 'task_9',
        state: 'failed',
        liveness: 'live',
        terminalState: 'released',
        projection: { attention: { requiresAction: false } },
        startedAt: NOW - 2 * HOUR,
      },
    ],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.severity, 'critical')
  assert.equal(alert.remediationMode, 'auto_orchestrator_resume')
})

test('2B: an inbox quota escalation older than the lookback window is ignored', () => {
  const resumeAt = NOW - 100 * HOUR
  const target = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [{ ...failedWorker, startedAt: resumeAt - HOUR }],
  })
  assert.deepEqual(bySubKind(scan(target), 'quota_resume_overdue'), [])
})

/* ---------------------------------------------------------------- 3A */

test('3A: a run:<id> quota mail routes to the executor Bot sub-session and never sets targetChatId to run:', () => {
  const resumeAt = NOW - 10 * MINUTE
  const owners: Record<string, WatchdogDispatchOwner> = {
    ctx_pm: {
      dispatchId: 'ctx_pm',
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      chatOpen: true,
      rootChatId: 'chat-root',
    },
  }
  const target = input({
    inbox: [quotaInbox(resumeAt, { to_handle: 'run:run-123' })],
    workers: [failedWorker],
    dispatchOwners: owners,
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootChatId: 'chat-root' }),
    ],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.routingBotName, 'PM')
  assert.equal(alert.routingChatId, 'chat-pm')
  assert.equal(alert.escalateChatId, 'chat-root')
  assert.equal(alert.targetChatId?.startsWith('run:'), false)
  assert.equal(alert.targetChatId, 'chat-pm')
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  const handoff = plan.actions.find((action) => action.kind === 'send_handoff')
  if (handoff?.kind !== 'send_handoff') return assert.fail('expected one routed handoff')
  assert.equal(handoff.bot, 'PM')
  assert.equal(handoff.chat, 'chat-pm')
})

test('3A: dispatchOwners for a same-run sibling dispatch supplies the routing', () => {
  const resumeAt = NOW - 10 * MINUTE
  const owners: Record<string, WatchdogDispatchOwner> = {
    ctx_sib: {
      dispatchId: 'ctx_sib',
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      chatOpen: true,
      rootChatId: 'chat-root',
    },
  }
  const target = input({
    inbox: [quotaInbox(resumeAt)],
    workers: [
      { ...failedWorker, runId: 'run-9' },
      {
        dispatchId: 'ctx_sib',
        taskId: 'task_9',
        state: 'succeeded',
        liveness: 'exited',
        startedAt: NOW - 3 * HOUR,
        runId: 'run-9',
      },
    ],
    dispatchOwners: owners,
    chats: [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR }],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.routingBotName, 'PM')
  assert.equal(alert.routingChatId, 'chat-pm')
})

test('3A: execution-layer alerts with no executor routing stay open and never mail the orchestrator home', () => {
  const unrouted = viewAlert({
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-pm',
    routingBotName: undefined,
    routingChatId: undefined,
  })
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [unrouted],
    state: {},
    autoDispatch: true,
    autoDelegate: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(plan.actions, [])
  assert.equal(plan.alerts[0]?.status, 'open')
  assert.equal(plan.alerts[0]?.attempts, 0)
  assert.ok((plan.alerts[0]?.routingFallbackReason ?? '').length > 0)
  assert.match(plan.alerts[0]?.humanHint ?? '', /手动点击交由编排 Bot 新建对话转派/)

  const orchestratorOnly = viewAlert({
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-x',
    routingBotName: 'Orch',
    routingChatId: 'chat-orch-home',
  })
  const state: WatchdogState = {
    [orchestratorOnly.id]: {
      signature: watchdogSignature(orchestratorOnly),
      attempts: 2,
      lastDispatchedAt: NOW - 40 * MINUTE,
      seenCycles: 3,
    },
  }
  const blocked = planWatchdogActions({
    now: NOW,
    alerts: [orchestratorOnly],
    state,
    autoDispatch: true,
    autoDelegate: true,
    countCycle: false,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(blocked.actions, [])
  assert.equal(blocked.alerts[0]?.status, 'open')
  assert.equal(blocked.alerts[0]?.attempts, 2)
  assert.match(blocked.alerts[0]?.routingFallbackReason ?? '', /零执行编排 Bot/)
})

test('3A: orchestration-layer autonomy with no root chat never naked-mails the orchestrator home', () => {
  // A B-class leftover cleanup (not the A-class autoClose) is execution-layer and needs a real
  // executor Bot sub-session; with no routing chat it must stay open and never mail the home chat.
  const alert = viewAlert({
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-pm',
    subKind: 'orphan_downstream_chat',
    remediationMode: 'auto_orchestrator_cleanup',
    routingChatId: undefined,
  })
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
  })
  assert.deepEqual(plan.actions, [])
  assert.equal(plan.alerts[0]?.status, 'open')
  assert.equal(plan.alerts[0]?.attempts, 0)
  assert.ok((plan.alerts[0]?.routingFallbackReason ?? '').length > 0)
})

test('3A: info / drawer_only alerts never nudge, delegate, escalate, notify or trip the breaker', () => {
  const cases = [
    viewAlert({ id: 'info-1', severity: 'info', remediationMode: 'drawer_only' }),
    viewAlert({ id: 'info-2', severity: 'warning', remediationMode: 'drawer_only' }),
    viewAlert({ id: 'info-3', severity: 'info', remediationMode: 'auto_orchestrator_cleanup' }),
  ]
  for (const alert of cases) {
    const state: WatchdogState = {
      [alert.id]: {
        signature: watchdogSignature(alert),
        attempts: 2,
        lastDispatchedAt: NOW - 40 * MINUTE,
        seenCycles: 5,
      },
    }
    const plan = planWatchdogActions({
      now: NOW,
      alerts: [alert],
      state,
      autoDispatch: true,
      autoDelegate: true,
      orchestrator: { botName: 'Orch', chatId: 'chat-orch-home' },
    })
    assert.deepEqual(plan.actions, [], `${alert.id} must produce no actions`)
    assert.equal(plan.alerts[0]?.status, 'open')
    assert.equal(plan.alerts[0]?.attempts, 2)
  }
})

test('3A: worker alerts fill targetChatId / targetBotName / escalateChatId from dispatchOwners', () => {
  const owners: Record<string, WatchdogDispatchOwner> = {
    ctx_stuck: {
      dispatchId: 'ctx_stuck',
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      chatOpen: true,
      rootChatId: 'chat-root',
    },
  }
  const target = input({
    workers: [{ dispatchId: 'ctx_stuck', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE }],
    dispatchOwners: owners,
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
  })
  const alert = bySubKind(scan(target), 'stalled_worker')[0]
  assert.ok(alert)
  assert.equal(alert.targetChatId, 'chat-pm')
  assert.equal(alert.targetBotName, 'PM')
  assert.equal(alert.escalateChatId, 'chat-root')
})

test('3A: manual delegation to the orchestrator states the zero-execution boundary', () => {
  const delegation = buildDelegationToOrchestrator(unverifiable)
  assert.match(delegation.body, /请勿直接执行底层 Worker\/Git CLI 命令/)
  assert.match(delegation.body, /转派给对应执行 Bot/)
})

/* ---------------------------------------------------------------- 4A */

test('4A: stateSignature is stable across volatile fields and changes with real worktree facts', () => {
  const base = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': cleanProbe('/repo/.worktrees/old') },
  })
  const alert = bySubKind(scan(base), 'orphan_worktree')[0]!
  assert.ok(alert.stateSignature)
  assert.equal(watchdogStateSignature(alert), alert.stateSignature)
  assert.equal(watchdogStateSignature({ ...alert, detectedAt: NOW + HOUR, attempts: 2 }), alert.stateSignature)

  const dirty = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: {
      '/repo/.worktrees/old': {
        ...cleanProbe('/repo/.worktrees/old'),
        isDirty: true,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
  })
  const dirtyAlert = bySubKind(scan(dirty), 'orphan_worktree')[0]!
  assert.notEqual(dirtyAlert.stateSignature, alert.stateSignature)
})

test('4A: a permanent ignore hides across 24h and restarts until the state signature changes, then revives', () => {
  const baseTarget = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': cleanProbe('/repo/.worktrees/old') },
  })
  const alert = bySubKind(scan(baseTarget), 'orphan_worktree')[0]!
  const state: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: alert.kind,
      permanentlyIgnoredSignature: alert.stateSignature,
    },
  }
  const hidden = applyWatchdogState([alert], state, NOW + 48 * HOUR)
  assert.equal(hidden[0]?.status, 'ignored')
  const hiddenView = watchdogView(hidden, { enabled: true, lastScanAt: NOW + 48 * HOUR, state })
  assert.deepEqual(hiddenView.alerts, [])
  assert.equal(hiddenView.permanentlyIgnoredCount, 1)
  assert.deepEqual(hiddenView.counts, { total: 0, critical: 0, warning: 0, info: 0 })

  const dirtyTarget = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: {
      '/repo/.worktrees/old': {
        ...cleanProbe('/repo/.worktrees/old'),
        isDirty: true,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
  })
  const revivedAlert = bySubKind(scan(dirtyTarget), 'orphan_worktree')[0]!
  assert.notEqual(revivedAlert.stateSignature, alert.stateSignature)
  const revived = applyWatchdogState([revivedAlert], state, NOW + 48 * HOUR)
  assert.equal(revived[0]?.status, 'open')
  const revivedView = watchdogView(revived, { enabled: true, lastScanAt: NOW + 48 * HOUR, state })
  assert.equal(revivedView.alerts.length, 1)
  assert.equal(revivedView.permanentlyIgnoredCount, 0)
  const plan = planWatchdogActions({
    now: NOW + 48 * HOUR,
    alerts: [revivedAlert],
    state,
    autoDispatch: false,
    orchestrator: null,
  })
  assert.equal(plan.state[revivedAlert.id]?.permanentlyIgnoredSignature, undefined)
  assert.equal(plan.alerts[0]?.status, 'open')
})

test('4A: permanentlyIgnoredCount never counts a 24h temporary ignore', () => {
  const permanent = viewAlert({ id: 'perm', severity: 'warning' })
  const temporary = viewAlert({ id: 'temp', severity: 'warning' })
  const state: WatchdogState = {
    perm: {
      signature: watchdogSignature(permanent),
      kind: permanent.kind,
      permanentlyIgnoredSignature: watchdogStateSignature(permanent),
    },
    temp: { signature: watchdogSignature(temporary), kind: temporary.kind, ignoredUntil: NOW + HOUR },
  }
  const applied = applyWatchdogState([permanent, temporary], state, NOW)
  const view = watchdogView(applied, { enabled: true, lastScanAt: NOW, state })
  assert.deepEqual(view.alerts.map((alert) => alert.id), ['temp'])
  assert.equal(view.permanentlyIgnoredCount, 1)
  assert.equal(view.counts.total, 1)
  assert.equal(view.counts.warning, 1)
  assert.equal(view.counts.info, 0)
})

test('4A: counts.total is strictly critical + warning and never includes info', () => {
  const alerts = [
    viewAlert({ id: 'info-a', severity: 'info', remediationMode: 'drawer_only' }),
    viewAlert({ id: 'critical-a', severity: 'critical', remediationMode: 'escalate_only' }),
    viewAlert({ id: 'warning-a', severity: 'warning' }),
  ]
  const view = watchdogView(alerts, { enabled: true, lastScanAt: NOW })
  assert.deepEqual(view.alerts.map((alert) => alert.id), ['critical-a', 'warning-a', 'info-a'])
  assert.deepEqual(view.counts, { total: 2, critical: 1, warning: 1, info: 1 })
})

test('4A: scanWatchdog orders warning findings above info findings', () => {
  const target = input({
    worktrees: [worktree()],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { '/repo/.worktrees/old': cleanProbe('/repo/.worktrees/old') },
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
  const alerts = scan(target)
  const warningIndex = alerts.findIndex((alert) => alert.severity === 'warning')
  const infoIndex = alerts.findIndex((alert) => alert.severity === 'info')
  assert.ok(warningIndex >= 0 && infoIndex > warningIndex)
})

test('4A: observation.agentWait exempts a silent worker from stalled_worker', () => {
  const waiting = input({
    workers: [{ dispatchId: 'ctx_wait', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE }],
    workerDetails: { ctx_wait: { observation: { agentWait: { reason: 'waiting_agent' } } } },
  })
  assert.deepEqual(bySubKind(scan(waiting), 'stalled_worker'), [])

  const notWaiting = input({
    workers: [{ dispatchId: 'ctx_wait', state: 'working', liveness: 'live', startedAt: NOW - 40 * MINUTE }],
    workerDetails: { ctx_wait: { observation: { agentWait: false } } },
  })
  assert.equal(bySubKind(scan(notWaiting), 'stalled_worker').length, 1)
})

test('4A: Windows worktree paths fold so busy paths and worktree evidence still match', () => {
  const target = input({
    workers: [
      {
        dispatchId: 'ctx_win',
        state: 'working',
        liveness: 'live',
        workspace: 'wt-win::D:\\Foo\\bar',
        startedAt: NOW - MINUTE,
      },
    ],
    worktrees: [
      {
        worktreeId: 'wt-win',
        path: 'd:/foo/bar',
        branch: 'feat/x',
        isMainWorktree: false,
        botHome: false,
        agents: [{ orcaSessionId: 'chat-old' }],
      },
    ],
    chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
    gitProbes: { 'd:/foo/bar': cleanProbe('d:/foo/bar') },
  })
  assert.deepEqual(bySubKind(scan(target), 'orphan_worktree'), [])

  const residual = abandonedResidualWorker({ workspace: 'wt-win::D:\\Foo\\bar' })
  const withActive = input({
    workers: [residual],
    worktrees: [
      {
        worktreeId: 'wt-win',
        path: 'd:/foo/bar',
        agents: [{ orcaSessionId: 'chat-old', state: 'working' }],
      },
    ],
  })
  assert.equal(isHarmlessAbandonedResidual(withActive, residual, undefined), false)
})

test('4A: pruneWatchdogState protects entries whose probe failed, by kind and by legacy id prefix', () => {
  const state: WatchdogState = {
    'worker_stalled_or_orphan:ctx_1': { signature: 's', kind: 'worker_stalled_or_orphan', attempts: 1 },
    'quota_resume_overdue:ctx_q': { signature: 's' },
    'orphan_chat_or_item:stale_binding:chat-root:chat-gone': { signature: 's', kind: 'orphan_chat_or_item' },
    'orphan_chat_or_item:ghost_in_progress:chat-pm': { signature: 's', kind: 'orphan_chat_or_item' },
    'orphan_worktree:/repo/x': { signature: 's', kind: 'orphan_worktree' },
    'reply_arrived_unrelayed:chat-root:msg-1': { signature: 's' },
  }
  const keys = (probes: Parameters<typeof pruneWatchdogState>[2]) =>
    Object.keys(pruneWatchdogState(state, [], probes)).sort()
  assert.deepEqual(keys({ workerList: true }), ['quota_resume_overdue:ctx_q', 'worker_stalled_or_orphan:ctx_1'])
  assert.deepEqual(keys({ inbox: true }), [
    'quota_resume_overdue:ctx_q',
    'reply_arrived_unrelayed:chat-root:msg-1',
  ])
  assert.deepEqual(keys({ worktreePs: true }), [
    'orphan_chat_or_item:ghost_in_progress:chat-pm',
    'orphan_chat_or_item:stale_binding:chat-root:chat-gone',
    'orphan_worktree:/repo/x',
    'worker_stalled_or_orphan:ctx_1',
  ])
  assert.deepEqual(keys({ botList: true }), [
    'orphan_chat_or_item:ghost_in_progress:chat-pm',
    'orphan_chat_or_item:stale_binding:chat-root:chat-gone',
    'orphan_worktree:/repo/x',
    'quota_resume_overdue:ctx_q',
    'reply_arrived_unrelayed:chat-root:msg-1',
    'worker_stalled_or_orphan:ctx_1',
  ])
  assert.deepEqual(keys({ botItemsBots: ['bot-pm'] }), [
    'orphan_chat_or_item:ghost_in_progress:chat-pm',
    'orphan_chat_or_item:stale_binding:chat-root:chat-gone',
    'quota_resume_overdue:ctx_q',
    'reply_arrived_unrelayed:chat-root:msg-1',
  ])
  assert.deepEqual(keys({}), [])
  assert.deepEqual(Object.keys(pruneWatchdogState(state, ['orphan_worktree:/repo/x'])), [
    'orphan_worktree:/repo/x',
  ])
})

test('collectWatchdogInput derives dispatchOwners from itemsByBot + workByBot + chats', () => {
  const node = (patch: Partial<SessionNode> & { chatId: string }): SessionNode => ({
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - MINUTE,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node({ chatId: 'chat-pm' })
  const tree: SessionRelationTree = { root, nodes: [root, child], driftAlerts: [], generatedAt: NOW }
  const startedAt = NOW - 3 * HOUR
  const items: RawItem[] = [
    {
      uid: 'i1',
      title: '任务',
      status: 'done',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm', startedAt }],
    },
  ]
  const works: RawWork[] = [
    { id: 'w1', title: '工作', state: 'done', dispatchId: 'ctx_work', startedAt: startedAt + MINUTE },
  ]
  const collected = collectWatchdogInput({
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - MINUTE }],
    },
    worktrees: [],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    trees: [tree],
    cards: [],
    itemsByBot: { 'bot-pm': items },
    workByBot: { 'bot-pm': works },
  })
  const owners = collected.dispatchOwners as unknown as Record<string, WatchdogDispatchOwner>
  assert.ok(owners)
  const itemOwner = owners['ctx_pm']
  assert.ok(itemOwner)
  assert.equal(itemOwner.botName, 'PM')
  assert.equal(itemOwner.chatId, 'chat-pm')
  assert.equal(itemOwner.rootChatId, 'chat-root')
  assert.equal(itemOwner.chatOpen, true)
  assert.equal(itemOwner.itemClosed, true)
  assert.deepEqual(itemOwner.itemUids, ['i1'])
  assert.equal(itemOwner.startedAt, startedAt)
  const workOwner = owners['ctx_work']
  assert.ok(workOwner)
  assert.equal(workOwner.botName, 'PM')
  assert.equal(workOwner.startedAt, startedAt + MINUTE)
})

/* ---------------------------------------------------------------- Round 1 backend fixes */

test('P1-1: execution-layer alerts carry routing fallback text from the scan itself', () => {
  const unowned = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
    chats: [{ id: 'chat-pm', title: 'PM Home', home: true, lastActivityAt: NOW - HOUR }],
  })
  const alert = bySubKind(scan(unowned), 'orphan_downstream_chat')[0]
  assert.ok(alert)
  assert.match(alert.routingFallbackReason ?? '', /未能定位归属执行子会话/)
  assert.match(alert.humanHint ?? '', /手动点击交由编排 Bot 新建对话转派/)
  // A 15s refresh re-applies the fresh scan: the fallback text must never be wiped.
  const refreshed = applyWatchdogState(scan(unowned), {}, NOW + 15_000)
  assert.match(refreshed[0]?.routingFallbackReason ?? '', /未能定位归属执行子会话/)
  assert.match(refreshed[0]?.humanHint ?? '', /手动点击交由编排 Bot 新建对话转派/)

  const orchestratorOnly = input({
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-orch',
        botName: 'Orch',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
    chats: [{ id: 'chat-pm', title: '编排子会话', lastActivityAt: NOW - HOUR }],
  })
  const orchestratorAlert = bySubKind(scan(orchestratorOnly), 'orphan_downstream_chat')[0]
  assert.ok(orchestratorAlert)
  assert.match(orchestratorAlert.routingFallbackReason ?? '', /零执行编排 Bot/)
  assert.match(orchestratorAlert.humanHint ?? '', /已暂停自动催办/)
})

test('P1-3: deriveDispatchOwners propagates full ownership along follow-up / retry / handoff chains', () => {
  const node = (patch: Partial<SessionNode> & { chatId: string }): SessionNode => ({
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - MINUTE,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node({ chatId: 'chat-pm' })
  const tree: SessionRelationTree = { root, nodes: [root, child], driftAlerts: [], generatedAt: NOW }
  const startedAt = NOW - 3 * HOUR
  const items: RawItem[] = [
    {
      uid: 'i1',
      title: '任务',
      status: 'done',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_a', startedAt }],
    },
  ]
  const works: RawWork[] = [
    { id: 'w1', title: '工作', state: 'done', dispatchId: 'ctx_b', startedAt: startedAt + MINUTE },
  ]
  const collected = collectWatchdogInput({
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', closed: true, lastActivityAt: NOW - MINUTE }],
    },
    worktrees: [],
    workers: [{ dispatchId: 'ctx_b', state: 'working', liveness: 'live' }],
    workerDetails: {
      ctx_a: { handedOnTo: 'ctx_handoff' },
      ctx_b: { dispatch: { followUpOf: 'ctx_a' }, worker: { dispatchId: 'ctx_b', state: 'working' } },
      ctx_c: { dispatch: { retryOfDispatchId: 'ctx_b' }, worker: { dispatchId: 'ctx_c', state: 'working' } },
      ctx_handoff: { dispatch: {}, worker: { dispatchId: 'ctx_handoff', state: 'working' } },
    },
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    trees: [tree],
    cards: [],
    itemsByBot: { 'bot-pm': items },
    workByBot: { 'bot-pm': works },
  })
  const owners = collected.dispatchOwners as unknown as Record<string, WatchdogDispatchOwner>
  for (const id of ['ctx_a', 'ctx_b', 'ctx_c', 'ctx_handoff']) {
    const owner = owners[id]
    assert.ok(owner, `${id} owner exists`)
    assert.equal(owner.botId, 'bot-pm')
    assert.equal(owner.botName, 'PM')
    assert.equal(owner.chatId, 'chat-pm')
    assert.equal(owner.rootChatId, 'chat-root')
    assert.equal(owner.chatOpen, false, 'closed chat state is inherited')
    assert.deepEqual(owner.itemUids, ['i1'])
    assert.equal(owner.itemClosed, true)
  }
  assert.equal(owners['ctx_b']?.startedAt, startedAt + MINUTE, 'own work start is kept over the predecessor')
})

test('P1-3: deriveDispatchOwners backfills an empty chatId when a later seed knows the chat', () => {
  const node = (patch: Partial<SessionNode> & { chatId: string }): SessionNode => ({
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: patch.chatId,
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - MINUTE,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  })
  const root = node({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' })
  const child = node({ chatId: 'chat-pm' })
  const tree: SessionRelationTree = { root, nodes: [root, child], driftAlerts: [], generatedAt: NOW }
  const collected = collectWatchdogInput({
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - MINUTE }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - MINUTE }],
    },
    worktrees: [],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    trees: [tree],
    cards: [],
    itemsByBot: {
      'bot-pm': [
        { uid: 'i-no-chat', title: '无会话', status: 'planned', links: [{ kind: 'dispatch', ref: 'ctx_back' }] },
        {
          uid: 'i-with-chat',
          title: '有会话',
          status: 'done',
          chat: { id: 'chat-pm' },
          links: [{ kind: 'dispatch', ref: 'ctx_back' }],
        },
      ],
    },
  })
  const owners = collected.dispatchOwners as unknown as Record<string, WatchdogDispatchOwner>
  const owner = owners['ctx_back']
  assert.ok(owner)
  assert.equal(owner.chatId, 'chat-pm', 'empty chatId is backfilled from the later seed')
  assert.equal(owner.rootChatId, 'chat-root')
  assert.equal(owner.chatOpen, true)
  assert.deepEqual(owner.itemUids, ['i-no-chat', 'i-with-chat'])
})

test('P1-3: resolveOwnerForDispatch reads a run id from cached workerDetails when the row left worker-list', () => {
  const resumeAt = NOW - 10 * MINUTE
  const owners: Record<string, WatchdogDispatchOwner> = {
    ctx_old: {
      dispatchId: 'ctx_old',
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      chatOpen: true,
      rootChatId: 'chat-root',
    },
  }
  const target = input({
    inbox: [
      quotaInbox(resumeAt, {
        run_id: 'run-9',
        body: quotaBody(resumeAt, { dispatchId: 'ctx_new' }),
      }),
    ],
    workers: [
      {
        dispatchId: 'ctx_old',
        taskId: 'task_1',
        state: 'failed',
        liveness: 'live',
        runId: 'run-9',
        startedAt: NOW - 2 * HOUR,
      },
    ],
    workerDetails: { ctx_new: { dispatch: { runId: 'run-9' } } },
    dispatchOwners: owners,
    sessions: rootAndPm(),
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - HOUR },
    ],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.routingBotName, 'PM')
  assert.equal(alert.routingChatId, 'chat-pm')
})

test('P1-4: a retained release state stops automatic retries and stays visible across apply', () => {
  const target = input({
    workers: [
      { dispatchId: 'ctx_r', state: 'succeeded', liveness: 'exited', terminalState: 'reclaimable' },
    ],
  })
  const alert = bySubKind(scan(target), 'reclaimable_worker')[0]!
  const state: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: alert.kind,
      attempts: 0,
      lastDispatchedAt: NOW,
      retainedReason: 'identity_unproven',
      retainedSignature: watchdogStateSignature(alert),
    },
  }
  const plan = planWatchdogActions({
    now: NOW + 20 * MINUTE,
    alerts: [alert],
    state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.deepEqual(plan.actions, [], 'no repeated release while the retained signature is unchanged')
  assert.equal(plan.alerts[0]?.status, 'open')
  assert.match(plan.alerts[0]?.lastActionMessage ?? '', /identity_unproven/)
  const applied = applyWatchdogState([alert], state, NOW + 20 * MINUTE)
  assert.equal(applied[0]?.status, 'open')
  assert.match(applied[0]?.lastActionMessage ?? '', /终端受平台保护处于保留态（identity_unproven）/)
  assert.match(applied[0]?.humanHint ?? '', /已停止自动重复释放/)

  // A real state-signature change clears the stale marker and allows another automatic attempt.
  const changed = input({
    workers: [
      {
        dispatchId: 'ctx_r',
        state: 'succeeded',
        liveness: 'exited',
        terminalState: 'reclaimable',
        retainedReason: 'user_kept',
      },
    ],
  })
  const changedAlert = bySubKind(scan(changed), 'reclaimable_worker')[0]!
  assert.notEqual(watchdogStateSignature(changedAlert), watchdogStateSignature(alert))
  const retry = planWatchdogActions({
    now: NOW + 20 * MINUTE,
    alerts: [changedAlert],
    state,
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  // Reclaimable workers are never force-released now: the state change clears the stale marker and
  // only re-emits the silent log-only action.
  assert.equal(retry.actions.filter((action) => action.kind === 'release_worker').length, 0)
  assert.equal(retry.actions.filter((action) => action.kind === 'log').length, 1)
  assert.equal(retry.state[changedAlert.id]?.retainedReason, undefined)
  assert.equal(retry.state[changedAlert.id]?.retainedSignature, undefined)
})

test('P1-6: worktreePsFailed keeps an abandoned retained residual out of the harmless shortcut', () => {
  const residual = abandonedResidualWorker()
  const failed = input({ workers: [residual], worktrees: [], worktreePsFailed: true })
  assert.equal(isHarmlessAbandonedResidual(failed, residual, undefined), false)
  const healthy = input({ workers: [residual], worktrees: [] })
  assert.equal(isHarmlessAbandonedResidual(healthy, residual, undefined), true)
})

test('P2-2: a Bot Home chat is never chosen as a routing target', () => {
  const target = input({
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-pm', title: 'PM Home', home: true, lastActivityAt: NOW - HOUR },
    ],
    sessions: [
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        itemStatuses: ['planned'],
        itemTitles: ['保活'],
      }),
    ],
  })
  const alert = bySubKind(scan(target), 'orphan_downstream_chat')[0]
  assert.ok(alert)
  assert.equal(alert.routingChatId, undefined)
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state: {},
    autoDispatch: true,
    orchestrator: { botName: 'Orch', chatId: null },
  })
  assert.deepEqual(plan.actions, [])
  assert.ok((plan.alerts[0]?.routingFallbackReason ?? '').length > 0)
})

test('P2-3: a run_id fallback prefers the stopped worker over an active helper', () => {
  const resumeAt = NOW - 10 * MINUTE
  const target = input({
    inbox: [
      quotaInbox(resumeAt, {
        run_id: 'run-1',
        body: quotaBody(resumeAt, { dispatchId: undefined }),
      }),
    ],
    workers: [
      {
        dispatchId: 'ctx_active',
        taskId: 'task_1',
        state: 'working',
        liveness: 'live',
        runId: 'run-1',
        startedAt: resumeAt - 2 * HOUR,
      },
      {
        dispatchId: 'ctx_stopped',
        taskId: 'task_1',
        state: 'failed',
        liveness: 'live',
        runId: 'run-1',
        startedAt: resumeAt - HOUR,
      },
    ],
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.dispatchId, 'ctx_stopped')
})

test('P2-3: an active helper in any live worker state counts as taking the task over', () => {
  const resumeAt = NOW - 10 * MINUTE
  for (const state of ['running', 'active', 'started', 'in_progress']) {
    const target = input({
      inbox: [quotaInbox(resumeAt)],
      workers: [
        failedWorker,
        {
          dispatchId: 'ctx_next',
          taskId: 'task_1',
          state,
          liveness: 'live',
          startedAt: resumeAt + MINUTE,
        },
      ],
    })
    assert.deepEqual(
      bySubKind(scan(target), 'quota_resume_overdue'),
      [],
      `${state} helper must clear the quota alert`,
    )
  }
})

test('P2-3: weak covering activity reads dispatch.completedAt from cached worker details', () => {
  const resumeAt = NOW - 30 * HOUR
  const target = input({
    inbox: [quotaInbox(resumeAt, { run_id: 'run-1' })],
    workers: [{ ...failedWorker, runId: 'run-1', startedAt: resumeAt - HOUR }],
    workerDetails: {
      ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
      ctx_next: {
        dispatch: {
          runId: 'run-1',
          dispatchedAt: new Date(resumeAt + MINUTE).toISOString(),
          completedAt: new Date(NOW - HOUR).toISOString(),
        },
        worker: { state: 'succeeded' },
      },
    },
  })
  const alert = bySubKind(scan(target), 'quota_resume_overdue')[0]
  assert.ok(alert)
  assert.equal(alert.severity, 'info')
  assert.equal(alert.coveringDispatchId, 'ctx_next')
})

test('P2-5: retainedReason falls back to worker.projection.resource.retainedReason', () => {
  const residual = abandonedResidualWorker({
    retainedReason: null,
    projection: { resource: { retainedReason: 'identity_unproven' } },
  })
  const target = input({ workers: [residual] })
  assert.equal(isHarmlessAbandonedResidual(target, residual, undefined), true)
})

/* ------------------------------------------------------------------ 0.6.0 auto-close + relay */

test('a settled silent orphan downstream chat becomes an auto_close_chat finding', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        rootClosed: true,
        lastActivityAt: NOW - 5 * HOUR,
        itemsKnown: true,
        itemStatuses: [],
      }),
    ],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 6 * HOUR },
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 5 * HOUR },
    ],
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.remediationMode, 'auto_close_chat')
  assert.equal(alerts[0]?.targetChatId, 'chat-pm')
  assert.equal(alerts[0]?.targetBotId, 'bot-pm')
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  const action = plan.actions.find((entry) => entry.kind === 'auto_close_chat')
  assert.ok(action && action.kind === 'auto_close_chat')
  if (action?.kind !== 'auto_close_chat') return
  assert.equal(action.chatId, 'chat-pm')
  assert.equal(action.botId, 'bot-pm')
  assert.equal(plan.alerts[0]?.status, 'auto_dispatched')
})

test('auto_close_chat never targets the orchestrator root, Home, bound chats, busy or fresh chats', () => {
  const cases: { name: string; patch: Partial<WatchdogSession>; bindings?: BindingRow[] }[] = [
    { name: 'root', patch: { chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' } },
    { name: 'home', patch: { chatId: 'chat-home', home: true, rootClosed: true, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true } },
    { name: 'orchestrator-owned', patch: { chatId: 'chat-own', botId: 'bot-orch', botName: 'Orch', rootClosed: true, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true } },
    {
      name: 'active-binding',
      patch: { chatId: 'chat-bound', botId: 'bot-pm', botName: 'PM', rootClosed: true, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true },
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-bound', targetBot: 'PM', status: 'working' }],
    },
    { name: 'working', patch: { chatId: 'chat-working', botId: 'bot-pm', botName: 'PM', rootClosed: true, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true, hasWorkingAgent: true } },
    { name: 'active-worker', patch: { chatId: 'chat-worker', botId: 'bot-pm', botName: 'PM', rootClosed: true, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true, activeWorkerCount: 1 } },
    { name: 'recent', patch: { chatId: 'chat-recent', botId: 'bot-pm', botName: 'PM', rootClosed: true, lastActivityAt: NOW - HOUR, itemsKnown: true } },
    { name: 'upstream-open', patch: { chatId: 'chat-open-root', botId: 'bot-pm', botName: 'PM', rootClosed: false, rootReclaimed: false, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true } },
    { name: 'open-item', patch: { chatId: 'chat-item', botId: 'bot-pm', botName: 'PM', rootClosed: true, lastActivityAt: NOW - 5 * HOUR, itemsKnown: true, itemStatuses: ['planned'] } },
  ]
  for (const entry of cases) {
    const target = input({
      sessions: [session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }), session(entry.patch)],
      bindings: entry.bindings ?? [],
    })
    const alerts = bySubKind(scan(target), 'orphan_downstream_chat').filter(
      (alert) => alert.remediationMode === 'auto_close_chat',
    )
    assert.equal(alerts.length, 0, entry.name)
  }
})

test('a looking refusal on auto_close_chat is a non-locking info hint and retries after cooldown', () => {
  const alert: WatchdogAlert = {
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-orphan',
    kind: 'orphan_chat_or_item',
    subKind: 'orphan_downstream_chat',
    severity: 'warning',
    title: '残留下游会话：PM',
    detail: '已结清静默超阈值',
    remediationMode: 'auto_close_chat',
    targetChatId: 'chat-orphan',
    targetBotName: 'PM',
    detectedAt: NOW,
    attempts: 0,
    maxAttempts: 2,
    status: 'open',
  }
  const state: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: 'orphan_chat_or_item',
      attempts: 0,
      lastDispatchedAt: NOW,
      softHint: 'looking',
    },
  }
  const cooling = planWatchdogActions({
    now: NOW + MINUTE,
    alerts: [alert],
    state,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.equal(cooling.actions.length, 0, 'backs off during the cooldown')
  assert.equal(cooling.alerts[0]?.severity, 'info')
  assert.equal(cooling.alerts[0]?.status, 'open')
  assert.match(cooling.alerts[0]?.lastActionMessage ?? '', /标签页正被查看/)
  assert.equal(cooling.alerts[0]?.attempts, 0, 'looking never increments attempts')
  const applied = applyWatchdogState(cooling.alerts, state, NOW + MINUTE)
  assert.equal(applied[0]?.severity, 'info')
  assert.match(applied[0]?.lastActionMessage ?? '', /标签页正被查看/)
  const view = watchdogView(cooling.alerts, {
    enabled: true,
    lastScanAt: NOW + MINUTE,
    state: cooling.state,
  })
  assert.equal(view.counts.warning, 0, 'looking hint never counts as a warning')
  assert.equal(view.counts.critical, 0)
  // P0-4: `looking` backoff keeps `autoHandled` true so it never enters the view (same-source zero-noise).
  assert.equal(cooling.alerts[0]?.autoHandled, true)
  assert.equal(view.counts.info, 0, 'looking backoff never enters the view')
  assert.equal(view.alerts.length, 0)

  const retried = planWatchdogActions({
    now: NOW + WATCHDOG_COOLDOWN_MS + 1,
    alerts: [alert],
    state,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.ok(
    retried.actions.some((action) => action.kind === 'auto_close_chat'),
    'after the cooldown the auto-close is retried, not permanently locked',
  )

  // A legacy `retainedReason: 'looking'` marker from an older version is cleared and retried too.
  const legacy: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: 'orphan_chat_or_item',
      attempts: 0,
      retainedReason: 'looking',
      retainedSignature: watchdogStateSignature(alert),
    },
  }
  const legacyPlan = planWatchdogActions({
    now: NOW + MINUTE,
    alerts: [alert],
    state: legacy,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.ok(legacyPlan.actions.some((action) => action.kind === 'auto_close_chat'))
})

test('downstream needs-you relays silently every cycle and never notifies or escalates', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['needs_you'],
        itemTitles: ['要不要合并'],
        itemsKnown: true,
      }),
    ],
  })
  const alerts = bySubKind(scan(target), 'downstream_needs_you')
  assert.equal(alerts.length, 1)
  const first = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.ok(first.actions.some((action) => action.kind === 'relay_needs_you'))
  assert.equal(first.alerts[0]?.status, 'auto_dispatched')
  const second = planWatchdogActions({
    now: NOW + MINUTE,
    alerts,
    state: first.state,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  // A-class: no escalation, no owner notification, no second relay inside the cooldown.
  assert.equal(second.actions.some((action) => action.kind === 'relay_needs_you'), false)
  assert.equal(second.actions.some((action) => action.kind === 'notify'), false, 'A-class never notifies the owner')
  assert.equal(second.actions.some((action) => action.kind === 'send_handoff'), false)
  assert.equal(second.alerts[0]?.status, 'auto_dispatched')
  const manual = planWatchdogActions({
    now: NOW + WATCHDOG_COOLDOWN_MS + MINUTE,
    alerts,
    state: first.state,
    autoDispatch: true,
    countCycle: false,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.ok(manual.actions.some((action) => action.kind === 'relay_needs_you'), 'manual retry acts after cooldown')
})

test('downstream needs-you relay respects cooldown, rejects an empty bot, and skips closed sessions', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-root', depth: 0, botId: 'bot-orch', botName: 'Orch' }),
      session({
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM',
        itemStatuses: ['needs_you'],
        itemTitles: ['要不要合并'],
        itemsKnown: true,
      }),
    ],
  })
  const alert = bySubKind(scan(target), 'downstream_needs_you')[0]!
  const baseState: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: alert.kind,
      attempts: 1,
      seenCycles: 1,
      lastDispatchedAt: NOW,
    },
  }
  const cooling = planWatchdogActions({
    now: NOW + MINUTE,
    alerts: [alert],
    state: baseState,
    autoDispatch: true,
    countCycle: false,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.equal(cooling.actions.some((action) => action.kind === 'relay_needs_you'), false)

  const noBot = { ...alert, targetBotName: undefined, routingBotName: undefined }
  const emptyBot = planWatchdogActions({
    now: NOW,
    alerts: [noBot],
    state: {},
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.equal(emptyBot.actions.some((action) => action.kind === 'relay_needs_you'), false)
  assert.match(emptyBot.alerts[0]?.routingFallbackReason ?? '', /未能定位下游会话所属 Bot/)

  const closedFallback = planWatchdogActions({
    now: NOW,
    alerts: [{ ...alert, escalateChatId: 'chat-closed', rootChatId: 'chat-root' }],
    state: {},
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
    isChatClosed: (chatId) => chatId === 'chat-closed',
  })
  const relay = closedFallback.actions.find((action) => action.kind === 'relay_needs_you')
  assert.equal(relay?.kind === 'relay_needs_you' ? relay.sessionId : '', 'chat-root')

  const allClosed = planWatchdogActions({
    now: NOW,
    alerts: [{ ...alert, escalateChatId: 'chat-closed', rootChatId: 'chat-root' }],
    state: {},
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
    isChatClosed: () => true,
  })
  assert.equal(allClosed.actions.some((action) => action.kind === 'relay_needs_you'), false)
  assert.match(allClosed.alerts[0]?.routingFallbackReason ?? '', /未能定位未关闭的编排会话/)
})

/* ------------------------------------------------------------------ A-class zero-noise + full-scan Orphan Reaper */

function reaperBase(patch: Partial<WatchdogScanInput> = {}): WatchdogScanInput {
  return input({
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM' })],
    chats: [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - HOUR },
      { id: 'chat-orphan', title: '旧孤儿', lastActivityAt: NOW - 5 * HOUR },
    ],
    chatBotIds: { 'chat-root': 'bot-orch', 'chat-orphan': 'bot-pm' },
    itemsByBot: { 'bot-pm': [] },
    ...patch,
  })
}

test('the full-scan Orphan Reaper silently closes a settled detached downstream chat', () => {
  const alerts = bySubKind(scan(reaperBase()), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.remediationMode, 'auto_close_chat')
  assert.equal(alerts[0]?.targetChatId, 'chat-orphan')
  assert.equal(alerts[0]?.targetBotId, 'bot-pm')
  assert.equal(alerts[0]?.autoHandled, true, 'A-class is marked autoHandled at scan time')
})

test('each of the six safety guards keeps a detached chat out of the Reaper', () => {
  const cases: { name: string; patch: Partial<WatchdogScanInput> }[] = [
    {
      name: 'home',
      patch: { chats: [{ id: 'chat-root', lastActivityAt: NOW - HOUR }, { id: 'chat-orphan', home: true, lastActivityAt: NOW - 5 * HOUR }] },
    },
    { name: 'working', patch: { agents: [{ orcaSessionId: 'chat-orphan', state: 'working' }] } },
    {
      name: 'open-item',
      patch: { itemsByBot: { 'bot-pm': [{ uid: 'i', title: '开', status: 'planned', chat: { id: 'chat-orphan' } }] } },
    },
    {
      name: 'active-worker',
      patch: {
        workers: [{ dispatchId: 'ctx_x', state: 'working', liveness: 'live' }],
        workerDetails: { ctx_x: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-orphan' }] } } },
      },
    },
    {
      name: 'unread-mail',
      patch: {
        inbox: [{ id: 'm', from_handle: 'orca_session_id:chat-root', to_handle: 'orca_session_id:chat-orphan', read: 0, created_at: new Date(NOW - 10 * MINUTE).toISOString() }],
      },
    },
    {
      name: 'active-binding',
      patch: { bindings: [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-orphan' }] },
    },
  ]
  for (const entry of cases) {
    assert.deepEqual(bySubKind(scan(reaperBase(entry.patch)), 'orphan_downstream_chat'), [], entry.name)
  }
})

test('the Reaper treats an unreadable item list and a recent chat as ineligible (fail-safe)', () => {
  assert.deepEqual(bySubKind(scan(reaperBase({ itemsByBot: {} })), 'orphan_downstream_chat'), [])
  const recent = reaperBase({
    chats: [{ id: 'chat-root', lastActivityAt: NOW - HOUR }, { id: 'chat-orphan', lastActivityAt: NOW - HOUR }],
  })
  assert.deepEqual(bySubKind(scan(recent), 'orphan_downstream_chat'), [])
})

test('A-class findings are hidden from the view and counts; the six B-class warnings still show', () => {
  const aAlerts = [
    viewAlert({ id: 'a-reclaim', subKind: 'reclaimable_worker', remediationMode: 'auto_release_worker', autoHandled: true }),
    viewAlert({ id: 'a-stale', subKind: 'stale_binding', remediationMode: 'auto_orchestrator_unbind', autoHandled: true }),
    viewAlert({ id: 'a-needs', subKind: 'downstream_needs_you', remediationMode: 'auto_orchestrator_downgrade', autoHandled: true }),
    viewAlert({ id: 'a-reply', subKind: 'reply_arrived_unrelayed', remediationMode: 'auto_orchestrator_relay', autoHandled: true }),
    viewAlert({ id: 'a-close', subKind: 'orphan_downstream_chat', remediationMode: 'auto_close_chat', autoHandled: true }),
  ]
  const bAlerts = [
    viewAlert({ id: 'b-unver', subKind: 'unverifiable_worker', remediationMode: 'escalate_only', severity: 'critical' }),
    viewAlert({ id: 'b-stalled', subKind: 'stalled_worker', remediationMode: 'escalate_only', severity: 'critical' }),
    viewAlert({ id: 'b-ghost', subKind: 'ghost_in_progress', remediationMode: 'escalate_only', severity: 'critical' }),
    viewAlert({ id: 'b-worktree', subKind: 'orphan_worktree', remediationMode: 'drawer_only' }),
    viewAlert({ id: 'b-quota', subKind: 'quota_resume_overdue', remediationMode: 'auto_orchestrator_resume' }),
    viewAlert({ id: 'b-leftover', subKind: 'orphan_downstream_chat', remediationMode: 'auto_orchestrator_cleanup' }),
  ]
  const view = watchdogView([...aAlerts, ...bAlerts], { enabled: true, lastScanAt: NOW })
  assert.equal(view.alerts.some((alert) => alert.id.startsWith('a-')), false, 'no A-class in the view')
  assert.equal(view.alerts.filter((alert) => alert.id.startsWith('b-')).length, 6, 'all six B-class findings still show')
  assert.equal(view.counts.total, 6, 'only the six B-class warnings count')
})

test('A-class planning never emits a desktop notify or a watchdog handoff', () => {
  const alerts = [
    viewAlert({ id: 'a-reclaim', subKind: 'reclaimable_worker', remediationMode: 'auto_release_worker', dispatchId: 'ctx_d', autoHandled: true }),
    viewAlert({
      id: 'a-close',
      subKind: 'orphan_downstream_chat',
      remediationMode: 'auto_close_chat',
      targetChatId: 'chat-x',
      targetBotName: 'PM',
      targetBotId: 'bot-pm',
      autoHandled: true,
    }),
  ]
  const plan = planWatchdogActions({
    now: NOW,
    alerts,
    state: {},
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.equal(plan.actions.some((action) => action.kind === 'notify'), false)
  assert.equal(plan.actions.some((action) => action.kind === 'send_handoff'), false)
  assert.equal(plan.actions.some((action) => action.kind === 'release_worker'), false)
  assert.ok(plan.actions.some((action) => action.kind === 'log'))
  assert.ok(plan.actions.some((action) => action.kind === 'auto_close_chat'))
})

test('an A-class finding degrades to a low-noise info hint after three real failures', () => {
  const alert = viewAlert({
    id: 'a-close',
    subKind: 'orphan_downstream_chat',
    remediationMode: 'auto_close_chat',
    targetChatId: 'chat-x',
    targetBotName: 'PM',
    targetBotId: 'bot-pm',
    autoHandled: true,
  })
  const state: WatchdogState = {
    [alert.id]: { signature: watchdogSignature(alert), kind: alert.kind, realFailures: 3 },
  }
  const plan = planWatchdogActions({
    now: NOW,
    alerts: [alert],
    state,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.equal(plan.actions.length, 0, 'no automatic action after the failure streak')
  assert.equal(plan.alerts[0]?.severity, 'info')
  const applied = applyWatchdogState([alert], state, NOW)
  assert.equal(applied[0]?.autoHandled, false)
  assert.equal(applied[0]?.severity, 'info')
  const view = watchdogView(applied, { enabled: true, lastScanAt: NOW, state })
  assert.equal(view.alerts.some((entry) => entry.id === alert.id), true, 'the downgraded info hint is visible')
  assert.equal(view.counts.total, 0, 'info never adds to total')
})

/* ------------------------------------------------------------------ rework round 1 regressions (P0-1 / P1-1) */

test('P0-1: the Reaper fails safe on unknown item bots and any global probe failure', () => {
  // bot item list failed for bot-pm: itemsByBot[bot-pm] is [] but unknownItemBots records the failure.
  const unknown = reaperBase({ itemsByBot: { 'bot-pm': [] }, unknownItemBots: ['bot-pm'] })
  assert.deepEqual(bySubKind(scan(unknown), 'orphan_downstream_chat'), [], 'unknown items are never zero open items')
  for (const probeFailures of [
    { workerList: true },
    { inbox: true },
    { worktreePs: true },
    { botList: true },
  ]) {
    assert.deepEqual(
      bySubKind(scan(reaperBase({ probeFailures })), 'orphan_downstream_chat'),
      [],
      `probe failure ${JSON.stringify(probeFailures)} skips the whole Reaper round`,
    )
  }
})

test('P0-1: guard ④ covers unverifiable workers and guard ⑥ checks binding.sessionId too', () => {
  const unverifiable = reaperBase({
    workers: [{ dispatchId: 'ctx_u', state: 'succeeded', liveness: 'unverifiable' }],
    workerDetails: { ctx_u: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-orphan' }] } } },
  })
  assert.deepEqual(bySubKind(scan(unverifiable), 'orphan_downstream_chat'), [], 'an unverifiable worker blocks its chat')

  const sessionBound = reaperBase({
    bindings: [{ sessionId: 'chat-orphan', status: 'active', targetChatId: 'chat-other' }],
  })
  assert.deepEqual(bySubKind(scan(sessionBound), 'orphan_downstream_chat'), [], 'an active binding by sessionId blocks the chat')
})

test('P1-1: 100 closed history chats never starve the Reaper and a detached downstream Bot is scanned', () => {
  const closedHistory = Array.from({ length: 120 }, (_, index) => ({
    id: `chat-closed-${index}`,
    title: '旧会话',
    closed: true,
    lastActivityAt: NOW - 10 * HOUR,
  }))
  const target = reaperBase({
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
      { id: 'bot-detached', name: 'Detached' },
    ],
    sessions: [],
    chats: [...closedHistory, { id: 'chat-orphan', title: '真孤儿', lastActivityAt: NOW - 5 * HOUR }],
    chatBotIds: { 'chat-orphan': 'bot-detached' },
    itemsByBot: { 'bot-detached': [] },
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.targetChatId, 'chat-orphan')
  assert.equal(alerts[0]?.targetBotId, 'bot-detached')
})

/* ------------------------------------------------------------------ rework round 2 regressions (P1-R1) */

test('P1-R1: PTY / handed-on / harmless residual Workers never block the Reaper; truncated detail stays conservative', () => {
  const orphan = () => bySubKind(scan(reaperBase()), 'orphan_downstream_chat').length

  // A pure PTY background Worker (resolved detail names no chat session) is not a Bot chat.
  assert.equal(
    bySubKind(
      scan(
        reaperBase({
          workers: [{ dispatchId: 'ctx_pty', state: 'working', liveness: 'live', terminal: 'term_pty' }],
          workerDetails: { ctx_pty: { dispatch: { processIncarnation: 'pty:123' }, worker: { effects: [] } } },
        }),
      ),
      'orphan_downstream_chat',
    ).length,
    1,
    'a PTY Worker does not paralyze other Bots',
  )
  // A handed-on unverifiable history row is settled, not an active guard.
  assert.equal(
    bySubKind(
      scan(
        reaperBase({
          workers: [{ dispatchId: 'ctx_ho', state: 'succeeded', liveness: 'unverifiable' }],
          workerDetails: { ctx_ho: { handedOnTo: 'ctx_next' } },
        }),
      ),
      'orphan_downstream_chat',
    ).length,
    1,
    'a handed-on unverifiable Worker is skipped',
  )
  // A historical unverifiable Worker whose original chat left the known list must not block others.
  assert.equal(
    bySubKind(
      scan(
        reaperBase({
          workers: [{ dispatchId: 'ctx_gone', state: 'succeeded', liveness: 'unverifiable' }],
          workerDetails: { ctx_gone: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-gone' }] } } },
        }),
      ),
      'orphan_downstream_chat',
    ).length,
    1,
    'an unverifiable Worker mapped only to an unknown chat is skipped',
  )
  // A harmless abandoned/retained residual (identity_unproven, no active worktree agent) is skipped.
  assert.equal(
    bySubKind(
      scan(
        reaperBase({
          workers: [
            {
              dispatchId: 'ctx_ab',
              state: 'abandoned',
              liveness: 'unverifiable',
              terminalState: 'retained',
              retainedReason: 'identity_unproven',
            },
          ],
          workerDetails: { ctx_ab: { worker: { effects: [] } } },
        }),
      ),
      'orphan_downstream_chat',
    ).length,
    1,
    'a harmless abandoned residual is skipped',
  )
  // Missing detail with a truncated `worker-show` budget is the one conservative whole-round skip.
  assert.deepEqual(
    bySubKind(
      scan(
        reaperBase({
          workers: [{ dispatchId: 'ctx_live', state: 'working', liveness: 'live' }],
          workerDetails: {},
          workerDetailsTruncated: true,
        }),
      ),
      'orphan_downstream_chat',
    ),
    [],
  )
  // Without truncation, the missing detail must not block other Bots either.
  assert.equal(
    bySubKind(
      scan(
        reaperBase({
          workers: [{ dispatchId: 'ctx_live', state: 'working', liveness: 'live' }],
          workerDetails: {},
        }),
      ),
      'orphan_downstream_chat',
    ).length,
    1,
  )
  assert.equal(orphan(), 1)
})

test('P1-R1: a Bot-owned active Worker we cannot pin to a chat skips only that Bot', () => {
  const target = reaperBase({
    bots: [
      { id: 'bot-orch', name: 'Orch' },
      { id: 'bot-pm', name: 'PM' },
      { id: 'bot-other', name: 'Other' },
    ],
    chats: [
      { id: 'chat-root', lastActivityAt: NOW - HOUR },
      { id: 'chat-orphan', lastActivityAt: NOW - 5 * HOUR },
      { id: 'chat-other', lastActivityAt: NOW - 5 * HOUR },
    ],
    chatBotIds: { 'chat-root': 'bot-orch', 'chat-orphan': 'bot-pm', 'chat-other': 'bot-other' },
    itemsByBot: { 'bot-pm': [], 'bot-other': [] },
    workers: [{ dispatchId: 'ctx_owned', state: 'working', liveness: 'live' }],
    workerDetails: {},
    dispatchOwners: {
      ctx_owned: {
        dispatchId: 'ctx_owned',
        botId: 'bot-pm',
        botName: 'PM',
        chatId: null,
        chatOpen: false,
        rootChatId: null,
      },
    },
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.deepEqual(
    alerts.map((alert) => alert.targetChatId),
    ['chat-other'],
    'only the owning Bot is skipped; other Bots still reap their orphans',
  )
})

/* ------------------------------------------------------------------ WP3: orphan stop-loss + unread direction */

function pausedOrphanAlert(patch: Partial<WatchdogAlert> = {}): WatchdogAlert {
  return viewAlert({
    id: 'orphan_chat_or_item:orphan_downstream_chat:chat-orphan',
    subKind: 'orphan_downstream_chat',
    remediationMode: 'auto_close_chat',
    targetChatId: 'chat-orphan',
    targetBotName: 'PM',
    targetBotId: 'bot-pm',
    rootChatId: 'chat-root',
    autoHandled: true,
    ...patch,
  })
}

test('3 consecutive same-reason hard refusals pause the orphan into the legacy list', () => {
  const alert = pausedOrphanAlert()
  const base: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: alert.kind,
      lastDispatchedAt: NOW - 5 * MINUTE,
    },
  }
  const before = clone(base)
  const first = recordHardRefusalForAlert(base[alert.id]!, 'hard_platform', NOW - 2 * MINUTE)
  assert.equal(first.hardRefusalCount, 1)
  assert.equal(first.hardRefusalSignature, 'hard_platform')
  assert.equal(isLegacyPausedAlert(first), false)
  const second = recordHardRefusalForAlert(first, 'hard_platform', NOW - MINUTE)
  assert.equal(second.hardRefusalCount, 2)
  assert.equal(isLegacyPausedAlert(second), false)
  const third = recordHardRefusalForAlert(second, 'hard_platform', NOW)
  assert.equal(third.hardRefusalCount, ORPHAN_HARD_REFUSAL_LIMIT)
  assert.equal(third.legacyPausedAt, NOW)
  assert.equal(isLegacyPausedAlert(third), true)
  assert.deepEqual(base, before, 'the input state is never mutated')

  // A different refusal reason resets the streak instead of carrying the old count over.
  const switched = recordHardRefusalForAlert(second, 'manual', NOW)
  assert.equal(switched.hardRefusalCount, 1)
  assert.equal(switched.hardRefusalSignature, 'manual')
  assert.equal(isLegacyPausedAlert(switched), false)
})

test('looking and transient busy refusals never accumulate hard-refusal strikes', () => {
  const alert = pausedOrphanAlert()
  let state = {
    signature: watchdogSignature(alert),
    kind: alert.kind,
  } as WatchdogState[string]
  for (const signature of ['looking', 'temporary', 'busy', 'refused:temporary']) {
    for (let i = 0; i < 3; i += 1) {
      state = recordHardRefusalForAlert(state, signature, NOW + i)
    }
    assert.equal(state.hardRefusalCount, undefined, `${signature} must not count as a hard refusal`)
    assert.equal(isLegacyPausedAlert(state), false)
  }
})

test('legacyRecordFromPausedAlert maps reason, sanitises text, and fills timestamps', () => {
  const alert = pausedOrphanAlert()
  const base: WatchdogState[string] = {
    signature: watchdogSignature(alert),
    kind: alert.kind,
    lastDispatchedAt: NOW - 5 * MINUTE,
  }
  let paused = recordHardRefusalForAlert(base, 'refused:hard_platform', NOW - 2 * MINUTE)
  paused = recordHardRefusalForAlert(paused, 'refused:hard_platform', NOW - MINUTE)
  paused = recordHardRefusalForAlert(paused, 'refused:hard_platform', NOW)

  const record = legacyRecordFromPausedAlert(alert, paused, NOW + MINUTE)
  assert.ok(record)
  assert.equal(record.chatId, 'chat-orphan')
  assert.equal(record.botName, 'PM')
  assert.equal(record.source, 'watchdog')
  assert.equal(record.reasonKind, 'platform_locked')
  assert.equal(record.quarantinedAt, NOW)
  assert.equal(record.lastAttemptAt, NOW - 5 * MINUTE)
  assert.equal(record.attempts, 3)
  assert.equal(record.rootCardId, 'chat-root')
  assert.match(record.reasonText, /[\u4e00-\u9fff]/)
  assert.doesNotMatch(record.reasonText, /\/Applications|Command failed|chat-orphan|ENOENT/i)

  // Raw English/path-bearing refusal signatures are still mapped to a pure-Chinese reason line.
  let dirty: WatchdogState[string] = {
    signature: watchdogSignature(alert),
    kind: alert.kind,
    lastDispatchedAt: NOW - MINUTE,
  }
  const dirtySig = 'refused:manual /Applications/Orca.app Command failed'
  dirty = recordHardRefusalForAlert(dirty, dirtySig, NOW - 2)
  dirty = recordHardRefusalForAlert(dirty, dirtySig, NOW - 1)
  dirty = recordHardRefusalForAlert(dirty, dirtySig, NOW)
  const dirtyRecord = legacyRecordFromPausedAlert(alert, dirty, NOW)
  assert.ok(dirtyRecord)
  assert.equal(dirtyRecord.reasonKind, 'manual')
  assert.match(dirtyRecord.reasonText, /[\u4e00-\u9fff]/)
  assert.doesNotMatch(dirtyRecord.reasonText, /\/Applications|Command failed|ENOENT/i)

  assert.equal(legacyRecordFromPausedAlert(alert, base, NOW), null, 'not paused → no record')
  assert.equal(
    legacyRecordFromPausedAlert(pausedOrphanAlert({ subKind: 'ghost_in_progress' }), paused, NOW),
    null,
    'only orphan_downstream_chat alerts become legacy records',
  )
})

test('legacyRecordFromPausedAlert fills botId from the injected resolver and leaves it absent without one', () => {
  const alert = pausedOrphanAlert()
  let paused: WatchdogState[string] = {
    signature: watchdogSignature(alert),
    kind: alert.kind,
    lastDispatchedAt: NOW - MINUTE,
  }
  paused = recordHardRefusalForAlert(paused, 'refused:hard_platform', NOW - 2)
  paused = recordHardRefusalForAlert(paused, 'refused:hard_platform', NOW - 1)
  paused = recordHardRefusalForAlert(paused, 'refused:hard_platform', NOW)

  const withBot = legacyRecordFromPausedAlert(alert, paused, NOW, (chatId, botName) => {
    assert.equal(chatId, 'chat-orphan')
    assert.equal(botName, 'PM')
    return 'bot-pm'
  })
  assert.equal(withBot?.botId, 'bot-pm', 'the resolved owner is persisted on the legacy record')

  const noBot = legacyRecordFromPausedAlert(alert, paused, NOW, () => null)
  assert.equal(noBot !== null && 'botId' in noBot, false, 'an unresolved owner stays absent, never an empty string')
  // Backward compatible: the pre-v0.10.1 three-argument call still yields a record with no botId.
  const bare = legacyRecordFromPausedAlert(alert, paused, NOW)
  assert.equal(bare !== null && 'botId' in bare, false)
})

test('a paused orphan alert emits no auto_close_chat and never counts in watchdog red-dot totals', () => {
  const alert = pausedOrphanAlert()
  const state: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: alert.kind,
      lastDispatchedAt: NOW - 5 * MINUTE,
    },
  }
  let paused = recordHardRefusalForAlert(state[alert.id]!, 'hard_platform', NOW - 2 * MINUTE)
  paused = recordHardRefusalForAlert(paused, 'hard_platform', NOW - MINUTE)
  paused = recordHardRefusalForAlert(paused, 'hard_platform', NOW)
  state[alert.id] = paused

  const plan = planWatchdogActions({
    now: NOW + WATCHDOG_COOLDOWN_MS + 1,
    alerts: [alert],
    state,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.equal(plan.actions.some((action) => action.kind === 'auto_close_chat'), false)
  assert.equal(plan.actions.length, 0)
  assert.equal(plan.alerts[0]?.autoHandled, true)
  assert.equal(plan.alerts[0]?.severity, 'info')

  const applied = applyWatchdogState([alert], state, NOW + MINUTE)
  assert.equal(applied[0]?.autoHandled, true)
  assert.equal(applied[0]?.severity, 'info')
  const view = watchdogView(applied, { enabled: true, lastScanAt: NOW + MINUTE, state })
  assert.equal(view.alerts.some((entry) => entry.id === alert.id), false)
  assert.equal(view.counts.total, 0)
  assert.equal(view.counts.critical, 0)
  assert.equal(view.counts.warning, 0)

  // Even if the caller passes the paused state with a fresh (not yet marked) alert, it stays hidden.
  const directView = watchdogView([alert], { enabled: true, lastScanAt: NOW, state })
  assert.equal(directView.alerts.length, 0)
  assert.equal(directView.counts.total, 0)

  // An unrelated warning still counts normally next to the paused orphan.
  const other = viewAlert({
    id: 'orphan_chat_or_item:ghost_in_progress:chat-other',
    subKind: 'ghost_in_progress',
    remediationMode: 'escalate_only',
    severity: 'critical',
    targetChatId: 'chat-other',
  })
  const mixed = watchdogView([alert, other], { enabled: true, lastScanAt: NOW, state })
  assert.equal(mixed.counts.total, 1)
  assert.equal(mixed.counts.critical, 1)
  assert.equal(mixed.alerts.length, 1)
})

test('pruneWatchdogState keeps hard-refusal counters and the paused stamp while the alert is live', () => {
  const alert = pausedOrphanAlert()
  let entry: WatchdogState[string] = {
    signature: watchdogSignature(alert),
    kind: alert.kind,
    lastDispatchedAt: NOW - MINUTE,
  }
  entry = recordHardRefusalForAlert(entry, 'hard_platform', NOW - 2)
  entry = recordHardRefusalForAlert(entry, 'hard_platform', NOW - 1)
  entry = recordHardRefusalForAlert(entry, 'hard_platform', NOW)
  const state: WatchdogState = { [alert.id]: entry }
  const pruned = pruneWatchdogState(state, [alert.id])
  assert.deepEqual(pruned[alert.id], entry)
  assert.equal(pruned[alert.id]?.hardRefusalCount, ORPHAN_HARD_REFUSAL_LIMIT)
  assert.equal(pruned[alert.id]?.hardRefusalSignature, 'hard_platform')
  assert.equal(pruned[alert.id]?.legacyPausedAt, NOW)
  const protectedByProbe = pruneWatchdogState(state, [], { botItemsBots: ['bot-pm'] })
  assert.deepEqual(protectedByProbe[alert.id], entry)
  assert.deepEqual(pruneWatchdogState(state, []), {})
})

test('the Reaper counts only inbound to_handle unread mail; from_handle never blocks', () => {
  const fromOnly = reaperBase({
    inbox: [
      {
        id: 'm',
        from_handle: 'orca_session_id:chat-orphan',
        to_handle: 'orca_session_id:chat-root',
        read: 0,
        created_at: new Date(NOW - 10 * MINUTE).toISOString(),
      },
    ],
  })
  const alerts = bySubKind(scan(fromOnly), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1, 'mail the orphan itself sent is not its own inbound unread')
  assert.equal(alerts[0]?.remediationMode, 'auto_close_chat')
})

test('P0-1: auto_close_chat hard refusals retry after cooldown instead of retained short-circuit', () => {
  const alert = pausedOrphanAlert()
  // A legacy `retainedReason: 'refused:…'` marker must not lock the orphan out of retrying.
  const legacy: WatchdogState = {
    [alert.id]: {
      signature: watchdogSignature(alert),
      kind: alert.kind,
      attempts: 1,
      lastDispatchedAt: NOW,
      retainedReason: 'refused:hard_platform',
      retainedSignature: watchdogStateSignature(alert),
    },
  }
  const plan = planWatchdogActions({
    now: NOW + WATCHDOG_COOLDOWN_MS + 1,
    alerts: [alert],
    state: legacy,
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.ok(
    plan.actions.some((action) => action.kind === 'auto_close_chat'),
    'legacy refused retained marker is cleared and the close is retried',
  )
  assert.equal(plan.state[alert.id]?.retainedReason, undefined)
  assert.equal(plan.state[alert.id]?.retainedSignature, undefined)

  // 1st/2nd same-reason hard refusals keep the streak and stay hidden, not degraded to info.
  const first = recordHardRefusalForAlert(
    { ...plan.state[alert.id]!, lastDispatchedAt: NOW, attempts: 1 },
    'hard_platform:该窗口被宿主系统锁死',
    NOW,
  )
  assert.equal(isLegacyPausedAlert(first), false)
  const second = recordHardRefusalForAlert(first, 'hard_platform:该窗口被宿主系统锁死', NOW + 1)
  assert.equal(second.hardRefusalCount, 2)
  assert.equal(isLegacyPausedAlert(second), false)
  const retry = planWatchdogActions({
    now: NOW + 1 + WATCHDOG_COOLDOWN_MS + 1,
    alerts: [alert],
    state: { [alert.id]: { ...second, lastDispatchedAt: NOW + 1 } },
    autoDispatch: true,
    countCycle: true,
    orchestrator: { botName: 'Orch', chatId: 'chat-root' },
  })
  assert.ok(retry.actions.some((action) => action.kind === 'auto_close_chat'))

  // Legacy refused retained must never paint the old「已停止自动关闭」copy.
  const applied = applyWatchdogState(
    [alert],
    {
      [alert.id]: {
        ...legacy[alert.id]!,
      },
    },
    NOW + 1,
  )
  assert.doesNotMatch(applied[0]?.lastActionMessage ?? '', /已停止自动关闭/)
  assert.doesNotMatch(applied[0]?.humanHint ?? '', /已停止自动关闭/)
})
