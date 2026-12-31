import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildGraph,
  buildMainWorktreePathMatcher,
  cleanDisplayTitle,
  decideLane,
  collectSubtreeActiveWorkers,
  detectDrift,
  dispatchRefsOfLink,
  flowStatusOfNode,
  evaluateSubtreeProgress,
  hasDeliveredEvidence,
  isNonBlockingHelper,
  normalizeSessionId,
  normalizeWorkerState,
  resolveActiveFlow,
  resolveFocus,
  workerTerminalSessionId,
  type GraphInput,
  type LaneFacts,
} from '../src/graph-builder.ts'
import type { BindingRow, GitProbe, ItemNode, SessionNode, StoredBinding, WorkerNode } from '../src/protocol.ts'
import { applyReportToBinding } from '../src/protocol.ts'
import { collectWatchdogInput } from '../src/watchdog.ts'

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

function facts(patch: Partial<LaneFacts> = {}): LaneFacts {
  return {
    archived: false,
    cleanupState: 'idle',
    rootClosed: false,
    hasActiveDownstream: false,
    rootItemStatuses: [],
    bindingStatuses: [],
    ...patch,
  }
}

/** A three-hop chain: orchestrator chat → PM chat → expert chat, each with one item. */
function chainInput(patch: Partial<GraphInput> = {}): GraphInput {
  return {
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
      { id: 'bot-exp', name: 'Expert', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
      'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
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
      'bot-pm': [
        {
          uid: 'item-pm',
          title: '执行 Item',
          status: 'in_progress',
          chat: { id: 'chat-pm' },
          links: [{ kind: 'dispatch', ref: 'ctx_exp' }],
        },
      ],
      'bot-exp': [{ uid: 'item-exp', title: '专家 Item', status: 'in_progress', chat: { id: 'chat-exp' } }],
    },
    workByBot: {},
    worktrees: [
      { worktreeId: 'wt-pm', path: '/repo/.worktrees/pm', repo: 'repo', branch: 'feat/pm', agents: [{ orcaSessionId: 'chat-pm' }] },
      { worktreeId: 'wt-exp', path: '/repo/.worktrees/exp', repo: 'repo', branch: 'feat/exp', agents: [{ orcaSessionId: 'chat-exp' }] },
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
      {
        dispatchId: 'ctx_exp',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        workspace: 'wt-exp::/repo/.worktrees/exp',
        startedAt: NOW - 4000,
        terminal: 'term-exp',
      },
    ],
    workerDetails: {
      ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
      ctx_exp: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } },
    },
    agents: [],
    inbox: [],
    bindings: [],
    gitProbes: {
      '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm'),
      '/repo/.worktrees/exp': cleanProbe('/repo/.worktrees/exp', 'feat/exp'),
    },
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
    ...patch,
  }
}

test('session handles fold to bare lowercase ids', () => {
  assert.equal(normalizeSessionId('orca_session_id:DF6812E7-125C-460E'), 'df6812e7-125c-460e')
  assert.equal(normalizeSessionId('  ORCA_SESSION_ID:abc12345  '), 'abc12345')
  assert.equal(normalizeSessionId('abc12345'), 'abc12345')
  assert.equal(normalizeSessionId('chat:abc12345'), 'abc12345', 'a chat: prefix is folded too')
  assert.equal(normalizeSessionId(''), null)
  assert.equal(normalizeSessionId(null), null)
})

test('worker states normalise to the four the board reasons about', () => {
  assert.equal(normalizeWorkerState('working'), 'working')
  assert.equal(normalizeWorkerState('ready'), 'working')
  assert.equal(normalizeWorkerState('waiting'), 'waiting')
  assert.equal(normalizeWorkerState('blocked'), 'blocked')
  assert.equal(normalizeWorkerState('failed'), 'failed')
  assert.equal(normalizeWorkerState('succeeded'), 'done')
  assert.equal(normalizeWorkerState(undefined), 'done')
})

test('the 1:N lane machine prefers done, then blocked, then needs_confirm, then in_progress', () => {
  assert.equal(decideLane(facts({ archived: true })).lane, 'done')
  assert.equal(decideLane(facts({ cleanupState: 'cleaning' })).lane, 'done')
  assert.equal(decideLane(facts({ cleanupState: 'closing_out' })).subStatus, '收尾提交中')
  assert.equal(decideLane(facts({ rootClosed: true, hasActiveDownstream: false })).lane, 'done')
  assert.equal(decideLane(facts({ rootClosed: true, hasActiveDownstream: true })).lane, 'in_progress')

  // 异常阻塞: a real fault only — the root cleanup stop or blocked item, a broken binding, or a
  // downstream failed/blocked fault. Ordinary waiting is推进中.
  const cleanupBlocked = decideLane(facts({ cleanupState: 'blocked' }))
  assert.equal(cleanupBlocked.lane, 'blocked')
  assert.equal(cleanupBlocked.subStatus, '清理异常')
  assert.equal(decideLane(facts({ rootItemStatuses: ['blocked'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ bindingStatuses: ['blocked'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ bindingStatuses: ['failed'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ hasBlockingFault: true })).lane, 'blocked')
  assert.equal(decideLane(facts({ rootItemStatuses: ['waiting'] })).lane, 'in_progress', 'normal waiting never blocks')

  // 待你确认: the root's own needs_you, or a downstream branch waiting on the owner.
  assert.equal(decideLane(facts({ rootItemStatuses: ['needs_you'] })).lane, 'needs_confirm')
  assert.equal(decideLane(facts({ bindingStatuses: ['waiting_user'] })).lane, 'needs_confirm')
  assert.equal(decideLane(facts({ bindingStatuses: ['needs_you'] })).lane, 'needs_confirm')

  // 推进中: a downstream branch actively working.
  assert.equal(decideLane(facts({ bindingStatuses: ['working'] })).lane, 'in_progress')
  assert.equal(decideLane(facts({ bindingStatuses: ['waiting_bot'] })).lane, 'in_progress')
  assert.equal(decideLane(facts({ hasActiveWork: true })).lane, 'in_progress')

  // Every downstream branch already delivered → hold for acceptance; a downstream-less session is推进中.
  assert.equal(decideLane(facts({ allDownstreamDone: true })).lane, 'needs_confirm')
  assert.equal(decideLane(facts()).lane, 'in_progress')
})

test('drift detection reports all four kinds with deterministic detail', () => {
  const alerts = detectDrift({
    chatId: 'chat-root',
    depth: 0,
    closed: false,
    items: [
      { itemId: 'a', title: '假忙', status: 'in_progress', activeWorkerCount: 0 },
      { itemId: 'b', title: '正常', status: 'in_progress', activeWorkerCount: 2 },
    ],
    inboundUnread: [{ fromChatId: 'chat-pm', subject: '交付完成' }],
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-gone', subject: '旧任务' }],
    isChatClosed: (chatId) => chatId === 'chat-gone',
  })
  assert.deepEqual(
    alerts.map((alert) => alert.kind),
    ['target_chat_closed_but_bound', 'reply_arrived_unrelayed', 'item_in_progress_without_worker'],
  )
  assert.match(alerts[1]?.detail ?? '', /交付完成/)
  assert.match(alerts[2]?.detail ?? '', /假忙/)

  const downstream = detectDrift({
    chatId: 'chat-exp',
    depth: 2,
    closed: false,
    items: [{ itemId: 'c', title: '专家求助', status: 'needs_you', activeWorkerCount: 1 }],
    inboundUnread: [],
    bindings: [],
    isChatClosed: () => false,
  })
  assert.deepEqual(
    downstream.map((alert) => alert.kind),
    ['downstream_needs_you_noise'],
  )
  assert.deepEqual(
    detectDrift({
      chatId: 'chat-root',
      depth: 0,
      closed: false,
      items: [{ itemId: 'd', title: '根等待', status: 'needs_you', activeWorkerCount: 0 }],
      inboundUnread: [],
      bindings: [],
      isChatClosed: () => false,
    }),
    [],
    'the root raising needs_you is the point, not noise',
  )
})

test('a three-hop chain builds one tree with depth, workers and worktrees', () => {
  const graph = buildGraph(chainInput())
  assert.equal(graph.trees.length, 1)
  const tree = graph.trees[0]!
  assert.equal(tree.root.chatId, 'chat-root')
  assert.equal(tree.nodes.length, 3)
  assert.deepEqual(
    tree.nodes.map((node) => [node.chatId, node.depth]),
    [
      ['chat-root', 0],
      ['chat-pm', 1],
      ['chat-exp', 2],
    ],
  )
  const expert = tree.nodes[2]!
  assert.equal(expert.botName, 'Expert')
  assert.equal(expert.workers[0]?.dispatchId, 'ctx_exp')
  assert.equal(expert.workers[0]?.active, true)
  assert.equal(expert.worktrees[0]?.branch, 'feat/exp')
  assert.equal(expert.worktrees[0]?.isDirty, false)

  const card = graph.cards[0]!
  assert.equal(card.lane, 'in_progress')
  assert.equal(card.activeWorkerCount, 2)
  assert.deepEqual(card.targetBots.map((bot) => bot.botName), ['PM', 'Expert'])
  assert.deepEqual(card.projects, ['repo'])
  assert.deepEqual(card.branches.sort(), ['feat/exp', 'feat/pm'])
  assert.equal(graph.statusBar.blocked, 0)
})

test('itemsKnown reflects failed bot item reads and hasDeliveredEvidence fails safe where it must', () => {
  const graph = buildGraph(chainInput({ itemsUnknownBots: ['bot-pm'] }))
  const tree = graph.trees[0]!
  const pm = tree.nodes.find((node) => node.chatId === 'chat-pm')!
  const exp = tree.nodes.find((node) => node.chatId === 'chat-exp')!
  assert.equal(pm.itemsKnown, false, 'a bot whose item read failed is marked unknown')
  assert.equal(exp.itemsKnown, true, 'a successfully read bot is marked known')
  assert.equal(tree.root.itemsKnown, true, 'the root bot is read successfully')

  // 未提供 itemsUnknownBots（或为空）时，凡有 botId 的节点都是已知的。
  const clean = buildGraph(chainInput())
  assert.equal(clean.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')!.itemsKnown, true)

  // 根节点（depth<=0）只判下游，永不判已交付。
  assert.equal(hasDeliveredEvidence(tree.root, { agents: [] }), false)
  // Item 读取失败未知时 fail-safe，绝不判已交付。
  assert.equal(hasDeliveredEvidence(pm, { now: NOW }), false)
})

/* ------------------------------------------------------------------ delivered evidence boundaries */

/** One downstream session node for the pure delivery-state assertions. */
function downstreamNode(patch: Partial<SessionNode> = {}): SessionNode {
  return {
    chatId: 'chat-pm',
    botId: 'bot-pm',
    botName: 'PM',
    chatTitle: '执行任务',
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - 2000,
    items: [],
    itemsKnown: true,
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
    ...patch,
  }
}

function statusItem(status: string): ItemNode {
  return {
    itemId: `item-${status}`,
    number: 1,
    title: status,
    status,
    chatId: 'chat-pm',
    workerCount: 0,
    activeWorkerCount: 0,
  }
}

const activeBinding = (patch: Partial<BindingRow> = {}): BindingRow => ({ status: 'active', ...patch })

function activeWorker(): WorkerNode {
  return { dispatchId: 'ctx_pm', agent: 'pi', state: 'working', active: true, elapsedMs: 5000 }
}

test('delivered evidence: all 10 boundaries decide 已交付 vs 推进中 correctly', () => {
  // 1. 全 done（主动关 Item，active 绑定）→ 已交付（活动晚于重派单）。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('done')], lastActivityAt: NOW - 30_000 }), {
      binding: activeBinding({ updatedAt: new Date(NOW - 60_000).toISOString() }),
      now: NOW,
    }),
    true,
    'all items terminal under an active binding is delivered',
  )

  // 2. planned 保活 + 已回传 → 已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned')] }), {
      binding: activeBinding(),
      now: NOW,
      replyArrived: true,
    }),
    true,
    'a planned keepalive with a reply is delivered',
  )

  // 3. planned 保活但刚派单无证据（未回传、编排根未完成、未过静默阈值）→ 保持推进中。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned')], lastActivityAt: NOW - 2000 }), {
      binding: activeBinding(),
      now: NOW,
    }),
    false,
    'a planned keepalive without evidence stays推进中',
  )

  // 4. planned + in_progress → 推进中。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned'), statusItem('in_progress')] }), {
      binding: activeBinding(),
      now: NOW,
      replyArrived: true,
    }),
    false,
    'an in_progress item keeps the branch moving even with a reply',
  )

  // 5. planned + waiting / needs_you → 原态。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned'), statusItem('waiting')] }), {
      binding: activeBinding(),
      now: NOW,
      replyArrived: true,
    }),
    false,
    'a waiting item is not delivered',
  )
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned'), statusItem('needs_you')] }), {
      binding: activeBinding(),
      now: NOW,
      replyArrived: true,
    }),
    false,
    'a needs_you item is not delivered',
  )

  // 6. 活跃 Worker → 不判已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('done')], workers: [activeWorker()] }), {
      binding: activeBinding(),
      now: NOW,
      replyArrived: true,
    }),
    false,
    'an active worker keeps the branch live',
  )

  // 7. itemsKnown=false → fail-safe 不判已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('done')], itemsKnown: false }), {
      binding: activeBinding(),
      now: NOW,
    }),
    false,
    'unknown items never decide delivered',
  )

  // 8. 0 Item → fail-safe 不判已交付（防 every([])===true）。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [] }), { binding: activeBinding(), now: NOW }),
    false,
    'zero items is never delivered',
  )

  // 9. planned + done + 已回传 → 已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned'), statusItem('done')] }), {
      binding: activeBinding(),
      now: NOW,
      replyArrived: true,
    }),
    true,
    'planned keepalive mixed with a terminal item plus a reply is delivered',
  )

  // 10. 历史全 done 旧对话刚被重派单（lastActivityAt < binding.updatedAt）→ 推进中防误判。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('done')], lastActivityAt: NOW - 120_000 }), {
      binding: activeBinding({ updatedAt: new Date(NOW - 60_000).toISOString() }),
      now: NOW,
    }),
    false,
    'a stale all-done chat re-bound later is not delivered',
  )

  // 11. planned 保活 + 存在旧回信，但 lastActivityAt < binding.updatedAt（刚重派单）→ 旧回信不得判已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned')], lastActivityAt: NOW - 120_000 }), {
      binding: activeBinding({ updatedAt: new Date(NOW - 60_000).toISOString() }),
      now: NOW,
      replyArrived: true,
    }),
    false,
    'a stale reply on a re-bound chat is not fresh delivery evidence',
  )
  // 对照：同一旧回信，但节点活动已新于重派单 → 回信视为新鲜，可判已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned')], lastActivityAt: NOW - 30_000 }), {
      binding: activeBinding({ updatedAt: new Date(NOW - 60_000).toISOString() }),
      now: NOW,
      replyArrived: true,
    }),
    true,
    'a reply backed by fresh activity after the rebind is delivered',
  )

  // 额外的客观交付证据：根 Item 已完成 / 过静默阈值，都能让 planned 保活判为已交付。
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned')] }), {
      binding: activeBinding(),
      now: NOW,
      rootItemDone: true,
    }),
    true,
    'a done root item is delivery evidence',
  )
  assert.equal(
    hasDeliveredEvidence(downstreamNode({ items: [statusItem('planned')], lastActivityAt: NOW - 20 * 60_000 }), {
      binding: activeBinding(),
      now: NOW,
    }),
    true,
    'a quiet past the silence threshold is delivery evidence',
  )

  // decideLane 对全部下游交付的卡片给出「已交付·待收尾」，而非笼统「待你确认」。
  assert.equal(decideLane(facts({ allDownstreamDone: true })).lane, 'needs_confirm')
  assert.equal(decideLane(facts({ allDownstreamDone: true })).subStatus, '已交付·待收尾')
  // active 绑定在无交付证据时仍压回推进中。
  assert.equal(decideLane(facts({ bindingStatuses: ['active'] })).lane, 'in_progress')
  assert.equal(decideLane(facts({ bindingStatuses: ['active'], allDownstreamDone: true })).lane, 'needs_confirm')
})

test('an active binding with all Items done renders 已交付·待收尾 on card and member chip', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '已完成', status: 'done', chat: { id: 'chat-pm' } }],
        'bot-exp': [{ uid: 'item-exp', title: '已完成', status: 'done', chat: { id: 'chat-exp' } }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          currentAction: '已转交产品经理处理',
          updatedAt: new Date(NOW - 60_000).toISOString(),
        },
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-exp',
          targetBot: 'Expert',
          status: 'active',
          currentAction: '已转交专家处理',
          updatedAt: new Date(NOW - 60_000).toISOString(),
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'needs_confirm', 'both delivered branches hold for acceptance')
  assert.equal(card.subStatus, '已交付·待收尾')
  assert.equal(card.activityText, '已交付·待收尾', 'the card summary no longer says 正在…')
  assert.doesNotMatch(card.activityText, /正在/)
  for (const participant of card.participants) {
    assert.equal(participant.isDelivered, true, 'every delivered branch is flagged')
    assert.equal(participant.activityText, '已交付·待收尾', 'the member chip is overridden')
    assert.notEqual(participant.status, 'working', 'a delivered branch is never counted as working')
  }
})

test('a planned keepalive with a fresh reply makes the card 已交付·待收尾 (path 4b integration)', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          currentAction: '已转交产品经理处理',
          updatedAt: new Date(NOW - 60_000).toISOString(),
        },
      ],
      // 新鲜回信：时间晚于 binding.updatedAt；对应节点活动也已新于重派单。
      inbox: [
        {
          id: 'm-fresh',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-root',
          type: 'reply',
          subject: '已完成',
          created_at: new Date(NOW - 40_000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'needs_confirm', 'a planned keepalive backed by a fresh reply holds for acceptance')
  assert.equal(card.subStatus, '已交付·待收尾')
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, true)
  assert.equal(pm.activityText, '已交付·待收尾')
})

test('a stale reply on a re-bound planned chat stays推进中 (stale-reply boundary)', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        // 刚重派单：下游活动还停在 binding.updatedAt 之前。
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 120_000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          currentAction: '已转交产品经理处理',
          updatedAt: new Date(NOW - 60_000).toISOString(),
        },
      ],
      // 旧回信：上一轮遗留，不得作为本轮已交付证据。
      inbox: [
        {
          id: 'm-stale',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-root',
          type: 'reply',
          subject: '上一轮已完成',
          created_at: new Date(NOW - 300_000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'in_progress', 'a stale reply never folds a just-rebound chat into delivered')
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, false)
  assert.doesNotMatch(card.activityText, /已交付·待收尾/)
})

test('the status bar counts only the configured orchestrator\u2019s own cards', () => {
  // The orchestrator's own root item needs a decision → its card is the one the status bar reports.
  const base = chainInput()
  const needsYou: GraphInput = {
    ...base,
    itemsByBot: {
      ...base.itemsByBot,
      'bot-orch': [
        {
          uid: 'item-root',
          title: '根 Item',
          status: 'needs_you',
          chat: { id: 'chat-root' },
          links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
        },
      ],
    },
  }
  const own = buildGraph(needsYou)
  assert.equal(own.cards[0]?.lane, 'needs_confirm')
  assert.equal(own.statusBar.needsConfirm, 1)

  // Another bot's session is never the secretary's to-do, even when it is waiting on the owner.
  const otherBot = buildGraph({ ...needsYou, orchestratorBot: 'PM' })
  assert.equal(otherBot.statusBar.needsConfirm, 0, 'a downstream bot session is not counted')
  assert.equal(otherBot.statusBar.blocked, 0)

  // With no orchestrator configured, the bottom bar counts nothing at all.
  const unconfigured = buildGraph({ ...needsYou, orchestratorBot: '' })
  assert.equal(unconfigured.statusBar.needsConfirm, 0, 'no orchestrator → no待确认 count')
  assert.equal(unconfigured.statusBar.blocked, 0)
  assert.equal(unconfigured.orchestratorConfigured, false)
})

test('a cyclic mail edge terminates instead of looping', () => {
  const graph = buildGraph(
    chainInput({
      inbox: [
        { id: 'm1', from_handle: 'orca_session_id:chat-exp', to_handle: 'orca_session_id:chat-root', read: 1 },
      ],
    }),
  )
  assert.equal(graph.trees.length, 1)
  assert.equal(graph.trees[0]!.nodes.length, 3)
})

test('unread downstream mail becomes an unrelayed-reply drift on the root', () => {
  const graph = buildGraph(
    chainInput({
      inbox: [
        {
          id: 'm1',
          from_handle: 'orca_session_id:chat-exp',
          to_handle: 'orca_session_id:chat-root',
          subject: '专家完成',
          read: 0,
        },
      ],
    }),
  )
  const tree = graph.trees[0]!
  assert.deepEqual(
    tree.driftAlerts.map((alert) => alert.kind),
    ['reply_arrived_unrelayed'],
  )
  assert.equal(graph.cards[0]!.lane, 'in_progress')
  assert.match(graph.cards[0]!.confirmSummary, /专家完成/)
})

test('a dirty or unpushed worktree is visible on the card and never hidden', () => {
  const dirty: GitProbe = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 3,
    isDirty: true,
    changedFiles: [
      { code: 'M', path: 'src/a.ts' },
      { code: '??', path: 'notes.md' },
    ],
  }
  const graph = buildGraph(
    chainInput({
      gitProbes: { '/repo/.worktrees/pm': dirty, '/repo/.worktrees/exp': cleanProbe('/repo/.worktrees/exp', 'feat/exp') },
    }),
  )
  const pmNode = graph.trees[0]!.nodes[1]!
  assert.equal(pmNode.worktrees[0]?.isDirty, true)
  assert.deepEqual(pmNode.worktrees[0]?.changedFiles, dirty.changedFiles)
  assert.equal(pmNode.worktrees[0]?.aheadCount, 3)
  assert.equal(pmNode.worktrees[0]?.hasUpstream, false)
})

