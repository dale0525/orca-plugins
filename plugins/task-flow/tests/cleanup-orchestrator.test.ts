import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  advanceCleanup,
  classifyCloseRefusal,
  closeCandidatesFor,
  conditionBSatisfied,
  buildCloseoutRequestBody,
  buildCloseoutRequestSubject,
  buildCleanupHandoffBody,
  closeableWorktrees,
  closeoutTierForInspection,
  executeCleanup,
  inspectCleanup,
  inspectionHasWorktreeRisk,
  inspectionNeedsCloseout,
  planStandardCleanup,
  CLEANING_TIMEOUT_MS,
  CLEANING_HARD_TIMEOUT_MS,
  CLEANING_SETTLE_GRACE_MS,
  CLOSEOUT_TIMEOUT_MS,
  ORPHAN_CLEANUP_RETRY_BACKOFF_MS,
  type ChatCleanupFacts,
  type CleanupIo,
} from '../src/cleanup-orchestrator.ts'
import {
  CLEANUP_PROTOCOL_MARKER,
  MAX_ORPHAN_CLEANUP_MARKERS,
  normalizeOrphanCleanupSentAt,
  type GitProbe,
  type SessionNode,
  type SessionRelationTree,
  type StoredCardState,
  type WorkerNode,
} from '../src/protocol.ts'
import { WAIT_ITEMS_GRACE_MS, reasonTextForCategory } from '../src/cleanup-policy.ts'
import { buildGraph, type GraphInput } from '../src/graph-builder.ts'

const NOW = 1_700_000_000_000

function cleanProbe(path: string, branch = 'feat/x'): GitProbe {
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

function worker(dispatchId: string, patch: Partial<WorkerNode> = {}): WorkerNode {
  return {
    dispatchId,
    agent: 'pi',
    state: 'working',
    active: true,
    elapsedMs: 60_000,
    terminalId: `term-${dispatchId}`,
    ...patch,
  }
}

function node(chatId: string, depth: number, patch: Partial<SessionNode> = {}): SessionNode {
  return {
    chatId,
    botId: `bot-${chatId}`,
    botName: `Bot ${chatId}`,
    chatTitle: `会话 ${chatId}`,
    closed: false,
    home: false,
    depth,
    lastActivityAt: NOW - 1000 * depth,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  }
}

function tree(patch: { root?: Partial<SessionNode>; pm?: Partial<SessionNode>; exp?: Partial<SessionNode> } = {}): SessionRelationTree {
  const root = node('chat-root', 0, patch.root)
  const pm = node('chat-pm', 1, patch.pm)
  const exp = node('chat-exp', 2, patch.exp)
  root.children = [pm]
  pm.children = [exp]
  return { root, nodes: [root, pm, exp], driftAlerts: [], generatedAt: NOW }
}

/** A tree + inspection that carries one real, clean non-main child worktree, so a delegation has a
 *  Git worktree to close out (the 0-worktree case now degrades to the standard cascade). */
function delegationFixture(patch: { pm?: Partial<SessionNode>; probe?: GitProbe } = {}): {
  tree: SessionRelationTree
  inspection: ReturnType<typeof inspectCleanup>
} {
  const built = tree({
    pm: {
      worktrees: [
        {
          path: '/repo/.worktrees/pm',
          repo: 'repo',
          branch: 'feat/pm',
          pr: null,
          isMainWorktree: false,
          isDirty: false,
          changedFiles: [],
          aheadCount: 0,
          hasUpstream: true,
        },
      ],
      ...patch.pm,
    },
  })
  const probe = patch.probe ?? cleanProbe('/repo/.worktrees/pm', 'feat/pm')
  return {
    tree: built,
    inspection: inspectCleanup({
      cardId: 'chat-root',
      tree: built,
      gitProbes: { '/repo/.worktrees/pm': probe },
    }),
  }
}

type Recorder = {
  io: CleanupIo
  stops: string[]
  releases: string[]
  abandons: string[]
  handoffs: { bot: string; chat?: string; subject: string; body: string }[]
  events: string[]
}

function recorder(
  options: {
    now?: number
    failHandoff?: boolean
    failHandoffWhen?: (input: { bot?: string; chat?: string; subject?: string; body?: string }) => boolean
    handoffChatId?: string
    /** What the inbox fallback resolves a `--chat new` receipt to. */
    inboxChatId?: string
    /** Force `worker-release` to answer `retained` (exit 0 but did not release) for one dispatch. */
    releaseOk?: boolean | ((dispatchId: string) => boolean)
    /** Whether the fallback `worker-abandon` succeeds. */
    abandonOk?: boolean
  } = {},
): Recorder {
  const stops: string[] = []
  const releases: string[] = []
  const abandons: string[] = []
  const handoffs: { bot: string; chat?: string; subject: string; body: string }[] = []
  const events: string[] = []
  return {
    stops,
    releases,
    abandons,
    handoffs,
    events,
    io: {
      async stopWorker(dispatchId) {
        stops.push(dispatchId)
        events.push(`stop:${dispatchId}`)
        return true
      },
      async releaseWorker(dispatchId) {
        releases.push(dispatchId)
        events.push(`release:${dispatchId}`)
        if (typeof options.releaseOk === 'function') return options.releaseOk(dispatchId)
        return options.releaseOk ?? true
      },
      async abandonWorker(dispatchId) {
        abandons.push(dispatchId)
        events.push(`abandon:${dispatchId}`)
        return options.abandonOk ?? true
      },
      async sendHandoff(input) {
        handoffs.push({ bot: input.bot, chat: input.chat, subject: input.subject, body: input.body })
        events.push(`handoff:${input.chat ?? input.bot}`)
        if (options.failHandoff || options.failHandoffWhen?.(input)) return { ok: false, message: 'boom' }
        return { ok: true, message: options.handoffChatId ?? 'chat-closeout' }
      },
      // The inbox fallback: a `--chat new` receipt often carries only a message id.
      async resolveNewChatId(sent) {
        if (sent.message) return sent.message
        return options.inboxChatId ?? ''
      },
      now: () => options.now ?? NOW,
    },
  }
}

test('a clean tree is clean only when no worker is live and every worktree is pushed', () => {
  const clean = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({
      pm: { workers: [worker('ctx-pm', { active: false, state: 'done' })], worktrees: [] },
    }),
    gitProbes: {},
  })
  assert.equal(clean.isClean, true)
  assert.deepEqual(clean.reasons, [])
  assert.deepEqual(clean.activeWorkers, [])
  assert.equal(clean.settledWorkers.length, 1)

  const dirtyProbe: GitProbe = {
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
  const dirty = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({
      pm: {
        workers: [worker('ctx-pm')],
        worktrees: [
          {
            path: '/repo/.worktrees/pm',
            repo: 'repo',
            branch: 'feat/pm',
            pr: null,
            isMainWorktree: false,
            isDirty: false,
            changedFiles: [],
            aheadCount: 0,
            hasUpstream: true,
          },
        ],
      },
    }),
    gitProbes: { '/repo/.worktrees/pm': dirtyProbe },
  })
  assert.equal(dirty.isClean, false)
  const reasons = dirty.reasons.join('\n')
  assert.match(reasons, /活跃 Worker/)
  assert.match(reasons, /src\/a\.ts/)
  assert.match(reasons, /2 个未推送提交/)
  assert.match(reasons, /没有上游分支/)
  assert.deepEqual(dirty.downstreamSessions.map((session) => session.chatId), ['chat-exp', 'chat-pm'])
})

test('the standard plan stops live workers, releases settled ones and mails downstream chats bottom-up', () => {
  const plan = planStandardCleanup(
    tree({
      pm: { workers: [worker('ctx-pm')] },
      exp: { workers: [worker('ctx-exp', { active: false, state: 'done' })] },
    }),
  )
  assert.deepEqual(plan.stops.map((entry) => entry.dispatchId), ['ctx-pm'])
  assert.deepEqual(plan.releases.map((entry) => entry.dispatchId), ['ctx-exp'])
  assert.deepEqual(plan.handoffs.map((session) => session.chatId), ['chat-exp', 'chat-pm'])
})

test('a closed downstream chat is not mailed again', () => {
  const plan = planStandardCleanup(tree({ exp: { closed: true } }))
  assert.deepEqual(plan.handoffs.map((session) => session.chatId), ['chat-pm'])
})

test('the cleanup handoff carries the marker and the close-out instructions', () => {
  const body = buildCleanupHandoffBody({
    chatId: 'chat-pm',
    botId: 'bot-pm',
    botName: 'Bot PM',
    title: '执行任务',
    depth: 1,
    closed: false,
    openItemCount: 2,
    primaryItem: { number: 12, status: 'in_progress' },
  })
  assert.ok(body.includes('[task-flow:cleanup]'))
  assert.ok(
    body.includes(CLEANUP_PROTOCOL_MARKER),
    'the body carries the cleanup protocol marker so the hook does not duplicate it',
  )
  assert.match(body, /orca bot item done/)
  assert.match(body, /结束本轮/)
  assert.match(body, /请勿对本来信调用 orca orchestration reply/, 'the body carries the canonical no-reply rule')
  assert.match(body, /terminal_not_found/)
  assert.match(body, /清理由 task-flow 看板统一发起/)
  assert.doesNotMatch(body, /orca orchestration reply --id/)
})

test('auto_clean stops, releases and seeds per-target cleanup without mailing a blanket handoff', async () => {
  const rec = recorder()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'auto_clean' },
    tree: tree({
      pm: { workers: [worker('ctx-pm')] },
      exp: { workers: [worker('ctx-exp', { active: false, state: 'done' })] },
    }),
    inspection: inspectCleanup({ cardId: 'chat-root', tree: tree(), gitProbes: {} }),
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(rec.stops, ['ctx-pm'])
  assert.deepEqual(rec.releases, ['ctx-exp'])
  assert.deepEqual(rec.handoffs, [], 'the fast path decides per target instead of mailing every chat')
  assert.equal(result.cleanupState, 'cleaning')
  assert.deepEqual(result.pendingChatIds, ['chat-exp', 'chat-pm'])
  assert.equal(result.state.state, 'cleaning')
  assert.deepEqual(Object.keys(result.state.targets ?? {}).sort(), ['chat-exp', 'chat-pm'])
  assert.match(result.message, /已停止 1 个 Worker/)
})

