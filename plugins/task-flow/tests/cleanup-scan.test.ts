import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agentIsRunningOrWaiting,
  buildReadiness,
  openItemSummary,
  scanCleanupDescendants,
  unreadCountFromInbox,
} from '../src/cleanup-scan.ts'
import type { BindingRow, RawChat, RawInboxMessage, RawItem, StoredEdge } from '../src/protocol.ts'

function inbox(overrides: Partial<RawInboxMessage> & { id: string }): RawInboxMessage {
  return {
    from_handle: 'orca_session_id:someone-else',
    to_handle: 'orca_session_id:chat-a',
    read: 0,
    ...overrides,
  }
}

function item(overrides: Partial<RawItem> & { uid: string }): RawItem {
  return {
    title: overrides.uid,
    status: 'in_progress',
    chat: { id: 'chat-a' },
    ...overrides,
  }
}

test('unreadCountFromInbox counts only inbound unread messages addressed to the chat', () => {
  const messages: RawInboxMessage[] = [
    // Inbound, unread, every handle spelling → counted.
    inbox({ id: 'm1', to_handle: 'orca_session_id:chat-a', read: 0 }),
    inbox({ id: 'm2', to_handle: 'chat:chat-a', read: 0 }),
    inbox({ id: 'm3', to_handle: 'chat-a', read: 0 }),
    inbox({ id: 'm4', to_handle: 'orca_session_id:CHAT-A', read: 0 }),
    // Outbound (from_handle only): never counted, even when unread.
    inbox({ id: 'm5', from_handle: 'orca_session_id:chat-a', to_handle: 'orca_session_id:other', read: 0 }),
    // Already read / unknown read state: not unread.
    inbox({ id: 'm6', to_handle: 'orca_session_id:chat-a', read: 1 }),
    inbox({ id: 'm7', to_handle: 'orca_session_id:chat-a', read: null }),
    // Another chat.
    inbox({ id: 'm8', to_handle: 'orca_session_id:chat-b', read: 0 }),
    inbox({ id: 'm9', to_handle: null, read: 0 }),
  ]
  assert.equal(unreadCountFromInbox(messages, 'chat-a'), 4)
  assert.equal(unreadCountFromInbox(messages, 'orca_session_id:chat-b'), 1)
  assert.equal(unreadCountFromInbox(messages, ''), 0)
  assert.equal(unreadCountFromInbox([], 'chat-a'), 0)
})

test('openItemSummary attributes items by chat, excludes closed statuses and collects needs-you ids', () => {
  const items: RawItem[] = [
    item({ uid: 'i-planned', status: 'planned', chat: { id: 'orca_session_id:chat-a' } }),
    item({ uid: 'i-progress', status: 'in_progress', chat: { id: 'chat:chat-a' } }),
    item({ uid: 'i-waiting', status: 'waiting', chat: { id: 'chat-a' } }),
    item({ uid: 'i-blocked', status: 'blocked', chat: { id: 'chat-a' } }),
    item({ uid: 'i-needs-underscore', status: 'needs_you', chat: { id: 'chat-a' } }),
    item({ uid: 'i-needs-hyphen', status: 'needs-you', chat: { id: 'chat-a' } }),
    item({ uid: 'i-done', status: 'done', chat: { id: 'chat-a' } }),
    item({ uid: 'i-canceled', status: 'canceled', chat: { id: 'chat-a' } }),
    item({ uid: 'i-cancelled', status: 'cancelled', chat: { id: 'chat-a' } }),
    item({ uid: 'i-closed', status: 'closed', chat: { id: 'chat-a' } }),
    item({ uid: 'i-other-chat', status: 'in_progress', chat: { id: 'chat-b' } }),
    item({ uid: 'i-no-chat', status: 'in_progress', chat: null }),
  ]
  const summary = openItemSummary(items, 'orca_session_id:chat-a')
  assert.equal(summary.openCount, 6)
  assert.deepEqual(summary.openItemIds, [
    'i-planned',
    'i-progress',
    'i-waiting',
    'i-blocked',
    'i-needs-underscore',
    'i-needs-hyphen',
  ])
  assert.deepEqual(summary.pendingNeedsYouItemIds, ['i-needs-underscore', 'i-needs-hyphen'])

  assert.deepEqual(openItemSummary(items, 'chat-b'), {
    openCount: 1,
    openItemIds: ['i-other-chat'],
    pendingNeedsYouItemIds: [],
  })
  assert.deepEqual(openItemSummary(items, ''), {
    openCount: 0,
    openItemIds: [],
    pendingNeedsYouItemIds: [],
  })
})