test('an in-progress item without a live worker is flagged, but no longer moves the card', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
    }),
  )
  const kinds = graph.trees[0]!.driftAlerts.map((alert) => alert.kind)
  assert.ok(kinds.includes('item_in_progress_without_worker'))
  // The drift is reported (the watchdog reads it), but a root in_progress item with no worker is
  // still a live「进行中」session, not a main-card block.
  assert.equal(graph.cards[0]!.lane, 'in_progress')
  assert.equal(graph.statusBar.blocked, 0)
})

test('archived and closed cards report done with the stored sub-status', () => {
  const graph = buildGraph(
    chainInput({
      cardStates: {
        'chat-root': {
          archivedAt: NOW - 1000,
          cleanup: {
            state: 'reclaimed',
            mode: 'auto_clean',
            startedAt: NOW - 5000,
            updatedAt: NOW - 1000,
            pendingChatIds: [],
          },
        },
      },
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'done')
  assert.equal(card.archived, true)
  assert.equal(card.cleanupState, 'reclaimed')
  assert.equal(card.subStatus, '已回收')
})

test('the panel focus never falls back to an overview', () => {
  const roots = [
    {
      chatId: 'chat-a',
      botId: 'bot-orch',
      botName: 'Orch',
      title: 'A',
      lastActivityAt: 200,
      closed: false,
      sessionChatIds: ['chat-a', 'chat-a1'],
    },
    {
      chatId: 'chat-b',
      botId: 'bot-orch',
      botName: 'Orch',
      title: 'B',
      lastActivityAt: 100,
      closed: false,
      sessionChatIds: ['chat-b'],
    },
  ]
  const botChats = [
    {
      botId: 'bot-orch',
      botName: 'Orch',
      chats: [
        { chatId: 'chat-a', title: 'A', lastActivityAt: 200, closed: false },
        { chatId: 'chat-b', title: 'B', lastActivityAt: 100, closed: false },
        { chatId: 'chat-old', title: 'old', lastActivityAt: 50, closed: true },
      ],
    },
    {
      botId: 'bot-pm',
      botName: 'PM',
      chats: [{ chatId: 'chat-pm', title: 'PM', lastActivityAt: 300, closed: false }],
    },
  ]

  const selected = resolveFocus({
    selectedChatId: 'CHAT-B',
    focusedWorkspace: null,
    roots,
    botChats,
    workspaceLinks: [],
    botWorkspaces: [],
  })
  assert.equal(selected.mode, 'selected')
  assert.equal(selected.chatId, 'chat-b')

  const workspace = resolveFocus({
    selectedChatId: null,
    focusedWorkspace: { path: '/repo/.worktrees/a' },
    roots,
    botChats,
    workspaceLinks: [{ path: '/repo/.worktrees/a', chatIds: ['chat-a1'] }],
    botWorkspaces: [],
  })
  assert.equal(workspace.mode, 'workspace')
  assert.equal(workspace.chatId, 'chat-a')

  const botRecent = resolveFocus({
    selectedChatId: null,
    focusedWorkspace: { path: '/home/bots/pm' },
    roots,
    botChats,
    workspaceLinks: [],
    botWorkspaces: [{ botId: 'bot-pm', botName: 'PM', path: '/home/bots/pm' }],
  })
  assert.equal(botRecent.mode, 'bot_recent')
  assert.equal(botRecent.chatId, 'chat-pm')
  assert.deepEqual(botRecent.botChatOptions.map((option) => option.chatId), ['chat-pm'])

  const recent = resolveFocus({
    selectedChatId: null,
    focusedWorkspace: null,
    roots,
    botChats,
    workspaceLinks: [],
    botWorkspaces: [],
  })
  assert.equal(recent.mode, 'orchestrator_recent')
  assert.equal(recent.chatId, 'chat-a')

  const none = resolveFocus({
    selectedChatId: null,
    focusedWorkspace: null,
    roots: [],
    botChats: [],
    workspaceLinks: [],
    botWorkspaces: [],
  })
  assert.equal(none.mode, 'none')
  assert.equal(none.chatId, null)
})

test('an unknown orchestrator setting falls back to parentless chats but reports unconfigured', () => {
  const graph = buildGraph(chainInput({ orchestratorBot: '不存在的 Bot' }))
  assert.equal(graph.orchestratorConfigured, false)
  assert.ok(graph.trees.length >= 1)
  assert.ok(graph.sessions.length >= 1)
})

test('selecting a downstream chat shows that chat as the local root', () => {
  const graph = buildGraph(chainInput({ selectedChatId: 'chat-pm' }))
  assert.equal(graph.focus.mode, 'selected')
  assert.equal(graph.focus.chatId, 'chat-pm')
  assert.equal(graph.focus.botName, 'PM')
  assert.equal(graph.trees[0]?.root.chatId, 'chat-pm')
  assert.deepEqual(
    graph.trees[0]?.nodes.map((node) => [node.chatId, node.depth]),
    [
      ['chat-pm', 0],
      ['chat-exp', 1],
    ],
  )
})

test('mail that arrives newest-first never truncates the tree or hides a dirty worktree', () => {
  const dirty: GitProbe = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  // The orchestrator is configured so chat-root is a real card; the point under test is that the
  // reply edge cannot invert the chain and hide the dirty downstream worktree.
  const graph = buildGraph(
    chainInput({
      orchestratorBot: 'Orch',
      inbox: [
        {
          id: 'm3',
          from_handle: 'orca_session_id:chat-exp',
          to_handle: 'orca_session_id:chat-root',
          type: 'reply',
          subject: '专家完成',
          created_at: new Date(NOW - 1000).toISOString(),
          read: 1,
        },
        {
          id: 'm2',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-exp',
          type: 'handoff',
          subject: '派发专家',
          created_at: new Date(NOW - 2000).toISOString(),
          read: 1,
        },
        {
          id: 'm1',
          from_handle: 'orca_session_id:chat-root',
          to_handle: 'orca_session_id:chat-pm',
          type: 'handoff',
          subject: '派发 PM',
          created_at: new Date(NOW - 3000).toISOString(),
          read: 1,
        },
      ],
      gitProbes: {
        '/repo/.worktrees/pm': dirty,
        '/repo/.worktrees/exp': cleanProbe('/repo/.worktrees/exp', 'feat/exp'),
      },
    }),
  )
  assert.equal(graph.trees.length, 1, 'the root survives the reply edge')
  const tree = graph.trees[0]!
  assert.equal(tree.root.chatId, 'chat-root')
  assert.deepEqual(
    tree.nodes.map((node) => [node.chatId, node.depth]),
    [
      ['chat-root', 0],
      ['chat-pm', 1],
      ['chat-exp', 2],
    ],
  )
  // The dirty downstream worktree is still there to be inspected before anything is dragged to done.
  assert.equal(tree.nodes[1]?.worktrees[0]?.isDirty, true)
  assert.equal(tree.nodes[1]?.worktrees[0]?.aheadCount, 2)
  assert.equal(tree.nodes[1]?.worktrees[0]?.hasUpstream, false)
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card, 'the root still gets a card')
  assert.equal(card?.lane, 'in_progress')
})

test('a pure inbox chain listed newest-first still hangs its three hops under the orchestrator chat', () => {
  const dirty: GitProbe = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  // Nothing but mail: no dispatch links, no worker details and no binding table, so the whole tree
  // is built from `orchestration inbox` rows alone. The list arrives newest-change-first: the
  // bottom-up mail comes first and the upstream dispatch comes last.
  const graph = buildGraph(
    chainInput({
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根 Item', status: 'in_progress', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '执行 Item', status: 'in_progress', chat: { id: 'chat-pm' } }],
        'bot-exp': [{ uid: 'item-exp', title: '专家 Item', status: 'in_progress', chat: { id: 'chat-exp' } }],
      },
      workerDetails: {},
      bindings: [],
      inbox: [
        {
          // A downstream bot handing its work back up with `--type handoff` (not a reply type).
          // Processed newest-first it would become the parent of the chat that dispatched it.
          id: 'm3',
          from_handle: 'orca_session_id:chat-exp',
          to_handle: 'orca_session_id:chat-pm',
          type: 'handoff',
          subject: '回传：交回 PM 接手',
          created_at: new Date(NOW - 1000).toISOString(),
          read: 1,
        },
        {
          id: 'm2',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-exp',
          type: 'handoff',
          subject: '派发专家',
          created_at: new Date(NOW - 2000).toISOString(),
          read: 1,
        },
        {
          id: 'm1',
          from_handle: 'orca_session_id:chat-root',
          to_handle: 'orca_session_id:chat-pm',
          type: 'handoff',
          subject: '派发 PM',
          created_at: new Date(NOW - 3000).toISOString(),
          read: 1,
        },
        {
          // A reply whose stamp Orca did not record: it sorts first, so without the reply filter it
          // would invert the chain before either dispatch has set a parent.
          id: 'm4',
          from_handle: 'orca_session_id:chat-exp',
          to_handle: 'orca_session_id:chat-pm',
          type: 'status',
          subject: '进度回传',
          read: 1,
        },
      ],
      gitProbes: {
        '/repo/.worktrees/pm': dirty,
        '/repo/.worktrees/exp': cleanProbe('/repo/.worktrees/exp', 'feat/exp'),
      },
    }),
  )
  assert.equal(graph.trees.length, 1, 'the reply edges neither add a tree nor orphan the root')
  const tree = graph.trees[0]!
  assert.equal(tree.root.chatId, 'chat-root')
  assert.equal(tree.root.botName, 'Orch', 'the root is the orchestrator own session')
  assert.deepEqual(
    tree.nodes.map((node) => [node.chatId, node.depth]),
    [
      ['chat-root', 0],
      ['chat-pm', 1],
      ['chat-exp', 2],
    ],
  )
  // The dirty worktree of the middle hop is still there to be inspected before a drag to done.
  assert.equal(tree.nodes[1]?.worktrees[0]?.isDirty, true)
  assert.equal(tree.nodes[1]?.worktrees[0]?.aheadCount, 2)
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card, 'the orchestrator chat still gets a card')
  // No worker details means no live worker can be seen, but a root in_progress item is still a
  // live「进行中」session; the empty-worker drift no longer blocks the main card.
  assert.equal(card?.lane, 'in_progress')
})

test('the configured orchestrator is never a child, even when a binding points at it', () => {
  const graph = buildGraph(
    chainInput({
      itemsByBot: { 'bot-orch': [], 'bot-pm': [], 'bot-exp': [] },
      workerDetails: {},
      bindings: [{ sessionId: 'chat-exp', targetChatId: 'chat-root' }],
      inbox: [
        {
          id: 'm1',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-root',
          type: 'handoff',
          read: 1,
        },
      ],
    }),
  )
  assert.equal(graph.trees.length, 1)
  assert.equal(graph.trees[0]?.root.chatId, 'chat-root')
  assert.deepEqual(
    graph.trees[0]?.nodes.map((node) => node.chatId),
    ['chat-root'],
  )
  for (const tree of graph.trees) {
    for (const node of tree.nodes) {
      assert.ok(
        !node.children.some((child) => child.chatId === 'chat-root'),
        'the orchestrator chat is never a downstream child',
      )
    }
  }
})

test('the orchestrator identity lists its own chats and the terminals that belong to them', () => {
  const graph = buildGraph(
    chainInput({
      workers: [
        {
          dispatchId: 'ctx_root',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'wt-root::/repo/.worktrees/root',
          startedAt: NOW - 5000,
          terminal: 'term-root',
        },
      ],
      workerDetails: { ctx_root: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-root' }] } } },
    }),
  )
  assert.deepEqual(graph.orchestrator.chatIds, ['chat-root'])
  assert.deepEqual(graph.orchestrator.terminalIds, ['term-root'])
})

test('without an orchestrator bot there is no orchestrator identity to exclude', () => {
  const graph = buildGraph(chainInput({ orchestratorBot: '' }))
  assert.deepEqual(graph.orchestrator, { chatIds: [], terminalIds: [] })
})

test('each card carries embedded downstream bot and worker flow nodes with a parent link', () => {
  const graph = buildGraph(chainInput())
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card)
  // The root orchestrator node is NOT embedded; every downstream bot chat and worker is.
  assert.ok(!card?.embeddedNodes.some((node) => node.nodeId === 'session:chat-root'))
  const pm = card?.embeddedNodes.find((node) => node.nodeId === 'session:chat-pm')
  assert.ok(pm, 'the downstream PM chat is embedded')
  assert.equal(pm?.kind, 'bot')
  assert.equal(pm?.parentNodeId, 'session:chat-root')
  assert.equal(pm?.focusTarget.kind, 'chat')
  assert.equal(pm?.avatar.kind, 'initials', 'no bot avatar map falls back to initials')
  const workerNode = card?.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_exp')
  assert.ok(workerNode, 'the worker is embedded')
  assert.equal(workerNode?.kind, 'worker')
  assert.equal(workerNode?.parentNodeId, 'session:chat-exp')
  assert.deepEqual(workerNode?.avatar, { kind: 'agent', agent: 'pi' })
  assert.equal(workerNode?.focusTarget.kind, 'worker')
})

test('a bot avatar map is used when present', () => {
  const graph = buildGraph(
    chainInput({ botAvatars: { 'bot-pm': { kind: 'mascot', value: 'O1' } } }),
  )
  const pm = graph.cards[0]?.embeddedNodes.find((node) => node.nodeId === 'session:chat-pm')
  assert.deepEqual(pm?.avatar, { kind: 'mascot', value: 'O1' })
})

test('resolveActiveFlow matches a worker terminal, then a chat, to its orchestrator flow', () => {
  const graph = buildGraph(chainInput())
  const workerMatch = resolveActiveFlow({
    flowNodes: graph.flowNodes,
    flowNodeCard: graph.flowNodeCard,
    active: { handles: ['term-exp'], sessionIds: ['chat-exp'] },
  })
  assert.deepEqual(workerMatch, { orchestratorChatId: 'chat-root', highlightedNodeId: 'worker:ctx_exp' })

  const chatMatch = resolveActiveFlow({
    flowNodes: graph.flowNodes,
    flowNodeCard: graph.flowNodeCard,
    active: { handles: ['chat-root'], sessionIds: [] },
  })
  assert.deepEqual(chatMatch, { orchestratorChatId: 'chat-root', highlightedNodeId: 'session:chat-root' })

  const noMatch = resolveActiveFlow({
    flowNodes: graph.flowNodes,
    flowNodeCard: graph.flowNodeCard,
    active: { handles: ['nobody'], sessionIds: [] },
  })
  assert.equal(noMatch, null)
  assert.equal(resolveActiveFlow({ flowNodes: graph.flowNodes, flowNodeCard: graph.flowNodeCard, active: null }), null)
})

test('an active worker terminal makes the panel follow that flow and highlight the node', () => {
  const graph = buildGraph(
    chainInput({ activeTerminal: { handles: ['term-exp'], sessionIds: ['chat-exp'], tabTitle: null } }),
  )
  assert.equal(graph.focus.mode, 'active')
  assert.equal(graph.focus.chatId, 'chat-root')
  assert.equal(graph.focus.highlightedNodeId, 'worker:ctx_exp')
})

test('a manual selection wins over the middle-bar active terminal', () => {
  const graph = buildGraph(
    chainInput({
      selectedChatId: 'chat-pm',
      activeTerminal: { handles: ['term-exp'], sessionIds: ['chat-exp'], tabTitle: null },
    }),
  )
  assert.equal(graph.focus.mode, 'selected')
  assert.equal(graph.focus.chatId, 'chat-pm')
})

test('local todos fill「待分配」as their own cards, apart from orchestrator sessions', () => {
  const graph = buildGraph(
    chainInput({
      todos: [{ id: 'todo-1', title: '写周报', description: '本周', createdAt: NOW, updatedAt: NOW }],
    }),
  )
  const todoCard = graph.cards.find((card) => card.cardId === 'todo-1')
  assert.ok(todoCard)
  assert.equal(todoCard?.lane, 'unassigned')
  assert.equal(todoCard?.todo?.title, '写周报')
  assert.deepEqual(todoCard?.embeddedNodes, [])
  // The todo is not an orchestrator session, so it never appears in the switcher.
  assert.ok(!graph.sessions.some((session) => session.chatId === 'todo-1'))
  assert.equal(graph.orchestratorConfigured, true)
})

test('a bot chat pane key maps to its session id for active-flow matching', () => {
  const graph = buildGraph(chainInput())
  // The middle bar reports only a pane key that matches no chat id directly.
  const match = resolveActiveFlow({
    flowNodes: graph.flowNodes,
    flowNodeCard: graph.flowNodeCard,
    active: { handles: ['pane-root'], sessionIds: [] },
    agentSessions: [{ paneKey: 'pane-root', sessionId: 'chat-root' }],
  })
  assert.deepEqual(match, { orchestratorChatId: 'chat-root', highlightedNodeId: 'session:chat-root' })
  // Without the pane→session map the same handle matches nothing.
  assert.equal(
    resolveActiveFlow({
      flowNodes: graph.flowNodes,
      flowNodeCard: graph.flowNodeCard,
      active: { handles: ['pane-root'], sessionIds: [] },
    }),
    null,
  )
})

test('a chat focus target names its bot, and a worker names its real worktree id', () => {
  const graph = buildGraph(chainInput())
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card)
  const pm = card?.embeddedNodes.find((node) => node.nodeId === 'session:chat-pm')
  assert.equal(pm?.focusTarget.botId, 'bot-pm')
  assert.equal(pm?.focusTarget.botName, 'PM')
  const worker = card?.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_exp')
  assert.equal(worker?.focusTarget.workspaceId, 'wt-exp', 'the workspace id is the Orca worktreeId, never the path')
})

test('a focus-only downstream subtree registers its flow nodes so a click can resolve them', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [
          { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false },
          { id: 'chat-loose', title: '游离会话', lastActivityAt: NOW - 1500, home: false, closed: false },
        ],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
      },
      selectedChatId: 'chat-loose',
    }),
  )
  assert.equal(graph.focus.chatId, 'chat-loose')
  assert.ok(
    graph.flowNodes.some((node) => node.nodeId === 'session:chat-loose'),
    'the focus-only subtree card is registered in flowNodes',
  )
  assert.equal(graph.flowNodeCard['session:chat-loose'], 'chat-loose')
})

const PM_WT = {
  worktreeId: 'wt-pm',
  path: '/repo/.worktrees/pm',
  repo: 'repo',
  branch: 'feat/pm',
  agents: [{ orcaSessionId: 'chat-pm' }],
}
const EXP_WT = {
  worktreeId: 'wt-exp',
  path: '/repo/.worktrees/exp',
  repo: 'repo',
  branch: 'feat/exp',
  agents: [{ orcaSessionId: 'chat-exp' }],
}
function botHomeWt(bot: string, id: string, path: string, openSessions: string[] = []) {
  return {
    worktreeId: id,
    path,
    repo: 'Bots',
    branch: '',
    bot,
    botHome: true,
    agents: openSessions.map((orcaSessionId) => ({ orcaSessionId })),
  }
}

test('the orchestrator open-set intersection drops closed-tab history chats', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [
          { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
          { id: 'chat-ghost', title: '历史旧会话', lastActivityAt: NOW - 900, home: false, closed: false },
        ],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
      },
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root'])],
    }),
  )
  assert.ok(graph.cards.some((card) => card.orchestratorChatId === 'chat-root'))
  assert.ok(
    !graph.cards.some((card) => card.orchestratorChatId === 'chat-ghost'),
    'a chat that is not in the open set is history, not a card',
  )
})

test('the open-set filter is fail-open only when the probe answers nothing at all', () => {
  const chatsByBot = {
    'bot-orch': [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      { id: 'chat-ghost', title: '旧会话', lastActivityAt: NOW - 900, home: false, closed: false },
    ],
    'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
  }
  // The bot home was found but every tab is closed: an idle history chat stays history, but a
  // session whose downstream subtree still runs an active Worker is kept so the task never vanishes.
  const closedAll = buildGraph(
    chainInput({
      chatsByBot,
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', [])],
    }),
  )
  assert.ok(
    !closedAll.cards.some((card) => card.orchestratorChatId === 'chat-ghost'),
    'a home with zero open tabs must not resurrect an idle history chat',
  )
  assert.ok(
    closedAll.cards.some((card) => card.orchestratorChatId === 'chat-root'),
    'a session whose downstream subtree still runs an active worker stays on the board',
  )
  // The CLI probe answered nothing (no worktrees, no agents): fail open so a hiccup never blanks it.
  const emptyProbe = buildGraph(chainInput({ chatsByBot, worktrees: [], agents: [] }))
  assert.ok(emptyProbe.cards.some((card) => card.orchestratorChatId === 'chat-ghost'))
})

test('an orchestrator workspace auto-follow never lands on a closed-tab ghost session', () => {
  const chatsByBot = {
    'bot-orch': [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      // Newer than the open tab, but Orca still reports it after the person closed the tab.
      { id: 'chat-ghost', title: '历史旧会话', lastActivityAt: NOW - 500, home: false, closed: false },
    ],
    'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
  }
  const graph = buildGraph(
    chainInput({
      chatsByBot,
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root'])],
      focusedWorkspace: { path: '/repo/bots/orch' },
    }),
  )
  assert.equal(graph.focus.mode, 'bot_recent')
  assert.equal(graph.focus.chatId, 'chat-root', 'the open tab wins over the newer closed-tab ghost')
  assert.ok(
    !graph.focus.botChatOptions.some((option) => option.chatId === 'chat-ghost'),
    'the auto-follow candidates never list the ghost',
  )
  assert.deepEqual(
    graph.sessions.map((session) => session.chatId),
    ['chat-root'],
    'and the switcher only lists the open tab',
  )
})