test('keep_changes_close_sessions says the local changes stay put', async () => {
  const rec = recorder()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'keep_changes_close_sessions' },
    tree: tree(),
    inspection: inspectCleanup({ cardId: 'chat-root', tree: tree(), gitProbes: {} }),
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.match(result.message, /保留本地改动/)
})

test('the standard cascade seeds every open downstream target and mails nothing itself', async () => {
  const rec = recorder({ failHandoff: true })
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'auto_clean' },
    tree: tree(),
    inspection: inspectCleanup({ cardId: 'chat-root', tree: tree(), gitProbes: {} }),
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(result.pendingChatIds, ['chat-exp', 'chat-pm'])
  assert.equal(rec.handoffs.length, 0)
  assert.equal(result.warnings.length, 0)
  assert.deepEqual(Object.keys(result.state.targets ?? {}).sort(), ['chat-exp', 'chat-pm'])
})

test('delegating a closeout opens a new chat with the structured tier A request', async () => {
  const rec = recorder()
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({
      pm: {
        worktrees: [
          {
            path: '/repo/.worktrees/pm',
            repo: 'repo',
            branch: 'feat/pm',
            pr: '#12',
            isMainWorktree: false,
            isDirty: true,
            changedFiles: [{ code: 'M', path: 'src/a.ts' }],
            aheadCount: 1,
            hasUpstream: true,
          },
        ],
      },
    }),
    gitProbes: {
      '/repo/.worktrees/pm': {
        path: '/repo/.worktrees/pm',
        isRepo: true,
        branch: 'feat/pm',
        hasUpstream: true,
        aheadCount: 1,
        isDirty: true,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
  })
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: tree(),
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(rec.handoffs.length, 1)
  assert.equal(rec.handoffs[0]?.bot, 'Closeout')
  assert.equal(rec.handoffs[0]?.chat, 'new')
  assert.match(rec.handoffs[0]?.subject ?? '', /task-flow:closeout:A/)
  assert.match(rec.handoffs[0]?.body ?? '', /档位 A/)
  assert.match(rec.handoffs[0]?.body ?? '', /M src\/a\.ts/)
  assert.match(rec.handoffs[0]?.body ?? '', /绝对路径：\/repo\/\.worktrees\/pm/)
  assert.equal(result.cleanupState, 'closing_out')
  assert.equal(result.closeoutChatId, 'chat-closeout')
})

test('tier B is honoured and a missing closeout bot falls back to the executor chat', async () => {
  const rec = recorder()
  const { tree: built, inspection } = delegationFixture()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean', closeoutTier: 'B' },
    tree: built,
    inspection,
    closeoutBot: null,
    fallbackChat: { botId: 'bot-pm', botName: 'Bot PM', chatId: 'chat-pm' },
    io: rec.io,
  })
  assert.equal(rec.handoffs[0]?.bot, 'Bot PM')
  assert.equal(rec.handoffs[0]?.chat, 'chat-pm')
  assert.match(rec.handoffs[0]?.subject ?? '', /closeout:B/)
  assert.match(rec.handoffs[0]?.body ?? '', /合并 PR/)
  assert.equal(result.cleanupState, 'closing_out')
})

test('a delegation stops the workers still writing into the worktrees before it hands off', async () => {
  const rec = recorder()
  const { tree: busy, inspection } = delegationFixture({ pm: { workers: [worker('ctx-pm')] } })
  assert.equal(inspection.activeWorkers.length, 1)
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: busy,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(rec.events, ['stop:ctx-pm', 'handoff:new'], 'the writer stops before the closeout is asked')
  assert.equal(result.cleanupState, 'closing_out')
})

test('a fallback closeout with no chat id in its receipt records the executor chat', async () => {
  const rec = recorder({ handoffChatId: '' })
  const { tree: built, inspection } = delegationFixture()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: null,
    fallbackChat: { botId: 'bot-pm', botName: 'Bot PM', chatId: 'chat-pm' },
    io: rec.io,
  })
  assert.equal(rec.handoffs[0]?.chat, 'chat-pm')
  assert.equal(result.closeoutChatId, 'chat-pm')
  assert.equal(result.state.closeoutChatId, 'chat-pm')
})

test('delegation without any target blocks instead of guessing', async () => {
  const rec = recorder()
  const { tree: built, inspection } = delegationFixture()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(result.cleanupState, 'blocked')
  assert.equal(rec.handoffs.length, 0)
})

test('the closeout request names the tier constraints and the exact files', () => {
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: tree(),
    gitProbes: {},
  })
  const subject = buildCloseoutRequestSubject(inspection, 'A')
  const body = buildCloseoutRequestBody({ inspection, tree: tree(), tier: 'A' })
  assert.match(subject, /task-flow:closeout:A/)
  assert.match(body, /不要 `git add -A`/)
  assert.match(body, /不要删除本地未提交的代码/)
})

test('advanceCleanup reclaims once every tracked chat is closed', () => {
  const state: NonNullable<StoredCardState['cleanup']> = {
    state: 'cleaning',
    mode: 'auto_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: ['chat-pm'],
  }
  const waiting = advanceCleanup({
    state,
    chatsClosed: { 'chat-pm': false },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(waiting.state, 'cleaning')
  assert.deepEqual(waiting.actions, ['none'])
  assert.match(waiting.message, /等待 1 个下游会话回收/)

  const reclaimed = advanceCleanup({
    state,
    chatsClosed: { 'chat-pm': true },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 2000,
  })
  assert.equal(reclaimed.state, 'reclaimed')
  assert.deepEqual(reclaimed.actions, ['reclaim'])
})

test('a session stuck in a foreground tab gets the friendly hint after the window', () => {
  const state: NonNullable<StoredCardState['cleanup']> = {
    state: 'cleaning',
    mode: 'auto_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: ['chat-pm'],
  }
  const late = advanceCleanup({
    state,
    chatsClosed: { 'chat-pm': false },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_TIMEOUT_MS + 1,
  })
  assert.equal(late.state, 'cleaning')
  assert.match(late.message, /前台标签页/)
})

test('closing_out waits, then continues only when Git is clean again', () => {
  const base: NonNullable<StoredCardState['cleanup']> = {
    state: 'closing_out',
    mode: 'delegate_closeout_then_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: [],
    closeoutChatId: 'chat-closeout',
  }

  const waiting = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: ['/repo/.worktrees/pm'],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(waiting.state, 'closing_out')
  assert.deepEqual(waiting.actions, ['none'])

  const timedOut = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLOSEOUT_TIMEOUT_MS.A + 1,
  })
  assert.equal(timedOut.state, 'blocked')

  const clean = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm') },
    worktreePaths: ['/repo/.worktrees/pm'],
    closeoutReplyObserved: true,
    now: NOW + 2000,
  })
  assert.deepEqual(clean.actions, ['continue_clean'])

  const stillDirty = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {
      '/repo/.worktrees/pm': {
        path: '/repo/.worktrees/pm',
        isRepo: true,
        branch: 'feat/pm',
        hasUpstream: true,
        aheadCount: 0,
        isDirty: true,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
    worktreePaths: ['/repo/.worktrees/pm'],
    closeoutReplyObserved: true,
    now: NOW + 3000,
  })
  assert.equal(stillDirty.state, 'blocked')
  assert.deepEqual(stillDirty.actions, ['blocked'])
  assert.match(stillDirty.message, /src\/a\.ts/)
  assert.match(stillDirty.message, /pm/)
  assert.doesNotMatch(stillDirty.message, /\/repo\/\.worktrees\/pm/)
})

test('a closeout waits minutes, not the 45s reclaim window, before it is called blocked', () => {
  const base: NonNullable<StoredCardState['cleanup']> = {
    state: 'closing_out',
    mode: 'delegate_closeout_then_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: [],
    closeoutChatId: 'chat-closeout',
    closeoutTier: 'A',
  }

  // Past the cleaning window but well inside a real precise commit: still waiting, never blocked.
  const tierAWaiting = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_TIMEOUT_MS + 1,
  })
  assert.equal(tierAWaiting.state, 'closing_out')
  assert.deepEqual(tierAWaiting.actions, ['none'])
  assert.match(tierAWaiting.message, /等待收尾 Bot 回报/)

  // Tier A expires at 10 minutes.
  const tierAExpired = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLOSEOUT_TIMEOUT_MS.A + 1,
  })
  assert.equal(tierAExpired.state, 'blocked')

  // Tier B also merges the PR and cleans branches/worktrees, so it gets 20 minutes.
  const tierB: NonNullable<StoredCardState['cleanup']> = { ...base, closeoutTier: 'B' }
  const tierBStillWaiting = advanceCleanup({
    state: tierB,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLOSEOUT_TIMEOUT_MS.A + 1,
  })
  assert.equal(tierBStillWaiting.state, 'closing_out')

  const tierBExpired = advanceCleanup({
    state: tierB,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLOSEOUT_TIMEOUT_MS.B + 1,
  })
  assert.equal(tierBExpired.state, 'blocked')
  assert.deepEqual(tierBExpired.actions, ['blocked'])
})

test('a delegation stores the tier the poll window is measured against', async () => {
  const rec = recorder()
  const { tree: built, inspection } = delegationFixture()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean', closeoutTier: 'B' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(result.state.closeoutTier, 'B')
  assert.equal(result.state.state, 'closing_out')
})

test('a settled cleanup state is never re-entered', () => {
  const state: NonNullable<StoredCardState['cleanup']> = {
    state: 'reclaimed',
    mode: 'auto_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: [],
  }
  const result = advanceCleanup({
    state,
    chatsClosed: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 10,
  })
  assert.deepEqual(result.actions, ['none'])
  assert.equal(result.state, 'reclaimed')
})

/* ------------------------------------------------------------------ 0.5.3 closeout fixes */

test('a --chat new receipt without a chat id resolves the closeout chat from the inbox', async () => {
  // `orca orchestration send --chat new` prints no chat id: without the inbox fallback the cleanup
  // state had no `closeoutChatId`, so `advanceCleanups` could never observe the closeout reply and
  // waited out the whole 600s window before calling it blocked.
  const rec = recorder({ handoffChatId: '', inboxChatId: 'chat-closeout-new' })
  const { tree: built, inspection } = delegationFixture()
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(rec.handoffs[0]?.chat, 'new')
  assert.equal(result.closeoutChatId, 'chat-closeout-new', 'the resolved chat id is reported')
  assert.equal(result.state.closeoutChatId, 'chat-closeout-new', 'and persisted for the poll')
})

