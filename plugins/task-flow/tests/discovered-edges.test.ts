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
  assert.deepEqual(result.edges, [{ parent: 'orch', child: 'pm', updatedAt: NOW, source: 'inbox' }])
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
  assert.deepEqual(result.edges, [{ parent: 'orch', child: 'pm', updatedAt: NOW, source: 'inbox' }])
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