test('done workers and closed downstream bots are filtered from the flow nodes', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
      },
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
        {
          dispatchId: 'ctx_exp',
          state: 'succeeded',
          liveness: 'exited',
          agent: 'pi',
          workspace: 'wt-exp::/repo/.worktrees/exp',
          startedAt: NOW - 8000,
          terminal: 'term-exp',
        },
      ],
    }),
  )
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card)
  assert.ok(card?.embeddedNodes.some((node) => node.nodeId === 'worker:ctx_pm'), 'the live worker stays')
  assert.ok(
    !card?.embeddedNodes.some((node) => node.nodeId === 'worker:ctx_exp'),
    'a done worker is history and is dropped',
  )
  assert.ok(!graph.flowNodes.some((node) => node.nodeId === 'worker:ctx_exp'))
  assert.ok(
    !card?.embeddedNodes.some((node) => node.nodeId === 'session:chat-exp'),
    'a closed downstream bot with no live subtree is dropped',
  )
})

test('a bot home folder never leaks a「Bots」project name', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [],
        'bot-exp': [],
      },
      itemsByBot: { 'bot-orch': [], 'bot-pm': [], 'bot-exp': [] },
      workers: [],
      worktrees: [botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root'])],
    }),
  )
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card)
  assert.ok(!card?.projects.includes('Bots'), 'never show the「Bots」folder as a project')
  const rootFlow = graph.trees
    .find((tree) => tree.root.chatId === 'chat-root')
    ?.flowNodes.find((node) => node.nodeId === 'session:chat-root')
  assert.equal(rootFlow?.projectName, null, 'a bot home alone has no project name')
})

test('showHomeChat includes the orchestrator home chat only when enabled', () => {
  const chatsByBot = {
    'bot-orch': [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      { id: 'chat-home', title: 'Home', lastActivityAt: NOW - 500, home: true, closed: false },
    ],
    'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
  }
  const worktrees = [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root'])]
  const off = buildGraph(chainInput({ chatsByBot, worktrees, showHomeChat: false }))
  assert.ok(!off.cards.some((card) => card.orchestratorChatId === 'chat-home'))
  const on = buildGraph(chainInput({ chatsByBot, worktrees, showHomeChat: true }))
  assert.ok(on.cards.some((card) => card.orchestratorChatId === 'chat-home'))
})

test('the panel switcher lists only the orchestrator bot\u2019s visible open sessions', () => {
  const chatsByBot = {
    'bot-orch': [
      { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      { id: 'chat-ghost', title: '历史标签', lastActivityAt: NOW - 900, home: false, closed: false },
      { id: 'chat-closed', title: '已关闭会话', lastActivityAt: NOW - 800, home: false, closed: true },
      { id: 'chat-home', title: 'Home', lastActivityAt: NOW - 500, home: true, closed: false },
    ],
    'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
  }
  // Only `chat-root` is really open in the bot home folder; `chat-closed` carries an archive stamp, so
  // it still becomes a「已完成」card without ever being a switchable session.
  const worktrees = [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root'])]
  const cardStates = { 'chat-closed': { archivedAt: NOW - 60_000 } }

  const off = buildGraph(chainInput({ chatsByBot, worktrees, cardStates, showHomeChat: false }))
  assert.ok(
    off.cards.some((card) => card.orchestratorChatId === 'chat-closed'),
    'the archived card still exists on the board',
  )
  assert.deepEqual(
    off.sessions.map((session) => session.chatId),
    ['chat-root'],
    'only the visible open tab is listed',
  )
  assert.ok(
    !off.sessions.some((session) => session.chatId === 'chat-pm' || session.chatId === 'chat-exp'),
    'a downstream bot chat is never an orchestrator session',
  )
  assert.ok(!off.sessions.some((session) => session.chatId === 'chat-ghost'), 'a tab that is not open is history')

  const on = buildGraph(chainInput({ chatsByBot, worktrees, cardStates, showHomeChat: true }))
  assert.deepEqual(
    on.sessions.map((session) => session.chatId).sort(),
    ['chat-home', 'chat-root'],
    'showHomeChat only adds the home chat',
  )
})

test('a blocked/error/stalled binding state puts the card in the blocked lane', () => {
  assert.equal(decideLane(facts({ bindingStatuses: ['blocked'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ bindingStatuses: ['error'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ bindingStatuses: ['stalled'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ bindingStatuses: ['needs_you'] })).lane, 'needs_confirm')
})

test('chat and worker focus targets carry the fast-path terminal handle and workspace id', () => {
  const graph = buildGraph(
    chainInput({
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root']), botHomeWt('PM', 'bot-home-pm', '/repo/bots/pm')],
    }),
  )
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  const pm = card?.embeddedNodes.find((node) => node.nodeId === 'session:chat-pm')
  assert.equal(pm?.focusTarget.terminalId, 'orca_session_id:chat-pm')
  assert.equal(pm?.focusTarget.workspaceId, 'bot-home-pm')
  const worker = card?.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_exp')
  assert.equal(worker?.focusTarget.terminalId, 'orca_session_id:chat-exp', 'a worker chat is a session handle')
  assert.equal(worker?.focusTarget.workspaceId, 'wt-exp')
})

test('focusing a downstream bot workspace keeps the full orchestrator flow and highlights the node', () => {
  const graph = buildGraph(
    chainInput({
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root']), botHomeWt('PM', 'bot-home-pm', '/repo/bots/pm', ['chat-pm'])],
      focusedWorkspace: { path: '/repo/bots/pm' },
    }),
  )
  assert.equal(graph.focus.mode, 'bot_recent')
  assert.equal(graph.focus.chatId, 'chat-root', 'reverse-locked to the full orchestrator tree, not a sliced subtree')
  assert.equal(graph.focus.highlightedNodeId, 'session:chat-pm')
})

/* ------------------------------------------------------------------ dispatch ownership */

const ORCH_CHAT = { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }

function pmChat(closed: boolean) {
  return { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed }
}

/** Two dispatch attempts on one downstream chat item: the shape a retried worker leaves behind. */
function retryInput(options: {
  itemStatus: string
  attempts: { dispatchId: string; state: string; taskId?: string; startedAt: number }[]
  chatClosed?: boolean
  details?: GraphInput['workerDetails']
}): GraphInput {
  return chainInput({
    chatsByBot: {
      'bot-orch': [ORCH_CHAT],
      'bot-pm': [pmChat(options.chatClosed === true)],
      'bot-exp': [],
    },
    itemsByBot: {
      'bot-orch': [
        { uid: 'item-root', title: '根 Item', status: 'in_progress', chat: { id: 'chat-root' } },
      ],
      'bot-pm': [
        {
          uid: 'item-pm',
          title: '执行 Item',
          status: options.itemStatus,
          chat: { id: 'chat-pm' },
          links: options.attempts.map((attempt) => ({
            kind: 'dispatch',
            ref: attempt.dispatchId,
            startedAt: attempt.startedAt,
          })),
        },
      ],
      'bot-exp': [],
    },
    workers: options.attempts.map((attempt) => ({
      dispatchId: attempt.dispatchId,
      ...(attempt.taskId ? { taskId: attempt.taskId } : {}),
      state: attempt.state,
      liveness: 'exited',
      agent: 'pi',
      startedAt: attempt.startedAt,
    })),
    workerDetails: options.details ?? {},
    workByBot: {},
    // The binding table is what makes the downstream chat a child even without worker details.
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm' }],
    worktrees: [PM_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', ['chat-root'])],
    gitProbes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
  })
}

test('a worker whose terminal effect is not a bot chat stays under the chat that dispatched it', () => {
  const graph = buildGraph(
    chainInput({
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'structworker-internal-1' }] } },
      },
    }),
  )
  const root = graph.trees[0]!.root
  assert.deepEqual(
    root.workers.map((worker) => worker.dispatchId),
    ['ctx_pm'],
    'the dispatch is never moved to a session that is not a bot chat',
  )
  assert.equal(root.workers[0]?.chatId, 'structworker-internal-1', 'the worker session is kept for focus only')
  assert.equal(root.workers[0]?.active, true)
  assert.equal(graph.cards[0]?.activeWorkerCount, 1, 'the parent bot session keeps its active worker')
  const workerFlow = graph.trees[0]!.flowNodes.find((node) => node.nodeId === 'worker:ctx_pm')
  assert.equal(workerFlow?.parentNodeId, 'session:chat-root')
})

test('a failed attempt on a closed item is history, not a failed flow node', () => {
  const graph = buildGraph(
    retryInput({
      itemStatus: 'done',
      attempts: [
        { dispatchId: 'ctx_retry_1', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 },
        { dispatchId: 'ctx_retry_2', taskId: 'task_1', state: 'succeeded', startedAt: NOW - 20_000 },
      ],
    }),
  )
  assert.ok(!graph.flowNodes.some((node) => node.nodeId === 'worker:ctx_retry_1'))
  assert.ok(!graph.cards[0]?.embeddedNodes.some((node) => node.status === 'failed'))
})

test('a resolved failure never keeps a closed downstream chat alive in the DAG', () => {
  const graph = buildGraph(
    retryInput({
      itemStatus: 'done',
      chatClosed: true,
      attempts: [
        { dispatchId: 'ctx_retry_1', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 },
        { dispatchId: 'ctx_retry_2', taskId: 'task_1', state: 'succeeded', startedAt: NOW - 20_000 },
      ],
    }),
  )
  assert.ok(
    !graph.flowNodes.some((node) => node.nodeId === 'session:chat-pm'),
    'the closed chat with only a resolved failure is dropped from the flow',
  )
})

test('a failed attempt covered by a later success on an open item is not a failure node', () => {
  const graph = buildGraph(
    retryInput({
      itemStatus: 'in_progress',
      attempts: [
        { dispatchId: 'ctx_retry_1', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 },
        { dispatchId: 'ctx_retry_2', taskId: 'task_1', state: 'succeeded', startedAt: NOW - 20_000 },
      ],
    }),
  )
  assert.ok(!graph.flowNodes.some((node) => node.nodeId === 'worker:ctx_retry_1'))
})

test('a later success on the same task id covers a failure on another item', () => {
  const input = retryInput({
    itemStatus: 'in_progress',
    attempts: [
      { dispatchId: 'ctx_retry_1', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 },
      { dispatchId: 'ctx_retry_2', taskId: 'task_1', state: 'working', startedAt: NOW - 20_000 },
    ],
  })
  // The retry lands on a second item of the same chat: only the task id links the two attempts.
  input.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_retry_1', startedAt: NOW - 30_000 }],
    },
    {
      uid: 'item-pm-retry',
      title: '重试 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_retry_2', startedAt: NOW - 20_000 }],
    },
  ]
  const graph = buildGraph(input)
  assert.ok(!graph.flowNodes.some((node) => node.nodeId === 'worker:ctx_retry_1'))
})

test('an unresolved failure on an open item is still shown as a failed node', () => {
  const graph = buildGraph(
    retryInput({
      itemStatus: 'in_progress',
      attempts: [{ dispatchId: 'ctx_retry_1', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 }],
    }),
  )
  const failed = graph.flowNodes.find((node) => node.nodeId === 'worker:ctx_retry_1')
  assert.equal(failed?.status, 'failed')
})

test('a still live failed worker is never treated as a resolved attempt', () => {
  const input = retryInput({
    itemStatus: 'done',
    attempts: [{ dispatchId: 'ctx_live_failed', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 }],
  })
  // The retryInput fixture writes `liveness: 'exited'`; flip this one to still-live.
  input.workers = input.workers.map((worker) => ({ ...worker, liveness: 'live' }))
  const liveGraph = buildGraph(input)
  assert.equal(liveGraph.flowNodes.find((node) => node.nodeId === 'worker:ctx_live_failed')?.status, 'failed')
})

test('a failed attempt known only from a cached detail is still recognised as exited history', () => {
  const input = retryInput({
    itemStatus: 'done',
    attempts: [{ dispatchId: 'ctx_cached_fail', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 }],
  })
  // The worker row was released and is gone from `worker-list`; only the cached detail survives.
  input.workers = []
  input.workerDetails = {
    ctx_cached_fail: {
      dispatch: { status: 'failed', taskId: 'task_1', dispatchedAt: new Date(NOW - 30_000).toISOString() },
    },
  }
  const graph = buildGraph(input)
  assert.ok(!graph.flowNodes.some((node) => node.nodeId === 'worker:ctx_cached_fail'))
})

test('a cached-detail failure on an open item is still a live failure', () => {
  const input = retryInput({
    itemStatus: 'in_progress',
    attempts: [{ dispatchId: 'ctx_cached_fail', taskId: 'task_1', state: 'failed', startedAt: NOW - 30_000 }],
  })
  input.workers = []
  input.workerDetails = {
    ctx_cached_fail: {
      dispatch: { status: 'failed', taskId: 'task_1', dispatchedAt: new Date(NOW - 30_000).toISOString() },
    },
  }
  const graph = buildGraph(input)
  assert.equal(graph.flowNodes.find((node) => node.nodeId === 'worker:ctx_cached_fail')?.status, 'failed')
})


/* ------------------------------------------------------------------ 1:N aggregation & human text */

test('cleanDisplayTitle strips every secretary/system prefix', () => {
  assert.equal(cleanDisplayTitle('[小秘书转] Re: 续（新对话）：调研报告'), '调研报告')
  assert.equal(cleanDisplayTitle('续：优化配色'), '优化配色')
  assert.equal(cleanDisplayTitle('Re: 回滚方案'), '回滚方案')
  assert.equal(cleanDisplayTitle('普通标题'), '普通标题')
  assert.equal(cleanDisplayTitle('   '), '', 'a blank title stays blank')
})

test('a 1:N card carries participants with current_action activity, focus and one-line dynamics', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          isActiveFocus: true,
          status: 'working',
          currentAction: '正在核对竞品',
          roleTopic: '调研',
        },
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-exp',
          targetBot: 'Expert',
          isActiveFocus: false,
          status: 'waiting_bot',
          currentAction: '排队等调度',
          roleTopic: '实现',
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.participants.length, 2)
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isActiveFocus, true)
  assert.equal(pm.activityText, '正在核对竞品', 'the binding current_action wins for the dynamic')
  assert.equal(pm.botName, 'PM')
  assert.equal(card.lane, 'in_progress', 'a working downstream branch keeps the card推进中')
  assert.match(card.activityText, /正在|推进/)
  assert.ok(card.confirmSummary === '' || typeof card.confirmSummary === 'string')
})

test('when every downstream branch already delivered, the card waits in needs_confirm for acceptance', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '已完成', status: 'done', chat: { id: 'chat-pm' } }],
        'bot-exp': [{ uid: 'item-exp', title: '已完成', status: 'done', chat: { id: 'chat-exp' } }],
      },
      bindings: [
        { sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'done', currentAction: '已交付方案' },
        { sessionId: 'chat-root', targetChatId: 'chat-exp', status: 'done', currentAction: '已交付实现' },
      ],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'needs_confirm')
  assert.match(card.activityText, /已交付·待收尾/)
  assert.ok(card.participants.every((entry) => entry.isDelivered), 'every delivered branch is flagged')
})

test('a downstream failed/blocked fault lifts the whole card into the blocked lane', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'in_progress', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '卡住了', status: 'blocked', chat: { id: 'chat-pm' } }],
        'bot-exp': [],
      },
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm' }],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'blocked')
  assert.match(card.activityText, /卡住|异常阻塞/)
})

test('a worker node title follows work title → progressNote → project · branch 任务 → id', () => {
  const withProgress = buildGraph(
    chainInput({
      workByBot: {},
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] }, dispatch: { progressNote: '正在写单测' } },
        ctx_exp: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } },
      },
    }),
  )
  const card = withProgress.cards[0]!
  const pmWorker = card.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_pm')
  assert.equal(pmWorker?.title, '正在写单测', 'progressNote names the worker task')
  assert.ok(pmWorker?.activityText)
})

test('an active bound background session without an open tab keeps its card (no ghost loss)', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
      },
      // The orchestrator home is found but its tab is closed (not in the open set); an active binding
      // under it must still keep the session on the board.
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', [])],
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'working' }],
    }),
  )
  assert.ok(
    graph.cards.some((card) => card.orchestratorChatId === 'chat-root'),
    'the active-bound background session never disappears',
  )
})

/* ------------------------------------------------------------------ 0.5.0 review fixes */

test('a planned keepalive never masks a working/blocked/confirming binding or an uncovered failed worker', () => {
  const plannedItems = {
    'bot-orch': [
      { uid: 'item-root', title: '根', status: 'in_progress', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
    ],
    'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
    'bot-exp': [{ uid: 'item-exp', title: '已完成', status: 'done', chat: { id: 'chat-exp' } }],
  }
  for (const [status, expected] of [
    ['waiting_user', 'needs_you'],
    ['blocked', 'blocked'],
    ['working', 'waiting'],
  ] as const) {
    const graph = buildGraph(
      chainInput({
        workers: [],
        workerDetails: {},
        itemsByBot: plannedItems,
        bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status }],
      }),
    )
    const pm = graph.cards[0]!.participants.find((entry) => entry.chatId === 'chat-pm')!
    assert.equal(pm.status, expected, `binding ${status} drives the branch status`)
    assert.equal(pm.isDelivered, false, `a ${status} branch is never folded as delivered`)
  }

  // An uncovered failed worker (no covering retry, no closed item) keeps the branch out of「本轮已交付」.
  const failed = buildGraph(
    chainInput({
      itemsByBot: plannedItems,
      workers: [
        {
          dispatchId: 'ctx_pm',
          state: 'failed',
          liveness: 'exited',
          agent: 'pi',
          startedAt: NOW - 5000,
          terminal: 'term-pm',
        },
      ],
      workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    }),
  )
  const pmFailed = failed.cards[0]!.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pmFailed.status, 'failed')
  assert.equal(pmFailed.isDelivered, false)
})

test('the root flow node follows the decided lane and titles lose their system prefix', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [
          { id: 'chat-root', title: '[小秘书转] Re: 续：根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
        ],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'blocked', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '做', status: 'in_progress', chat: { id: 'chat-pm' } }],
        'bot-exp': [],
      },
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'blocked')
  assert.equal(card.title, '根任务', 'the board title strips every system prefix')
  assert.equal(graph.sessions[0]?.title, '根任务', 'the switcher title is cleaned too')
  const root = graph.trees[0]!.flowNodes.find((node) => node.nodeId === 'session:chat-root')!
  assert.equal(root.title, '根任务')
  assert.equal(root.status, 'blocked', 'Layer 1 shows the aggregate business state, not「本轮已交付」')
})

test('an independent-session worker keeps a hidden root card without any binding row', () => {
  const graph = buildGraph(
    chainInput({
      // The orchestrator home is found, but its tab is not in the open set: the root is a background tab.
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', [])],
      bindings: [],
    }),
  )
  const card = graph.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
  assert.ok(card, 'a live worker in an independent downstream session keeps the task on the board')
  const worker = card?.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_pm')
  assert.equal(worker?.parentNodeId, 'session:chat-pm', 'the worker hangs under its own session, not the root')
  assert.ok(worker?.agent || worker?.model, 'the expanded branch can name agent · model')
})

/* ------------------------------------------------------------------ 0.5.3 title & worktree hygiene */

test('cleanDisplayTitle strips the plugin:task-flow: prefix Orca adds to a new chat title', () => {
  assert.equal(cleanDisplayTitle('plugin:task-flow: 检查 ux 审计师的工作方式'), '检查 ux 审计师的工作方式')
  assert.equal(cleanDisplayTitle('Plugin:Task-Flow：检查大小写与全角冒号'), '检查大小写与全角冒号')
  assert.equal(cleanDisplayTitle('  plugin:task-flow:检查无空格  '), '检查无空格')
  // The older secretary prefixes keep working, including stacked ones.
  assert.equal(cleanDisplayTitle('plugin:task-flow: [小秘书转] 续：调研报告'), '调研报告')
  assert.equal(cleanDisplayTitle('普通标题'), '普通标题')
})

test('a bot home folder is never surfaced as a project worktree', () => {
  const graph = buildGraph(
    chainInput({
      worktrees: [
        ...chainInput().worktrees,
        {
          worktreeId: 'bot-home',
          path: '/home/user/.orca/bots/secretary',
          repo: 'Bots',
          branch: 'main',
          bot: 'Orch',
          botHome: true,
          agents: [{ orcaSessionId: 'chat-pm' }],
        },
      ],
      // A dispatch whose workspace sits under the bots folder and is not a Git worktree at all.
      workers: [
        ...chainInput().workers,
        {
          dispatchId: 'ctx_bot_home',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'bot-home::/home/user/.orca/bots/secretary',
          startedAt: NOW - 3000,
          terminal: 'term-bot-home',
        },
      ],
      workerDetails: {
        ...chainInput().workerDetails,
        ctx_bot_home: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
      },
      gitProbes: {
        ...chainInput().gitProbes,
        '/home/user/.orca/bots/secretary': {
          path: '/home/user/.orca/bots/secretary',
          isRepo: false,
          branch: null,
          hasUpstream: false,
          aheadCount: 0,
          isDirty: false,
          changedFiles: [],
        },
      },
    }),
  )
  const paths = graph.trees.flatMap((tree) => tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))
  assert.equal(
    paths.some((path) => path.includes('/.orca/bots/')),
    false,
    'a bot home is not a project worktree',
  )
  const card = graph.cards.find((candidate) => candidate.cardId === 'chat-root')
  assert.ok(card)
  assert.equal(card.projects.includes('Bots'), false)
  assert.equal(card.branches.includes('main'), false, 'the bot home branch never reaches the card')
  assert.deepEqual(card.projects, ['repo'], 'the real project worktree is still there')
})