test('the closeout request asks for a chat reply, never an orca orchestration reply to the plugin', () => {
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({ root: { chatTitle: 'plugin:task-flow: 检查 ux 审计师的工作方式' } }),
    gitProbes: {},
  })
  const body = buildCloseoutRequestBody({ inspection, tree: tree({ root: { chatTitle: 'plugin:task-flow: 检查 ux 审计师的工作方式' } }), tier: 'A' })
  assert.equal(
    /用 `orca orchestration reply` 回传/.test(body),
    false,
    'the old instruction to reply to the plugin sender is gone',
  )
  assert.doesNotMatch(body, /orca orchestration reply/)
  assert.match(body, /直接在本会话输出最终结果消息/)
  assert.match(body, /清理由 task-flow 看板统一发起/)
  assert.match(body, /插件会自动观测/, 'the bot is told how the board notices it finished')
  // The「原任务主题」line carries the task's clean title, never the closeout request subject.
  assert.match(body, /原任务主题：检查 ux 审计师的工作方式/)
  assert.doesNotMatch(body, /原任务主题：\[task-flow:closeout/)
})

test('a worktree the caller knows is gone is excluded from the closeout inspection', () => {
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({
      pm: {
        worktrees: [
          {
            path: '/repo/.worktrees/pm',
            repo: 'repo',
            branch: 'feat/pm',
            pr: null,
            isMainWorktree: false,
            isDirty: true,
            changedFiles: [{ code: 'M', path: 'src/a.ts' }],
            aheadCount: 0,
            hasUpstream: true,
          },
          {
            path: '/repo/.worktrees/gone',
            repo: 'repo',
            branch: 'feat/gone',
            pr: null,
            isMainWorktree: false,
            isDirty: true,
            changedFiles: [{ code: 'M', path: 'src/b.ts' }],
            aheadCount: 0,
            hasUpstream: true,
          },
        ],
      },
    }),
    gitProbes: {},
    excludePaths: ['/repo/.worktrees/gone'],
  })
  assert.deepEqual(
    inspection.worktrees.map((worktree) => worktree.path),
    ['/repo/.worktrees/pm'],
    'the deleted ghost never reaches the modal or the closeout request',
  )
  assert.equal(
    inspection.reasons.some((reason) => reason.includes('/repo/.worktrees/gone')),
    false,
  )
})

/* --------------------------------------------------------------- 0.5.5 cleaning reclaim fixes */

function cleaningState(startedAt = NOW): NonNullable<StoredCardState['cleanup']> {
  return {
    state: 'cleaning',
    mode: 'auto_clean',
    startedAt,
    updatedAt: startedAt,
    pendingChatIds: ['chat-pm'],
  }
}

function settledFacts(patch: Partial<ChatCleanupFacts> = {}): ChatCleanupFacts {
  return {
    closed: false,
    openItemsCount: 0,
    activeWorkerCount: 0,
    hasWorkingAgent: false,
    lastActivityAt: NOW,
    ...patch,
  }
}

test('a non-closed chat with zero open items, no workers and no working agent is reclaimed (activity-settled)', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    gitProbes: {},
    worktreePaths: [],
    closeSupported: false,
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'reclaimed', 'a settled non-closed chat must not stick in「收尾中」')
  assert.deepEqual(result.actions, ['reclaim'])
  assert.deepEqual(result.pendingChatIds, [])
})

test('a non-closed chat settled only by the 15s grace window is reclaimed (idle before cleanup)', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW - 60_000 }) },
    gitProbes: {},
    worktreePaths: [],
    closeSupported: false,
    closeoutReplyObserved: false,
    now: NOW + CLEANING_SETTLE_GRACE_MS,
  })
  assert.equal(result.state, 'reclaimed')
  assert.deepEqual(result.actions, ['reclaim'])
})

test('a planned keepalive item keeps the chat open even when everything else is settled', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ openItemsCount: 1, lastActivityAt: NOW }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_SETTLE_GRACE_MS + 1,
  })
  assert.equal(result.state, 'cleaning')
  assert.deepEqual(result.actions, ['none'])
  assert.deepEqual(result.pendingChatIds, ['chat-pm'])
})

test('a working agent or a just-sent cleanup (inside grace, no activity yet) is never reclaimed', () => {
  const working = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ hasWorkingAgent: true, lastActivityAt: NOW }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_SETTLE_GRACE_MS + 1,
  })
  assert.equal(working.state, 'blocked', 'a running/waiting Agent is a safety red line')
  assert.match(working.message, /运行中|等待回复/)

  const justSent = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW - 5000 }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 2000, // 2s after the handoff, still inside the 15s grace, lastActivityAt < startedAt
  })
  assert.equal(justSent.state, 'cleaning', 'the startup window is never treated as already settled')
  assert.deepEqual(justSent.actions, ['none'])
})

test('unknown item count is never read as zero open items', () => {
  const unknown = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ openItemsCount: null, lastActivityAt: NOW }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_SETTLE_GRACE_MS + 1,
  })
  assert.equal(unknown.state, 'blocked', 'a failed item probe is fail-safe unknown and blocks archiving')
  assert.match(unknown.message, /探针失败/)
  assert.deepEqual(unknown.pendingChatIds, ['chat-pm'])

  const missing = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: {},
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_SETTLE_GRACE_MS + 1,
  })
  assert.equal(missing.state, 'cleaning', 'a chat with no facts at all can only reclaim via Condition A')
})

test('past the soft window it keeps cleaning with a hint, and never blocks permanently at the old hard timeout', () => {
  const soft = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ openItemsCount: 2 }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_TIMEOUT_MS + 1,
  })
  assert.equal(soft.state, 'cleaning')
  assert.match(soft.message, /前台标签页/)

  // The old 180s hard stop used to flip the card to a permanent `blocked`. It is gone: the card keeps
  // `cleaning` (with the hint) so the full-scan Orphan Reaper keeps converging the residual sessions.
  const hard = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ openItemsCount: 2 }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_HARD_TIMEOUT_MS + 1,
  })
  assert.equal(hard.state, 'cleaning', 'past the old hard window it stays in「收尾中」instead of a permanent blocked')
  assert.deepEqual(hard.actions, ['none'])
  assert.doesNotMatch(hard.message, /收尾超时/)
  // Past the old hard window the card now names what is stuck (diagnostic) and drops to background review.
  assert.match(hard.message, /收尾未完成/)
  assert.doesNotMatch(hard.message, /chat-pm/)
  assert.match(hard.message, /2 个未关闭 Item/)
  assert.match(hard.message, /降频后台复查/)
  assert.deepEqual(hard.pendingChatIds, ['chat-pm'])
})

test('a prefixed pending chat id is normalised before the chatsClosed / chatFacts lookup', () => {
  // A legacy persisted id may still carry a `chat:` / `orca_session_id:` prefix; without normalisation
  // it would silently miss `chatsClosed` / `chatFacts` and keep a settled chat「收尾中」forever.
  const closed = advanceCleanup({
    state: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: NOW,
      updatedAt: NOW,
      pendingChatIds: ['orca_session_id:chat-pm'],
    },
    chatsClosed: { 'chat-pm': true },
    gitProbes: {},
    worktreePaths: [],
    closeSupported: false,
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(closed.state, 'reclaimed', 'a prefixed id still matches its bare chatsClosed entry')

  const settled = advanceCleanup({
    state: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: NOW,
      updatedAt: NOW,
      pendingChatIds: ['chat:chat-pm'],
    },
    chatsClosed: {},
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    gitProbes: {},
    worktreePaths: [],
    closeSupported: false,
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(settled.state, 'reclaimed', 'a prefixed id still matches its bare chatFacts entry')
  assert.deepEqual(settled.pendingChatIds, [])
})

test('an unknown item status past the old hard window keeps cleaning without claiming open items', () => {
  const stillCleaning = advanceCleanup({
    state: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: NOW,
      updatedAt: NOW,
      pendingChatIds: ['chat-pm'],
    },
    chatsClosed: { 'chat-pm': false },
    // Unknown item status: the card must not claim「仍有未关闭 Item」as if it knew about open items.
    chatFacts: { 'chat-pm': settledFacts({ openItemsCount: null }) },
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + CLEANING_HARD_TIMEOUT_MS + 1,
  })
  assert.equal(stillCleaning.state, 'blocked', 'unknown item status is fail-safe and blocks archiving')
  assert.match(stillCleaning.message, /探针失败/)
  assert.doesNotMatch(stillCleaning.message, /仍有未关闭 Item 或运行中任务/)
  assert.doesNotMatch(stillCleaning.message, /收尾超时/)
})

test('a deleted sub-worktree stays excluded from cleanup even after its repo is attributed', () => {
  const repoUuid = '11111111-1111-4111-8111-111111111111'
  const deleted = '/repos/RepoAlpha/.worktrees/wt-feature-a'
  const input: GraphInput = {
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [
        {
          uid: 'item-root',
          title: '根 Item',
          status: 'in_progress',
          chat: { id: 'chat-root' },
          links: [{ kind: 'dispatch', ref: 'ctx_w' }],
        },
      ],
    },
    workByBot: { 'bot-orch': [] },
    worktrees: [{ worktreeId: `${repoUuid}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true }],
    workers: [
      {
        dispatchId: 'ctx_w',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        workspace: `${repoUuid}::${deleted}`,
        startedAt: NOW - 5000,
        terminal: 'term-w',
      },
    ],
    workerDetails: {},
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
  }
  const tree = buildGraph(input).trees[0]!
  // The fix now attributes the deleted path to RepoAlpha...
  const ghost = tree.nodes.flatMap((node) => node.worktrees).find((worktree) => worktree.path === deleted)
  assert.equal(ghost?.repo, 'RepoAlpha', 'the deleted sub-worktree carries its repo for display')

  // ...but cleanup still excludes it: a probe would only invent an error for a folder that is gone.
  const inspection = inspectCleanup({ cardId: 'chat-root', tree, gitProbes: {}, excludePaths: [deleted] })
  assert.equal(
    inspection.worktrees.some((worktree) => worktree.path === deleted),
    false,
    'the deleted ghost never reaches the closeout modal or request',
  )
})

test('a repo attributed only by startOptions.repo has no worktree node and never trips cleanup', () => {
  const repoUuid = '11111111-1111-4111-8111-111111111111'
  const input: GraphInput = {
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [
        {
          uid: 'item-root',
          title: '根 Item',
          status: 'in_progress',
          chat: { id: 'chat-root' },
          links: [{ kind: 'dispatch', ref: 'ctx_w' }],
        },
      ],
    },
    workByBot: { 'bot-orch': [] },
    worktrees: [
      { worktreeId: `${repoUuid}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true },
    ],
    // The dispatch fell out of worker-list; only its cached detail names the repo, and it carries no
    // resolvable workspace path at all.
    workers: [],
    workerDetails: { ctx_w: { worker: { startOptions: { repo: 'RepoAlpha' } } } },
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {},
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
  }
  const graph = buildGraph(input)
  const tree = graph.trees[0]!
  assert.deepEqual(graph.cards[0]?.projects, ['RepoAlpha'], 'the launch repo still names the project')
  const node = tree.nodes.find((candidate) => candidate.chatId === 'chat-root')!
  assert.deepEqual(node.worktrees, [], 'no worktree node is invented for a path-less worker')
  assert.equal(node.workers[0]?.workspacePath, undefined, 'no workspacePath is invented either')

  const inspection = inspectCleanup({ cardId: 'chat-root', tree, gitProbes: {} })
  assert.deepEqual(inspection.worktrees, [], 'a path-less attribution never reaches the closeout modal')
  assert.equal(
    inspection.reasons.some((reason) => reason.includes('/repos/RepoAlpha')),
    false,
    'no phantom worktree reason is reported',
  )
})
/* ---------------------------------------------------- 1A/2A/A4/A5 main & worktree guards */

