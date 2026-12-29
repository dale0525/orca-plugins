import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_STORED_EDGES,
  STORED_EDGE_TTL_MS,
  observeDiscoveredEdges,
  trimDiscoveredEdges,
} from '../src/runtime.ts'
import type { RawInboxMessage, StoredEdge } from '../src/protocol.ts'

const NOW = 1_700_000_000_000
const DAY = 24 * 60 * 60_000

function mail(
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

/* --------------------------------------------- observeDiscoveredEdges --------------------------------------------- */

test('observeDiscoveredEdges: a downward handoff builds a parent→child edge', () => {
  const result = observeDiscoveredEdges(
    [],
    [mail('m1', 'orca_session_id:Orch', 'orca_session_id:PM', 'handoff', '派发 PM')],
    NOW,
  )
  assert.equal(result.changed, true)
  assert.deepEqual(result.edges, [{ parent: 'orch', child: 'pm', updatedAt: NOW, source: 'inbox' }])
})

test('observeDiscoveredEdges: a downward question builds an edge (only reply-class mail is dropped)', () => {
  const result = observeDiscoveredEdges(
    [],
    [mail('m1', 'orca_session_id:pm', 'orca_session_id:exp', 'question', '请教专家')],
    NOW,
  )
  assert.deepEqual(result.edges, [{ parent: 'pm', child: 'exp', updatedAt: NOW, source: 'inbox' }])
})

test('observeDiscoveredEdges: a return handoff (downstream→ancestor) never inverts the chain', () => {
  const seeded: StoredEdge[] = [{ parent: 'orch', child: 'pm', updatedAt: NOW - 10_000, source: 'inbox' }]
  const result = observeDiscoveredEdges(
    seeded,
    [mail('m1', 'orca_session_id:pm', 'orca_session_id:orch', 'handoff', '回传：交回编排')],
    NOW,
  )
  assert.equal(result.changed, false)
  assert.deepEqual(result.edges, seeded, 'the reverse handoff is dropped, leaving only the forward edge')
})

test('observeDiscoveredEdges: a dispatch/return pair in one window keeps only the forward edge', () => {
  const result = observeDiscoveredEdges(
    [],
    [
      // Oldest-first processing establishes orch→pm before the newer return handoff is judged.
      mail('m1', 'orca_session_id:orch', 'orca_session_id:pm', 'handoff', '派发 PM', NOW - 3000),
      mail('m2', 'orca_session_id:pm', 'orca_session_id:orch', 'handoff', '回传：交回编排', NOW - 1000),
    ],
    NOW,
  )
  assert.deepEqual(result.edges, [{ parent: 'orch', child: 'pm', updatedAt: NOW - 3000, source: 'inbox' }])
})

test('observeDiscoveredEdges: updatedAt uses real message created_at and falls back to nowMs when invalid', () => {
  const result = observeDiscoveredEdges(
    [],
    [
      mail('m1', 'orca_session_id:orch', 'orca_session_id:pm', 'handoff', '派发 PM', NOW - 25_000),
      { id: 'm2', from_handle: 'orca_session_id:pm', to_handle: 'orca_session_id:exp', type: 'question', subject: '问', created_at: '', read: 1 },
    ],
    NOW,
  )
  assert.deepEqual(result.edges, [
    { parent: 'orch', child: 'pm', updatedAt: NOW - 25_000, source: 'inbox' },
    { parent: 'pm', child: 'exp', updatedAt: NOW, source: 'inbox' },
  ])
})

test('observeDiscoveredEdges: filters edges when either end is absent from presentChatIds or a pseudo handle', () => {
  const result = observeDiscoveredEdges(
    [
      { parent: 'plugin:task-flow', child: 'chat-pm', updatedAt: NOW - 1000, source: 'inbox' },
      { parent: 'run:123', child: 'chat-pm', updatedAt: NOW - 1000, source: 'inbox' },
    ],
    [
      mail('m1', 'orca_session_id:plugin:task-flow', 'orca_session_id:chat-pm', 'handoff', '伪节点'),
      mail('m2', 'orca_session_id:chat-root', 'orca_session_id:run:42', 'handoff', '伪节点'),
      mail('m3', 'orca_session_id:chat-root', 'orca_session_id:chat-ghost', 'handoff', '不在当前会话'),
      mail('m4', 'orca_session_id:chat-root', 'orca_session_id:chat-pm', 'handoff', '真实派单'),
    ],
    NOW,
    { presentChatIds: new Set(['chat-root', 'chat-pm']) },
  )
  assert.deepEqual(result.edges, [{ parent: 'chat-root', child: 'chat-pm', updatedAt: NOW, source: 'inbox' }])
})

test('observeDiscoveredEdges: authoritative bindings correct historical reversed edges and reject upward mail', () => {
  const result = observeDiscoveredEdges(
    [
      { parent: 'chat-pm', child: 'chat-root', updatedAt: NOW - 5000, source: 'inbox' },
      { parent: 'chat-root', child: 'chat-other', updatedAt: NOW - 5000, source: 'inbox' },
    ],
    [mail('m1', 'orca_session_id:chat-pm', 'orca_session_id:chat-root', 'handoff', '回传')],
    NOW,
    {
      presentChatIds: new Set(['chat-root', 'chat-pm', 'chat-other']),
      bindings: [{ sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'active' }],
    },
  )
  assert.deepEqual(result.edges, [
    { parent: 'chat-root', child: 'chat-pm', updatedAt: NOW - 5000, source: 'inbox' },
    { parent: 'chat-root', child: 'chat-other', updatedAt: NOW - 5000, source: 'inbox' },
  ])
  assert.equal(result.changed, true)
})

test('observeDiscoveredEdges: nested historical reversed edges are corrected from authoritative bindings', () => {
  const result = observeDiscoveredEdges(
    [
      { parent: 'chat-exp', child: 'chat-pm', updatedAt: NOW - 5000, source: 'inbox' },
      { parent: 'chat-pm', child: 'chat-root', updatedAt: NOW - 4000, source: 'inbox' },
    ],
    [],
    NOW,
    {
      presentChatIds: new Set(['chat-root', 'chat-pm', 'chat-exp']),
      bindings: [
        { sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'active' },
        { sessionId: 'chat-pm', targetChatId: 'chat-exp', status: 'active' },
      ],
    },
  )
  assert.equal(result.changed, true)
  assert.deepEqual(
    result.edges.map((edge) => `${edge.parent}>${edge.child}`).sort(),
    ['chat-pm>chat-exp', 'chat-root>chat-pm'],
  )
})

test('observeDiscoveredEdges: reply / status / worker_done / Re: subjects build no edge', () => {
  const result = observeDiscoveredEdges(
    [],
    [
      mail('m1', 'orca_session_id:pm', 'orca_session_id:orch', 'reply', '完成'),
      mail('m2', 'orca_session_id:pm', 'orca_session_id:orch', 'status', '进度'),
      mail('m3', 'orca_session_id:pm', 'orca_session_id:orch', 'worker_done', 'Worker 结束'),
      mail('m4', 'orca_session_id:pm', 'orca_session_id:orch', null, 'Re: 交回'),
    ],
    NOW,
  )
  assert.equal(result.changed, false)
  assert.deepEqual(result.edges, [])
})

test('observeDiscoveredEdges: a message with an empty normalized endpoint builds no edge', () => {
  const result = observeDiscoveredEdges(
    [],
    [
      mail('m1', null, 'orca_session_id:pm', 'handoff', '无发送方'),
      mail('m2', 'orca_session_id:pm', '   ', 'handoff', '无接收方'),
    ],
    NOW,
  )
  assert.equal(result.changed, false)
  assert.deepEqual(result.edges, [])
})

test('observeDiscoveredEdges: the same (parent, child) upserts to one edge with the newest updatedAt', () => {
  const seeded: StoredEdge[] = [{ parent: 'orch', child: 'pm', updatedAt: NOW - 50_000, source: 'inbox' }]
  const result = observeDiscoveredEdges(
    seeded,
    [
      mail('m1', 'orca_session_id:orch', 'orca_session_id:pm', 'handoff', '再派发', NOW - 10_000),
    ],
    NOW,
  )
  assert.equal(result.changed, true)
  assert.deepEqual(result.edges, [{ parent: 'orch', child: 'pm', updatedAt: NOW - 10_000, source: 'inbox' }])
})

/* ----------------------------------------------- trimDiscoveredEdges ---------------------------------------------- */

test('trimDiscoveredEdges: deduplicates by (parent, child) keeping the newest updatedAt', () => {
  const edges: StoredEdge[] = [
    { parent: 'orch', child: 'pm', updatedAt: NOW - 3000, source: 'inbox' },
    { parent: 'orch', child: 'pm', updatedAt: NOW - 1000, source: 'inbox' },
    { parent: 'pm', child: 'exp', updatedAt: NOW - 2000, source: 'inbox' },
  ]
  const trimmed = trimDiscoveredEdges(edges, NOW)
  assert.deepEqual(trimmed, [
    { parent: 'orch', child: 'pm', updatedAt: NOW - 1000, source: 'inbox' },
    { parent: 'pm', child: 'exp', updatedAt: NOW - 2000, source: 'inbox' },
  ])
})

test('trimDiscoveredEdges: caps the set at MAX_STORED_EDGES, dropping the oldest first', () => {
  const edges: StoredEdge[] = []
  for (let i = 0; i < MAX_STORED_EDGES + 5; i += 1) {
    edges.push({ parent: 'root', child: `c${i}`, updatedAt: NOW - i * 1000, source: 'inbox' })
  }
  const trimmed = trimDiscoveredEdges(edges, NOW)
  assert.equal(trimmed.length, MAX_STORED_EDGES)
  const kept = new Set(trimmed.map((edge) => edge.child))
  assert.equal(kept.has('c0'), true, 'the newest edge survives')
  assert.equal(kept.has(`c${MAX_STORED_EDGES + 4}`), false, 'the very oldest edges are evicted')
})

test('trimDiscoveredEdges: expires edges older than the 30-day TTL', () => {
  const edges: StoredEdge[] = [
    { parent: 'root', child: 'stale', updatedAt: NOW - STORED_EDGE_TTL_MS - DAY, source: 'inbox' },
    { parent: 'root', child: 'fresh', updatedAt: NOW - STORED_EDGE_TTL_MS + DAY, source: 'inbox' },
  ]
  const trimmed = trimDiscoveredEdges(edges, NOW)
  assert.deepEqual(trimmed, [
    { parent: 'root', child: 'fresh', updatedAt: NOW - STORED_EDGE_TTL_MS + DAY, source: 'inbox' },
  ])
})


test('observeDiscoveredEdges: multilevel ancestry drops dev→root, keeps conflict-free edges, and replay stays quiet', () => {
  const bindings = [
    { sessionId: 'chat-root', targetChatId: 'chat-pm', status: 'active' as const },
    { sessionId: 'chat-pm', targetChatId: 'chat-dev', status: 'active' as const },
  ]
  const presentChatIds = new Set(['chat-root', 'chat-pm', 'chat-dev', 'chat-other'])
  const cleaned = observeDiscoveredEdges(
    [
      { parent: 'chat-root', child: 'chat-pm', updatedAt: NOW - 5000, source: 'inbox' },
      { parent: 'chat-pm', child: 'chat-dev', updatedAt: NOW - 4000, source: 'inbox' },
      { parent: 'chat-dev', child: 'chat-root', updatedAt: NOW - 3000, source: 'inbox' },
      { parent: 'chat-root', child: 'chat-dev', updatedAt: NOW - 2000, source: 'inbox' },
    ],
    [],
    NOW,
    { presentChatIds, bindings },
  )
  assert.equal(cleaned.changed, true)
  assert.deepEqual(
    cleaned.edges.map((edge) => `${edge.parent}>${edge.child}`).sort(),
    ['chat-pm>chat-dev', 'chat-root>chat-dev', 'chat-root>chat-pm'],
    'dev→root is dropped as pointing to an ancestor while conflict-free multilevel/transitive edges remain',
  )

  const first = observeDiscoveredEdges(
    [],
    [mail('m1', 'orca_session_id:chat-other', 'orca_session_id:chat-dev', 'handoff', '冲突父边')],
    NOW,
    { presentChatIds, bindings },
  )
  assert.equal(first.changed, false)
  assert.deepEqual(first.edges, [], 'an unrelated parent conflicts with chat-dev authoritative binding')
  const second = observeDiscoveredEdges(
    first.edges,
    [mail('m1', 'orca_session_id:chat-other', 'orca_session_id:chat-dev', 'handoff', '冲突父边')],
    NOW,
    { presentChatIds, bindings },
  )
  assert.equal(second.changed, false, 'replaying the same rejected message must stay changed=false')
})
