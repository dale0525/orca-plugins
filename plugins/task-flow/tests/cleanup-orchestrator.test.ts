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
  planStandardCleanup,
  CLEANING_TIMEOUT_MS,
  CLEANING_HARD_TIMEOUT_MS,
  CLEANING_SETTLE_GRACE_MS,
  CLOSEOUT_TIMEOUT_MS,
  type ChatCleanupFacts,
  type CleanupIo,
} from '../src/cleanup-orchestrator.ts'
import type { GitProbe, SessionNode, SessionRelationTree, StoredCardState, WorkerNode } from '../src/protocol.ts'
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
  handoffs: { bot: string; chat?: string; subject: string; body: string }[]
  events: string[]
}

function recorder(
  options: {
    now?: number
    failHandoff?: boolean
    handoffChatId?: string
    /** What the inbox fallback resolves a `--chat new` receipt to. */
    inboxChatId?: string
  } = {},
): Recorder {
  const stops: string[] = []
  const releases: string[] = []
  const handoffs: { bot: string; chat?: string; subject: string; body: string }[] = []
  const events: string[] = []
  return {
    stops,
    releases,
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
        return true
      },
      async sendHandoff(input) {
        handoffs.push({ bot: input.bot, chat: input.chat, subject: input.subject, body: input.body })
        events.push(`handoff:${input.chat ?? input.bot}`)
        if (options.failHandoff) return { ok: false, message: 'boom' }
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
  assert.match(body, /orca bot item done/)
  assert.match(body, /结束本轮/)
  assert.match(body, /请勿调用 `orca orchestration reply` 回复发起方/)
  assert.match(body, /清理由 task-flow 看板统一发起/)
  assert.doesNotMatch(body, /orca orchestration reply --id/)
})

test('auto_clean stops, releases and mails, then tracks what must close', async () => {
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
  assert.deepEqual(rec.handoffs.map((handoff) => handoff.chat), ['chat-exp', 'chat-pm'])
  assert.equal(result.cleanupState, 'cleaning')
  assert.deepEqual(result.pendingChatIds, ['chat-exp', 'chat-pm'])
  assert.equal(result.state.state, 'cleaning')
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

test('a failed handoff is reported but the cleanup still runs', async () => {
  const rec = recorder({ failHandoff: true })
  const result = await executeCleanup({
    request: { cardId: 'chat-root', mode: 'auto_clean' },
    tree: tree(),
    inspection: inspectCleanup({ cardId: 'chat-root', tree: tree(), gitProbes: {} }),
    closeoutBot: null,
    fallbackChat: null,
    io: rec.io,
  })
  assert.deepEqual(result.pendingChatIds, [])
  assert.equal(result.warnings.length, 2)
  assert.match(result.warnings[0] ?? '', /chat-exp/)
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
  assert.match(body, /请勿调用 `orca orchestration reply` 回复发起方/)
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
  assert.equal(working.state, 'cleaning', 'a working Agent means the downstream Bot is still mid-turn')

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
  assert.equal(unknown.state, 'cleaning', 'a failed item fetch must never reclaim a chat with open items')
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
  assert.match(hard.message, /chat-pm/)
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
  assert.equal(stillCleaning.state, 'cleaning', 'no permanent blocked for an unverifiable chat')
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
  assert.equal(rec.handoffs.some((handoff) => /closeout:/.test(handoff.subject)), false, 'no empty closeout request is sent')
  assert.deepEqual(
    rec.handoffs.map((handoff) => handoff.chat),
    ['chat-exp', 'chat-pm'],
    'the downstream chats still get the cleanup handoff',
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

test('classifyCloseRefusal maps the fixed English reasons to the three Chinese families', () => {
  const looking = classifyCloseRefusal('Someone is looking at it.')
  assert.equal(looking.kind, 'looking')
  assert.equal(looking.retryable, true)
  assert.match(looking.message, /标签页正被查看/)
  for (const reason of [
    'It has open items.',
    'It is working, has a message waiting, or waits for an answer.',
    'It has running workers, unread mail or an unanswered request.',
  ]) {
    const blocked = classifyCloseRefusal(reason)
    assert.equal(blocked.kind, 'blocked', reason)
    assert.equal(blocked.retryable, false)
    assert.match(blocked.message, /Item|工作|Worker/)
  }
  for (const reason of [
    'An automation runs in it.',
    'It is a Home Chat.',
    'It belongs to a group chat.',
    'It answers a conversation in another app, such as Slack.',
    'Something unexpected.',
  ]) {
    const manual = classifyCloseRefusal(reason)
    assert.equal(manual.kind, 'manual', reason)
    assert.equal(manual.retryable, false)
    assert.match(manual.message, /需人工处理/)
  }
})

test('P0-3/P1-5: classifyCloseRefusal strips a leaked path and never double-wraps an already-Chinese fallback', () => {
  const leaked = classifyCloseRefusal('Command failed: /Applications/Orca.app/bin/orca bot chats close')
  assert.equal(leaked.kind, 'manual')
  assert.doesNotMatch(leaked.message, /Applications|Command failed/)
  assert.match(leaked.message, /Orca 拒绝关闭该会话/)
  // An already-sanitised fallback is returned verbatim (no「需人工处理：Orca 拒绝关闭该会话」double prefix).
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
  assert.match(result.message, /标签页正被查看，切离后自动完成/)
  assert.equal(result.issues.length, 1)
  assert.equal(result.issues[0]?.kind, 'looking')
  assert.equal(result.issues[0]?.retryable, true)
  assert.deepEqual(result.pendingChatIds, ['chat-pm'])
})

test('advanceCleanup blocks immediately with the Chinese reason for open items / working / workers', () => {
  const result = advanceCleanup({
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
  assert.equal(result.state, 'blocked')
  assert.match(result.message, /仍有未关闭 Item/)
  assert.equal(result.issues[0]?.kind, 'blocked')
})

test('advanceCleanup marks manual refusals as 需人工处理 and never retries them', () => {
  const result = advanceCleanup({
    state: cleaningState(NOW),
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
  assert.equal(result.state, 'blocked')
  assert.match(result.message, /需人工处理/)
  assert.equal(result.issues[0]?.kind, 'manual')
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