test('agentIsRunningOrWaiting treats only working/waiting/blocked as active', () => {
  for (const state of ['working', 'waiting', 'blocked', ' Working ', 'WAITING', 'blocked']) {
    assert.equal(agentIsRunningOrWaiting(state), true, state)
  }
  for (const state of ['done', 'idle', '', '   ', null, undefined, 'failed']) {
    assert.equal(agentIsRunningOrWaiting(state), false, String(state))
  }
})

test('buildReadiness assembles a known chat readiness from items, agents and inbox', () => {
  const items: RawItem[] = [
    item({ uid: 'i1', status: 'in_progress' }),
    item({ uid: 'i2', status: 'needs_you' }),
    item({ uid: 'i3', status: 'done' }),
    item({ uid: 'i4', status: 'in_progress', chat: { id: 'chat-b' } }),
  ]
  const readiness = buildReadiness({
    chatId: 'chat-a',
    closed: false,
    items,
    itemsUnknown: false,
    activeWorkerCount: 2,
    agentStates: ['done', 'working'],
    unreadCount: 1,
    unreadUnknown: false,
  })
  assert.deepEqual(readiness, {
    chatId: 'chat-a',
    closed: false,
    openItemsCount: 2,
    itemsUnknown: false,
    openItemIds: ['i1', 'i2'],
    activeWorkerCount: 2,
    runningOrWaitingAgent: true,
    pendingNeedsYouItemIds: ['i2'],
    unreadCount: 1,
    unreadUnknown: false,
  })

  const idle = buildReadiness({
    chatId: 'chat-a',
    closed: false,
    items: [],
    itemsUnknown: false,
    activeWorkerCount: 0,
    agentStates: ['done', 'idle', ''],
    unreadCount: 0,
    unreadUnknown: false,
  })
  assert.equal(idle.openItemsCount, 0)
  assert.equal(idle.runningOrWaitingAgent, false)
  assert.deepEqual(idle.pendingNeedsYouItemIds, [])
  assert.equal(idle.unreadCount, 0)
})

test('buildReadiness keeps unknown probes fail-safe (null, never 0)', () => {
  const items: RawItem[] = [item({ uid: 'i1', status: 'in_progress' })]
  const itemsUnknown = buildReadiness({
    chatId: 'chat-a',
    closed: false,
    items,
    itemsUnknown: true,
    activeWorkerCount: 0,
    agentStates: [],
    unreadCount: 0,
    unreadUnknown: false,
  })
  assert.equal(itemsUnknown.itemsUnknown, true)
  assert.equal(itemsUnknown.openItemsCount, null, 'a failed item probe is never read as 0')

  const nullItems = buildReadiness({
    chatId: 'chat-a',
    closed: false,
    items: null,
    itemsUnknown: false,
    activeWorkerCount: 0,
    agentStates: [],
    unreadCount: 0,
    unreadUnknown: false,
  })
  assert.equal(nullItems.openItemsCount, null, 'missing items are unknown, never 0')
  assert.deepEqual(nullItems.openItemIds, [])
  assert.deepEqual(nullItems.pendingNeedsYouItemIds, [])

  const unreadUnknown = buildReadiness({
    chatId: 'chat-a',
    closed: true,
    items: [],
    itemsUnknown: false,
    activeWorkerCount: 0,
    agentStates: ['blocked'],
    unreadCount: 0,
    unreadUnknown: true,
  })
  assert.equal(unreadUnknown.closed, true)
  assert.equal(unreadUnknown.unreadUnknown, true)
  assert.equal(unreadUnknown.unreadCount, null, 'a failed inbox probe is never read as 0')
  assert.equal(unreadUnknown.runningOrWaitingAgent, true)
})


function bridgeChat(id: string, patch: Partial<RawChat> = {}): RawChat {
  return {
    id,
    title: id,
    lastActivityAt: 1_700_000_000_000,
    lastTurn: { state: 'settled', outcome: 'success', at: 1_700_000_000_000 },
    home: false,
    self: false,
    closed: false,
    ...patch,
  }
}

