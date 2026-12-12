import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildGraph,
  decideLane,
  detectDrift,
  normalizeSessionId,
  normalizeWorkerState,
  resolveFocus,
  type GraphInput,
  type LaneFacts,
} from '../src/graph-builder.ts'
import type { GitProbe } from '../src/protocol.ts'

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
    downstreamItemStatuses: [],
    bindingStatuses: [],
    workerStates: [],
    activeWorkerCount: 0,
    driftAlerts: [],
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

test('the lane machine prefers done, then needs_confirm, then blocked, then in_progress', () => {
  assert.equal(decideLane(facts({ archived: true })).lane, 'done')
  assert.equal(decideLane(facts({ cleanupState: 'cleaning' })).lane, 'done')
  assert.equal(decideLane(facts({ cleanupState: 'closing_out' })).subStatus, '收尾提交中')
  assert.equal(decideLane(facts({ rootClosed: true, hasActiveDownstream: false })).lane, 'done')
  assert.equal(decideLane(facts({ rootClosed: true, hasActiveDownstream: true })).lane, 'in_progress')

  const confirm = decideLane(
    facts({ rootItemStatuses: ['needs_you'], workerStates: ['blocked'], downstreamItemStatuses: ['waiting'] }),
  )
  assert.equal(confirm.lane, 'needs_confirm', 'needs_confirm outranks blocked')

  assert.equal(decideLane(facts({ bindingStatuses: ['waiting_user'] })).lane, 'needs_confirm')
  assert.equal(decideLane(facts({ driftAlerts: ['reply_arrived_unrelayed'] })).lane, 'needs_confirm')
  assert.equal(decideLane(facts({ downstreamItemStatuses: ['needs_you'] })).lane, 'needs_confirm')

  assert.equal(decideLane(facts({ downstreamItemStatuses: ['waiting'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ workerStates: ['failed'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ driftAlerts: ['item_in_progress_without_worker'] })).lane, 'blocked')
  // A failed cleanup, or a blocked item anywhere in the tree, must not fall back to 待分配.
  const cleanupBlocked = decideLane(facts({ cleanupState: 'blocked' }))
  assert.equal(cleanupBlocked.lane, 'blocked')
  assert.equal(cleanupBlocked.subStatus, '清理异常')
  assert.equal(decideLane(facts({ rootItemStatuses: ['blocked'] })).lane, 'blocked')
  assert.equal(decideLane(facts({ downstreamItemStatuses: ['blocked'] })).lane, 'blocked')

  assert.equal(decideLane(facts({ workerStates: ['working'] })).lane, 'in_progress')
  assert.equal(decideLane(facts({ hasActiveDownstream: true })).lane, 'in_progress')
  assert.equal(
    decideLane(facts({ activeWorkerCount: 1, downstreamItemStatuses: ['in_progress'] })).lane,
    'in_progress',
  )
  assert.equal(decideLane(facts()).lane, 'unassigned')
  assert.equal(decideLane(facts({ downstreamItemStatuses: ['planned'] })).lane, 'unassigned')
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
  assert.equal(graph.cards[0]!.lane, 'needs_confirm')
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

test('an in-progress item without a live worker is flagged and lands in blocked', () => {
  const graph = buildGraph(
    chainInput({
      workers: [],
      workerDetails: {},
    }),
  )
  const kinds = graph.trees[0]!.driftAlerts.map((alert) => alert.kind)
  assert.ok(kinds.includes('item_in_progress_without_worker'))
  assert.equal(graph.cards[0]!.lane, 'blocked')
  assert.equal(graph.statusBar.blocked, 1)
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

test('an unknown orchestrator setting warns and falls back to parentless chats', () => {
  const graph = buildGraph(chainInput({ orchestratorBot: '不存在的 Bot' }))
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
  // No orchestrator configured: the roots are the chats nothing points at, so a reply that points
  // back up the chain would leave every chat parentless and the whole subtree would vanish.
  const graph = buildGraph(
    chainInput({
      orchestratorBot: '',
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
  // No worker details means no live worker can be seen, so the open item flags the card as blocked.
  assert.equal(card?.lane, 'blocked')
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