test('a real Git worktree that happens to live under the bots folder is kept', () => {
  const graph = buildGraph(
    chainInput({
      worktrees: [
        ...chainInput().worktrees,
        {
          worktreeId: 'bot-wt',
          path: '/home/user/.orca/bots/secretary/.worktrees/task',
          repo: 'repo',
          branch: 'feat/bot-task',
          agents: [{ orcaSessionId: 'chat-pm' }],
        },
      ],
      gitProbes: {
        ...chainInput().gitProbes,
        '/home/user/.orca/bots/secretary/.worktrees/task': cleanProbe(
          '/home/user/.orca/bots/secretary/.worktrees/task',
          'feat/bot-task',
        ),
      },
    }),
  )
  const paths = graph.trees.flatMap((tree) => tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))
  assert.ok(
    paths.includes('/home/user/.orca/bots/secretary/.worktrees/task'),
    'a listed Git worktree is still a project worktree',
  )
})

/* --------------------------------------------------- project attribution from workspace ids */

/** A one-session card: the orchestrator root runs the single dispatch `ctx_w` from its own Item. */
function soloCard(patch: Partial<GraphInput> = {}): GraphInput {
  return {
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
    worktrees: [],
    workers: [
      {
        dispatchId: 'ctx_w',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        workspace: '',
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
    ...patch,
  }
}

function cardOf(graph: ReturnType<typeof buildGraph>): NonNullable<ReturnType<typeof buildGraph>['cards'][number]> {
  const found = graph.cards.find((candidate) => candidate.cardId === 'chat-root')
  assert.ok(found, 'the root card exists')
  return found!
}

const REPO_UUID = '11111111-1111-4111-8111-111111111111'

test('a deleted sub-worktree keeps its repo via the raw workspace UUID prefix (RepoAlpha)', () => {
  const deleted = '/repos/RepoAlpha/.worktrees/wt-feature-a'
  const graph = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: `${REPO_UUID}::${deleted}`,
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees: [
        {
          worktreeId: `${REPO_UUID}::/repos/RepoAlpha`,
          path: '/repos/RepoAlpha',
          repo: 'RepoAlpha',
          branch: 'main',
          isMainWorktree: true,
        },
        botHomeWt('Orch', 'bot-home', '/repos/.orca/bots/orch'),
      ],
      workerDetails: { ctx_w: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-root' }] } } },
    }),
  )
  const card = cardOf(graph)
  assert.deepEqual(card.projects, ['RepoAlpha'], 'the deleted sub-worktree still names its project')
  assert.equal(card.embeddedNodes[0]?.projectName, 'RepoAlpha', 'the worker node names the project too')
  assert.ok(!card.projects.includes('Bots'), 'the bot home never leaks a「Bots」project')
})

test('a deleted sub-worktree without a UUID prefix resolves via the main-repo path prefix', () => {
  const matched = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: '/repos/RepoAlpha/.worktrees/wt-feature-a',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees: [{ worktreeId: 'wt-main', path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true }],
    }),
  )
  assert.deepEqual(cardOf(matched).projects, ['RepoAlpha'])

  // A sibling whose name merely shares the prefix must NOT match: `/repos/RepoAlpha2` ≠ `/repos/RepoAlpha`.
  const sibling = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: '/repos/RepoAlpha2/.worktrees/wt-feature-a',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees: [{ worktreeId: 'wt-main', path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true }],
    }),
  )
  assert.deepEqual(cardOf(sibling).projects, [], 'a sibling path sharing only the prefix is not the project')
})

test('a dispatch dropped from worker-list still shows its project from the cached worker-show detail', () => {
  const deleted = '/repos/RepoAlpha/.worktrees/wt-feature-a'
  const worktrees = [{ worktreeId: `${REPO_UUID}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true }]

  const viaProjection = buildGraph(
    soloCard({
      workers: [],
      worktrees,
      workerDetails: { ctx_w: { projection: { workspace: { id: `${REPO_UUID}::${deleted}` } } } },
    }),
  )
  assert.deepEqual(cardOf(viaProjection).projects, ['RepoAlpha'], 'projection.workspace.id names the repo')

  const viaTerminal = buildGraph(
    soloCard({
      workers: [],
      worktrees,
      workerDetails: { ctx_w: { terminalResource: { worktreeId: `${REPO_UUID}::${deleted}` } } },
    }),
  )
  assert.deepEqual(cardOf(viaTerminal).projects, ['RepoAlpha'], 'terminalResource.worktreeId names the repo')

  const viaStartOptions = buildGraph(
    soloCard({
      workers: [],
      worktrees,
      workerDetails: { ctx_w: { worker: { startOptions: { repo: 'RepoAlpha' } } } },
    }),
  )
  assert.deepEqual(
    cardOf(viaStartOptions).projects,
    ['RepoAlpha'],
    'worker.startOptions.repo attributes a worker that has no resolvable workspace path',
  )
})

test('a dispatch dropped from worker-list resolves its repo from a globally unique sub-worktree short name', () => {
  const worktrees = [
    { worktreeId: 'sl::/repos/RepoBeta', path: '/repos/RepoBeta', repo: 'RepoBeta', isMainWorktree: true },
    {
      worktreeId: 'sl::/repos/RepoBeta/.worktrees/wt-feature-b',
      path: '/repos/RepoBeta/.worktrees/wt-feature-b',
      repo: 'RepoBeta',
      branch: 'wt-feature-b',
    },
  ]
  const graph = buildGraph(
    soloCard({
      workers: [],
      worktrees,
      workerDetails: {},
      workByBot: {
        'bot-orch': [
          {
            id: 'work-1',
            title: '浏览器方案',
            state: 'working',
            dispatchId: 'ctx_w',
            workspace: 'wt-feature-b',
            startedAt: NOW - 5000,
          },
        ],
      },
    }),
  )
  assert.deepEqual(cardOf(graph).projects, ['RepoBeta'], 'the unique sub-worktree short name names the repo')

  // Two repos with the same sub-worktree name are ambiguous: never guess.
  const ambiguous = buildGraph(
    soloCard({
      workers: [],
      workerDetails: {},
      worktrees: [
        { worktreeId: 'a::/repoA', path: '/repoA', repo: 'RepoA', isMainWorktree: true },
        { worktreeId: 'b::/repoB', path: '/repoB', repo: 'RepoB', isMainWorktree: true },
        { worktreeId: 'a::/repoA/.worktrees/feat-x', path: '/repoA/.worktrees/feat-x', repo: 'RepoA' },
        { worktreeId: 'b::/repoB/.worktrees/feat-x', path: '/repoB/.worktrees/feat-x', repo: 'RepoB' },
      ],
      workByBot: {
        'bot-orch': [{ id: 'work-1', title: 'x', state: 'working', dispatchId: 'ctx_w', workspace: 'feat-x', startedAt: NOW - 5000 }],
      },
    }),
  )
  assert.deepEqual(cardOf(ambiguous).projects, [], 'a cross-repo duplicate short name must not be guessed')

  // `main` is never a unique short name.
  const mainName = buildGraph(
    soloCard({
      workers: [],
      workerDetails: {},
      worktrees: [{ worktreeId: 'a::/repoA/main', path: '/repoA/main', repo: 'RepoA' }],
      workByBot: {
        'bot-orch': [{ id: 'work-1', title: 'x', state: 'working', dispatchId: 'ctx_w', workspace: 'main', startedAt: NOW - 5000 }],
      },
    }),
  )
  assert.deepEqual(cardOf(mainName).projects, [], 'a「main」short name is excluded from the name index')
})

test('a card whose title mentions repoalpha never invents a RepoAlpha project', () => {
  const graph = buildGraph(
    soloCard({
      chatsByBot: {
        'bot-orch': [
          {
            id: 'chat-root',
            title: '[orca-plugins] 修复看板项目筛选漏 repoalpha 问题',
            lastActivityAt: NOW - 1000,
            home: false,
            closed: false,
          },
        ],
      },
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'op::/repos/orca-plugins/.worktrees/task-flow',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees: [
        { worktreeId: 'op::/repos/orca-plugins', path: '/repos/orca-plugins', repo: 'orca-plugins', isMainWorktree: true },
        { worktreeId: 'op::/repos/orca-plugins/.worktrees/task-flow', path: '/repos/orca-plugins/.worktrees/task-flow', repo: 'orca-plugins', branch: 'task-flow' },
      ],
    }),
  )
  const card = cardOf(graph)
  assert.deepEqual(card.projects, ['orca-plugins'], 'the real worktree decides the project, not the title')
  assert.ok(!card.projects.includes('RepoAlpha'), 'a title substring never becomes a project')
})

test('a bot home never leaks「Bots」into card.projects or a worker projectName', () => {
  const viaHome = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'bot-home::/repos/.orca/bots/secretary',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees: [
        { worktreeId: 'bot-home', path: '/repos/.orca/bots/secretary', repo: 'Bots', bot: 'Orch', botHome: true },
      ],
    }),
  )
  const card = cardOf(viaHome)
  assert.deepEqual(card.projects, [], 'a bot home is never a project')
  assert.ok(
    !card.embeddedNodes.some((node) => node.projectName === 'Bots'),
    'a bot home never reaches a worker projectName',
  )

  // A launch repo of「bots」/ whitespace must not slip through the fourth fallback tier either.
  for (const repo of ['bots', 'BOTS', '   ']) {
    const graph = buildGraph(
      soloCard({ workers: [], worktrees: [], workerDetails: { ctx_w: { worker: { startOptions: { repo } } } } }),
    )
    assert.deepEqual(cardOf(graph).projects, [], `startOptions.repo=${JSON.stringify(repo)} never leaks`)
  }
})

test('an empty raw workspace never hides a detail workspace, and a bare UUID still hits the repo prefix', () => {
  const worktrees = [
    { worktreeId: `${REPO_UUID}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true },
  ]
  const viaProjection = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: '',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees,
      // Not under the main repo: only the UUID prefix can resolve it.
      workerDetails: { ctx_w: { projection: { workspace: { id: `${REPO_UUID}::/elsewhere/wt-feature-a` } } } },
    }),
  )
  assert.deepEqual(cardOf(viaProjection).projects, ['RepoAlpha'], 'an empty raw workspace does not short-circuit')

  const viaBareUuid = buildGraph(
    soloCard({ workers: [], worktrees, workerDetails: { ctx_w: { projection: { workspace: { id: REPO_UUID } } } } }),
  )
  assert.deepEqual(cardOf(viaBareUuid).projects, ['RepoAlpha'], 'a bare UUID still matches the worktree-id prefix')
})

test('Windows paths, drive-letter case and trailing slashes still resolve the repo', () => {
  const graph = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'C:\\Repos\\RepoAlpha\\.worktrees\\wt-feature-a',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      worktrees: [
        {
          worktreeId: 'wt-main',
          path: 'c:/Repos/RepoAlpha/',
          repo: 'RepoAlpha',
          isMainWorktree: true,
        },
      ],
    }),
  )
  assert.deepEqual(cardOf(graph).projects, ['RepoAlpha'], 'drive case, backslashes and trailing slash all match')
})