function bridgeBinding(
  sessionId: string,
  targetChatId: string,
  patch: Partial<BindingRow> = {},
): BindingRow {
  return {
    sessionId,
    targetChatId,
    targetBot: 'PM',
    status: 'released',
    updatedAt: new Date(1_700_000_000_000).toISOString(),
    ...patch,
  }
}

function bridgeEdge(parent: string, child: string): StoredEdge {
  return { parent, child, updatedAt: 1_700_000_000_000, source: 'inbox' }
}

test('scanCleanupDescendants walks released root->mid bindings and persisted deeper edges', () => {
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    bindings: [bridgeBinding('chat-root', 'chat-pm')],
    discoveredEdges: [
      bridgeEdge('chat-pm', 'chat-gc1'),
      bridgeEdge('chat-gc1', 'chat-ggc1'),
      bridgeEdge('chat-pm', 'chat-gc2'),
    ],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root')],
      'bot-pm': [bridgeChat('chat-pm', { closed: true })],
      'bot-exp': [bridgeChat('chat-gc1'), bridgeChat('chat-ggc1'), bridgeChat('chat-gc2')],
    },
  })
  assert.deepEqual(
    Object.keys(result.targets),
    ['chat-gc1', 'chat-ggc1', 'chat-gc2'],
    'a closed mid is skipped as a target but traversal continues to grandchildren and deeper',
  )
  assert.deepEqual(Object.keys(result.bridgedTargets).sort(), ['chat-gc1', 'chat-gc2', 'chat-ggc1'])
  for (const id of Object.keys(result.targets)) {
    assert.equal(result.targets[id]?.requiresSettledTurn, true)
    assert.equal(result.targets[id]?.state, 'pending')
  }
  assert.deepEqual(result.paths['chat-ggc1'], ['chat-root', 'chat-pm', 'chat-gc1', 'chat-ggc1'])
  assert.deepEqual(result.safetyReasons, [])
})

test('scanCleanupDescendants keeps missing-mid path evidence and blocks while unverifiable', () => {
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    bindings: [bridgeBinding('chat-root', 'chat-pm')],
    discoveredEdges: [
      bridgeEdge('chat-pm', 'chat-gc1'),
      bridgeEdge('chat-gc1', 'chat-ggc1'),
    ],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root')],
      // chat-pm is absent from live chats/chatIndex (closed or probe failure).
      'bot-exp': [bridgeChat('chat-gc1'), bridgeChat('chat-ggc1')],
    },
  })
  assert.deepEqual(result.unverifiedChatIds, ['chat-pm'])
  assert.deepEqual(result.paths['chat-ggc1'], ['chat-root', 'chat-pm', 'chat-gc1', 'chat-ggc1'])
  assert.equal(result.targets['chat-pm']?.state, 'blocked_safety')
  assert.equal(result.targets['chat-pm']?.requiresSettledTurn, true)
  assert.match(result.targets['chat-pm']?.lastReasonText ?? '', /无法核验桥接路径会话 chat-pm/)
  assert.match(result.safetyReasons.join('；'), /无法核验桥接路径会话 chat-pm/)
  assert.equal(result.targets['chat-gc1']?.state, 'blocked_safety')
  assert.equal(result.targets['chat-ggc1']?.state, 'blocked_safety')
  assert.match(result.targets['chat-ggc1']?.lastReasonText ?? '', /无法核验桥接路径会话 chat-pm/)
  assert.equal(result.bridgedTargets['chat-ggc1']?.requiresSettledTurn, true)
})