function wt(path: string, patch: Partial<SessionNode['worktrees'][number]> = {}): SessionNode['worktrees'][number] {
  return {
    path,
    repo: 'repo',
    branch: 'feat/x',
    pr: null,
    isMainWorktree: false,
    isDirty: false,
    changedFiles: [],
    aheadCount: 0,
    hasUpstream: true,
    ...patch,
  }
}

test('all-main worktrees downgrade a requested tier B to tier A and never ask to delete branches', async () => {
  const rec = recorder()
  const only = 'chat-root'
  const built = tree({
    pm: {
      worktrees: [wt('/repo/.worktrees/main', { isMainWorktree: true, isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] })],
    },
  })
  const inspection = inspectCleanup({
    cardId: only,
    tree: built,
    gitProbes: { '/repo/.worktrees/main': { path: '/repo/.worktrees/main', isRepo: true, branch: 'feat/x', hasUpstream: true, aheadCount: 0, isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] } },
  })
  const result = await executeCleanup({
    request: { cardId: only, mode: 'delegate_closeout_then_clean', closeoutTier: 'B' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(result.state.closeoutTier, 'A', 'all-main downgrades the stored tier to A')
  assert.match(rec.handoffs[0]?.subject ?? '', /closeout:A/, 'the subject never advertises a destructive tier B')
  assert.match(rec.handoffs[0]?.body ?? '', /严禁删除主 worktree/) 
  assert.match(rec.handoffs[0]?.body ?? '', /严禁删除或切换主分支/)
  assert.match(rec.handoffs[0]?.body ?? '', /全部是主 worktree/)
})

test('a main worktree mixed with a child worktree keeps tier B but restricts the main one', () => {
  const built = tree({
    pm: {
      worktrees: [
        wt('/repo/.worktrees/main', { isMainWorktree: true, isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] }),
        wt('/repo/.worktrees/child', { isDirty: true, changedFiles: [{ code: 'M', path: 'src/b.ts' }] }),
      ],
    },
  })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/.worktrees/main': { path: '/repo/.worktrees/main', isRepo: true, branch: 'feat/main', hasUpstream: true, aheadCount: 0, isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] },
      '/repo/.worktrees/child': { path: '/repo/.worktrees/child', isRepo: true, branch: 'feat/child', hasUpstream: true, aheadCount: 0, isDirty: true, changedFiles: [{ code: 'M', path: 'src/b.ts' }] },
    },
  })
  const body = buildCloseoutRequestBody({ inspection, tree: built, tier: 'B' })
  assert.match(body, /严禁删除主 worktree/, 'the main worktree keeps the hard guard even at tier B')
  assert.match(body, /可清理的非主 worktree/, 'the child worktree is the only thing tier B may clean')
  assert.match(body, /角色：主 worktree（仅提交推送，严禁删除或切换主分支）/)
})

test('a delegate request with zero Git worktrees degrades to the standard cascade, never an empty request', async () => {
  const rec = recorder()
  // The tree has downstream chats but no worktree at all: a delegation would ask a bot to clean nothing.
  const built = tree()
  const inspection = inspectCleanup({ cardId: 'chat-root', tree: built, gitProbes: {} })
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(result.cleanupState, 'cleaning', 'it runs the standard cascade instead of closing_out')
  assert.equal(rec.handoffs.length, 0, 'no empty closeout request and no blanket cleanup handoff is sent')
  assert.deepEqual(
    result.pendingChatIds,
    ['chat-exp', 'chat-pm'],
    'the downstream chats are still tracked as independent targets',
  )
})

test('cleanChildWorktrees lists only clean, Git, non-main worktrees', () => {
  const built = tree({
    pm: {
      worktrees: [
        wt('/repo/.worktrees/main', { isMainWorktree: true }),
        wt('/repo/.worktrees/clean-child'),
        wt('/repo/.worktrees/dirty-child', { isDirty: true, changedFiles: [{ code: 'M', path: 'src/x.ts' }] }),
        wt('/repo/.worktrees/not-git'),
      ],
    },
  })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/.worktrees/main': cleanProbe('/repo/.worktrees/main'),
      '/repo/.worktrees/clean-child': cleanProbe('/repo/.worktrees/clean-child'),
      '/repo/.worktrees/dirty-child': { path: '/repo/.worktrees/dirty-child', isRepo: true, branch: 'feat/x', hasUpstream: true, aheadCount: 0, isDirty: true, changedFiles: [{ code: 'M', path: 'src/x.ts' }] },
      '/repo/.worktrees/not-git': { path: '/repo/.worktrees/not-git', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [] },
    },
  })
  assert.deepEqual(
    (inspection.cleanChildWorktrees ?? []).map((worktree) => worktree.path),
    ['/repo/.worktrees/clean-child'],
    'a clean main worktree, a dirty child and a non-Git folder are never offered',
  )
})

test('a folder that exists but is not a Git repository is clean and never a dirty reason', () => {
  const built = tree({ pm: { worktrees: [wt('/repo/plain')] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/plain': { path: '/repo/plain', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [] },
    },
  })
  assert.equal(inspection.isClean, true, 'a non-Git folder has no Git changes to protect')
  assert.deepEqual(inspection.reasons, [])
})

test('a ghost worktree the probe reports as missing is excluded from the inspection', () => {
  const built = tree({ pm: { worktrees: [wt('/repo/.worktrees/gone', { isDirty: true, changedFiles: [{ code: 'M', path: 'src/gone.ts' }] })] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/.worktrees/gone': { path: '/repo/.worktrees/gone', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [], missing: true },
    },
  })
  assert.deepEqual(inspection.worktrees.map((worktree) => worktree.path), [], 'a ghost never reaches the modal or the request')
  assert.equal(inspection.reasons.some((reason) => reason.includes('/repo/.worktrees/gone')), false)
})

test('a closing_out path that is now a ghost (missing) or a non-Git folder never blocks the continuation', () => {
  const base: NonNullable<StoredCardState['cleanup']> = {
    state: 'closing_out',
    mode: 'delegate_closeout_then_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: [],
    closeoutChatId: 'chat-closeout',
  }
  const ghost = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {
      '/repo/.worktrees/gone': { path: '/repo/.worktrees/gone', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [], missing: true },
    },
    worktreePaths: ['/repo/.worktrees/gone'],
    closeoutReplyObserved: true,
    now: NOW + 2000,
  })
  assert.deepEqual(ghost.actions, ['continue_clean'], 'a ghost deleted externally advances to cleaning, never blocked')

  const nonGit = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {
      '/repo/plain': { path: '/repo/plain', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [] },
    },
    worktreePaths: ['/repo/plain'],
    closeoutReplyObserved: true,
    now: NOW + 2000,
  })
  assert.deepEqual(nonGit.actions, ['continue_clean'], 'a non-Git folder has no changes to block on')
})

/* -------------------------------------------- review round: EACCES / non-Git / tier guards */

test('an EACCES worktree (isRepo false + probeError) is never treated as non-Git and still delegates', async () => {
  const rec = recorder()
  const built = tree({ pm: { worktrees: [wt('/repo/locked')] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/locked': { path: '/repo/locked', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [], error: 'EACCES: permission denied' },
    },
  })
  assert.equal(inspection.isClean, false, 'a worktree we could not probe is not clean')
  assert.ok(inspection.reasons.some((reason) => /探测失败/.test(reason)))
  assert.deepEqual(closeableWorktrees(inspection).map((w) => w.path), ['/repo/locked'], 'an EACCES worktree stays protected, not dropped as non-Git')

  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.equal(result.cleanupState, 'closing_out', 'a protected worktree keeps the delegation (no A5 degrade)')
  assert.equal(rec.handoffs.length, 1)
})

test('a main worktree plus a non-Git folder downgrades tier B and never mentions the non-Git folder', () => {
  const built = tree({
    pm: {
      worktrees: [
        wt('/repo/.worktrees/main', { isMainWorktree: true, isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] }),
        wt('/repo/plain'),
      ],
    },
  })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/.worktrees/main': { path: '/repo/.worktrees/main', isRepo: true, branch: 'feat/main', hasUpstream: true, aheadCount: 0, isDirty: true, changedFiles: [{ code: 'M', path: 'src/a.ts' }] },
      '/repo/plain': { path: '/repo/plain', isRepo: false, branch: null, hasUpstream: false, aheadCount: 0, isDirty: false, changedFiles: [] },
    },
  })
  assert.equal(closeoutTierForInspection(inspection, 'B'), 'A', 'the only closeable worktree is the main one')
  const subject = buildCloseoutRequestSubject(inspection, 'B')
  const body = buildCloseoutRequestBody({ inspection, tree: built, tier: 'B' })
  assert.match(subject, /closeout:A/)
  assert.doesNotMatch(subject, /closeout:B/)
  assert.doesNotMatch(body, /closeout:B/)
  assert.doesNotMatch(body, /\/repo\/plain/, 'a confirmed non-Git folder never appears in the closeout request')
  assert.match(body, /严禁删除主 worktree/)
})