test('the detail workspace branches (worktreeId / resolvedWorktreeId / effects) each name the repo', () => {
  const deleted = '/repos/RepoAlpha/.worktrees/wt-feature-a'
  const worktrees = [
    { worktreeId: `${REPO_UUID}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', isMainWorktree: true },
  ]
  const cases: Record<string, GraphInput['workerDetails']> = {
    worktreeId: { ctx_w: { worker: { worktreeId: `${REPO_UUID}::${deleted}` } } },
    resolvedWorktreeId: { ctx_w: { worker: { startOptions: { resolvedWorktreeId: `${REPO_UUID}::${deleted}` } } } },
    effects: { ctx_w: { worker: { effects: [{ kind: 'worktree', id: `${REPO_UUID}::${deleted}` }] } } },
  }
  for (const [branch, workerDetails] of Object.entries(cases)) {
    const graph = buildGraph(soloCard({ workers: [], worktrees, workerDetails }))
    assert.deepEqual(cardOf(graph).projects, ['RepoAlpha'], `the ${branch} branch names the repo`)
  }

  // Tier 4 normalises a launch repo's case to the known worktree spelling.
  const viaStartOptions = buildGraph(
    soloCard({ workers: [], worktrees, workerDetails: { ctx_w: { worker: { startOptions: { repo: 'repoalpha' } } } } }),
  )
  assert.deepEqual(cardOf(viaStartOptions).projects, ['RepoAlpha'], 'repo case is normalised to the known spelling')
})

/* --------------------------------------------------- 0.5.11: latest link and follow-up attribution */

function reusedTerminalInput(patch: Partial<GraphInput> = {}): GraphInput {
  return chainInput({
    itemsByBot: {
      'bot-orch': [],
      'bot-pm': [
        {
          uid: 'item-pm',
          title: '执行 Item',
          status: 'in_progress',
          chat: { id: 'chat-pm' },
          links: [{ kind: 'dispatch', ref: 'ctx_old', latest: 'ctx_latest' }],
        },
      ],
      'bot-exp': [],
    },
    workers: [
      { dispatchId: 'ctx_old', state: 'succeeded', liveness: 'exited', agent: 'pi', startedAt: NOW - 9000 },
      { dispatchId: 'ctx_latest', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 4000 },
    ],
    workerDetails: {
      ctx_old: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
      ctx_latest: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
    },
    worktrees: [
      { worktreeId: 'wt-pm', path: '/repo/.worktrees/pm', repo: 'repo', branch: 'feat/pm', agents: [{ orcaSessionId: 'chat-pm' }] },
    ],
    gitProbes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm' }],
    ...patch,
  })
}

test('dispatchRefsOfLink keeps both the original and the latest dispatch, deduplicated and trimmed', () => {
  assert.deepEqual(dispatchRefsOfLink({ kind: 'dispatch', ref: 'ctx_old', latest: 'ctx_latest' }), ['ctx_old', 'ctx_latest'])
  assert.deepEqual(dispatchRefsOfLink({ kind: 'dispatch', ref: 'ctx_old', latest: null }), ['ctx_old'])
  assert.deepEqual(dispatchRefsOfLink({ kind: 'dispatch', ref: 'ctx_old', latest: 'ctx_old' }), ['ctx_old'])
  assert.deepEqual(dispatchRefsOfLink({ kind: 'dispatch', ref: 'ctx_old', latest: '  ' }), ['ctx_old'])
  assert.deepEqual(dispatchRefsOfLink({ kind: 'dispatch', ref: ' ' }), [])
})

test('an item whose original dispatch finished but whose latest is still running counts as busy', () => {
  const graph = buildGraph(reusedTerminalInput())
  const pm = graph.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')
  assert.ok(pm)
  assert.ok(
    pm.workers.some((worker) => worker.dispatchId === 'ctx_latest'),
    'the latest dispatch of the link belongs to the session',
  )
  assert.equal(pm.items.find((item) => item.itemId === 'item-pm')?.activeWorkerCount, 1)
  assert.deepEqual(
    graph.trees[0]!.driftAlerts.filter(
      (alert) => alert.chatId === 'chat-pm' && alert.kind === 'item_in_progress_without_worker',
    ),
    [],
    'a live latest dispatch is real work, never a fake-busy drift',
  )
})

test('a follow-up or retry dispatch with no link of its own is attributed to its predecessor session', () => {
  const graph = buildGraph(
    reusedTerminalInput({
      itemsByBot: {
        'bot-orch': [],
        'bot-pm': [
          {
            uid: 'item-pm',
            title: '执行 Item',
            status: 'in_progress',
            chat: { id: 'chat-pm' },
            links: [{ kind: 'dispatch', ref: 'ctx_base' }],
          },
        ],
        'bot-exp': [],
      },
      workers: [
        { dispatchId: 'ctx_base', state: 'succeeded', liveness: 'exited', agent: 'pi', startedAt: NOW - 9000 },
        { dispatchId: 'ctx_follow', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 2000 },
        { dispatchId: 'ctx_retry', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 1000 },
        { dispatchId: 'ctx_handed', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 500 },
      ],
      workerDetails: {
        ctx_base: {
          worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] },
          dispatch: { followUpOf: null },
          handedOnTo: 'ctx_handed',
        },
        ctx_follow: { dispatch: { followUpOf: 'ctx_base' } },
        ctx_retry: { dispatch: { retryOfDispatchId: 'ctx_base' } },
        ctx_handed: { worker: { effects: [] } },
      },
    }),
  )
  const pm = graph.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')
  assert.ok(pm)
  assert.deepEqual(
    pm.workers.map((worker) => worker.dispatchId).sort(),
    ['ctx_base', 'ctx_follow', 'ctx_handed', 'ctx_retry'],
    'the follow-up, retry and handed-on dispatches join the predecessor session',
  )
  assert.equal(pm.workers.filter((worker) => worker.active).length, 3)
  assert.equal(pm.items.find((item) => item.itemId === 'item-pm')?.activeWorkerCount, 3)
  assert.deepEqual(
    graph.trees[0]!.driftAlerts.filter((alert) => alert.kind === 'item_in_progress_without_worker'),
    [],
  )
})

test('a follow-up / retry cycle that reaches no session terminates without attributing anyone', () => {
  const graph = buildGraph(
    reusedTerminalInput({
      itemsByBot: { 'bot-orch': [], 'bot-pm': [], 'bot-exp': [] },
      workers: [
        { dispatchId: 'ctx_a', state: 'working', liveness: 'live', agent: 'pi' },
        { dispatchId: 'ctx_b', state: 'working', liveness: 'live', agent: 'pi' },
      ],
      workerDetails: {
        ctx_a: { dispatch: { followUpOf: 'ctx_b' } },
        ctx_b: { dispatch: { retryOfDispatchId: 'ctx_a' } },
      },
    }),
  )
  for (const node of graph.trees[0]!.nodes) {
    assert.deepEqual(node.workers, [], `no unlinked cycle reaches ${node.chatId}`)
  }
})

/* ------------------------------------------ 0.5.11 round 2: item lineage and terminal session ids */

test('an item with a settled dispatch of its own is never credited with another item live worker', () => {
  const graph = buildGraph(
    chainInput({
      itemsByBot: {
        'bot-orch': [],
        'bot-pm': [
          {
            uid: 'item-a',
            title: '卡住的 Item',
            status: 'in_progress',
            chat: { id: 'chat-pm' },
            links: [{ kind: 'dispatch', ref: 'ctx_a' }],
          },
          {
            uid: 'item-b',
            title: '活跃的 Item',
            status: 'in_progress',
            chat: { id: 'chat-pm' },
            links: [{ kind: 'dispatch', ref: 'ctx_b' }],
          },
        ],
        'bot-exp': [],
      },
      workers: [
        { dispatchId: 'ctx_a', state: 'succeeded', liveness: 'exited', agent: 'pi', startedAt: NOW - 9000 },
        { dispatchId: 'ctx_b', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 4000 },
      ],
      workerDetails: {
        ctx_a: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_b: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
      },
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm' }],
      worktrees: [
        { worktreeId: 'wt-pm', path: '/repo/.worktrees/pm', repo: 'repo', branch: 'feat/pm', agents: [{ orcaSessionId: 'chat-pm' }] },
      ],
      gitProbes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
    }),
  )
  const pm = graph.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')
  assert.ok(pm)
  const itemOf = (title: string) => pm.items.find((item) => item.title === title)
  assert.equal(itemOf('卡住的 Item')?.activeWorkerCount, 0, 'a settled dispatch is not another item live worker')
  assert.equal(itemOf('卡住的 Item')?.workerCount, 1)
  assert.equal(itemOf('活跃的 Item')?.activeWorkerCount, 1)
  assert.equal(itemOf('活跃的 Item')?.workerCount, 1)
  assert.ok(
    pm.driftAlerts.some(
      (alert) => alert.kind === 'item_in_progress_without_worker' && alert.detail.includes('卡住的 Item'),
    ),
    'the stuck item still raises its drift',
  )
  assert.equal(
    pm.driftAlerts.filter((alert) => alert.kind === 'item_in_progress_without_worker').length,
    1,
    'the live item raises no drift',
  )
})

test('a link.latest that reuses a child terminal is owned by that child session, never the parent', () => {
  const graph = buildGraph(
    chainInput({
      itemsByBot: {
        'bot-orch': [
          {
            uid: 'item-root',
            title: '根 Item',
            status: 'in_progress',
            chat: { id: 'chat-root' },
            links: [{ kind: 'dispatch', ref: 'ctx_old', latest: 'ctx_latest' }],
          },
        ],
        'bot-pm': [],
        'bot-exp': [],
      },
      workers: [
        { dispatchId: 'ctx_old', state: 'succeeded', liveness: 'exited', agent: 'pi', startedAt: NOW - 9000 },
        { dispatchId: 'ctx_latest', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 4000 },
      ],
      workerDetails: {
        ctx_old: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-child' }] } },
        ctx_latest: {
          worker: { effects: [{ kind: 'terminal', id: 'structworker_4', action: 'reused' }] },
          dispatch: { processIncarnation: 'structured:chat-child' },
        },
      },
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [],
        'bot-exp': [{ id: 'chat-child', title: '子任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
      },
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-child' }],
      worktrees: [
        { worktreeId: 'wt-child', path: '/repo/.worktrees/child', repo: 'repo', branch: 'feat/child', agents: [{ orcaSessionId: 'chat-child' }] },
      ],
      gitProbes: { '/repo/.worktrees/child': cleanProbe('/repo/.worktrees/child', 'feat/child') },
    }),
  )
  const root = graph.trees[0]!.root
  const child = graph.trees[0]!.nodes.find((node) => node.chatId === 'chat-child')
  assert.ok(child)
  assert.deepEqual(
    root.workers.map((worker) => worker.dispatchId),
    [],
    'the reused terminal never hangs off the parent session',
  )
  assert.deepEqual(child.workers.map((worker) => worker.dispatchId).sort(), ['ctx_latest', 'ctx_old'])
  assert.equal(child.workers.filter((worker) => worker.active).length, 1)
  assert.equal(root.items[0]?.activeWorkerCount, 1, 'the item still counts its own live lineage')
})

test('a multi-hop follow-up chain connects through a hop that already left worker-list', () => {
  const graph = buildGraph(
    reusedTerminalInput({
      itemsByBot: {
        'bot-orch': [],
        'bot-pm': [
          {
            uid: 'item-pm',
            title: '执行 Item',
            status: 'in_progress',
            chat: { id: 'chat-pm' },
            links: [{ kind: 'dispatch', ref: 'ctx_base' }],
          },
        ],
        'bot-exp': [],
      },
      workers: [
        { dispatchId: 'ctx_base', state: 'succeeded', liveness: 'exited', agent: 'pi', startedAt: NOW - 9000 },
        { dispatchId: 'ctx_live', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 1000 },
      ],
      workerDetails: {
        ctx_base: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_mid: { worker: { effects: [] }, dispatch: { followUpOf: 'ctx_base' } },
        ctx_live: { worker: { effects: [] }, dispatch: { followUpOf: 'ctx_mid' } },
      },
    }),
  )
  const pm = graph.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')
  assert.ok(pm)
  assert.equal(pm.workers.find((worker) => worker.dispatchId === 'ctx_live')?.active, true)
  assert.equal(pm.items.find((item) => item.itemId === 'item-pm')?.activeWorkerCount, 1)
  assert.deepEqual(
    graph.trees[0]!.driftAlerts.filter((alert) => alert.kind === 'item_in_progress_without_worker'),
    [],
  )
})

test('workerTerminalSessionId reads effects, then a structured incarnation, then the assignee pane key', () => {
  assert.equal(
    workerTerminalSessionId({ worker: { effects: [{ kind: 'terminal', sessionId: 'orca_session_id:Chat-PM' }] } }),
    'chat-pm',
  )
  assert.equal(workerTerminalSessionId({ dispatch: { processIncarnation: 'structured:chat-pm' } }), 'chat-pm')
  assert.equal(
    workerTerminalSessionId({ dispatch: { assigneePaneKey: 'structured-agent-session-chat-pm:term-1' } }),
    'chat-pm',
  )
  assert.equal(workerTerminalSessionId({ dispatch: { processIncarnation: 'pty:12345' } }), null)
  assert.equal(
    workerTerminalSessionId({
      dispatch: { processIncarnation: 'pty:12345', assigneePaneKey: 'structured-agent-session-chat-pm:term-1' },
    }),
    'chat-pm',
  )
  assert.equal(workerTerminalSessionId(undefined), null)
  assert.equal(workerTerminalSessionId({ dispatch: { assigneePaneKey: 'structured-agent-session-' } }), null)
})

/* ------------------------------------------------------------------ 0.6.0 review fixes: binding status */

test('a released binding is ignored by drift, relation edges and active-bound stats', () => {
  const released = detectDrift({
    chatId: 'chat-root',
    depth: 0,
    closed: false,
    items: [],
    inboundUnread: [],
    bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-gone', status: 'released' }],
    isChatClosed: (chatId) => chatId === 'chat-gone',
  })
  assert.equal(
    released.some((alert) => alert.kind === 'target_chat_closed_but_bound'),
    false,
    'a normally released binding never reports target_chat_closed_but_bound',
  )

  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      itemsByBot: { 'bot-orch': [], 'bot-pm': [], 'bot-exp': [] },
      worktrees: [],
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'released' }],
    }),
  )
  const rootTree = graph.trees.find((tree) => tree.root.chatId === 'chat-root')
  assert.ok(rootTree)
  assert.equal(
    rootTree.nodes.some((node) => node.chatId === 'chat-pm'),
    false,
    'a released binding does not keep a relation edge to the downstream chat',
  )
})

/** A bindings-only released root->mid plus persisted mid->grandchild edges, with `mid` closed. */
function releasedBridgeInput(patch: Partial<GraphInput> = {}): GraphInput {
  return chainInput({
    workers: [],
    workerDetails: {},
    itemsByBot: { 'bot-orch': [], 'bot-pm': [], 'bot-exp': [] },
    worktrees: [],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
      'bot-pm': [{ id: 'chat-pm', title: '中间任务', lastActivityAt: NOW - 2000, home: false, closed: true }],
      'bot-exp': [
        { id: 'chat-gc1', title: '孙一', lastActivityAt: NOW - 3000, home: false, closed: false },
        { id: 'chat-ggc1', title: '曾孙一', lastActivityAt: NOW - 4000, home: false, closed: false },
        { id: 'chat-gc2', title: '孙二', lastActivityAt: NOW - 5000, home: false, closed: false },
      ],
    },
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'released',
        updatedAt: new Date(NOW).toISOString(),
      },
    ],
    discoveredEdges: [
      { parent: 'chat-pm', child: 'chat-gc1', updatedAt: NOW - 100, source: 'inbox' },
      { parent: 'chat-gc1', child: 'chat-ggc1', updatedAt: NOW - 90, source: 'inbox' },
      { parent: 'chat-pm', child: 'chat-gc2', updatedAt: NOW - 80, source: 'inbox' },
    ],
    ...patch,
  })
}

test('released binding bridge evidence never pollutes shared graph participants, sessions or watchdog', () => {
  const input = releasedBridgeInput()
  const graph = buildGraph(input)
  const tree = graph.trees.find((candidate) => candidate.root.chatId === 'chat-root')
  assert.ok(tree)
  assert.deepEqual(
    tree.nodes.map((node) => node.chatId),
    ['chat-root'],
    'the shared graph keeps original semantics: released binding + persisted edges are not tree edges',
  )
  const bridgedIds = new Set(['chat-pm', 'chat-gc1', 'chat-ggc1', 'chat-gc2'])
  assert.equal(
    graph.cards.flatMap((card) => card.participants).some((participant) => bridgedIds.has(participant.chatId)),
    false,
    'participants never include a released-binding bridge subtree',
  )
  assert.equal(
    graph.sessions.some((session) => bridgedIds.has(session.chatId)),
    false,
    'sessions never include a released-binding bridge subtree',
  )
  const watchdogInput = collectWatchdogInput({
    orchestratorBot: input.orchestratorBot,
    bots: input.bots,
    chatsByBot: input.chatsByBot,
    worktrees: input.worktrees,
    workers: input.workers,
    workerDetails: input.workerDetails,
    agents: input.agents,
    inbox: input.inbox,
    bindings: input.bindings,
    gitProbes: input.gitProbes,
    trees: graph.trees,
    cards: graph.cards,
    itemsByBot: input.itemsByBot,
  })
  assert.deepEqual(
    watchdogInput.sessions.map((session) => session.chatId),
    ['chat-root'],
    'watchdog/orphanReaper never sees bridge-only descendants in its session input',
  )
})

test('an active structured binding counts as working and keeps a background session card', () => {
  const graph = buildGraph(
    chainInput({
      worktrees: [PM_WT, EXP_WT, botHomeWt('Orch', 'bot-home', '/repo/bots/orch', [])],
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'active' }],
    }),
  )
  const card = graph.cards.find((entry) => entry.orchestratorChatId === 'chat-root')
  assert.ok(card, 'a session known only via an active binding keeps its card when backgrounded')
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')
  assert.equal(pm?.status, 'working', 'active means bound-not-yet-delivered, so the branch is working')
  assert.equal(pm?.isDelivered, false)
})

/* --------------------------------------------------- Issue #25 ⑤ ⑥ 收敛 & 0-Item 剔除 & 方向性回传 */

/** Root direct-bound to a delivered PM branch, with two 0-Item residual grand-children under PM. */
function residualGrandchildInput(patch: Partial<GraphInput> = {}): GraphInput {
  return chainInput({
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
      { id: 'bot-g1', name: 'G1', agent: 'pi' },
      { id: 'bot-g2', name: 'G2', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
      'bot-g1': [{ id: 'chat-g1', title: '孙任务1', lastActivityAt: NOW - 2000, home: false, closed: true }],
      'bot-g2': [{ id: 'chat-g2', title: '孙任务2', lastActivityAt: NOW - 2000, home: false, closed: true }],
    },
    itemsByBot: {
      'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
      'bot-pm': [
        {
          uid: 'item-pm',
          title: '已完成',
          status: 'done',
          chat: { id: 'chat-pm' },
          links: [
            { kind: 'dispatch', ref: 'ctx_g1' },
            { kind: 'dispatch', ref: 'ctx_g2' },
          ],
        },
      ],
      'bot-g1': [],
      'bot-g2': [],
    },
    workByBot: {},
    worktrees: [],
    workers: [],
    workerDetails: {
      ctx_g1: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-g1' }] } },
      ctx_g2: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-g2' }] } },
    },
    agents: [],
    inbox: [],
    gitProbes: {},
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        currentAction: '已转交产品经理',
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ],
    ...patch,
  })
}

/** Root direct-bound to a single 0-Item helper chat (no items, no work of its own). */
function zeroItemChildInput(patch: Partial<GraphInput> = {}): GraphInput {
  return chainInput({
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-h', name: 'H', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
      'bot-h': [{ id: 'chat-h', title: '协助任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
      'bot-h': [],
    },
    workByBot: {},
    worktrees: [],
    workers: [],
    workerDetails: {},
    agents: [],
    inbox: [],
    gitProbes: {},
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-h',
        targetBot: 'H',
        status: 'active',
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ],
    ...patch,
  })
}

test('⑤ allDownstreamDone converges to the direct 1:N bound branch (34cd3048: 0-Item residual grand-children ignored)', () => {
  const graph = buildGraph(residualGrandchildInput())
  const card = graph.cards.find((entry) => entry.orchestratorChatId === 'chat-root')
  assert.ok(card, 'the root still gets a card')
  assert.equal(card.lane, 'needs_confirm', 'the only direct target delivered → hold for acceptance')
  assert.equal(card.subStatus, '已交付·待收尾')
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, true, 'the direct bound target really delivered')
  // The two residual 0-Item grand-children are outside the direct binding set: excluded from the
  // convergence AND their own isDelivered stays真实 false.
  for (const chatId of ['chat-g1', 'chat-g2']) {
    const grand = card.participants.find((entry) => entry.chatId === chatId)
    assert.equal(grand?.isDelivered, false, `${chatId} is not truly delivered`)
  }
})

test('⑤ active work anywhere in the subtree keeps the card live even when direct targets delivered', () => {
  // Grand-child active worker → hasActiveWork (full subtree) forces in_progress.
  const activeWorkerGraph = buildGraph(
    residualGrandchildInput({
      workers: [
        { dispatchId: 'ctx_g1', state: 'working', liveness: 'live', agent: 'pi', startedAt: NOW - 1000 },
      ],
    }),
  )
  assert.equal(
    activeWorkerGraph.cards[0]?.lane,
    'in_progress',
    'a grand-child active worker keeps the whole card moving',
  )

  // Grand-child working agent → also in_progress.
  const workingAgentGraph = buildGraph(
    residualGrandchildInput({
      agents: [{ orcaSessionId: 'chat-g1', state: 'working' }],
    }),
  )
  assert.equal(
    workingAgentGraph.cards[0]?.lane,
    'in_progress',
    'a grand-child working agent keeps the whole card moving',
  )

  // Grand-child blocked worker → real fault lifts the card to blocked (never delivered).
  const blockedWorkerGraph = buildGraph(
    residualGrandchildInput({
      workers: [
        { dispatchId: 'ctx_g1', state: 'blocked', liveness: 'live', agent: 'pi', startedAt: NOW - 1000 },
      ],
    }),
  )
  assert.equal(blockedWorkerGraph.cards[0]?.lane, 'blocked', 'a grand-child blocked worker is a real fault')
})

test('⑥ a just-dispatched 0-Item helper stays blocking; reply / silence safely excludes it', () => {
  // A: just dispatched, fresh activity, no close/reply/silence evidence → not delivered, still moving.
  const justDispatched = buildGraph(zeroItemChildInput())
  const cardA = justDispatched.cards[0]!
  assert.equal(cardA.lane, 'in_progress', 'a 0-Item helper with no结算证据 still blocks')
  assert.equal(cardA.participants.find((entry) => entry.chatId === 'chat-h')?.isDelivered, false)

  // B: a fresh reply (return evidence) arrives → helper is safely non-blocking, but isDelivered stays false.
  const replied = buildGraph(
    zeroItemChildInput({
      inbox: [
        {
          id: 'm-reply',
          from_handle: 'orca_session_id:chat-h',
          to_handle: 'orca_session_id:chat-root',
          type: 'reply',
          subject: '协助完成',
          created_at: new Date(NOW - 40_000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  const cardB = replied.cards[0]!
  assert.equal(cardB.lane, 'needs_confirm', 'a replied 0-Item helper no longer blocks the closeout')
  assert.equal(cardB.subStatus, '已交付·待收尾')
  assert.equal(
    cardB.participants.find((entry) => entry.chatId === 'chat-h')?.isDelivered,
    false,
    'the helper is safely excluded but never claimed as truly delivered',
  )

  // C: 15min+ of silence past the rebind is objective结束证据 → safely excluded.
  const silent = buildGraph(
    zeroItemChildInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-h': [{ id: 'chat-h', title: '协助任务', lastActivityAt: NOW - 20 * 60_000, home: false, closed: false }],
      },
      // The binding was updated well before the silence began, so the quiet is fresh evidence, not在途.
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-h',
          targetBot: 'H',
          status: 'active',
          updatedAt: new Date(NOW - 30 * 60_000).toISOString(),
        },
      ],
    }),
  )
  assert.equal(silent.cards[0]?.lane, 'needs_confirm', 'quiet past the silence threshold safely excludes the helper')
})

test('④ persisted delivery evidence survives inbox scroll; a stale one after rebind does not', () => {
  const plannedChildGraph = (deliveredAt: number, updatedAt: string) =>
    buildGraph(
      chainInput({
        workers: [],
        workerDetails: {},
        chatsByBot: {
          'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
          'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
        },
        itemsByBot: {
          'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
          'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
        },
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt,
            deliveredAt,
          },
        ],
      }),
    )

  // deliveredAt >= updatedAt and NO inbox return message → persisted evidence is enough.
  const fresh = plannedChildGraph(NOW - 60_000, new Date(NOW - 120_000).toISOString())
  const freshCard = fresh.cards[0]!
  assert.equal(freshCard.lane, 'needs_confirm', 'persisted delivery evidence holds the card for acceptance')
  assert.equal(freshCard.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered, true)

  // deliveredAt < updatedAt (re-dispatched) → the old evidence is invalidated → not delivered.
  const stale = plannedChildGraph(NOW - 120_000, new Date(NOW - 30_000).toISOString())
  const staleCard = stale.cards[0]!
  assert.equal(staleCard.lane, 'in_progress', 'stale persisted evidence after a rebind never claims delivered')
  assert.equal(staleCard.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered, false)
})

test('⑤ directional handoff: downstream→orchestrator counts, dispatch/cleanup direction never does', () => {
  // A: a dispatch handoff from the orchestrator carrying a `Re:` subject must keep its dispatch edge
  // (mail is the only edge source here) and must never become a reverse/parent edge.
  const dispatchRe = buildGraph(
    chainInput({
      bots: [
        { id: 'bot-orch', name: 'Orch', agent: 'pi' },
        { id: 'bot-pm', name: 'PM', agent: 'pi' },
      ],
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
      },
      itemsByBot: { 'bot-orch': [], 'bot-pm': [] },
      workByBot: {},
      worktrees: [],
      workers: [],
      workerDetails: {},
      agents: [],
      bindings: [],
      gitProbes: {},
      inbox: [
        {
          id: 'm-dispatch-re',
          from_handle: 'orca_session_id:chat-root',
          to_handle: 'orca_session_id:chat-pm',
          type: 'handoff',
          subject: 'Re: 派发任务',
          created_at: new Date(NOW - 1000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  assert.equal(dispatchRe.trees.length, 1)
  assert.deepEqual(
    dispatchRe.trees[0]!.nodes.map((node) => [node.chatId, node.depth]),
    [
      ['chat-root', 0],
      ['chat-pm', 1],
    ],
    'the Re:-subject dispatch handoff still builds the forward edge (not dropped, not reversed)',
  )

  // B: a downstream→orchestrator return handoff WITHOUT a `Re:` subject counts as return evidence.
  const returnHandoff = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          updatedAt: new Date(NOW - 120_000).toISOString(),
        },
      ],
      inbox: [
        {
          id: 'm-return',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-root',
          type: 'handoff',
          subject: '交回结果',
          created_at: new Date(NOW - 40_000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  const returnCard = returnHandoff.cards[0]!
  assert.equal(returnCard.lane, 'needs_confirm', 'a non-`Re:` return handoff counts as delivery evidence')
  assert.equal(returnCard.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered, true)
  // The return handoff (downstream → root) must not invert the tree.
  assert.equal(returnHandoff.trees[0]!.root.chatId, 'chat-root')
  assert.equal(
    returnHandoff.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')?.depth,
    1,
    'the return handoff never becomes a reverse edge',
  )

  // C: a downstream→downstream DISPATCH handoff (even `Re:`) is NOT return evidence for its sender,
  // and its forward edge is still built (never dropped, never reversed).
  const dispatchDown = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
        'bot-exp': [{ uid: 'item-exp', title: '专家', status: 'planned', chat: { id: 'chat-exp' } }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          updatedAt: new Date(NOW - 120_000).toISOString(),
        },
      ],
      inbox: [
        {
          id: 'm-pm-dispatch',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-exp',
          type: 'handoff',
          subject: 'Re: 派发专家',
          created_at: new Date(NOW - 40_000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  const dispatchDownCard = dispatchDown.cards[0]!
  assert.equal(
    dispatchDownCard.lane,
    'in_progress',
    'a dispatch-direction handoff never counts as return evidence for its downstream sender',
  )
  assert.equal(dispatchDownCard.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered, false)
  assert.equal(
    dispatchDown.trees[0]!.nodes.find((node) => node.chatId === 'chat-exp')?.depth,
    2,
    'the downstream dispatch handoff still builds pm → exp (forward, not dropped)',
  )
})

test('⑥ no structured binding (legacy graph) falls back to full-subtree convergence', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      itemsByBot: {
        'bot-orch': [
          {
            uid: 'item-root',
            title: '根',
            status: 'planned',
            chat: { id: 'chat-root' },
            links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
          },
        ],
        'bot-pm': [
          {
            uid: 'item-pm',
            title: '完成',
            status: 'done',
            chat: { id: 'chat-pm' },
            links: [{ kind: 'dispatch', ref: 'ctx_exp' }],
          },
        ],
        'bot-exp': [{ uid: 'item-exp', title: '完成', status: 'done', chat: { id: 'chat-exp' } }],
      },
      bindings: [],
    }),
  )
  const card = graph.cards.find((entry) => entry.orchestratorChatId === 'chat-root')!
  assert.equal(card.lane, 'needs_confirm', 'with no bindings every terminal descendant is the delivery scope')
  assert.equal(card.subStatus, '已交付·待收尾')
  for (const chatId of ['chat-pm', 'chat-exp']) {
    assert.equal(card.participants.find((entry) => entry.chatId === chatId)?.isDelivered, true)
  }
})

/* ------------------------------------------------- Review R1 返工：P1-1 / P2-2 / P2-4 */

test('R1 P1-1: an itemsKnown=false 0-Item helper is never non-blocking, even with close/reply/silence evidence', () => {
  // 直接单测：三重条件都具备，但 itemsKnown !== true → 一律 false（与 hasDeliveredEvidence 同口径）。
  const unknown = downstreamNode({ items: [], itemsKnown: false, lastActivityAt: NOW - 20 * 60_000 })
  assert.equal(
    isNonBlockingHelper(unknown, { now: NOW, isChatClosed: () => false }),
    false,
    'unknown items with silence evidence is still unsafe to exclude',
  )
  assert.equal(
    isNonBlockingHelper(unknown, { now: NOW, isChatClosed: () => true }),
    false,
    'unknown items with a closed chat is still unsafe to exclude',
  )
  assert.equal(
    isNonBlockingHelper(unknown, { now: NOW, replyArrived: true }),
    false,
    'unknown items with a reply is still unsafe to exclude',
  )
  // 对照：同样的证据但 itemsKnown=true、0 Item、无 worker → 可剔除。
  const known = downstreamNode({ items: [], itemsKnown: true, lastActivityAt: NOW - 20 * 60_000 })
  assert.equal(
    isNonBlockingHelper(known, { now: NOW, isChatClosed: () => false }),
    true,
    'the same silence evidence with known-empty items is safely non-blocking',
  )

  // 集成：直接绑定目标 itemsKnown=false 且静默 → 不得让 allDownstreamDone=true（仍推进中）。
  const graph = buildGraph(
    zeroItemChildInput({
      itemsUnknownBots: ['bot-h'],
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-h': [{ id: 'chat-h', title: '协助任务', lastActivityAt: NOW - 20 * 60_000, home: false, closed: false }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-h',
          targetBot: 'H',
          status: 'active',
          updatedAt: new Date(NOW - 30 * 60_000).toISOString(),
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'in_progress', 'an unknown-item target never folds the card into delivered')
  assert.equal(card.participants.find((entry) => entry.chatId === 'chat-h')?.isDelivered, false)
})

test('R1 P2-2: reply-class mail only counts as return evidence when its target is an ancestor', () => {
  const directionalGraph = (fromHandle: string, toHandle: string, type: string) =>
    buildGraph(
      chainInput({
        workers: [],
        chatsByBot: {
          'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
          'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
          'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
        },
        itemsByBot: {
          'bot-orch': [
            {
              uid: 'item-root',
              title: '根',
              status: 'planned',
              chat: { id: 'chat-root' },
              links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
            },
          ],
          'bot-pm': [
            {
              uid: 'item-pm',
              title: '保活',
              status: 'planned',
              chat: { id: 'chat-pm' },
              links: [{ kind: 'dispatch', ref: 'ctx_exp' }],
            },
          ],
          'bot-exp': [{ uid: 'item-exp', title: '专家', status: 'planned', chat: { id: 'chat-exp' } }],
        },
        bindings: [
          {
            sessionId: 'chat-root',
            targetChatId: 'chat-pm',
            targetBot: 'PM',
            status: 'active',
            updatedAt: new Date(NOW - 120_000).toISOString(),
          },
        ],
        inbox: [
          {
            id: 'm-dir',
            from_handle: `orca_session_id:${fromHandle}`,
            to_handle: `orca_session_id:${toHandle}`,
            type,
            subject: '进度',
            created_at: new Date(NOW - 40_000).toISOString(),
            read: 1,
          },
        ],
      }),
    )

  // Negative: from=chat-pm to=chat-exp (exp is a descendant of pm, NOT an ancestor) → not B's return.
  for (const type of ['status', 'reply', 'worker_done']) {
    const graph = directionalGraph('chat-pm', 'chat-exp', type)
    const pm = graph.cards[0]!.participants.find((entry) => entry.chatId === 'chat-pm')!
    assert.equal(pm.isDelivered, false, `a pm→exp ${type} is not return evidence for pm`)
    assert.equal(graph.cards[0]!.lane, 'in_progress', `a downstream→downstream ${type} keeps pm moving`)
  }

  // Positive: from=chat-pm to=chat-root (an ancestor) → counted, pm delivered.
  const delivered = directionalGraph('chat-pm', 'chat-root', 'status')
  assert.equal(
    delivered.cards[0]!.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered,
    true,
    'a pm→root status is a real return',
  )
  assert.equal(delivered.cards[0]!.lane, 'needs_confirm')
})

test('R1 P2-4: legacy no-binding fallback uses only real isDelivered (never helperNonBlocking)', () => {
  // No bindings: the 0-Item child is helperNonBlocking (fresh reply) but NOT truly delivered.
  // The legacy fallback must use the old `participants.every(isDelivered)` semantics → not done.
  const graph = buildGraph(
    chainInput({
      workers: [],
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [
          {
            uid: 'item-root',
            title: '根',
            status: 'planned',
            chat: { id: 'chat-root' },
            links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
          },
        ],
        'bot-pm': [],
      },
      bindings: [],
      inbox: [
        {
          id: 'm-legacy-reply',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-root',
          type: 'reply',
          subject: '协助完成',
          created_at: new Date(NOW - 40_000).toISOString(),
          read: 1,
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, false, 'a 0-Item helper is never truly delivered')
  assert.equal(card.lane, 'in_progress', 'legacy fallback ignores helperNonBlocking and stays old-semantics')
})

test('a taskflow_report final flips the card to 已交付·待收尾 and its plugin handoff adds no graph edge', () => {
  // A real final report sets updatedAt = deliveredAt = the report time, while the downstream chat's own
  // last activity is slightly older. The card must still read delivered (the report evidence is trusted
  // directly, not gated by the activity guard that only protects stale activity-type evidence).
  const reportBinding = {
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    status: 'active' as const,
    updatedAt: new Date(NOW).toISOString(),
    deliveredAt: NOW,
    deliveredMessageId: 'msg-report-1',
    deliveredKind: 'report',
  }
  const base = chainInput({
    workers: [],
    workerDetails: {},
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
      'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
    },
    bindings: [reportBinding],
    inbox: [],
  })

  // The persisted report evidence alone (no live inbox) already holds the card for acceptance.
  const delivered = buildGraph(base)
  const deliveredCard = delivered.cards[0]!
  assert.equal(deliveredCard.subStatus, '已交付·待收尾')
  assert.equal(
    deliveredCard.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered,
    true,
    'a final taskflow_report marks the branch delivered',
  )

  // The report handoff itself comes from plugin:task-flow (no orca session id): it must never build a
  // reverse parent edge or a second tree, and the card stays 已交付·待收尾.
  const withReportMail = buildGraph({
    ...base,
    inbox: [
      {
        id: 'm-report',
        from_handle: 'plugin:task-flow',
        to_handle: 'orca_session_id:chat-root',
        type: 'handoff',
        subject: '[task-flow:report] 来自「PM」：最终交付',
        created_at: new Date(NOW - 50_000).toISOString(),
        read: 1,
      },
    ],
  })
  assert.equal(withReportMail.trees.length, 1, 'the report mail neither adds a tree nor orphans the root')
  assert.deepEqual(
    withReportMail.trees[0]!.nodes.map((node) => [node.chatId, node.depth]),
    [
      ['chat-root', 0],
      ['chat-pm', 1],
    ],
    'the report mail adds no extra edge to the chain',
  )
  assert.equal(withReportMail.cards[0]!.subStatus, '已交付·待收尾')
})

test('a late progress/blocked after a final report never rolls the card back to 推进中 (P1-1)', () => {
  const stored: StoredBinding = {
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    status: 'active',
    currentAction: '初始动作',
    updatedAt: NOW - 120_000,
  }
  const finalized = applyReportToBinding(stored, {
    kind: 'final',
    summary: '交付完成',
    messageId: 'm-final',
    nowMs: NOW - 50_000,
  })
  assert.equal(finalized.deliveredAt, NOW - 50_000)
  assert.equal(finalized.deliveredKind, 'report')
  assert.equal(finalized.deliveredMessageId, 'm-final')

  // A late progress and a late blocked, both AFTER the final: `updatedAt` must never be pushed past
  // `deliveredAt` (persistedDeliveryOk requires deliveredAt >= updatedAt), so the branch stays delivered.
  const afterProgress = applyReportToBinding(finalized, { kind: 'progress', summary: '后台继续', nowMs: NOW })
  assert.ok((afterProgress.updatedAt ?? 0) <= (afterProgress.deliveredAt ?? 0), 'progress does not push updatedAt past deliveredAt')
  assert.equal(afterProgress.deliveredAt, NOW - 50_000)
  const afterBlocked = applyReportToBinding(finalized, { kind: 'blocked', summary: '阻塞说明', nowMs: NOW })
  assert.ok((afterBlocked.updatedAt ?? 0) <= (afterBlocked.deliveredAt ?? 0), 'blocked does not push updatedAt past deliveredAt')

  const toRow = (binding: StoredBinding): BindingRow => ({
    ...binding,
    updatedAt: new Date(binding.updatedAt).toISOString(),
  })
  const graphOf = (binding: StoredBinding) =>
    buildGraph(
      chainInput({
        workers: [],
        workerDetails: {},
        chatsByBot: {
          'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
          'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2_000, home: false, closed: false }],
        },
        itemsByBot: {
          'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
          'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
        },
        bindings: [toRow(binding)],
        inbox: [],
      }),
    )

  for (const [label, binding] of [
    ['progress', afterProgress],
    ['blocked', afterBlocked],
  ] as const) {
    const card = graphOf(binding).cards[0]!
    assert.equal(card.subStatus, '已交付·待收尾', `a late ${label} keeps the branch 已交付·待收尾`)
    assert.equal(card.participants.find((entry) => entry.chatId === 'chat-pm')?.isDelivered, true)
  }

  // A fresh re-dispatch clears deliveredAt (updatedAt advances), so the same shape reads 推进中 again.
  const redispatch: StoredBinding = { ...stored, updatedAt: NOW }
  assert.equal(graphOf(redispatch).cards[0]!.subStatus, '推进中')
})

test('a final report with no message id clears a stale deliveredMessageId (P2-2)', () => {
  const delivered: StoredBinding = {
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    status: 'active',
    updatedAt: 1,
    deliveredAt: 100,
    deliveredMessageId: 'old-id',
    deliveredKind: 'reply',
  }
  const cleared = applyReportToBinding(delivered, { kind: 'final', summary: '交付', nowMs: 200 })
  assert.equal(cleared.deliveredMessageId, undefined, 'a final without a message id clears the stale one')
  assert.equal(cleared.deliveredAt, 200)
  assert.equal(cleared.deliveredKind, 'report')
  const kept = applyReportToBinding(delivered, { kind: 'final', summary: '交付', messageId: 'new-id', nowMs: 200 })
  assert.equal(kept.deliveredMessageId, 'new-id')
})

// --- #28: recursive「推进中」、子树 Worker 聚合与 buildWorkerNode 修复 -------------------------

test('#28 多层递归：只有最深后代有活跃 Worker 时，PM 与编排主卡都保持推进中且子树计数去重', () => {
  const graph = buildGraph(
    chainInput({
      // 只保留最深层 Expert 的 Worker；PM 自身没有任何 Worker。
      workers: [
        {
          dispatchId: 'ctx_exp',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'wt-exp::/repo/.worktrees/exp',
          startedAt: NOW - 4000,
          terminal: 'term-exp',
        },
      ],
    }),
  )
  const tree = graph.trees[0]!
  const rootNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-root')!
  const pmNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')!
  assert.equal(pmNode.status, 'waiting', 'PM 自身无运行态，仅等待下游 Expert → 等待中')
  assert.equal(pmNode.activeWorkerCount, 1, 'PM 子树计数包含下层 Worker')
  assert.equal(pmNode.subtreeActiveWorkerCount, 1)
  assert.equal(pmNode.directActiveWorkerCount, 0, 'PM 直属 Worker 数为 0，不含下游 Worker')
  assert.equal(pmNode.directActiveWorkers?.length, 0)
  const expNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')!
  assert.equal(expNode.status, 'working', 'Expert 有直属运行中 Worker → 推进中')
  assert.equal(expNode.directActiveWorkerCount, 1, 'Expert 直属 Worker 计数为 1')
  assert.equal(rootNode.activeWorkerCount, 1, '编排主卡也统计全子树 Worker')
  assert.equal(rootNode.status, 'working', '整卡仍在推进中泳道')

  const card = graph.cards[0]!
  assert.equal(card.lane, 'in_progress', '全子树仍有活跃 Worker，卡片推进中')
  assert.equal(card.activeWorkerCount, 1, '卡片计数按 dispatchId 去重')
  const expWorkerSummary = card.participants
    .find((participant) => participant.chatId === 'chat-exp')!
    .activeWorkers?.find((worker) => worker.dispatchId === 'ctx_exp')
  assert.equal(expWorkerSummary?.ownerBotName, 'Expert', '下级 Bot 派出的 Worker 标注 ownerBotName')
  assert.equal(expWorkerSummary?.focusTarget.kind, 'worker')
})

test('#28 子树计数按 dispatchId 去重：同一 Worker 重复出现在 worker-list 也只算一次', () => {
  const base = chainInput()
  const duplicate = base.workers[1]!
  const graph = buildGraph({ ...base, workers: [...base.workers, duplicate] })
  assert.equal(graph.cards[0]!.activeWorkerCount, 2, 'PM 与 Expert 各一个，重复项被去重')
})

test('#28 buildWorkerNode 的 agent 兜底不再误填状态字符串，优先取 launch.effective.agent', () => {
  const graph = buildGraph(
    chainInput({
      workers: [
        {
          dispatchId: 'ctx_exp',
          state: 'working',
          liveness: 'live',
          // 故意不给 raw.agent：旧实现会误把 detail.worker.state 当成 agent。
          workspace: 'wt-exp::/repo/.worktrees/exp',
          startedAt: NOW - 4000,
          terminal: 'term-exp',
        },
      ],
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_exp: {
          worker: { state: 'working', effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] },
          launch: { effective: { agent: 'codex', model: 'gpt-5' } },
        },
      },
    }),
  )
  const workerNode = graph.trees[0]!.flowNodes.find((node) => node.nodeId === 'worker:ctx_exp')!
  assert.equal(workerNode.agent, 'codex', 'agent 取真实 CLI，而不是状态字符串')
  assert.notEqual(workerNode.agent, 'working')
})

test('B2 worker model reads the 1.4.326 nested launch path, falls back to legacy top-level, and is null when absent', () => {
  const baseDetail = chainInput().workerDetails.ctx_exp!
  const cases: { name: string; detail: (typeof baseDetail); expected: string | null }[] = [
    {
      name: 'new nested path',
      detail: {
        ...baseDetail,
        worker: {
          ...baseDetail.worker,
          startOptions: {
            launch: { effective: { agent: 'pi', model: 'provider/model', effort: 'high' } },
          },
        },
      },
      expected: 'provider/model',
    },
    {
      name: 'runtime fallback',
      detail: {
        ...baseDetail,
        worker: { ...baseDetail.worker, startOptions: { runtime: { model: 'provider/runtime', effort: 'low' } } },
      },
      expected: 'provider/runtime',
    },
    {
      name: 'projection provider fallback',
      detail: { ...baseDetail, projection: { provider: { id: 'pi', model: 'provider/projection' } } },
      expected: 'provider/projection',
    },
    {
      name: 'legacy top-level launch',
      detail: { ...baseDetail, launch: { effective: { agent: 'pi', model: 'legacy/model' } } },
      expected: 'legacy/model',
    },
    {
      name: 'conflict priority: nested launch wins over runtime/projection/legacy',
      detail: {
        ...baseDetail,
        worker: {
          ...baseDetail.worker,
          startOptions: {
            launch: { effective: { agent: 'pi', model: 'provider/nested-winner' } },
            runtime: { model: 'provider/runtime-loser' },
          },
        },
        projection: { provider: { id: 'pi', model: 'provider/projection-loser' } },
        launch: { effective: { agent: 'pi', model: 'legacy/loser' } },
      },
      expected: 'provider/nested-winner',
    },
    {
      name: 'blank nested model falls back to runtime',
      detail: {
        ...baseDetail,
        worker: {
          ...baseDetail.worker,
          startOptions: {
            launch: { effective: { agent: 'pi', model: '   ' } },
            runtime: { model: 'provider/runtime-winner' },
          },
        },
      },
      expected: 'provider/runtime-winner',
    },
    {
      name: 'non-string nested model falls back to runtime',
      detail: {
        ...baseDetail,
        worker: {
          ...baseDetail.worker,
          startOptions: {
            launch: { effective: { agent: 'pi', model: 7 as unknown as string } },
            runtime: { model: 'provider/runtime-winner' },
          },
        },
      },
      expected: 'provider/runtime-winner',
    },
    {
      name: 'blank runtime model falls back to projection',
      detail: {
        ...baseDetail,
        worker: { ...baseDetail.worker, startOptions: { runtime: { model: '  ' } } },
        projection: { provider: { id: 'pi', model: 'provider/projection-winner' } },
      },
      expected: 'provider/projection-winner',
    },
    {
      name: 'non-string projection model falls back to legacy launch',
      detail: {
        ...baseDetail,
        projection: { provider: { id: 'pi', model: 9 as unknown as string } },
        launch: { effective: { agent: 'pi', model: 'legacy/winner' } },
      },
      expected: 'legacy/winner',
    },
    {
      name: 'all blank or non-string models yield null',
      detail: {
        ...baseDetail,
        worker: {
          ...baseDetail.worker,
          startOptions: {
            launch: { effective: { agent: 'pi', model: '   ' } },
            runtime: { model: 7 as unknown as string },
          },
        },
        projection: { provider: { id: 'pi', model: '  ' } },
        launch: { effective: { agent: 'pi', model: 9 as unknown as string } },
      },
      expected: null,
    },
    {
      name: 'missing model',
      detail: baseDetail,
      expected: null,
    },
  ]
  for (const entry of cases) {
    const graph = buildGraph(
      chainInput({
        workerDetails: { ...chainInput().workerDetails, ctx_exp: entry.detail },
      }),
    )
    const nodes = graph.trees[0]!.flowNodes
    const workerNode = nodes.find((node) => node.nodeId === 'worker:ctx_exp')!
    const expNode = nodes.find((node) => node.nodeId === 'session:chat-exp')!
    assert.equal(workerNode.model, entry.expected, `${entry.name}: worker flow node model`)
    assert.equal(expNode.model, entry.expected, `${entry.name}: owning bot model`)
    assert.equal(expNode.directActiveWorkers?.[0]?.model ?? null, entry.expected, `${entry.name}: active worker summary model`)
  }
})

test('#28 planned/idle 且 isDelivered=false 时不再显示为「本轮已交付」', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
      },
      itemsByBot: {
        'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
        'bot-pm': [{ uid: 'item-pm', title: '保活', status: 'planned', chat: { id: 'chat-pm' } }],
      },
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          updatedAt: new Date(NOW - 60_000).toISOString(),
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, false, '没有客观交付证据 → 未交付')
  assert.notEqual(pm.status, 'planned', '未交付的 planned 不得退回「本轮已交付」标签')
  assert.notEqual(pm.status, 'idle')
  assert.equal(pm.status, 'waiting', '未交付的在途绑定分支归入等待中，不再误显推进中')
})

// --- #28 rework: 优先级 / root 状态 / stale waiting / 跨节点去重 -------------------------

test('#28 rework in_progress 映射位于 blocked/failed/needs_you/CONFIRM 之后', () => {
  const item = (status: string): ItemNode => statusItem(status)
  assert.equal(
    flowStatusOfNode(downstreamNode({ items: [item('in_progress'), item('blocked')] })).valueOf(),
    'blocked',
  )
  assert.equal(
    flowStatusOfNode(downstreamNode({ items: [item('in_progress')], workers: [{ dispatchId: 'w', agent: 'pi', state: 'failed', active: false, elapsedMs: 1 }] })),
    'failed',
  )
  assert.equal(
    flowStatusOfNode(downstreamNode({ items: [item('in_progress'), item('needs_you')] })),
    'needs_you',
  )
  assert.equal(
    flowStatusOfNode(downstreamNode({ items: [item('in_progress')] }), { binding: activeBinding({ status: 'waiting_user' }) }),
    'needs_you',
  )
  assert.equal(flowStatusOfNode(downstreamNode({ items: [item('in_progress')] })), 'working')
})

test('#28 rework root depth<=0 无活跃时保持 planned/idle，不被误标为推进中', () => {
  assert.equal(flowStatusOfNode(downstreamNode({ depth: 0, items: [] })), 'idle')
  assert.equal(flowStatusOfNode(downstreamNode({ depth: 0, items: [statusItem('planned')] })), 'planned')
  assert.equal(flowStatusOfNode(downstreamNode({ depth: 0, items: [statusItem('in_progress')] })), 'working')
})

test('#38 0-Item 已静默/已回收下游协助子会话回落 idle，不再误显推进中', () => {
  // depth>0、items=[]、itemsKnown=true、无活跃 Worker/Agent、静默过 15min 阈值、无绑定 → idle。
  const silent = downstreamNode({ items: [], itemsKnown: true, lastActivityAt: NOW - 20 * 60_000 })
  assert.equal(
    flowStatusOfNode(silent, { now: NOW, isChatClosed: () => false }),
    'idle',
    '静默过阈值的 0-Item 协助子会话应为 idle，而非 working',
  )
  // 非阻塞绑定（released）+ 静默证据 → 同样 idle。
  assert.equal(
    flowStatusOfNode(silent, {
      now: NOW,
      binding: activeBinding({ status: 'released', updatedAt: new Date(NOW - 30 * 60_000).toISOString() }),
      isChatClosed: () => false,
    }),
    'idle',
    '非阻塞（released）绑定 + 静默证据 → idle',
  )
  // 已关闭（客观结束证据）的 0-Item 协助子会话 → idle。
  assert.equal(
    flowStatusOfNode(silent, { now: NOW, isChatClosed: () => true }),
    'idle',
    '已关闭的 0-Item 协助子会话 → idle',
  )
})

test('#38 0-Item fail-safe 对照：证据不足时不得误判 idle（保持原 working 兜底）', () => {
  // now 落在 15min 静默阈内、无关闭/回传证据 → 不得 idle。
  const fresh = downstreamNode({ items: [], itemsKnown: true, lastActivityAt: NOW - 2 * 60_000 })
  assert.equal(
    flowStatusOfNode(fresh, { now: NOW, isChatClosed: () => false }),
    'working',
    '静默阈内、无结束证据的 0-Item 协助子会话仍 fail-safe 为 working',
  )
  // 仍有 active worker（即便静默过阈值）→ working。
  const active = downstreamNode({
    items: [],
    itemsKnown: true,
    lastActivityAt: NOW - 20 * 60_000,
    workers: [activeWorker()],
  })
  assert.equal(
    flowStatusOfNode(active, { now: NOW, isChatClosed: () => false }),
    'working',
    '仍有活跃 Worker 时绝不误判 idle',
  )
  // 仍有 working agent → working。
  const workingAgent = downstreamNode({ items: [], itemsKnown: true, lastActivityAt: NOW - 20 * 60_000 })
  assert.equal(
    flowStatusOfNode(workingAgent, {
      now: NOW,
      isChatClosed: () => false,
      agents: [{ orcaSessionId: 'chat-pm', state: 'working' }],
    }),
    'working',
    '仍有运行中 Agent 时绝不误判 idle',
  )
  // itemsKnown=false（Item 读取失败）→ fail-safe 不得 idle。
  const unknown = downstreamNode({ items: [], itemsKnown: false, lastActivityAt: NOW - 20 * 60_000 })
  assert.notEqual(
    flowStatusOfNode(unknown, { now: NOW, isChatClosed: () => false }),
    'idle',
    'itemsKnown=false 时绝不误判 idle',
  )
})

test('#38 root depth<=0 现有行为不回归（0-Item 空态仍为 idle）', () => {
  assert.equal(
    flowStatusOfNode(downstreamNode({ depth: 0, items: [], lastActivityAt: NOW - 20 * 60_000 }), { now: NOW }),
    'idle',
  )
})

test('#28 rework stale waiting liveness=exited 不阻塞子树回落为已交付', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    workers: [
      {
        dispatchId: 'ctx_exp',
        state: 'waiting',
        liveness: 'exited',
        agent: 'pi',
        workspace: 'wt-exp::/repo/.worktrees/exp',
        startedAt: NOW - 4000,
        terminal: 'term-exp',
      },
    ],
    itemsByBot: {
      'bot-orch': [{ uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' } }],
      'bot-pm': [{ uid: 'item-pm', title: '已完成', status: 'done', chat: { id: 'chat-pm' }, links: [{ kind: 'dispatch', ref: 'ctx_exp' }] }],
      'bot-exp': [{ uid: 'item-exp', title: '已完成', status: 'done', chat: { id: 'chat-exp' } }],
    },
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-exp',
        targetBot: 'Expert',
        status: 'active',
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ],
  })
  const card = graph.cards[0]!
  assert.equal(card.activeWorkerCount, 0, '退出的 stale waiting 不计为活跃 Worker')
  const exp = card.participants.find((entry) => entry.chatId === 'chat-exp')!
  assert.equal(exp.status !== 'working', true, 'stale waiting 不保持推进中')
  assert.equal(exp.isDelivered, true, '满足交付证据后回落已交付')
  assert.equal(card.lane, 'needs_confirm')
})

test('#28 rework 跨节点同 dispatchId 在 collectSubtreeActiveWorkers 中真实去重', () => {
  const shared = activeWorker()
  const childA = downstreamNode({ chatId: 'chat-a', workers: [shared] })
  const childB = downstreamNode({ chatId: 'chat-b', workers: [shared] })
  const root = downstreamNode({ chatId: 'chat-root', depth: 0, children: [childA, childB] })
  const collected = collectSubtreeActiveWorkers(root)
  assert.equal(collected.length, 1, '同一 dispatchId 跨两个节点只收集一次')
  assert.equal(collected[0]?.worker.dispatchId, 'ctx_pm')
  assert.equal(collectSubtreeActiveWorkers(root, false).length, 1)
})

test('#28 rework binding-only 下级分支的 Worker 仍标注 ownerBotName 与 focusTarget', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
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
    itemsByBot: {
      // 根 Item 不挂任何 dispatch link：root→pm 只由 binding 建立（binding-only 下级 chat）。
      'bot-orch': [{ uid: 'item-root', title: '根 Item', status: 'in_progress', chat: { id: 'chat-root' } }],
      'bot-pm': [{ uid: 'item-pm', title: '执行 Item', status: 'in_progress', chat: { id: 'chat-pm' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] }],
      'bot-exp': [],
    },
    bindings: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ],
  })
  const pm = graph.cards[0]!.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.activeWorkers?.[0]?.ownerBotName, 'PM')
  assert.equal(pm.activeWorkers?.[0]?.focusTarget.botId, 'bot-pm')
  assert.equal(pm.activeWorkers?.[0]?.focusTarget.botName, 'PM')
})

// --- #41 v0.9.2：直属 Worker 展示与等待中状态 ---------------------------------------------------

test('#41 直属 Worker 计数与子树计数分流：上游不重复展示/计数下游 Worker', () => {
  const graph = buildGraph(chainInput())
  const tree = graph.trees[0]!
  const rootNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-root')!
  const pmNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')!
  const expNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')!
  assert.equal(rootNode.directActiveWorkerCount, 0, '编排根不直接拥有 Worker')
  assert.equal(rootNode.activeWorkerCount, 2, '子树汇总仍包含全部下游 Worker')
  assert.equal(pmNode.directActiveWorkerCount, 1, 'PM 只计自己直接编排的 ctx_pm')
  assert.deepEqual(pmNode.directActiveWorkers?.map((worker) => worker.dispatchId), ['ctx_pm'])
  assert.equal(pmNode.activeWorkerCount, 2, 'PM 子树汇总仍包含 Expert 的 Worker')
  assert.equal(expNode.directActiveWorkerCount, 1)
  assert.deepEqual(expNode.directActiveWorkers?.map((worker) => worker.dispatchId), ['ctx_exp'])

  const card = graph.cards[0]!
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  const exp = card.participants.find((entry) => entry.chatId === 'chat-exp')!
  assert.equal(pm.directActiveWorkerCount, 1)
  assert.deepEqual(pm.directActiveWorkers?.map((worker) => worker.dispatchId), ['ctx_pm'])
  assert.equal(pm.activeWorkerCount, 2, '参与者子树汇总不变')
  assert.equal(exp.directActiveWorkerCount, 1)
  assert.equal(card.activeWorkerCount, 2, '整卡子树计数不变')
})

test('#41 Item in_progress + 未完成活跃下游 → waiting（即使自身 Item 仍为 in_progress）', () => {
  const graph = buildGraph(chainInput({ workers: [] }))
  const tree = graph.trees[0]!
  const pmNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')!
  const expNode = tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')!
  assert.equal(pmNode.primaryItem?.status, 'in_progress', 'PM 自身 Item 仍停留在 in_progress')
  assert.equal(pmNode.status, 'waiting', '自身无运行态且下游未完成 → 优先 waiting，不得判 working')
  assert.equal(expNode.status, 'working', '下游 EXP 自身 in_progress 且无下游 → 本地执行兜底 working')
  const card = graph.cards[0]!
  assert.equal(card.participants.find((entry) => entry.chatId === 'chat-pm')?.status, 'waiting')
  assert.equal(card.lane, 'in_progress', '整卡仍按子树活跃保持在推进中泳道')
})

test('#41 closed + 活跃 Worker 透传：running → working、停泊 waiting → waiting，node.closed 不变', () => {
  const closedExp = (state: 'working' | 'waiting') =>
    buildGraph(
      chainInput({
        chatsByBot: {
          'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
          'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
          'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
        },
        workers: [
          {
            dispatchId: 'ctx_exp',
            state,
            liveness: 'live',
            agent: 'pi',
            workspace: 'wt-exp::/repo/.worktrees/exp',
            startedAt: NOW - 4000,
            terminal: 'term-exp',
          },
        ],
      }),
    )
  const running = closedExp('working')
  const runningExp = running.trees[0]!.flowNodes.find((node) => node.nodeId === 'session:chat-exp')!
  assert.equal(runningExp.status, 'working', 'closed 但有 running 直属 Worker → 透传 working')
  assert.equal(running.trees[0]!.nodes.find((node) => node.chatId === 'chat-exp')?.closed, true, 'node.closed 保持 true')
  assert.ok(
    running.cards[0]!.embeddedNodes.some((node) => node.nodeId === 'worker:ctx_exp'),
    'closed 下游 Bot 的活跃 Worker 保留在卡片内不丢失',
  )
  assert.equal(
    running.cards[0]!.participants.find((entry) => entry.chatId === 'chat-exp')?.status,
    'working',
  )
  assert.equal(running.cards[0]!.lane, 'in_progress', '树内仍有 closed+live 下游 Worker 时整卡保持推进中')

  const parked = closedExp('waiting')
  const parkedExp = parked.trees[0]!.flowNodes.find((node) => node.nodeId === 'session:chat-exp')!
  assert.equal(parkedExp.status, 'waiting', 'closed 但仅停泊 waiting 直属 Worker → 透传 waiting')
  assert.equal(parked.trees[0]!.nodes.find((node) => node.chatId === 'chat-exp')?.closed, true)
  assert.ok(parked.cards[0]!.embeddedNodes.some((node) => node.nodeId === 'session:chat-exp'))
})

test('#41 上游不继承下游异常：下游 blocked 时上游仍为 waiting', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      itemsByBot: {
        'bot-orch': [
          { uid: 'item-root', title: '根', status: 'in_progress', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
        ],
        'bot-pm': [
          { uid: 'item-pm', title: '等待专家', status: 'in_progress', chat: { id: 'chat-pm' }, links: [{ kind: 'dispatch', ref: 'ctx_exp' }] },
        ],
        'bot-exp': [{ uid: 'item-exp', title: '专家卡住', status: 'blocked', chat: { id: 'chat-exp' } }],
      },
    }),
  )
  const tree = graph.trees[0]!
  assert.equal(tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')?.status, 'waiting')
  assert.equal(tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')?.status, 'blocked')
  assert.equal(graph.cards[0]!.lane, 'blocked')
})

test('#41 0-Item 未结束协助子会话拖住上游 waiting；已关闭/静默后放行本地 in_progress → working', () => {
  const freshHelper = downstreamNode({
    chatId: 'chat-h',
    depth: 2,
    items: [],
    itemsKnown: true,
    lastActivityAt: NOW - 2000,
  })
  const parent = downstreamNode({
    chatId: 'chat-pm',
    depth: 1,
    items: [statusItem('in_progress')],
    children: [freshHelper],
  })
  assert.equal(
    flowStatusOfNode(parent, { now: NOW, isChatClosed: () => false }),
    'waiting',
    '未结束的 0-Item 协助子会话仍是未完成活跃下游 → 上游等待中',
  )
  const closedHelper = { ...freshHelper, closed: true }
  assert.equal(
    flowStatusOfNode({ ...parent, children: [closedHelper] }, { now: NOW, isChatClosed: () => false }),
    'working',
    '已关闭且无活跃 Worker 的协助子会话被忽略 → 上游按自身 in_progress 回落 working',
  )
})

test('#41 flowStatusOfNode 直接调用与 buildGraph 同一口径：closed 子 Bot + working agent 仍算未完成活跃下游', () => {
  const child = downstreamNode({
    chatId: 'chat-child',
    botId: 'bot-child',
    botName: 'Child',
    depth: 2,
    closed: true,
    items: [],
    itemsKnown: true,
    lastActivityAt: NOW - 2000,
  })
  const parent = downstreamNode({
    chatId: 'chat-parent',
    depth: 1,
    items: [statusItem('in_progress')],
    children: [child],
  })
  assert.equal(
    flowStatusOfNode(parent, { now: NOW, isChatClosed: () => false }),
    'working',
    'closed 且无 Worker/Agent 的子 Bot 被忽略 → 上游按自身 in_progress 执行',
  )
  assert.equal(
    flowStatusOfNode(parent, {
      now: NOW,
      isChatClosed: () => false,
      agents: [{ orcaSessionId: 'chat-child', state: 'working' }],
    }),
    'waiting',
    'closed 子 Bot 仍有 working agent → closedIdle 不成立 → 上游等待中',
  )

  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_exp: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } },
      },
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
      },
      agents: [{ orcaSessionId: 'chat-exp', state: 'working' }],
    }),
  )
  const tree = graph.trees[0]!
  assert.equal(tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')?.status, 'working')
  assert.equal(tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')?.status, 'waiting')
})

test('#41 closed 0-Item + 停泊 waiting 直属 Worker 不被忽略：Bot waiting、直属计数 1、上游 waiting', () => {
  const graph = buildGraph(
    chainInput({
      workers: [
        {
          dispatchId: 'ctx_wait',
          state: 'waiting',
          liveness: 'live',
          agent: 'pi',
          workspace: 'wt-exp::/repo/.worktrees/exp',
          startedAt: NOW - 4000,
          terminal: 'term-wait',
        },
      ],
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_wait: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } },
      },
      itemsByBot: {
        'bot-orch': [
          { uid: 'item-root', title: '根', status: 'in_progress', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
        ],
        'bot-pm': [
          { uid: 'item-pm', title: '等待专家', status: 'in_progress', chat: { id: 'chat-pm' }, links: [{ kind: 'dispatch', ref: 'ctx_wait' }] },
        ],
        'bot-exp': [],
      },
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
      },
    }),
  )
  const tree = graph.trees[0]!
  const exp = tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')!
  const pm = tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')!
  assert.equal(exp.status, 'waiting')
  assert.equal(exp.directActiveWorkerCount, 1)
  assert.deepEqual(exp.directActiveWorkers?.map((worker) => worker.dispatchId), ['ctx_wait'])
  assert.equal(pm.status, 'waiting', '上游不得因 closed 0-Item + waiting Worker 被忽略而回落 working')
  assert.equal(graph.cards[0]?.lane, 'in_progress')
})

test('#41 新口径：存在未完成活跃下游时，reply 证据不得把上游判为已交付', () => {
  const planned = downstreamNode({ items: [statusItem('planned')], lastActivityAt: NOW - 30 * 60_000 })
  assert.equal(hasDeliveredEvidence(planned, { now: NOW, replyArrived: true }), true)
  assert.equal(
    hasDeliveredEvidence(planned, { now: NOW, replyArrived: true, hasUnfinishedActiveDownstream: true }),
    false,
    '未完成活跃下游优先阻断 reply/静默/root 交付证据',
  )

  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_exp: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } },
      },
      itemsByBot: {
        'bot-orch': [
          { uid: 'item-root', title: '根', status: 'planned', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
        ],
        'bot-pm': [
          { uid: 'item-pm', title: '等待专家', status: 'planned', chat: { id: 'chat-pm' }, links: [{ kind: 'dispatch', ref: 'ctx_exp' }] },
        ],
        'bot-exp': [{ uid: 'item-exp', title: '专家进行中', status: 'in_progress', chat: { id: 'chat-exp' } }],
      },
      inbox: [
        {
          id: 'reply-pm',
          from_handle: 'orca_session_id:chat-pm',
          to_handle: 'orca_session_id:chat-root',
          type: 'reply',
          subject: '已回传',
          created_at: new Date(NOW - 1000).toISOString(),
          read: 1,
        },
      ],
      bindings: [
        {
          sessionId: 'chat-root',
          targetChatId: 'chat-pm',
          targetBot: 'PM',
          status: 'active',
          updatedAt: new Date(NOW - 60_000).toISOString(),
        },
      ],
    }),
  )
  const card = graph.cards[0]!
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, false, 'PM 收到 reply 但下游 EXP 仍未完成，不得判已交付')
  assert.equal(pm.status, 'waiting')
  assert.equal(card.lane, 'in_progress')
})

test('#41 fresh 0-Item 残余孙会话仍拖住 PM，不得因 0 Item 被忽略', () => {
  const graph = buildGraph(
    residualGrandchildInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 30_000, home: false, closed: false }],
        'bot-g1': [{ id: 'chat-g1', title: '孙任务1', lastActivityAt: NOW - 2000, home: false, closed: false }],
        'bot-g2': [{ id: 'chat-g2', title: '孙任务2', lastActivityAt: NOW - 2000, home: false, closed: false }],
      },
    }),
  )
  const card = graph.cards[0]!
  const pm = card.participants.find((entry) => entry.chatId === 'chat-pm')!
  assert.equal(pm.isDelivered, false, 'fresh 0-Item 孙会话没有结束证据 → PM 不算已交付')
  assert.equal(pm.status, 'waiting', '未完成活跃下游让 PM 保持等待中')
  assert.equal(card.lane, 'in_progress', '卡不得误收敛到 needs_confirm')
})

test('#41 activityText 只计 working Bot 且 Worker 按 dispatchId 去重，不把 waiting 上游与子树重复累计', () => {
  const graph = buildGraph(
    chainInput({
      workers: [
        {
          dispatchId: 'ctx_exp',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'wt-exp::/repo/.worktrees/exp',
          startedAt: NOW - 4000,
          terminal: 'term-exp',
        },
      ],
      workerDetails: {
        ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } },
        ctx_exp: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } },
      },
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.participants.find((entry) => entry.chatId === 'chat-pm')?.status, 'waiting')
  assert.equal(card.participants.find((entry) => entry.chatId === 'chat-exp')?.status, 'working')
  assert.match(card.activityText, /Expert 正在/)
  assert.match(card.activityText, /1 个 Worker 运行中/)
  assert.equal(card.activityText.includes('PM、Expert'), false, 'waiting 上游不计入「正在」')
  assert.equal(card.activityText.includes('2 个 Worker'), false, 'Worker 不重复累计')
})

test('#41 isRunningWorker 要求归一化 working：active 但 blocked/failed 不覆盖异常判定；agent 状态同样归一化', () => {
  const blocked = downstreamNode({
    items: [statusItem('in_progress')],
    workers: [{ dispatchId: 'w-blocked', agent: 'pi', state: 'blocked', active: true, elapsedMs: 1 }],
  })
  assert.equal(flowStatusOfNode(blocked), 'blocked', 'active=true 的 blocked Worker 不得被误判为 running')
  const failed = downstreamNode({
    items: [statusItem('in_progress')],
    workers: [{ dispatchId: 'w-failed', agent: 'pi', state: 'failed', active: true, elapsedMs: 1 }],
  })
  assert.equal(flowStatusOfNode(failed), 'failed', 'active=true 的 failed Worker 不得被误判为 running')
  const waiting = downstreamNode({
    items: [statusItem('in_progress')],
    workers: [{ dispatchId: 'w-waiting', agent: 'pi', state: 'waiting', active: true, elapsedMs: 1 }],
  })
  assert.equal(flowStatusOfNode(waiting), 'waiting', '停泊 waiting Worker 不得被误判为 running')

  const child = downstreamNode({
    chatId: 'chat-child',
    botId: 'bot-child',
    botName: 'Child',
    depth: 2,
    closed: true,
    items: [],
    itemsKnown: true,
    lastActivityAt: NOW - 2000,
  })
  const parent = downstreamNode({
    chatId: 'chat-parent',
    depth: 1,
    items: [statusItem('in_progress')],
    children: [child],
  })
  assert.equal(
    flowStatusOfNode(parent, {
      now: NOW,
      isChatClosed: () => false,
      agents: [{ orcaSessionId: 'chat-child', state: 'ready' }],
    }),
    'waiting',
    'agent state=ready 经 normalizeWorkerState 视为 working',
  )
  assert.equal(
    flowStatusOfNode(parent, {
      now: NOW,
      isChatClosed: () => false,
      agents: [{ orcaSessionId: 'chat-child', state: 'blocked' }],
    }),
    'working',
    'agent state=blocked 不算 working，closed 子 Bot 仍可忽略',
  )
})

test('#41 evaluateSubtreeProgress 直接调用继承 rootItemDone/now/isChatClosed，与 buildGraph 嵌套口径一致', () => {
  const child = downstreamNode({
    chatId: 'chat-child',
    botId: 'bot-child',
    botName: 'Child',
    depth: 2,
    items: [statusItem('planned')],
    lastActivityAt: NOW - 2000,
  })
  const parent = downstreamNode({
    chatId: 'chat-parent',
    depth: 1,
    items: [statusItem('in_progress')],
    children: [child],
  })
  assert.equal(
    flowStatusOfNode(parent, { now: NOW, isChatClosed: () => false }),
    'waiting',
    '未传 rootItemDone 时 planned 子节点未交付 → 上游 waiting',
  )
  assert.equal(
    flowStatusOfNode(parent, { now: NOW, isChatClosed: () => false, rootItemDone: true }),
    'working',
    '后代继承 rootItemDone=true → planned 子节点交付被忽略 → 上游按 in_progress working',
  )

  const graph = buildGraph(
    chainInput({
      workers: [],
      itemsByBot: {
        'bot-orch': [
          { uid: 'item-root', title: '根已完成', status: 'done', chat: { id: 'chat-root' }, links: [{ kind: 'dispatch', ref: 'ctx_pm' }] },
        ],
        'bot-pm': [
          { uid: 'item-pm', title: '等待专家', status: 'in_progress', chat: { id: 'chat-pm' }, links: [{ kind: 'dispatch', ref: 'ctx_exp' }] },
        ],
        'bot-exp': [{ uid: 'item-exp', title: '专家计划', status: 'planned', chat: { id: 'chat-exp' } }],
      },
    }),
  )
  const tree = graph.trees[0]!
  assert.equal(tree.flowNodes.find((node) => node.nodeId === 'session:chat-pm')?.status, 'working')
  assert.equal(tree.flowNodes.find((node) => node.nodeId === 'session:chat-exp')?.status, 'planned')
})

test('#41 evaluateSubtreeProgress 环保护与深链不栈溢出', () => {
  const a = downstreamNode({ chatId: 'cycle-a', depth: 1, items: [statusItem('in_progress')] })
  const b = downstreamNode({ chatId: 'cycle-b', depth: 2, items: [statusItem('in_progress')] })
  a.children = [b]
  b.children = [a]
  assert.equal(
    flowStatusOfNode(a, { now: NOW, isChatClosed: () => false }),
    'waiting',
    '循环 SessionNode 不栈溢出，环上的未完成下游按 waiting 处理',
  )

  let root = downstreamNode({ chatId: 'deep-0', depth: 1, items: [statusItem('in_progress')] })
  let current = root
  for (let index = 1; index < 200; index += 1) {
    const next = downstreamNode({
      chatId: `deep-${index}`,
      depth: index + 1,
      items: [statusItem('in_progress')],
    })
    current.children = [next]
    current = next
  }
  assert.equal(
    flowStatusOfNode(root, { now: NOW, isChatClosed: () => false }),
    'waiting',
    '200 层深链可完成求值',
  )
})

test('#41 blocked/failed worker 状态判定统一走 normalizeWorkerState', () => {
  const permissionBlocked = downstreamNode({
    items: [statusItem('in_progress')],
    workers: [{ dispatchId: 'w-perm', agent: 'pi', state: 'permission' as never, active: false, elapsedMs: 1 }],
  })
  assert.equal(flowStatusOfNode(permissionBlocked), 'blocked')
  const errorFailed = downstreamNode({
    items: [statusItem('in_progress')],
    workers: [{ dispatchId: 'w-err', agent: 'pi', state: 'error' as never, active: false, elapsedMs: 1 }],
  })
  assert.equal(flowStatusOfNode(errorFailed), 'failed')
})

test('#41 evaluateSubtreeProgress 带 Worker 深链共享列表且无重复 WorkerSummary 构造', () => {
  let root = downstreamNode({ chatId: 'deepw-0', depth: 1, items: [statusItem('in_progress')] })
  let current = root
  for (let index = 1; index < 200; index += 1) {
    const next = downstreamNode({
      chatId: `deepw-${index}`,
      depth: index + 1,
      items: [statusItem('in_progress')],
    })
    current.children = [next]
    current = next
  }
  current.workers = [
    { dispatchId: 'ctx_deep_worker', agent: 'pi', state: 'working', active: true, elapsedMs: 1000 },
  ]
  const progress = evaluateSubtreeProgress(root, { now: NOW, isChatClosed: () => false })
  assert.notEqual(flowStatusOfNode(root, { now: NOW, isChatClosed: () => false }), 'idle')
  assert.equal(progress.get('deepw-199')?.status, 'working')
  assert.equal(progress.get('deepw-0')?.activeWorkers.length, 1)
  assert.equal(progress.get('deepw-0')?.descendantActiveWorkerCount, 1)
  assert.strictEqual(
    progress.get('deepw-0')?.activeWorkers,
    progress.get('deepw-199')?.activeWorkers,
    '单链祖先共享同一 activeWorkers 列表，避免 O(n²) 数组复制',
  )
})

test('#41 evaluateSubtreeProgress 每层 own Worker 深链使用惰性共享列表', () => {
  let root = downstreamNode({ chatId: 'deepown-0', depth: 1, items: [statusItem('in_progress')] })
  let current = root
  for (let index = 0; index < 300; index += 1) {
    current.workers = [
      {
        dispatchId: `ctx_deepown_${index}`,
        agent: 'pi',
        state: 'working',
        active: true,
        elapsedMs: 1000,
      },
    ]
    if (index === 299) break
    const next = downstreamNode({
      chatId: `deepown-${index + 1}`,
      depth: index + 2,
      items: [statusItem('in_progress')],
    })
    current.children = [next]
    current = next
  }
  const progress = evaluateSubtreeProgress(root, { now: NOW, isChatClosed: () => false })
  assert.notEqual(flowStatusOfNode(root, { now: NOW, isChatClosed: () => false }), 'idle')
  assert.equal(progress.get('deepown-299')?.status, 'working')
  assert.equal(progress.get('deepown-0')?.activeWorkers.length, 300)
  assert.equal(progress.get('deepown-0')?.descendantActiveWorkerCount, 299)
  assert.deepEqual(
    progress
      .get('deepown-0')!
      .activeWorkers.slice(0, 3)
      .map((entry) => entry.worker.dispatchId),
    ['ctx_deepown_0', 'ctx_deepown_1', 'ctx_deepown_2'],
    '每层 own Worker 的深链保持自顶向下的树序',
  )
})


test('#41 evaluateSubtreeProgress 共享子节点 Set copy-on-write 不污染兄弟计数', () => {
  const sharedLeaf = downstreamNode({
    chatId: 'shared-leaf',
    depth: 3,
    items: [statusItem('in_progress')],
    workers: [
      { dispatchId: 'ctx_shared_leaf', agent: 'pi', state: 'working', active: true, elapsedMs: 1000 },
    ],
  })
  const branchA = downstreamNode({
    chatId: 'shared-a',
    depth: 2,
    items: [statusItem('in_progress')],
    workers: [
      { dispatchId: 'ctx_shared_a', agent: 'pi', state: 'working', active: true, elapsedMs: 1000 },
    ],
  })
  branchA.children = [sharedLeaf]
  const branchB = downstreamNode({
    chatId: 'shared-b',
    depth: 2,
    items: [statusItem('in_progress')],
  })
  branchB.children = [sharedLeaf]
  const root = downstreamNode({
    chatId: 'shared-root',
    depth: 1,
    items: [statusItem('in_progress')],
  })
  root.children = [branchA, branchB]

  const progress = evaluateSubtreeProgress(root, { now: NOW, isChatClosed: () => false })
  assert.equal(progress.get('shared-a')?.descendantActiveWorkerCount, 1)
  assert.equal(progress.get('shared-a')?.activeWorkers.length, 2)
  assert.equal(progress.get('shared-b')?.descendantActiveWorkerCount, 1, '兄弟分支不得被共享 Set 别名污染')
  assert.equal(progress.get('shared-b')?.activeWorkers.length, 1)
  assert.deepEqual(
    progress.get('shared-b')?.activeWorkers.map((entry) => entry.worker.dispatchId),
    ['ctx_shared_leaf'],
  )
  assert.equal(progress.get('shared-root')?.descendantActiveWorkerCount, 2)
})

/* ------------------------------------------------------------ v0.10.0 Issue #40 projection */

test('#40 卡片投影 cleanupProgress，旧 blocked 收敛走 done', () => {
  const graph = buildGraph(
    chainInput({
      cardStates: {
        'chat-root': {
          archivedAt: NOW - 1000,
          cleanup: {
            state: 'reclaimed',
            mode: 'auto_clean',
            startedAt: NOW - 5000,
            updatedAt: NOW - 1000,
            pendingChatIds: [],
            targets: {
              'chat-pm': {
                chatId: 'chat-pm',
                botName: 'PM',
                title: '执行任务',
                state: 'closed',
              },
              'chat-exp': {
                chatId: 'chat-exp',
                botName: 'Expert',
                title: '专家任务',
                state: 'quarantined',
                lastReasonKind: 'platform_locked',
                lastReasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
              },
            },
          },
        },
      },
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'done')
  assert.equal(card.archived, true)
  assert.equal(card.cleanupProgress?.total, 2)
  assert.equal(card.cleanupProgress?.closed, 1)
  assert.equal(card.cleanupProgress?.pending, 0)
  assert.deepEqual(card.cleanupProgress?.items?.map((item) => item.state).sort(), ['closed', 'quarantined'])
})

test('#40 quarantined 目标不计入阻塞红字，blocked 卡片只投影真正阻塞原因', () => {
  const graph = buildGraph(
    chainInput({
      cardStates: {
        'chat-root': {
          cleanup: {
            state: 'blocked',
            mode: 'auto_clean',
            startedAt: NOW - 5000,
            updatedAt: NOW - 1000,
            pendingChatIds: ['chat-pm'],
            message: '仍有 1 个未关闭 Item',
            targets: {
              'chat-pm': {
                chatId: 'chat-pm',
                state: 'blocked_safety',
                lastReasonKind: 'blocked',
                lastReasonText: '仍有 1 个未关闭 Item',
              },
              'chat-exp': {
                chatId: 'chat-exp',
                state: 'quarantined',
                lastReasonKind: 'platform_locked',
                lastReasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
              },
            },
          },
        },
      },
    }),
  )
  const card = graph.cards[0]!
  assert.equal(card.lane, 'blocked')
  assert.doesNotMatch(card.activityText, /系统锁死|chat-exp/)
  assert.equal(card.cleanupProgress?.items?.find((item) => item.chatId === 'chat-exp')?.state, 'quarantined')
  assert.equal(card.cleanupProgress?.items?.find((item) => item.chatId === 'chat-pm')?.state, 'blocked')
  assert.equal(card.cleanupProgress?.items?.find((item) => item.chatId === 'chat-pm')?.retryable, true)
  assert.equal(card.cleanupProgress?.items?.find((item) => item.chatId === 'chat-exp')?.retryable, false)
})

// --- C4: main-worktree double guard (isMainWorktree flag + exact repo-main path) ---

test('buildMainWorktreePathMatcher: a main row missing isMainWorktree is still main, a nested child never is', () => {
  // The host omitted `isMainWorktree` on the main row; the repo has two Git worktrees, so the strict
  // parent path is recognised as the main checkout. Matching is exact, never prefix-based.
  const matcher = buildMainWorktreePathMatcher([
    { worktreeId: `${REPO_UUID}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', branch: 'main' },
    {
      worktreeId: `${REPO_UUID}::/repos/RepoAlpha/.worktrees/feat-a`,
      path: '/repos/RepoAlpha/.worktrees/feat-a',
      repo: 'RepoAlpha',
      branch: 'feat-a',
    },
  ])
  assert.equal(matcher('/repos/RepoAlpha'), true, 'the flagless main checkout is still the main worktree')
  assert.equal(matcher('/repos/RepoAlpha/.worktrees/feat-a'), false, 'a nested child is never main')
  assert.equal(matcher('/repos/RepoAlpha2'), false, 'a sibling sharing only the prefix is not main')
  // A single flagged main row is main; a lone child with no flag and no parent row is not promoted.
  assert.equal(buildMainWorktreePathMatcher([{ worktreeId: `${REPO_UUID}::/r/Repo`, path: '/r/Repo', repo: 'Repo', isMainWorktree: true }])('/r/Repo'), true)
  assert.equal(buildMainWorktreePathMatcher([{ worktreeId: `${REPO_UUID}::/r/Repo/.worktrees/x`, path: '/r/Repo/.worktrees/x', repo: 'Repo' }])('/r/Repo/.worktrees/x'), false)
})