test('scanCleanupDescendants truncates the whole branch on foreign, empty, conflicting, self, Home or protected nodes', () => {
  const baseChats: Record<string, RawChat[]> = {
    'bot-orch': [bridgeChat('chat-root')],
    'bot-pm': [bridgeChat('chat-pm')],
    'bot-exp': [bridgeChat('chat-gc1'), bridgeChat('chat-ggc1')],
  }
  const scan = (patch: {
    bindings?: BindingRow[]
    chats?: Record<string, RawChat[]>
    protectedChatIds?: string[]
  }) =>
    scanCleanupDescendants({
      rootChatId: 'chat-root',
      bindings: [bridgeBinding('chat-root', 'chat-pm'), ...(patch.bindings ?? [])],
      discoveredEdges: [bridgeEdge('chat-pm', 'chat-gc1'), bridgeEdge('chat-gc1', 'chat-ggc1')],
      chatsByBot: patch.chats ?? baseChats,
      protectedChatIds: patch.protectedChatIds,
    })

  assert.deepEqual(Object.keys(scan({}).targets), ['chat-pm', 'chat-gc1', 'chat-ggc1'])

  const foreignReleased = scan({
    bindings: [bridgeBinding('chat-other-root', 'chat-gc1', { status: 'released' })],
  })
  assert.deepEqual(Object.keys(foreignReleased.targets), ['chat-pm'], 'foreign released grandchild truncates it and deeper')

  const ownerAbsentActive = scan({
    bindings: [bridgeBinding('', 'chat-gc1', { status: 'active' })],
  })
  assert.deepEqual(Object.keys(ownerAbsentActive.targets), ['chat-pm'], 'owner-absent active grandchild truncates the branch')

  const conflict = scan({
    bindings: [
      bridgeBinding('chat-root', 'chat-gc1', { status: 'released' }),
      bridgeBinding('chat-other-root', 'chat-gc1', { status: 'released' }),
    ],
  })
  assert.deepEqual(Object.keys(conflict.targets), ['chat-pm'], 'multi-owner conflict truncates the branch')

  const self = scan({
    chats: {
      ...baseChats,
      'bot-exp': [bridgeChat('chat-gc1', { self: true }), bridgeChat('chat-ggc1')],
    },
  })
  assert.deepEqual(Object.keys(self.targets), ['chat-pm'], 'self node truncates the branch')

  const home = scan({
    chats: {
      ...baseChats,
      'bot-exp': [bridgeChat('chat-gc1', { home: true }), bridgeChat('chat-ggc1')],
    },
  })
  assert.deepEqual(Object.keys(home.targets), ['chat-pm'], 'Home Chat truncates the branch')

  const protectedRoot = scan({
    protectedChatIds: ['chat-gc1'],
  })
  assert.deepEqual(Object.keys(protectedRoot.targets), ['chat-pm'], 'protected orchestrator root truncates the branch')
})

test('scanCleanupDescendants dedupes self loops, back edges, mutual cycles and diamonds', () => {
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    bindings: [
      bridgeBinding('chat-root', 'chat-root'),
      bridgeBinding('chat-root', 'chat-pm'),
    ],
    discoveredEdges: [
      bridgeEdge('chat-pm', 'chat-pm'),
      bridgeEdge('chat-pm', 'chat-gc1'),
      bridgeEdge('chat-gc1', 'chat-pm'),
      bridgeEdge('chat-pm', 'chat-gc2'),
      bridgeEdge('chat-gc2', 'chat-pm'),
      bridgeEdge('chat-pm', 'chat-root'),
      bridgeEdge('chat-gc1', 'chat-ggc1'),
      bridgeEdge('chat-gc2', 'chat-ggc1'),
    ],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root')],
      'bot-pm': [bridgeChat('chat-pm')],
      'bot-exp': [bridgeChat('chat-gc1'), bridgeChat('chat-gc2'), bridgeChat('chat-ggc1')],
    },
  })
  assert.deepEqual(
    Object.keys(result.targets),
    ['chat-pm', 'chat-gc1', 'chat-ggc1', 'chat-gc2'],
    'cycles terminate and the diamond grandchild is visited once',
  )
  assert.equal(new Set(Object.keys(result.targets)).size, Object.keys(result.targets).length)
})

test('scanCleanupDescendants treats a released-but-not-closed mid as a strict settled-turn target', () => {
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    bindings: [bridgeBinding('chat-root', 'chat-pm')],
    discoveredEdges: [bridgeEdge('chat-pm', 'chat-gc1')],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root')],
      'bot-pm': [bridgeChat('chat-pm', { lastTurn: undefined })],
      'bot-exp': [bridgeChat('chat-gc1')],
    },
  })
  assert.equal(result.targets['chat-pm']?.state, 'blocked_safety')
  assert.equal(result.targets['chat-pm']?.requiresSettledTurn, true)
  assert.match(result.targets['chat-pm']?.lastReasonText ?? '', /运行中或等待回复的 Agent/)
  assert.equal(result.targets['chat-gc1']?.state, 'pending')
})