/* ---------------------------------- 0.5.12: pushed-without-`-u` main worktree + upstream guidance */

test('a main worktree pushed without -u is clean and continues the cleanup', () => {
  // `probeGit` now resolves `refs/remotes/origin/main` when `@{u}` is unset, so a fully pushed main
  // worktree reports `hasUpstream: true, aheadCount: 0`. That exact probe used to read「没有上游分支」
  // and pinned the card in「异常阻塞」no matter what the closeout bot did.
  const built = tree({ pm: { worktrees: [wt('/repo/main', { isMainWorktree: true, branch: 'main' })] } })
  const probe: GitProbe = {
    path: '/repo/main',
    isRepo: true,
    branch: 'main',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
  }
  const inspection = inspectCleanup({ cardId: 'chat-root', tree: built, gitProbes: { '/repo/main': probe } })
  assert.equal(inspection.isClean, true)
  assert.deepEqual(inspection.reasons, [])

  const advanced = advanceCleanup({
    state: {
      state: 'closing_out',
      mode: 'delegate_closeout_then_clean',
      startedAt: NOW,
      updatedAt: NOW,
      pendingChatIds: [],
      closeoutChatId: 'chat-closeout',
      closeoutTier: 'A',
    },
    chatsClosed: {},
    gitProbes: { '/repo/main': probe },
    worktreePaths: ['/repo/main'],
    closeoutReplyObserved: true,
    now: NOW + 2000,
  })
  assert.deepEqual(advanced.actions, ['continue_clean'], 'a pushed main worktree never re-blocks the card')
})

test('the closeout request tells the bot to configure a missing upstream', () => {
  const built = tree({ pm: { worktrees: [wt('/repo/.worktrees/pm', { branch: 'feat/pm', hasUpstream: false })] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: {
      '/repo/.worktrees/pm': {
        path: '/repo/.worktrees/pm',
        isRepo: true,
        branch: 'feat/pm',
        hasUpstream: false,
        aheadCount: 0,
        isDirty: true,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
  })
  const body = buildCloseoutRequestBody({ inspection, tree: built, tier: 'A' })
  assert.match(body, /git push -u/, 'the request names the push -u way to set an upstream')
  assert.match(body, /git branch --set-upstream-to=/, 'and the set-upstream-to way for an existing remote branch')
  assert.match(body, /\/repo\/\.worktrees\/pm/, 'the worktree missing its upstream is named')
  assert.match(body, /没有上游分支|上游跟踪/, 'the request says the plugin re-check will block without it')
  assert.match(body, /没有任何远端/, 'a repo with no remote at all must stop and say why')
})

test('a fully pushed closeout request carries no redundant upstream guidance', () => {
  const built = tree({ pm: { worktrees: [wt('/repo/.worktrees/pm', { branch: 'feat/pm' })] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
  })
  const body = buildCloseoutRequestBody({ inspection, tree: built, tier: 'A' })
  assert.doesNotMatch(body, /set-upstream-to/)
  assert.doesNotMatch(body, /git push -u/)
  assert.doesNotMatch(body, /上游跟踪/)
})

/* ------------------------------------------------------------------ 0.6.0 closeChats chain */

test('classifyCloseRefusal maps fixed English reasons to v0.10 categories and preserves raw reason text', () => {
  const looking = classifyCloseRefusal('Someone is looking at it.')
  assert.equal(looking.kind, 'looking')
  assert.equal(looking.category, 'looking')
  assert.equal(looking.retryable, true)
  assert.equal(looking.reasonText, 'Someone is looking at it.')
  assert.equal(looking.message, 'Someone is looking at it.')

  const openItems = classifyCloseRefusal('It has open items.')
  assert.equal(openItems.category, 'open_items')
  assert.equal(openItems.kind, 'blocked')
  assert.equal(openItems.reasonText, 'It has open items.')

  const working = classifyCloseRefusal('It is working, has a message waiting, or waits for an answer.')
  assert.equal(working.category, 'safety')
  assert.equal(working.kind, 'blocked')
  assert.equal(working.reasonText, 'It is working, has a message waiting, or waits for an answer.')

  const platform = classifyCloseRefusal('It has running workers, unread mail or an unanswered request.')
  assert.equal(platform.category, 'hard_platform')
  assert.equal(platform.reasonText, 'It has running workers, unread mail or an unanswered request.')

  for (const reason of [
    'An automation runs in it.',
    'Something unexpected.',
  ]) {
    const classified = classifyCloseRefusal(reason)
    assert.equal(classified.retryable, false, reason)
    assert.equal(classified.reasonText, reason)
  }
  for (const reason of [
    'It is a Home Chat.',
    'It belongs to a group chat.',
    'It answers a conversation in another app, such as Slack.',
  ]) {
    const manual = classifyCloseRefusal(reason)
    assert.equal(manual.category, 'manual', reason)
    assert.equal(manual.retryable, false)
    assert.equal(manual.reasonText, reason)
  }
  assert.equal(classifyCloseRefusal('Something unexpected.').category, 'unknown')
  // Empty/whitespace raw reasons fall back to the categorized Chinese text.
  const empty = classifyCloseRefusal('   ')
  assert.equal(empty.category, 'unknown')
  assert.equal(empty.reasonText, reasonTextForCategory('unknown'))
  assert.match(classifyCloseRefusal('').message, /Orca 拒绝关闭该会话/)
})

test('P0-3/P1-5: classifyCloseRefusal keeps unknown raw errors verbatim (including paths)', () => {
  const raw = 'Command failed: /Applications/Orca.app/bin/orca bot chats close'
  const classified = classifyCloseRefusal(raw)
  assert.equal(classified.category, 'unknown')
  assert.equal(classified.message, raw)
  assert.equal(classified.reasonText, raw)
  // An already-Chinese fallback stays verbatim too.
  assert.equal(classifyCloseRefusal('Orca 拒绝关闭该会话').message, 'Orca 拒绝关闭该会话')
  assert.equal(classifyCloseRefusal('需人工处理：某原因').message, '需人工处理：某原因')
})

test('closeCandidatesFor only returns Condition-B settled, still-open chats', () => {
  const candidates = closeCandidatesFor({
    pendingChatIds: ['chat-a', 'chat-b', 'chat-c'],
    chatsClosed: { 'chat-a': false, 'chat-b': false, 'chat-c': false },
    chatFacts: {
      'chat-a': settledFacts({ lastActivityAt: NOW }),
      'chat-b': settledFacts({ openItemsCount: 1, lastActivityAt: NOW }),
      'chat-c': settledFacts({ lastActivityAt: NOW, closed: true }),
    },
    startedAt: NOW,
    now: NOW + 1000,
  })
  assert.deepEqual(candidates, ['chat-a'])
  assert.equal(conditionBSatisfied(settledFacts({ activeWorkerCount: 1 }), NOW, NOW + 20_000), false)
  assert.equal(conditionBSatisfied(settledFacts({ hasWorkingAgent: true }), NOW, NOW + 20_000), false)
})

test('advanceCleanup reclaims on closed/already-closed close results', () => {
  for (const status of ['closed', 'already-closed'] as const) {
    const result = advanceCleanup({
      state: cleaningState(NOW),
      chatsClosed: { 'chat-pm': false },
      chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
      closeResults: { 'chat-pm': { chatId: 'chat-pm', title: null, status } },
      closeSupported: true,
      gitProbes: {},
      worktreePaths: [],
      closeoutReplyObserved: false,
      now: NOW + 1000,
    })
    assert.equal(result.state, 'reclaimed', status)
    assert.deepEqual(result.actions, ['reclaim'])
  }
})

test('advanceCleanup keeps cleaning with the looking hint and retryable issue when someone is viewing', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'Someone is looking at it.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'cleaning')
  assert.equal(result.message, 'Someone is looking at it.')
  assert.equal(result.issues.length, 1)
  assert.equal(result.issues[0]?.kind, 'looking')
  assert.equal(result.issues[0]?.retryable, true)
  assert.equal(result.issues[0]?.message, 'Someone is looking at it.')
  assert.equal(result.issues[0]?.reasonText, 'Someone is looking at it.')
  assert.equal(result.targets['chat-pm']?.lastReasonText, 'Someone is looking at it.')
  assert.deepEqual(result.pendingChatIds, ['chat-pm'])
})

test('advanceCleanup retries an open-items refusal boundedly instead of blocking forever', () => {
  const first = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'It has open items.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(first.state, 'cleaning')
  assert.equal(first.message, 'It has open items.')
  assert.equal(first.issues[0]?.category, 'open_items')
  assert.equal(first.issues[0]?.message, 'It has open items.')
  assert.equal(first.targets['chat-pm']?.state, 'retrying')
  assert.equal(first.targets['chat-pm']?.attempts, 1)
  assert.equal(first.targets['chat-pm']?.lastReasonText, 'It has open items.')
  assert.equal(first.targets['chat-pm']?.nextRetryAt, NOW + 1000 + 30_000)
})

test('advanceCleanup falls back to the categorized Chinese text when a refusal reason is empty', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: '   ' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'cleaning')
  assert.match(result.message, /Orca 拒绝关闭该会话/)
  assert.match(result.issues[0]?.message ?? '', /Orca 拒绝关闭该会话/)
  assert.match(result.targets['chat-pm']?.lastReasonText ?? '', /Orca 拒绝关闭该会话/)
})

test('advanceCleanup quarantines and safely archives a manual-only window', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'It is a Home Chat.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'reclaimed')
  assert.equal(result.archived, true)
  assert.equal(result.archivedAt, NOW + 1000)
  assert.equal(result.isolatedItems.length, 1)
  assert.equal(result.targets['chat-pm']?.state, 'quarantined')
  assert.equal(result.issues.length, 0, 'a quarantined window never shows as red blocking text')
  assert.doesNotMatch(result.message, /chat-pm/)
})

test('advanceCleanup bounds hard-platform refusals to 3 retries then isolates and archives', () => {
  let state = cleaningState(NOW)
  let now = NOW
  let last = advanceCleanup({
    state,
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'An automation runs in it.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now,
  })
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal(last.state, 'cleaning')
    assert.equal(last.targets['chat-pm']?.attempts, attempt)
    now = last.targets['chat-pm']?.nextRetryAt ?? now
    state = { ...state, targets: last.targets, pendingChatIds: last.pendingChatIds }
    last = advanceCleanup({
      state,
      chatsClosed: { 'chat-pm': false },
      chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
      closeResults: {
        'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'An automation runs in it.' },
      },
      closeSupported: true,
      gitProbes: {},
      worktreePaths: [],
      closeoutReplyObserved: false,
      now,
    })
  }
  assert.equal(last.state, 'reclaimed')
  assert.equal(last.isolatedItems.length, 1)
  assert.equal(last.targets['chat-pm']?.state, 'quarantined')
})