test('buildWorktreeNodes marks a flagless main checkout as main via the exact-path fallback', () => {
  const graph = buildGraph(
    soloCard({
      workers: [
        {
          dispatchId: 'ctx_w',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: '/repos/RepoAlpha',
          startedAt: NOW - 5000,
          terminal: 'term-w',
        },
      ],
      workerDetails: { ctx_w: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-root' }] } } },
      worktrees: [
        { worktreeId: `${REPO_UUID}::/repos/RepoAlpha`, path: '/repos/RepoAlpha', repo: 'RepoAlpha', branch: 'main' },
        {
          worktreeId: `${REPO_UUID}::/repos/RepoAlpha/.worktrees/feat-a`,
          path: '/repos/RepoAlpha/.worktrees/feat-a',
          repo: 'RepoAlpha',
          branch: 'feat-a',
        },
      ],
    }),
  )
  const node = graph.trees[0]!.nodes.find((candidate) => candidate.chatId === 'chat-root')!
  assert.equal(node.worktrees.find((worktree) => worktree.path === '/repos/RepoAlpha')?.isMainWorktree, true)
})

/* ---------------------------------------------- creator 兜底归属（v0.10.4） ---------------------------------------------- */

test('无 item.links 的活跃 Worker 按 creator 兜底挂入 depth-2 Bot', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    // ctx_bare 不被任何 Item 链接，只靠 creator=chat-exp（depth-2）兜底归属；顺带移除 item 链接的
    // ctx_exp，让该 depth-2 Bot 只拥有这个无链接 Worker（复现二极 Bot 下 Worker 未显示的真实场景）。
    workers: [
      ...base.workers.filter((worker) => worker.dispatchId !== 'ctx_exp'),
      {
        dispatchId: 'ctx_bare',
        taskId: 'task-bare',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        workspace: 'wt-exp::/repo/.worktrees/exp',
        startedAt: NOW - 1000,
        terminal: 'term-bare',
      },
    ],
    creatorChatByDispatch: { ctx_bare: 'chat-exp' },
  })
  const card = graph.cards[0]!
  const exp = card.participants.find((participant) => participant.chatId === 'chat-exp')!
  assert.ok((exp.directActiveWorkerCount ?? 0) >= 1, 'depth-2 Bot 直接拥有该兜底 Worker')
  assert.deepEqual(exp.directActiveWorkers?.map((worker) => worker.dispatchId), ['ctx_bare'])
  const workerNode = card.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_bare')
  assert.ok(workerNode, '该兜底 Worker 出现在内嵌节点里')
  assert.equal(workerNode?.kind, 'worker')
  assert.equal(workerNode?.parentNodeId, 'session:chat-exp', '挂在 depth-2 Bot 会话之下')
})