test('scanCleanupDescendants rejects a binding-less grandchild reachable from another known root', () => {
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    knownRootChatIds: ['chat-root', 'chat-other-root'],
    bindings: [bridgeBinding('chat-root', 'chat-pm')],
    discoveredEdges: [
      bridgeEdge('chat-pm', 'chat-gc1'),
      bridgeEdge('chat-other-root', 'chat-gc1'),
      bridgeEdge('chat-gc1', 'chat-ggc1'),
      bridgeEdge('chat-pm', 'chat-gc2'),
    ],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root'), bridgeChat('chat-other-root')],
      'bot-pm': [bridgeChat('chat-pm')],
      'bot-exp': [bridgeChat('chat-gc1'), bridgeChat('chat-ggc1'), bridgeChat('chat-gc2')],
    },
  })
  assert.equal(result.targets['chat-gc1'], undefined, 'shared grandchild is excluded')
  assert.equal(result.targets['chat-ggc1'], undefined, 'its branch is truncated')
  assert.ok(result.rejectedChatIds.includes('chat-gc1'))
  assert.ok(result.rejectedChatIds.includes('chat-ggc1'))
  assert.ok(result.targets['chat-gc2'], 'the unshared sibling still converges')
})

test('scanCleanupDescendants marks a shared-tree-first active binding + edge target as bridged', () => {
  const tree = {
    root: {
      chatId: 'chat-root',
      depth: 0,
      children: [
        {
          chatId: 'chat-pm',
          depth: 1,
          children: [{ chatId: 'chat-gc1', depth: 2, children: [] }],
        },
      ],
    },
    nodes: [
      { chatId: 'chat-root', depth: 0 },
      { chatId: 'chat-pm', depth: 1 },
      { chatId: 'chat-gc1', depth: 2 },
    ],
  }
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    tree: tree as never,
    bindings: [bridgeBinding('chat-root', 'chat-pm', { status: 'active' })],
    discoveredEdges: [bridgeEdge('chat-pm', 'chat-gc1')],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root')],
      'bot-pm': [bridgeChat('chat-pm')],
      'bot-exp': [bridgeChat('chat-gc1', { lastTurn: undefined })],
    },
  })
  assert.equal(result.bridgedTargets['chat-gc1']?.requiresSettledTurn, true)
  assert.equal(result.targets['chat-gc1']?.state, 'blocked_safety')
  assert.match(result.targets['chat-gc1']?.lastReasonText ?? '', /运行中或等待回复的 Agent/)
})

test('scanCleanupDescendants rejects a binding-less grandchild shared through another root tree', () => {
  const otherTree = {
    root: {
      chatId: 'chat-other-root',
      depth: 0,
      children: [{ chatId: 'chat-gc1', depth: 1, children: [] }],
    },
    nodes: [
      { chatId: 'chat-other-root', depth: 0 },
      { chatId: 'chat-gc1', depth: 1 },
    ],
  }
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    knownRootChatIds: ['chat-root', 'chat-other-root'],
    otherRootTrees: [otherTree as never],
    bindings: [bridgeBinding('chat-root', 'chat-pm')],
    discoveredEdges: [bridgeEdge('chat-pm', 'chat-gc1')],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root'), bridgeChat('chat-other-root')],
      'bot-pm': [bridgeChat('chat-pm')],
      'bot-exp': [bridgeChat('chat-gc1')],
    },
  })
  assert.equal(result.targets['chat-gc1'], undefined)
  assert.ok(result.rejectedChatIds.includes('chat-gc1'))
})

test('scanCleanupDescendants always rejects the current root as a downstream target', () => {
  const result = scanCleanupDescendants({
    rootChatId: 'chat-root',
    bindings: [bridgeBinding('chat-root', 'chat-pm')],
    discoveredEdges: [bridgeEdge('chat-pm', 'chat-gc1')],
    chatsByBot: {
      'bot-orch': [bridgeChat('chat-root')],
      'bot-pm': [bridgeChat('chat-pm')],
      'bot-exp': [bridgeChat('chat-gc1')],
    },
  })
  assert.ok(result.rejectedChatIds.includes('chat-root'))
  assert.equal(result.targets['chat-root'], undefined)
  assert.ok(result.targets['chat-gc1'])
})