test('an older CLI without closeChats degrades to the pre-0.6 Condition B reclaim', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeSupported: false,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'reclaimed')
  assert.deepEqual(result.actions, ['reclaim'])
})

test('with closeChats supported, a missing close result is never reclaimed through old Condition B', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'cleaning')
  assert.deepEqual(result.pendingChatIds, ['chat-pm'])
  assert.equal(result.actions.includes('reclaim'), false)
})

/* ------------------------------------------------------------ v0.10.0 Issue #40 pure policy */

test('#40 旧 blocked 卡片首次推进自动收敛归档并隔离平台锁死窗口', () => {
  const result = advanceCleanup({
    state: {
      state: 'blocked',
      mode: 'auto_clean',
      startedAt: NOW,
      updatedAt: NOW,
      pendingChatIds: ['chat-pm'],
      closeIssues: [
        {
          chatId: 'chat-pm',
          kind: 'manual',
          reason: 'An automation runs in it.',
          message: '需人工处理：该会话运行着自动化任务',
          retryable: false,
        },
      ],
    },
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'An automation runs in it.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'reclaimed')
  assert.equal(result.archived, true)
  assert.equal(result.isolatedItems.length, 1)
  assert.equal(result.targets['chat-pm']?.state, 'quarantined')
  assert.equal(result.issues.length, 0)
})

test('#40 安全红线（活跃 Worker / unknown）绝不归档，消息优先透传真实拒绝原因', () => {
  const worker = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ activeWorkerCount: 2, lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'It is working, has a message waiting, or waits for an answer.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(worker.state, 'blocked')
  assert.equal(worker.archived, undefined)
  const rawRefusal = 'It is working, has a message waiting, or waits for an answer.'
  assert.match(worker.message, /It is working, has a message waiting, or waits for an answer\./)
  assert.equal(worker.issues[0]?.message, rawRefusal)
  assert.equal(worker.issues[0]?.reasonText, rawRefusal)
  assert.equal(worker.targets['chat-pm']?.lastReasonText, rawRefusal)
  assert.doesNotMatch(worker.message, /chat-pm|\/Applications|\/Users|Command failed/)

  // Without a real refusal reason, the active-worker safety text remains the fallback.
  const safetyOnly = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ activeWorkerCount: 2, lastActivityAt: NOW }) },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(safetyOnly.state, 'blocked')
  assert.match(safetyOnly.message, /仍有 2 个活跃 Worker/)
  assert.match(safetyOnly.issues[0]?.message ?? '', /仍有 2 个活跃 Worker/)
  assert.match(safetyOnly.targets['chat-pm']?.lastReasonText ?? '', /仍有 2 个活跃 Worker/)

  // A refused result with a missing or blank reason must also fall back to the active-worker text.
  const blankReasons: Array<string | undefined> = [undefined, '', '   ']
  for (const reason of blankReasons) {
    const blankRefusal = advanceCleanup({
      state: cleaningState(NOW),
      chatsClosed: { 'chat-pm': false },
      chatFacts: { 'chat-pm': settledFacts({ activeWorkerCount: 2, lastActivityAt: NOW }) },
      closeResults: {
        'chat-pm': {
          chatId: 'chat-pm',
          title: null,
          status: 'refused',
          ...(reason !== undefined ? { reason } : {}),
        },
      },
      closeSupported: true,
      gitProbes: {},
      worktreePaths: [],
      closeoutReplyObserved: false,
      now: NOW + 1000,
    })
    assert.equal(blankRefusal.state, 'blocked')
    assert.match(blankRefusal.message, /仍有 2 个活跃 Worker/)
    assert.match(blankRefusal.issues[0]?.message ?? '', /仍有 2 个活跃 Worker/)
    assert.match(blankRefusal.targets['chat-pm']?.lastReasonText ?? '', /仍有 2 个活跃 Worker/)
  }

  const unknown = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ openItemsCount: null, lastActivityAt: NOW }) },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(unknown.state, 'blocked')
  assert.equal(unknown.archived, undefined)
  assert.match(unknown.message, /探针失败/)
})

test('#40 退避重试只在 nextRetryAt 到达后才再次动作', () => {
  const first = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: {
      'chat-pm': { chatId: 'chat-pm', title: null, status: 'refused', reason: 'Someone is looking at it.' },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(first.state, 'cleaning')
  assert.equal(first.targets['chat-pm']?.nextRetryAt, NOW + 31_000)
  const waiting = advanceCleanup({
    state: { ...cleaningState(NOW), targets: first.targets, pendingChatIds: first.pendingChatIds },
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 10_000,
  })
  assert.equal(waiting.changed, false)
  assert.deepEqual(waiting.closeChatIds, [])
  const retry = advanceCleanup({
    state: { ...cleaningState(NOW), targets: waiting.targets, pendingChatIds: waiting.pendingChatIds },
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: { 'chat-pm': { chatId: 'chat-pm', title: null, status: 'closed' } },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 31_000,
  })
  assert.equal(retry.state, 'reclaimed')
})

test('#40 精准关项发出残留 Item ID，核对归零后才关窗', () => {
  const readiness = {
    'chat-pm': {
      chatId: 'chat-pm',
      closed: false,
      openItemsCount: 2,
      itemsUnknown: false,
      openItemIds: ['item-a', 'item-b'],
      activeWorkerCount: 0,
      runningOrWaitingAgent: false,
      pendingNeedsYouItemIds: [],
      unreadCount: 0,
      unreadUnknown: false,
    },
  }
  const first = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    readiness,
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.deepEqual(first.sendCleanup, [{ chatId: 'chat-pm', itemIds: ['item-a', 'item-b'] }])
  assert.deepEqual(first.closeChatIds, [])
  assert.equal(first.targets['chat-pm']?.state, 'waiting_items')

  const sent = advanceCleanup({
    state: { ...cleaningState(NOW), targets: first.targets, pendingChatIds: first.pendingChatIds },
    chatsClosed: { 'chat-pm': false },
    readiness,
    cleanupSent: { 'chat-pm': true },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 2000,
  })
  assert.equal(sent.targets['chat-pm']?.attempts, 1)
  assert.match(sent.targets['chat-pm']?.cleanupItemFingerprint ?? '', /^[0-9a-f]{40}$/)
  assert.equal(sent.targets['chat-pm']?.cleanupSentAt, NOW + 2000)
  assert.equal(sent.targets['chat-pm']?.nextRetryAt, NOW + 2000 + 5 * 60_000)
  assert.deepEqual(sent.closeChatIds, [])

  const zero = advanceCleanup({
    state: { ...cleaningState(NOW), targets: sent.targets, pendingChatIds: sent.pendingChatIds },
    chatsClosed: { 'chat-pm': false },
    readiness: {
      'chat-pm': {
        ...readiness['chat-pm'],
        openItemsCount: 0,
        openItemIds: [],
      },
    },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 3000,
  })
  assert.deepEqual(zero.closeChatIds, ['chat-pm'])
})


test('#40 blocked_safety 的 cleanupProgress 与 issue 均为可手动重试', () => {
  const readiness = {
    'chat-pm': {
      chatId: 'chat-pm',
      closed: false,
      openItemsCount: 0,
      itemsUnknown: false,
      openItemIds: [],
      activeWorkerCount: 1,
      runningOrWaitingAgent: false,
      pendingNeedsYouItemIds: [],
      unreadCount: 0,
      unreadUnknown: false,
    },
  }
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    readiness,
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'blocked')
  assert.equal(result.cleanupProgress?.items?.[0]?.state, 'blocked')
  assert.equal(result.cleanupProgress?.items?.[0]?.retryable, true)
  assert.equal(result.issues[0]?.retryable, true)
})

test('#40 waiting_items 第 3 次发送后宽限期内不提前 block_safety，宽限期满才转 blocked', () => {
  const readiness = {
    'chat-pm': {
      chatId: 'chat-pm',
      closed: false,
      openItemsCount: 1,
      itemsUnknown: false,
      openItemIds: ['item-pm'],
      activeWorkerCount: 0,
      runningOrWaitingAgent: false,
      pendingNeedsYouItemIds: [],
      unreadCount: 0,
      unreadUnknown: false,
    },
  }
  let state: NonNullable<StoredCardState['cleanup']> = cleaningState(NOW)
  let now = NOW + 1000
  let thirdSendAt = 0
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const pre = advanceCleanup({
      state,
      chatsClosed: { 'chat-pm': false },
      readiness,
      closeSupported: true,
      gitProbes: {},
      worktreePaths: [],
      closeoutReplyObserved: false,
      now,
    })
    assert.deepEqual(pre.sendCleanup, [{ chatId: 'chat-pm', itemIds: ['item-pm'] }])
    const sent = advanceCleanup({
      state: { ...state, targets: pre.targets, pendingChatIds: pre.pendingChatIds },
      chatsClosed: { 'chat-pm': false },
      readiness,
      cleanupSent: { 'chat-pm': true },
      closeSupported: true,
      gitProbes: {},
      worktreePaths: [],
      closeoutReplyObserved: false,
      now: now + 1,
    })
    assert.equal(sent.targets['chat-pm']?.attempts, attempt)
    state = { ...state, targets: sent.targets, pendingChatIds: sent.pendingChatIds }
    if (attempt === 3) thirdSendAt = now + 1
    now = sent.targets['chat-pm']?.nextRetryAt ?? now + WAIT_ITEMS_GRACE_MS
  }
  assert.equal(state.targets?.['chat-pm']?.attempts, 3)
  const inGrace = advanceCleanup({
    state,
    chatsClosed: { 'chat-pm': false },
    readiness,
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: thirdSendAt + 15_000,
  })
  assert.equal(inGrace.state, 'cleaning', 'still inside the 60s item grace window')
  assert.equal(inGrace.targets['chat-pm']?.state, 'waiting_items')
  const afterGrace = advanceCleanup({
    state,
    chatsClosed: { 'chat-pm': false },
    readiness,
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: thirdSendAt + WAIT_ITEMS_GRACE_MS,
  })
  assert.equal(afterGrace.state, 'blocked')
  assert.equal(afterGrace.targets['chat-pm']?.state, 'blocked_safety')
  assert.equal(afterGrace.actions.includes('blocked'), true)
})