test('worker 行自带 creatorOrcaSessionId 时无需 creatorChatByDispatch（前向兼容）', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    workers: [
      ...base.workers,
      {
        dispatchId: 'ctx_selfcreator',
        taskId: 'task-self',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        creatorOrcaSessionId: 'chat-exp',
      },
    ],
  })
  const workerNode = graph.cards[0]!.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_selfcreator')
  assert.equal(workerNode?.parentNodeId, 'session:chat-exp', '直接读取 worker 行自带的 creator')
})

test('item.links 归属优先于 creator 兜底：已有 owner 绝不被覆盖', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    // ctx_exp 由 item-pm 的 dispatch 链接归属到 chat-exp；即便 creator 指向 chat-root 也不得改写。
    creatorChatByDispatch: { ctx_exp: 'chat-root' },
  })
  const exp = graph.cards[0]!.participants.find((participant) => participant.chatId === 'chat-exp')!
  assert.ok(exp.directActiveWorkers?.some((worker) => worker.dispatchId === 'ctx_exp'), '仍归属 item.links 的 chat-exp')
  const rootNode = graph.trees[0]!.flowNodes.find((node) => node.nodeId === 'session:chat-root')!
  assert.equal(rootNode.directActiveWorkerCount, 0, 'creator 不得把 item.links 的 Worker 抢到根')
})

