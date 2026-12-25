import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGraph, type GraphInput } from '../src/graph-builder.ts'
import {
  DEEP_LIMIT,
  DIRTY_EDGE_MISS_LIMIT,
  MAX_STORED_EDGES,
  STORED_EDGE_TTL_MS,
  observeDiscoveredEdges,
  observeLastAskedEdges,
  reclaimDirtyEdges,
  resolveLastAskedParent,
  sanitizeDiscoveredEdges,
  trimDiscoveredEdges,
} from '../src/runtime.ts'
import type { BindingRow, GitProbe, RawChat, RawInboxMessage, StoredEdge } from '../src/protocol.ts'

const NOW = 1_700_000_000_000
const DAY = 24 * 60 * 60_000

function cleanProbe(path: string, branch = 'feat/x'): GitProbe {
  return { path, isRepo: true, branch, hasUpstream: true, aheadCount: 0, isDirty: false, changedFiles: [] }
}

function chat(id: string, title: string, extra: Partial<RawChat> = {}): RawChat {
  return { id, title, lastActivityAt: NOW - 1000, home: false, closed: false, ...extra }
}

/** orchestrator root + two downstream bots, no dispatch evidence so every edge must come from input. */
function baseInput(patch: Partial<GraphInput> = {}): GraphInput {
  return {
    now: NOW,
    orchestratorBot: 'Orch',
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
      { id: 'bot-exp', name: 'Expert', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [chat('chat-root', '根任务')],
      'bot-pm': [chat('chat-pm', '执行任务')],
      'bot-exp': [chat('chat-exp', '专家任务')],
    },
    itemsByBot: {},
    workByBot: {},
    worktrees: [],
    workers: [],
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

function inboxMessage(
  id: string,
  from: string | null,
  to: string | null,
  type: string | null,
  subject: string | null = null,
  createdAt: number = NOW,
): RawInboxMessage {
  return {
    id,
    from_handle: from,
    to_handle: to,
    type,
    subject,
    created_at: new Date(createdAt).toISOString(),
    read: 1,
  }
}

function lastAskedChat(fromType: string, sender = 'orca_session_id:chat-root'): string {
  return `──── From: 编排 (${sender}) (${fromType}) ────\nSubject: 派单\n正文`
}

/* ---------------------------------------------- resolveLastAskedParent --------------------------------------------- */

test('resolveLastAskedParent: a (handoff) / (question) From header names the sender', () => {
  assert.equal(
    resolveLastAskedParent('──── From: ORCA_SESSION_ID:1111-2222 (orca_session_id:Chat-Root) (handoff) ────'),
    'chat-root',
    'the parenthesised session id wins over the display name and folds to lowercase',
  )
  assert.equal(resolveLastAskedParent('From: PM (orca_session_id:chat-pm) (question)'), 'chat-pm')
  assert.equal(resolveLastAskedParent('From: PM orca_session_id:chat-pm (handoff)'), 'chat-pm', 'a bare handle still parses')
})

test('resolveLastAskedParent: only (handoff) / (question) qualify — a (status) or reply header never does', () => {
  assert.equal(resolveLastAskedParent(lastAskedChat('status')), null)
  assert.equal(resolveLastAskedParent(lastAskedChat('reply')), null)
  assert.equal(resolveLastAskedParent(lastAskedChat('worker_done')), null)
  assert.equal(resolveLastAskedParent(lastAskedChat('handoff')), 'chat-root')
})

test('resolveLastAskedParent: an unparseable From (no session id, no header) never builds an edge', () => {
  assert.equal(resolveLastAskedParent(''), null)
  assert.equal(resolveLastAskedParent(null), null)
  assert.equal(resolveLastAskedParent(undefined), null)
  assert.equal(resolveLastAskedParent('只是普通正文，没有 From 头'), null)
  assert.equal(resolveLastAskedParent('──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────'), null, 'a plugin sender has no session id')
})

/* ---------------------------------------------- observeLastAskedEdges ---------------------------------------------- */

test('observeLastAskedEdges: records a lastAsked edge for an otherwise-parentless active chat', () => {
  const chats = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [chat('chat-pm', '执行任务', { lastAsked: lastAskedChat('handoff') })],
  }
  const result = observeLastAskedEdges(chats, [], [], [], NOW)
  assert.equal(result.changed, true)
  assert.deepEqual(result.edges, [{ parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'lastAsked' }])
})

test('observeLastAskedEdges: never fills a chat that already has a binding parent or a known edge', () => {
  const chats = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [chat('chat-pm', '执行任务', { lastAsked: lastAskedChat('handoff') })],
  }
  const bindings: BindingRow[] = [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'active' }]
  assert.equal(observeLastAskedEdges(chats, [], bindings, [], NOW).changed, false, 'a binding parent wins')
  const seeded: StoredEdge[] = [{ parent: 'chat-other', child: 'chat-pm', updatedAt: NOW - 1, source: 'inbox' }]
  assert.equal(observeLastAskedEdges(chats, [], [], seeded, NOW).changed, false, 'an inbox/discovered parent wins')
})

