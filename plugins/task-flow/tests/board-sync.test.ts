import assert from 'node:assert/strict'
import { test } from 'node:test'
import { snapshotSignature, type Snapshot } from '../src/protocol.ts'
import { heartbeatNeedsReload, loadRepaintPlan, localSelectionFor } from '../src/editor/board-sync.ts'

/** A minimal snapshot-shaped object: the helpers only read the fields asserted below. */
function snapshotStub(overrides: Record<string, unknown> = {}): Snapshot {
  return {
    generatedAt: 1000,
    focus: { mode: 'none', chatId: null, botId: null, botName: null, botChatOptions: [], note: '', highlightedNodeId: null },
    tree: null,
    cards: [],
    sessions: [],
    bots: [],
    todos: [],
    orchestratorConfigured: false,
    cliError: null,
    settings: {} as Snapshot['settings'],
    statusBar: { needsConfirm: 0, blocked: 0 },
    watchdog: { enabled: true, lastScanAt: 2000, alerts: [], counts: { total: 0, critical: 0, warning: 0 } },
    warnings: [],
    ...overrides,
  } as Snapshot
}

test('snapshotSignature ignores volatile clocks but keeps business fields', () => {
  const base = snapshotStub({
    watchdog: {
      enabled: true,
      lastScanAt: 2000,
      alerts: [{ id: 'a1', subKind: 'stale_binding', title: '失效绑定', status: 'open', detectedAt: 1111 }],
      counts: { total: 1, critical: 0, warning: 1 },
    },
  })
  const later = snapshotStub({
    generatedAt: 9999,
    watchdog: {
      enabled: true,
      lastScanAt: 8888,
      alerts: [{ id: 'a1', subKind: 'stale_binding', title: '失效绑定', status: 'open', detectedAt: 9999 }],
      counts: { total: 1, critical: 0, warning: 1 },
    },
  })
  assert.equal(
    snapshotSignature(base),
    snapshotSignature(later),
    'generatedAt / lastScanAt / detectedAt jitter must not break push dedup',
  )
  const changed = snapshotStub({
    watchdog: {
      enabled: true,
      lastScanAt: 2000,
      alerts: [{ id: 'a1', subKind: 'stale_binding', title: '失效绑定', status: 'resolved', detectedAt: 1111 }],
      counts: { total: 1, critical: 0, warning: 1 },
    },
  })
  assert.notEqual(snapshotSignature(base), snapshotSignature(changed), 'a real alert state change still changes the signature')
})

test('heartbeatNeedsReload only pulls when the backend signature differs', () => {
  assert.equal(heartbeatNeedsReload({ signature: 's1' }, 's1'), false)
  assert.equal(heartbeatNeedsReload({ signature: 's2' }, 's1'), true)
  assert.equal(heartbeatNeedsReload({ signature: null }, 's1'), false)
  assert.equal(heartbeatNeedsReload(null, 's1'), false)
  assert.equal(heartbeatNeedsReload({ signature: 's1' }, null), true)
})

test('loadRepaintPlan clears a stale error bar even when the snapshot did not change', () => {
  assert.deepEqual(
    loadRepaintPlan({ changed: false, force: false, wasLoading: false, hadError: false }),
    { full: false, errorBar: false },
    'a truly identical pull repaints nothing',
  )
  assert.deepEqual(
    loadRepaintPlan({ changed: false, force: false, wasLoading: false, hadError: true }),
    { full: false, errorBar: true },
    'a successful pull over a previous failure must clear the error bar',
  )
  assert.deepEqual(loadRepaintPlan({ changed: true, force: false, wasLoading: false, hadError: false }), {
    full: true,
    errorBar: true,
  })
  assert.deepEqual(loadRepaintPlan({ changed: false, force: true, wasLoading: false, hadError: false }), {
    full: true,
    errorBar: true,
  })
  assert.deepEqual(loadRepaintPlan({ changed: false, force: false, wasLoading: true, hadError: false }), {
    full: true,
    errorBar: true,
  })
})

test('localSelectionFor returns the owning card chat and nothing for an unknown chat', () => {
  const next = snapshotStub({
    cards: [
      { cardId: 'card-a', orchestratorChatId: 'chat-a' },
      { cardId: 'card-b', orchestratorChatId: 'chat-b' },
    ],
  })
  assert.equal(localSelectionFor(next, 'chat-b'), 'chat-b')
  assert.equal(localSelectionFor(next, 'chat-z'), null)
  assert.equal(localSelectionFor(null, 'chat-a'), null)
})