test('creator 不在 chatIndex 时安全忽略，Worker 不挂到不存在的节点', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    workers: [
      ...base.workers,
      {
        dispatchId: 'ctx_orphan',
        taskId: 'task-orphan',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        startedAt: NOW - 1000,
        terminal: 'term-orphan',
      },
    ],
    creatorChatByDispatch: { ctx_orphan: 'chat-does-not-exist' },
  })
  assert.ok(!graph.flowNodes.some((node) => node.nodeId === 'worker:ctx_orphan'), '不在树里的 creator 不产生 Worker 节点')
  assert.ok(!graph.cards[0]!.embeddedNodes.some((node) => node.nodeId === 'worker:ctx_orphan'))
})

test('空白 creator 字段不遮蔽 creatorByDispatch 兜底（P2-1）', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    workers: [
      ...base.workers.filter((worker) => worker.dispatchId !== 'ctx_exp'),
      {
        dispatchId: 'ctx_blank',
        taskId: 'task-blank',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        // 行自带字段是纯空白：不得掩盖 creatorByDispatch 的权威归属。
        creatorOrcaSessionId: '   ',
        creator_orca_session_id: '',
      },
    ],
    creatorChatByDispatch: { ctx_blank: 'chat-exp' },
  })
  const workerNode = graph.cards[0]!.embeddedNodes.find((node) => node.nodeId === 'worker:ctx_blank')
  assert.equal(workerNode?.parentNodeId, 'session:chat-exp', '空白行字段回落到 creatorByDispatch')
})

test('空白 creator 字段且无兜底映射时安全忽略，不挂到不存在的节点（P2-1）', () => {
  const base = chainInput()
  const graph = buildGraph({
    ...base,
    workers: [
      ...base.workers,
      {
        dispatchId: 'ctx_blank_only',
        taskId: 'task-blank-only',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        creatorOrcaSessionId: '   ',
      },
    ],
  })
  assert.ok(
    !graph.cards[0]!.embeddedNodes.some((node) => node.nodeId === 'worker:ctx_blank_only'),
    '空白 creator 归一化为 null，不产生归属',
  )
})

/* ------------------------------------------- parked-done workers (issue #48 v0.11.1) */

/** A raw worker row Orca parks after its terminal exited: `stage.activity==='done'` is the tell. */
function parkedRow(dispatchId: string) {
  return {
    dispatchId,
    state: 'ready',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    liveness: 'live',
    agent: 'pi',
    startedAt: NOW - 5000,
    projection: { stage: { activity: 'done' } },
  }
}

/** A genuinely running raw worker, optionally carrying a (non-done) projected activity. */
function runningRow(dispatchId: string, activity?: string) {
  return {
    dispatchId,
    state: 'working',
    liveness: 'live',
    agent: 'pi',
    startedAt: NOW - 5000,
    ...(activity ? { projection: { stage: { activity } } } : {}),
  }
}

/** `chainInput` with the two workers replaced by caller-supplied raw rows. */
function chainWithWorkers(workers: Record<string, unknown>[]) {
  return buildGraph(chainInput({ workers: workers as never }))
}

function nodeOfWorker(graph: ReturnType<typeof buildGraph>, dispatchId: string) {
  const node = graph.trees
    .flatMap((tree) => tree.nodes)
    .find((candidate) => candidate.workers.some((worker) => worker.dispatchId === dispatchId))
  return node?.workers.find((worker) => worker.dispatchId === dispatchId)
}

test('a parked-done worker is state done / not active / finishedParked, and never counted as live work', () => {
  const graph = chainWithWorkers([parkedRow('ctx_pm'), parkedRow('ctx_exp')])

  for (const dispatchId of ['ctx_pm', 'ctx_exp']) {
    const worker = nodeOfWorker(graph, dispatchId)
    assert.ok(worker, `${dispatchId} stays on the tree as history rather than vanishing`)
    assert.equal(worker?.state, 'done', 'a parked done worker is done, never working')
    assert.equal(worker?.active, false, 'done + not live is never active')
    assert.equal(worker?.finishedParked, true, 'the finishedParked flag marks it for cleanup')
  }

  // No live worker anywhere → the card's「推进中」worker count is 0.
  const card = graph.cards[0]!
  assert.equal(card.activeWorkerCount, 0, 'parked workers never inflate the card count')
  assert.ok(
    !graph.flowNodes.some(
      (node) => node.kind === 'worker' && (node.nodeId === 'worker:ctx_pm' || node.nodeId === 'worker:ctx_exp'),
    ),
    'no parked worker is rendered as a live worker flow node',
  )
})

test('a closed bot whose only worker is parked-done reads as closed, not working', () => {
  const graph = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
      },
      workers: [parkedRow('ctx_pm'), parkedRow('ctx_exp')] as never,
    }),
  )
  const pm = graph.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')!
  assert.equal(pm.workers[0]?.finishedParked, true)
  // Before the fix the parked row read as a live `working` worker and this returned 'working'.
  assert.notEqual(flowStatusOfNode(pm), 'working', 'a finished, parked worker never keeps a closed bot「推进中」')

  const live = buildGraph(
    chainInput({
      chatsByBot: {
        'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
        'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true }],
        'bot-exp': [{ id: 'chat-exp', title: '专家任务', lastActivityAt: NOW - 3000, home: false, closed: true }],
      },
      workers: [runningRow('ctx_pm'), runningRow('ctx_exp')] as never,
    }),
  )
  const pmLive = live.trees[0]!.nodes.find((node) => node.chatId === 'chat-pm')!
  assert.equal(flowStatusOfNode(pmLive), 'working', 'a genuinely running worker still drives「推进中」')
})

test('activity working/running stays active and is counted', () => {
  for (const activity of ['working', 'running']) {
    const graph = chainWithWorkers([runningRow('ctx_pm', activity), runningRow('ctx_exp', activity)])
    const worker = nodeOfWorker(graph, 'ctx_pm')
    assert.equal(worker?.state, 'working', `${activity} normalises to working`)
    assert.equal(worker?.active, true, `${activity} is live`)
    assert.equal(worker?.finishedParked, undefined, `${activity} is not parked`)
    assert.equal(graph.cards[0]!.activeWorkerCount, 2, `${activity} workers are counted`)
    const pmBot = graph.flowNodes.find((node) => node.nodeId === 'session:chat-pm')
    assert.equal(pmBot?.directActiveWorkerCount, 1)
    assert.equal(pmBot?.directActiveWorkers?.[0]?.dispatchId, 'ctx_pm')
  }
})

test('a worker with no projected stage falls back to the legacy working reading (old Orca compat)', () => {
  const legacy = {
    dispatchId: 'ctx_pm',
    state: 'ready',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    liveness: 'live',
    agent: 'pi',
    startedAt: NOW - 5000,
    // No `projection.stage` at all — an older CLI.
  }
  const graph = chainWithWorkers([legacy, runningRow('ctx_exp')])
  const worker = nodeOfWorker(graph, 'ctx_pm')
  assert.equal(worker?.state, 'working', 'a missing stage is not evidence of done; keep the legacy reading')
  assert.equal(worker?.active, true, 'a ready+live worker with no stage stays live')
  assert.notEqual(worker?.finishedParked, true)
  assert.equal(graph.cards[0]!.activeWorkerCount, 2, 'the fallback worker is still counted')
})

test('mixed 1 working + 1 parked counts only the working worker; all parked counts zero', () => {
  const mixed = chainWithWorkers([runningRow('ctx_pm'), parkedRow('ctx_exp')])
  assert.equal(mixed.cards[0]!.activeWorkerCount, 1, 'only the running worker is counted')
  assert.equal(nodeOfWorker(mixed, 'ctx_pm')?.active, true)
  assert.equal(nodeOfWorker(mixed, 'ctx_exp')?.active, false)
  assert.equal(mixed.flowNodes.find((node) => node.nodeId === 'session:chat-pm')?.directActiveWorkerCount, 1)
  assert.equal(mixed.flowNodes.find((node) => node.nodeId === 'session:chat-exp')?.directActiveWorkerCount, 0)

  const allParked = chainWithWorkers([parkedRow('ctx_pm'), parkedRow('ctx_exp')])
  assert.equal(allParked.cards[0]!.activeWorkerCount, 0, 'all parked → zero active workers')
  assert.equal(allParked.flowNodes.find((node) => node.nodeId === 'session:chat-pm')?.directActiveWorkerCount, 0)
  assert.equal(allParked.flowNodes.find((node) => node.nodeId === 'session:chat-exp')?.directActiveWorkerCount, 0)
})