test('observeLastAskedEdges: skips a delivered chat, a closed chat and a (status) header', () => {
  const chats = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [chat('chat-pm', '执行任务', { lastAsked: lastAskedChat('handoff') })],
  }
  const delivered = [inboxMessage('m1', 'orca_session_id:chat-pm', 'orca_session_id:chat-root', 'status')]
  assert.equal(observeLastAskedEdges(chats, delivered, [], [], NOW).changed, false, 'a delivered chat is skipped')
  const closed = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [chat('chat-pm', '执行任务', { lastAsked: lastAskedChat('handoff'), closed: true })],
  }
  assert.equal(observeLastAskedEdges(closed, [], [], [], NOW).changed, false, 'a closed chat is skipped')
  const statusHeader = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [chat('chat-pm', '执行任务', { lastAsked: lastAskedChat('status') })],
  }
  assert.equal(observeLastAskedEdges(statusHeader, [], [], [], NOW).changed, false, 'a status header never builds an edge')
})

test('observeLastAskedEdges: an unknown parent chat never builds an edge', () => {
  const chats = { 'bot-pm': [chat('chat-pm', '执行任务', { lastAsked: lastAskedChat('handoff', 'orca_session_id:ghost') })] }
  const result = observeLastAskedEdges(chats, [], [], [], NOW)
  assert.equal(result.changed, false)
  assert.deepEqual(result.edges, [])
})

/* ------------------------------------------------ reclaimDirtyEdges ----------------------------------------------- */

test('reclaimDirtyEdges: drops an edge only after DIRTY_EDGE_MISS_LIMIT consecutive absent full scans', () => {
  const edges: StoredEdge[] = [{ parent: 'chat-root', child: 'chat-gone', updatedAt: NOW, source: 'inbox' }]
  const present = new Set(['chat-root'])
  let misses = new Map<string, number>()
  for (let scan = 1; scan < DIRTY_EDGE_MISS_LIMIT; scan += 1) {
    const step = reclaimDirtyEdges(edges, present, misses)
    assert.equal(step.changed, false, `scan ${scan}: still within the miss budget`)
    assert.equal(step.edges.length, 1)
    misses = step.misses
  }
  const reaped = reclaimDirtyEdges(edges, present, misses)
  assert.equal(reaped.changed, true, `scan ${DIRTY_EDGE_MISS_LIMIT}: the streak trips and the edge is reaped`)
  assert.deepEqual(reaped.edges, [])
})

test('reclaimDirtyEdges: a present scan resets the miss streak, and healthy edges are never touched', () => {
  const edges: StoredEdge[] = [
    { parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'inbox' },
    { parent: 'chat-root', child: 'chat-flaky', updatedAt: NOW, source: 'inbox' },
  ]
  // First scan: chat-flaky is missing once (chat-pm healthy).
  let step = reclaimDirtyEdges(edges, new Set(['chat-root', 'chat-pm']), new Map())
  assert.equal(step.misses.get('chat-root\u0000chat-flaky'), 1)
  // Second scan: chat-flaky is back, so the streak resets.
  step = reclaimDirtyEdges(edges, new Set(['chat-root', 'chat-pm', 'chat-flaky']), step.misses)
  assert.equal(step.misses.has('chat-root\u0000chat-flaky'), false)
  assert.equal(step.edges.length, 2)
  assert.equal(step.changed, false)
})

/* ------------------------------------------- persistence compatibility -------------------------------------------- */