test('#40 收尾委派发送失败保留真实错误，closing_out 复检失败保留真实脏文件', async () => {
  const failedRec = recorder({ failHandoff: true })
  const { tree: built, inspection } = delegationFixture()
  const failed = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: failedRec.io,
  })
  assert.equal(failed.cleanupState, 'blocked')
  assert.match(failed.message, /收尾委派发送失败：boom/)

  const base: NonNullable<StoredCardState['cleanup']> = {
    state: 'closing_out',
    mode: 'delegate_closeout_then_clean',
    startedAt: NOW,
    updatedAt: NOW,
    pendingChatIds: [],
    closeoutChatId: 'chat-closeout',
  }
  const dirty = advanceCleanup({
    state: base,
    chatsClosed: {},
    gitProbes: {
      '/Users/alice/repo/.worktrees/pm': {
        path: '/Users/alice/repo/.worktrees/pm',
        isRepo: true,
        branch: 'feat/pm',
        hasUpstream: true,
        aheadCount: 0,
        isDirty: true,
        changedFiles: [{ code: 'M', path: 'src/a.ts' }],
      },
    },
    worktreePaths: ['/Users/alice/repo/.worktrees/pm'],
    closeoutReplyObserved: true,
    now: NOW + 3000,
  })
  assert.equal(dirty.state, 'blocked')
  assert.match(dirty.message, /pm（分支 feat\/pm）/)
  assert.match(dirty.message, /src\/a\.ts/)
})

// --- C1: a `gone` close result counts as closed (no attempt, no quarantine) ---

test('advanceCleanup treats a gone close result as closed with no failed attempt or quarantine', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    chatFacts: { 'chat-pm': settledFacts({ lastActivityAt: NOW }) },
    closeResults: { 'chat-pm': { chatId: 'chat-pm', title: null, status: 'gone', reason: 'bot has no such chat' } },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.equal(result.state, 'reclaimed', 'a vanished chat archives, never blocks')
  assert.deepEqual(result.actions, ['reclaim'])
  assert.equal(result.targets['chat-pm']?.state, 'closed')
  assert.equal(result.targets['chat-pm']?.attempts, undefined, 'gone never books a failed attempt')
  assert.equal(result.targets['chat-pm']?.quarantinedAt, undefined, 'gone is never quarantined')
  assert.equal(result.isolatedItems.length, 0, 'gone produces no isolated item')
})

// --- C4: main-worktree + reuse double guard ---

function worktreeFixture(patch: Partial<NonNullable<ReturnType<typeof inspectCleanup>['worktrees'][number]>>): NonNullable<ReturnType<typeof inspectCleanup>['worktrees'][number]> {
  return {
    path: '/repo/.worktrees/child',
    repo: 'repo',
    branch: 'feat/child',
    pr: null,
    isMainWorktree: false,
    isDirty: false,
    changedFiles: [],
    aheadCount: 0,
    hasUpstream: true,
    ...patch,
  }
}

test('a clean main worktree is never a cleanup candidate and needs no two-stage closeout', () => {
  const built = tree({ pm: { worktrees: [worktreeFixture({ path: '/repo/main', isMainWorktree: true })] } })
  const inspection = inspectCleanup({ cardId: 'chat-root', tree: built, gitProbes: { '/repo/main': cleanProbe('/repo/main') } })
  assert.deepEqual(inspection.cleanChildWorktrees, [])
  assert.equal(inspectionNeedsCloseout(inspection), false, 'a clean main checkout still runs the plain auto_clean')
})

test('a residual (dirty / unpushed) child worktree needs the two-stage closeout', () => {
  const child = worktreeFixture({ path: '/repo/.worktrees/child', isDirty: true, changedFiles: [{ code: 'M', path: 'a.ts' }], hasUpstream: false, aheadCount: 2 })
  const built = tree({ pm: { worktrees: [child] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: { '/repo/.worktrees/child': { ...cleanProbe('/repo/.worktrees/child', 'feat/child'), isDirty: true, hasUpstream: false, aheadCount: 2, changedFiles: [{ code: 'M', path: 'a.ts' }] } },
  })
  assert.equal(inspectionHasWorktreeRisk(inspection), true)
  assert.equal(inspectionNeedsCloseout(inspection), true)
})

test('a child worktree another task actively reuses is excluded from every closeout/deletion candidate', () => {
  const child = worktreeFixture({ path: '/repo/.worktrees/reused', isDirty: true, changedFiles: [{ code: 'M', path: 'a.ts' }] })
  const built = tree({ pm: { worktrees: [child] } })
  const inspection = inspectCleanup({
    cardId: 'chat-root',
    tree: built,
    gitProbes: { '/repo/.worktrees/reused': { ...cleanProbe('/repo/.worktrees/reused', 'feat/reused'), isDirty: true } },
    excludeReusedPaths: ['/repo/.worktrees/reused'],
  })
  assert.equal(inspection.worktrees.some((worktree) => worktree.path === '/repo/.worktrees/reused'), false)
  assert.deepEqual(inspection.cleanChildWorktrees, [])
})

/* ------------------------------------ finished-but-parked workers (issue #48 v0.11.1) */

/** A parked-done worker as `buildWorkerNode` reports it: done, not active, marked finishedParked. */
function parkedWorker(dispatchId: string, patch: Partial<WorkerNode> = {}): WorkerNode {
  return worker(dispatchId, { active: false, state: 'done', finishedParked: true, ...patch })
}

test('inspectCleanup treats a finished, parked worker as settled: never active, never blocking, clean', () => {
  const parked = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({ pm: { workers: [parkedWorker('ctx-park')] } }),
    gitProbes: {},
  })
  assert.deepEqual(parked.activeWorkers, [], 'a parked done worker is not an active worker')
  assert.deepEqual(
    parked.settledWorkers.map((w) => w.dispatchId),
    ['ctx-park'],
    'it is settled work',
  )
  assert.equal(parked.isClean, true, 'it never blocks a clean closeout')

  // A genuinely running worker alongside it still counts as active.
  const mixed = inspectCleanup({
    cardId: 'chat-root',
    tree: tree({ pm: { workers: [worker('ctx-work'), parkedWorker('ctx-park')] } }),
    gitProbes: {},
  })
  assert.deepEqual(mixed.activeWorkers.map((w) => w.dispatchId), ['ctx-work'])
  assert.ok(mixed.settledWorkers.some((w) => w.dispatchId === 'ctx-park'), 'parked stays settled')
})

test('planStandardCleanup always releases a finished parked worker (with or without terminalId), stops the live one', () => {
  const plan = planStandardCleanup(
    tree({
      pm: { workers: [worker('ctx-work'), parkedWorker('ctx-park-term')] },
      exp: { workers: [parkedWorker('ctx-park-bare', { terminalId: undefined })] },
    }),
  )
  assert.deepEqual(plan.stops.map((entry) => entry.dispatchId), ['ctx-work'], 'only the live worker is stopped')
  assert.deepEqual(
    plan.releases.map((entry) => entry.dispatchId),
    ['ctx-park-term', 'ctx-park-bare'],
    'a parked done worker is released even without a terminalId (released by dispatchId)',
  )
})

test('standard cleanup releases (never stops) a finished parked worker, and abandons when release is retained', async () => {
  const built = tree({ pm: { workers: [worker('ctx-work'), parkedWorker('ctx-park')] } })
  const inspection = inspectCleanup({ cardId: 'chat-root', tree: built, gitProbes: {} })

  // Release succeeds: release, never stop.
  const rec = recorder()
  await executeCleanup({
    request: { cardId: 'chat-root', mode: 'auto_clean' },
    tree: built,
    inspection,
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(rec.stops, ['ctx-work'], 'the live worker is stopped')
  assert.deepEqual(rec.releases, ['ctx-park'], 'the parked worker is released, not stopped')
  assert.deepEqual(rec.abandons, [], 'no abandon when release succeeds')

  // Release is retained (exit 0, did not release): fall through to abandon.
  const recRetained = recorder({ releaseOk: (dispatchId) => dispatchId !== 'ctx-park' })
  await executeCleanup({
    request: { cardId: 'chat-root', mode: 'auto_clean' },
    tree: built,
    inspection,
    closeoutBot: null,
    fallbackChat: null,
    io: recRetained.io,
  })
  assert.deepEqual(recRetained.releases, ['ctx-park'], 'release is attempted first')
  assert.deepEqual(recRetained.abandons, ['ctx-park'], 'a retained release falls back to worker-abandon')
})

test('delegate closeout (with a worktree) releases finished parked workers too, instead of leaving them', async () => {
  const { tree: built, inspection } = delegationFixture({
    pm: { workers: [worker('ctx-work'), parkedWorker('ctx-park')] },
  })
  assert.deepEqual(inspection.activeWorkers.map((w) => w.dispatchId), ['ctx-work'], 'parked is not active')
  const rec = recorder({ releaseOk: (dispatchId) => dispatchId !== 'ctx-park' })
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(
    rec.events,
    ['stop:ctx-work', 'release:ctx-park', 'abandon:ctx-park', 'handoff:new'],
    'the live worker stops, the parked one is released (retained → abandon) before the handoff',
  )
  assert.ok(!rec.releases.includes('ctx-work'), 'the live worker is never released')
  assert.equal(result.cleanupState, 'closing_out')
})

test('a retained release of a plain settled worker is not abandoned: narrowing to finishedParked only', async () => {
  // A settled worker that is NOT `finishedParked` (has a terminalId, already done) — a retained
  // release must stay a warning, never escalate to worker-abandon (that would be out of scope).
  const built = tree({ pm: { workers: [worker('ctx-settled', { active: false, state: 'done' })] } })
  const inspection = inspectCleanup({ cardId: 'chat-root', tree: built, gitProbes: {} })
  const rec = recorder({ releaseOk: () => false })
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'auto_clean' },
    tree: built,
    inspection,
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(rec.releases, ['ctx-settled'], 'the settled worker is still released')
  assert.deepEqual(rec.abandons, [], 'a non-finishedParked worker is never fenced via abandon')
  assert.ok(
    result.warnings.some((warning) => warning.includes('ctx-settled') && warning.includes('释放')),
    'a retained release of a plain settled worker only warns',
  )
})

test('#85 UX R1 活跃 Worker 阻断原因在详情为空时只显示 agent 名，不出现 codex()', () => {
  const pieces = tree({
    root: {
      workers: [
        worker('', { agent: 'codex' }),
        worker('ctx-real', { agent: 'codex' }),
      ],
    },
  })
  const inspection = inspectCleanup({ cardId: 'chat-root', tree: pieces, gitProbes: {} })
  const reason = inspection.reasons.find((entry) => entry.startsWith('仍有 2 个活跃 Worker：'))
  assert.ok(reason)
  assert.match(reason!, /codex，codex\(ctx-real\)/)
  assert.doesNotMatch(reason!, /codex\(\)/)
})


test('orphan cleanup persists its sent marker across executions and respects backoff/change rules', async () => {
  const { tree: built, inspection } = delegationFixture()
  const extraChats = [{ botId: 'bot-closeout', botName: 'Closeout', chatId: 'chat-old' }]
  const cleanupMails = (rec: Recorder) =>
    rec.handoffs.filter((handoff) => handoff.subject.includes('[task-flow:cleanup]'))

  const firstRec = recorder({ now: NOW, handoffChatId: 'chat-new-1' })
  const first = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    io: firstRec.io,
  })
  assert.deepEqual(cleanupMails(firstRec).map((handoff) => handoff.chat), ['chat-old'])
  assert.equal(first.state.orphanCleanupSentAt?.['chat-old'], NOW)

  const sameRec = recorder({ now: NOW + 60_000, handoffChatId: 'chat-new-2' })
  const same = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    previousOrphanCleanupSentAt: first.state.orphanCleanupSentAt,
    io: sameRec.io,
  })
  assert.deepEqual(cleanupMails(sameRec), [], 'the same target is not re-mailed inside the backoff window')
  assert.equal(same.state.orphanCleanupSentAt?.['chat-old'], NOW, 'the persisted marker is carried forward')

  const changedRec = recorder({ now: NOW + 120_000, handoffChatId: 'chat-new-3' })
  const changed = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats: [...extraChats, { botId: 'bot-closeout', botName: 'Closeout', chatId: 'chat-old-2' }],
    previousOrphanCleanupSentAt: same.state.orphanCleanupSentAt,
    io: changedRec.io,
  })
  assert.deepEqual(
    cleanupMails(changedRec).map((handoff) => handoff.chat),
    ['chat-old-2'],
    'a changed orphan set mails only the newly-added target',
  )
  assert.equal(changed.state.orphanCleanupSentAt?.['chat-old-2'], NOW + 120_000)

  const elapsedRec = recorder({
    now: NOW + ORPHAN_CLEANUP_RETRY_BACKOFF_MS,
    handoffChatId: 'chat-new-4',
  })
  await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    previousOrphanCleanupSentAt: changed.state.orphanCleanupSentAt,
    io: elapsedRec.io,
  })
  assert.deepEqual(
    cleanupMails(elapsedRec).map((handoff) => handoff.chat),
    ['chat-old'],
    'after the timeout backoff elapses the same target may be retried',
  )
})


