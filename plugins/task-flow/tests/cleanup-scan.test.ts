import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agentIsRunningOrWaiting,
  buildReadiness,
  openItemSummary,
  unreadCountFromInbox,
} from '../src/cleanup-scan.ts'
import type { RawInboxMessage, RawItem } from '../src/protocol.ts'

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