test('sanitizeDiscoveredEdges: an old store with no discoveredEdges reads as empty, lastAsked round-trips', () => {
  assert.deepEqual(sanitizeDiscoveredEdges(undefined), [], 'a pre-#44 store has no edges and never throws')
  assert.deepEqual(sanitizeDiscoveredEdges(null), [])
  const kept = sanitizeDiscoveredEdges([
    { parent: 'orca_session_id:Chat-Root', child: 'Chat-PM', updatedAt: NOW, source: 'lastAsked' },
    { parent: 'chat-orphan', child: 'chat-orphan', updatedAt: NOW },
    { parent: '', child: 'chat-pm', updatedAt: NOW },
  ])
  assert.deepEqual(kept, [{ parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'lastAsked' }])
})

test('trimDiscoveredEdges: caps at MAX_STORED_EDGES evicting the oldest and expires past the 30-day TTL', () => {
  const many: StoredEdge[] = []
  for (let i = 0; i < MAX_STORED_EDGES + 5; i += 1) {
    many.push({ parent: 'root', child: `c${i}`, updatedAt: NOW - i * 1000, source: 'inbox' })
  }
  const trimmed = trimDiscoveredEdges(many, NOW)
  assert.equal(trimmed.length, MAX_STORED_EDGES)
  assert.equal(new Set(trimmed.map((e) => e.child)).has('c0'), true, 'newest survives')
  assert.equal(new Set(trimmed.map((e) => e.child)).has(`c${MAX_STORED_EDGES + 4}`), false, 'oldest evicted')

  const expired = trimDiscoveredEdges(
    [
      { parent: 'root', child: 'stale', updatedAt: NOW - STORED_EDGE_TTL_MS - DAY, source: 'inbox' },
      { parent: 'root', child: 'fresh', updatedAt: NOW - STORED_EDGE_TTL_MS + DAY, source: 'inbox' },
    ],
    NOW,
  )
  assert.deepEqual(expired, [{ parent: 'root', child: 'fresh', updatedAt: NOW - STORED_EDGE_TTL_MS + DAY, source: 'inbox' }])
})

/* ------------------------------------------------ buildGraph edges ------------------------------------------------ */