test('shared orphan marker normalizer filters dangerous keys, folds handles and keeps newest 16', () => {
  const raw: Record<string, unknown> = {
    ['__proto__']: 9999,
    constructor: 9999,
    prototype: 9999,
    'bad/key': 9999,
    'bad key': 9999,
    ['k'.repeat(257)]: 9999,
    empty: 0,
    negative: -1,
    nan: Number.NaN,
    'orca_session_id:Chat-Target': 999,
    'session:chat-target': 500,
  }
  for (let index = 0; index < 18; index += 1) {
    raw[`chat-${String(index).padStart(2, '0')}`] = index + 1
  }
  const normalized = normalizeOrphanCleanupSentAt(raw)
  assert.equal(Object.keys(normalized).length, MAX_ORPHAN_CLEANUP_MARKERS)
  assert.equal(normalized['chat-target'], 999, 'normalized duplicate keys keep the newest timestamp')
  assert.equal(normalized['chat-17'], 18)
  assert.equal(normalized['chat-00'], undefined, 'oldest markers are evicted once over 16')
  assert.equal(normalized['chat-01'], undefined)
  assert.equal(normalized['chat-02'], undefined)
  assert.equal(normalized['chat-03'], 4, 'the newest 16 survive')
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, '__proto__'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, 'constructor'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, 'bad/key'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, 'empty'), false)
})

test('failed minimal cleanup send records no attempts/cleanupSentAt/fingerprint marker', () => {
  const readiness = {
    'chat-pm': {
      chatId: 'chat-pm',
      closed: false,
      openItemsCount: 1,
      itemsUnknown: false,
      openItemIds: ['item-pm'],
      activeWorkerCount: 0,
      runningOrWaitingAgent: false,
      pendingNeedsYouItemIds: [],
      unreadCount: 0,
      unreadUnknown: false,
    },
  }
  const pre = advanceCleanup({
    state: cleaningState(NOW),
    chatsClosed: { 'chat-pm': false },
    readiness,
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 1000,
  })
  assert.deepEqual(pre.sendCleanup, [{ chatId: 'chat-pm', itemIds: ['item-pm'] }])
  const failed = advanceCleanup({
    state: { ...cleaningState(NOW), targets: pre.targets, pendingChatIds: pre.pendingChatIds },
    chatsClosed: { 'chat-pm': false },
    readiness,
    cleanupSent: { 'chat-pm': false },
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 2000,
  })
  const record = failed.targets['chat-pm']
  assert.equal(record?.state, 'waiting_items')
  assert.equal(record?.attempts ?? 0, 0, 'a failed send never increments the send count')
  assert.equal(record?.cleanupSentAt, undefined, 'a failed send never stamps cleanupSentAt')
  assert.equal(record?.cleanupItemFingerprint, undefined, 'a failed send never records a fingerprint')
  const retry = advanceCleanup({
    state: { ...cleaningState(NOW), targets: failed.targets, pendingChatIds: failed.pendingChatIds },
    chatsClosed: { 'chat-pm': false },
    readiness,
    closeSupported: true,
    gitProbes: {},
    worktreePaths: [],
    closeoutReplyObserved: false,
    now: NOW + 3000,
  })
  assert.deepEqual(retry.sendCleanup, [{ chatId: 'chat-pm', itemIds: ['item-pm'] }], 'a failed send can retry immediately')
})

test('failed orphan cleanup send never writes orphanCleanupSentAt and can retry at the same timestamp', async () => {
  const { tree: built, inspection } = delegationFixture()
  const extraChats = [{ botId: 'bot-closeout', botName: 'Closeout', chatId: 'chat-old' }]
  const cleanupMails = (rec: Recorder) =>
    rec.handoffs.filter((handoff) => handoff.subject.includes('[task-flow:cleanup]'))

  const failedRec = recorder({
    now: NOW,
    handoffChatId: 'chat-new-1',
    failHandoffWhen: (input) => input.chat === 'chat-old',
  })
  const failed = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    io: failedRec.io,
  })
  assert.equal(cleanupMails(failedRec).length, 1, 'the orphan handoff was attempted')
  assert.equal(failed.state.orphanCleanupSentAt, undefined, 'a failed send never records a sent marker')
  assert.ok(failed.warnings.some((warning) => warning.includes('chat-old')), 'the failure is surfaced as a warning')

  const retryRec = recorder({ now: NOW, handoffChatId: 'chat-new-2' })
  const retried = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    previousOrphanCleanupSentAt: failed.state.orphanCleanupSentAt,
    io: retryRec.io,
  })
  assert.equal(cleanupMails(retryRec).length, 1, 'the orphan target is retried immediately after a failure')
  assert.equal(retried.state.orphanCleanupSentAt?.['chat-old'], NOW)
})

test('two cards with the same orphan target keep isolated sent markers', async () => {
  const { tree: built, inspection } = delegationFixture()
  const extraChats = [{ botId: 'bot-closeout', botName: 'Closeout', chatId: 'chat-shared-orphan' }]
  const cardARec = recorder({ now: NOW, handoffChatId: 'chat-new-a' })
  const cardA = await executeCleanup({
    request: { cardId: 'card-a', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    io: cardARec.io,
  })
  assert.deepEqual(
    cardARec.handoffs.filter((handoff) => handoff.subject.includes('[task-flow:cleanup]')).map((handoff) => handoff.chat),
    ['chat-shared-orphan'],
  )
  assert.equal(cardA.state.orphanCleanupSentAt?.['chat-shared-orphan'], NOW)

  const cardBRec = recorder({ now: NOW + 1_000, handoffChatId: 'chat-new-b' })
  const cardB = await executeCleanup({
    request: { cardId: 'card-b', mode: 'delegate_closeout_then_clean' },
    tree: built,
    inspection,
    closeoutBot: { botId: 'bot-closeout', botName: 'Closeout' },
    fallbackChat: null,
    extraChats,
    io: cardBRec.io,
  })
  assert.deepEqual(
    cardBRec.handoffs.filter((handoff) => handoff.subject.includes('[task-flow:cleanup]')).map((handoff) => handoff.chat),
    ['chat-shared-orphan'],
    'card A marker never suppresses card B',
  )
  assert.equal(cardB.state.orphanCleanupSentAt?.['chat-shared-orphan'], NOW + 1_000)
})

test('adding requiresSettledTurn to an existing retrying target reports changed=true and preserves retry state', () => {
  const nextRetryAt = NOW + 30_000
  const result = advanceCleanup({
    state: {
      state: 'cleaning',
      mode: 'auto_clean',
      startedAt: NOW - 60_000,
      updatedAt: NOW - 60_000,
      pendingChatIds: ['chat-gc1'],
      targets: {
        'chat-gc1': {
          chatId: 'chat-gc1',
          state: 'retrying',
          attempts: 2,
          nextRetryAt,
        },
      },
    },
    extraTargets: {
      'chat-gc1': {
        chatId: 'chat-gc1',
        state: 'pending',
        requiresSettledTurn: true,
      },
    },
    bridgeTargetIds: ['chat-gc1'],
    chatsClosed: {},
    chatFacts: {},
    now: NOW,
  })
  assert.equal(result.changed, true)
  assert.equal(result.targets['chat-gc1']?.requiresSettledTurn, true)
  assert.equal(result.targets['chat-gc1']?.state, 'retrying')
  assert.equal(result.targets['chat-gc1']?.attempts, 2)
  assert.equal(result.targets['chat-gc1']?.nextRetryAt, nextRetryAt)
})
