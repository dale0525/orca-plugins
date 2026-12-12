import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyWatchdogState,
  collectWatchdogInput,
  planWatchdogActions,
  pruneWatchdogState,
  scanWatchdog,
  watchdogSignature,
  WATCHDOG_ESCALATE_MARKER,
  WATCHDOG_MARKER,
  type WatchdogScanInput,
  type WatchdogSession,
  type WatchdogState,
} from '../src/watchdog.ts'
import type {
  BindingRow,
  BoardCard,
  GitProbe,
  RawBot,
  RawChat,
  RawInboxMessage,
  RawWorker,
  RawWorkerShow,
  RawWorktree,
  SessionNode,
  SessionRelationTree,
} from '../src/protocol.ts'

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

/* ------------------------------------------------------------------ chats and items */

test('a downstream chat whose root task is closed is an orphan the orchestrator should clean up', () => {
  const target = input({
    sessions: [
      session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootClosed: true }),
    ],
  })
  const alerts = bySubKind(scan(target), 'orphan_downstream_chat')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0]?.severity, 'warning')
  assert.equal(alerts[0]?.remediationMode, 'auto_orchestrator_cleanup')
  assert.equal(alerts[0]?.targetChatId, 'chat-pm')
  assert.equal(alerts[0]?.routingChatId, 'chat-root')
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
  assert.equal(alerts[0]?.severity, 'warning')
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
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
  assert.equal(alerts[0]?.remediationMode, 'escalate_only')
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
    sessions: [session({ chatId: 'chat-pm', botId: 'bot-pm', botName: 'PM', rootClosed: true })],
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
  assert.equal(handoff.bot, 'Orch')
  assert.equal(handoff.chat, 'chat-root')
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
  const alerts = alertsOf(
    input({
      worktrees: [worktree()],
      chats: [{ id: 'chat-old', title: '旧任务', closed: true }],
      gitProbes: { '/repo/.worktrees/old': cleanProbe('/repo/.worktrees/old') },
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

test('a reclaimable worker is released directly, without mailing the orchestrator', () => {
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
  assert.deepEqual(
    plan.actions.map((action) => action.kind),
    ['release_worker'],
  )
  const release = plan.actions[0]!
  if (release.kind !== 'release_worker') return
  assert.equal(release.dispatchId, 'ctx_done')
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