test('buildGraph: discovered edges hang the L2 bot and its Worker after the dispatch scrolled out of the window', () => {
  const graph = buildGraph(
    baseInput({
      discoveredEdges: [
        { parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'inbox' },
        { parent: 'chat-pm', child: 'chat-exp', updatedAt: NOW, source: 'inbox' },
      ],
      inbox: [],
      itemsByBot: {
        'bot-exp': [
          {
            uid: 'item-exp',
            title: '专家 Item',
            status: 'in_progress',
            chat: { id: 'chat-exp' },
            links: [{ kind: 'dispatch', ref: 'ctx_exp' }],
          },
        ],
      },
      worktrees: [
        { worktreeId: 'wt-exp', path: '/repo/.worktrees/exp', repo: 'repo', branch: 'feat/exp', agents: [{ orcaSessionId: 'chat-exp' }] },
      ],
      workers: [
        {
          dispatchId: 'ctx_exp',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'wt-exp::/repo/.worktrees/exp',
          startedAt: NOW - 1000,
          terminal: 'term-exp',
        },
      ],
      workerDetails: { ctx_exp: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-exp' }] } } },
      gitProbes: { '/repo/.worktrees/exp': cleanProbe('/repo/.worktrees/exp') },
    }),
  )
  const tree = graph.trees.find((entry) => entry.root.chatId === 'chat-root')
  assert.ok(tree, 'the orchestrator card survives')
  const byId = new Map(tree!.nodes.map((node) => [node.chatId, node]))
  assert.equal(byId.get('chat-pm')?.depth, 1, 'L1 downstream is still hanging off the root')
  assert.equal(byId.get('chat-exp')?.depth, 2, 'L2 downstream is still shown after its dispatch left the inbox')
  assert.ok((byId.get('chat-exp')?.workers.length ?? 0) >= 1, 'the L2 Worker is still visible')
})

test('buildGraph: a lastAsked edge fills a blank parent but a live binding/inbox parent always wins', () => {
  // Blank parent: only the lastAsked edge exists, so it attaches chat-pm under chat-root.
  const filled = buildGraph(
    baseInput({ discoveredEdges: [{ parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'lastAsked' }] }),
  )
  assert.equal(filled.trees.find((t) => t.root.chatId === 'chat-root')?.nodes.some((n) => n.chatId === 'chat-pm'), true)

  // Existing parent: an inbox dispatch already put chat-pm under chat-root; a conflicting lastAsked edge
  // (from chat-exp) must never steal it (it would instead make chat-pm vanish from the root tree).
  const notOverwritten = buildGraph(
    baseInput({
      discoveredEdges: [
        { parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'inbox' },
        { parent: 'chat-exp', child: 'chat-pm', updatedAt: NOW, source: 'lastAsked' },
      ],
    }),
  )
  const rootTree = notOverwritten.trees.find((t) => t.root.chatId === 'chat-root')
  assert.equal(rootTree?.nodes.some((n) => n.chatId === 'chat-pm'), true, 'the real inbox parent wins')
})

test('buildGraph: the addEdge guards keep lastAsked/inbox edges honest (orchestrator root, cycle, chatIndex)', () => {
  // Orchestrator root is never a child: an edge pointing at chat-root is dropped, so it stays a card.
  const rootStaysRoot = buildGraph(
    baseInput({ discoveredEdges: [{ parent: 'chat-pm', child: 'chat-root', updatedAt: NOW, source: 'lastAsked' }] }),
  )
  assert.equal(rootStaysRoot.trees[0]?.root.chatId, 'chat-root', 'the orchestrator root never becomes a child')

  // A back edge would close a cycle: root→pm wins, pm→root is dropped.
  const acyclic = buildGraph(
    baseInput({
      discoveredEdges: [
        { parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'inbox' },
        { parent: 'chat-pm', child: 'chat-root', updatedAt: NOW, source: 'lastAsked' },
      ],
    }),
  )
  const acyclicTree = acyclic.trees.find((t) => t.root.chatId === 'chat-root')
  assert.equal(acyclicTree?.nodes.some((n) => n.chatId === 'chat-pm'), true, 'the forward edge wins, the chain does not invert')

  // A chat absent from the chatIndex can never be a parent: the edge is dropped without inventing a node.
  const ghost = buildGraph(
    baseInput({ discoveredEdges: [{ parent: 'chat-ghost', child: 'chat-pm', updatedAt: NOW, source: 'lastAsked' }] }),
  )
  assert.equal(ghost.trees.every((t) => t.nodes.every((n) => n.chatId !== 'chat-ghost')), true)
})

test('buildGraph: reply / status / worker_done / Re: mail never builds a parent edge', () => {
  for (const message of [
    inboxMessage('m1', 'orca_session_id:chat-root', 'orca_session_id:chat-pm', 'reply'),
    inboxMessage('m2', 'orca_session_id:chat-root', 'orca_session_id:chat-pm', 'status'),
    inboxMessage('m3', 'orca_session_id:chat-root', 'orca_session_id:chat-pm', 'worker_done'),
    inboxMessage('m4', 'orca_session_id:chat-root', 'orca_session_id:chat-pm', null, 'Re: 交回'),
  ]) {
    const graph = buildGraph(baseInput({ inbox: [message] }))
    const rootTree = graph.trees.find((t) => t.root.chatId === 'chat-root')
    assert.equal(
      rootTree?.nodes.some((node) => node.chatId === 'chat-pm'),
      false,
      `${message.type ?? message.subject} never hangs chat-pm under the root`,
    )
  }
})

test('DEEP_LIMIT is the deep cold-start window (500)', () => {
  assert.equal(DEEP_LIMIT, 500)
})

/* ------------------------------------------- P1-1 regression (probe A) -------------------------------------------- */

test('P1-1 probe A: a newer reverse `question` never displaces the forward chain (pm & exp stay on the card)', () => {
  const t1 = NOW - 60_000
  const t2 = NOW
  // Scan 1 (T1): the forward delegation edges are already persisted.
  const seeded: StoredEdge[] = [
    { parent: 'chat-root', child: 'chat-pm', updatedAt: t1, source: 'inbox' },
    { parent: 'chat-pm', child: 'chat-exp', updatedAt: t1, source: 'inbox' },
  ]
  // Scan 2 (T2): a NEWER reverse `question` exp→pm arrives in the live inbox.
  const observed = observeDiscoveredEdges(
    seeded,
    [inboxMessage('m-rev', 'orca_session_id:chat-exp', 'orca_session_id:chat-pm', 'question', '请问', t2)],
    t2,
  )
  assert.equal(
    observed.edges.some((edge) => edge.parent === 'chat-exp' && edge.child === 'chat-pm'),
    false,
    'an upward question is dropped, never persisted as a reverse edge',
  )
  const trimmed = trimDiscoveredEdges(observed.edges, t2)
  const graph = buildGraph(baseInput({ discoveredEdges: trimmed }))
  const card = graph.cards.find((entry) => entry.orchestratorChatId === 'chat-root')
  assert.ok(card, 'the orchestrator root still owns a card')
  const ids = card!.participants.map((entry) => entry.chatId)
  assert.ok(ids.includes('chat-pm'), 'pm still hangs off the root')
  assert.ok(ids.includes('chat-exp'), 'exp still hangs off the chain (the whole subtree never detaches)')
  const depths = new Map(card!.participants.map((entry) => [entry.chatId, entry.depth]))
  assert.equal(depths.get('chat-pm'), 1, 'pm keeps its depth-1 parent link')
  assert.equal(depths.get('chat-exp'), 2, 'exp keeps its depth-2 parent link')
})

test('P1-1 probe A (cold start): a return handoff beside a deeper forward edge never persists the reverse', () => {
  const t1 = NOW - 60_000
  const t2 = NOW
  const deepInbox = [
    inboxMessage('m-fwd', 'orca_session_id:chat-pm', 'orca_session_id:chat-exp', 'handoff', '派发专家', t1),
    inboxMessage('m-ret', 'orca_session_id:chat-exp', 'orca_session_id:chat-pm', 'handoff', '回传', t2),
  ]
  const result = observeDiscoveredEdges([], deepInbox, t2)
  assert.equal(
    result.edges.some((edge) => edge.parent === 'chat-exp' && edge.child === 'chat-pm'),
    false,
    'the return handoff (exp→pm) is not persisted',
  )
  assert.equal(
    result.edges.some((edge) => edge.parent === 'chat-pm' && edge.child === 'chat-exp'),
    true,
    'the forward edge (pm→exp) survives',
  )
})

/* ------------------------------------------- P1-2 regression (probe B) -------------------------------------------- */

test('P1-2 probe B: a downward dispatch never suppresses a mid-layer bot’s lastAsked parent', () => {
  const chats: Record<string, RawChat[]> = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [
      chat('chat-pm', '执行任务', {
        lastAsked: '──── From: 编排 Bot (orca_session_id:chat-root) (handoff) ────\nSubject: 派单',
      }),
    ],
    'bot-exp': [chat('chat-exp', '专家任务')],
  }
  // pm already dispatched exp (a DOWNWARD handoff). Its `to` is known, but it is NOT an ancestor of pm.
  const inbox = [inboxMessage('m-dispatch', 'orca_session_id:chat-pm', 'orca_session_id:chat-exp', 'handoff', '派发专家')]
  const result = observeLastAskedEdges(chats, inbox, [], [], NOW)
  assert.equal(result.changed, true)
  assert.deepEqual(
    result.edges,
    [{ parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'lastAsked' }],
    'the mid-layer pm still gets its parent back even though it dispatched a child bot',
  )
})

test('P1-2: a genuine upward return handoff still suppresses the sender’s lastAsked', () => {
  const chats: Record<string, RawChat[]> = {
    'bot-orch': [chat('chat-root', '根任务')],
    'bot-pm': [chat('chat-pm', '执行任务')],
    'bot-exp': [
      chat('chat-exp', '专家任务', {
        lastAsked: '──── From: PM (orca_session_id:chat-pm) (handoff) ────\nSubject: 派单',
      }),
    ],
  }
  // exp → pm is a REAL return (pm is exp's binding parent), so exp has delivered and is suppressed.
  const bindings: BindingRow[] = [{ sessionId: 'chat-pm', targetChatId: 'chat-exp', status: 'active' }]
  const inbox = [inboxMessage('m-ret', 'orca_session_id:chat-exp', 'orca_session_id:chat-pm', 'handoff', '回传')]
  const result = observeLastAskedEdges(chats, inbox, bindings, [], NOW)
  assert.equal(
    result.edges.some((edge) => edge.child === 'chat-exp'),
    false,
    'a true upward return handoff suppresses the lastAsked fill',
  )
})

/* --------------------------------------------- P2-5 self-loop guard ------------------------------------------------ */

test('P2-5: a from===to self-loop mail never persists a self edge', () => {
  const result = observeDiscoveredEdges(
    [],
    [inboxMessage('m-self', 'orca_session_id:chat-pm', 'orca_session_id:chat-pm', 'handoff', '自环')],
    NOW,
  )
  assert.equal(result.changed, false)
  assert.deepEqual(result.edges, [])
})
