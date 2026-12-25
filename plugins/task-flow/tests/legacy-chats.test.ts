import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ignoreLegacyChat,
  ignoredLegacyChatIds,
  removeLegacyChat,
  restoreLegacyChat,
  sanitizeLegacyChatStore,
  toLegacyWindows,
  upsertLegacyChat,
  type LegacyChatStore,
} from '../src/legacy-chats.ts'
import type { LegacyChatRecord } from '../src/protocol.ts'

const NOW = 1_700_000_000_000
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function record(patch: Partial<LegacyChatRecord> & { chatId: string }): LegacyChatRecord {
  return {
    chatId: patch.chatId,
    botName: 'PM',
    reasonKind: 'platform_locked',
    reasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
    source: 'cleanup',
    attempts: 3,
    lastAttemptAt: NOW - 1_000,
    quarantinedAt: NOW,
    ...patch,
  }
}

test('sanitizeLegacyChatStore drops invalid entries, fills defaults and sanitises dirty reasonText', () => {
  assert.deepEqual(sanitizeLegacyChatStore(null), {})
  assert.deepEqual(sanitizeLegacyChatStore(undefined), {})
  assert.deepEqual(sanitizeLegacyChatStore('not-a-store'), {})
  assert.deepEqual(sanitizeLegacyChatStore(42), {})

  const cleaned = sanitizeLegacyChatStore({
    'chat-good': record({
      chatId: 'chat-good',
      sessionTitle: '执行任务',
      rootCardId: 'card-root',
      ignoredAt: NOW + 5,
    }),
    'chat-key-only': {
      botName: 'PM',
      reasonKind: 'manual',
      reasonText: '该会话需人工处理',
      source: 'watchdog',
      attempts: 1,
      lastAttemptAt: NOW,
      quarantinedAt: NOW,
    },
    'chat-dirty': {
      chatId: 'chat-dirty',
      botName: '',
      reasonKind: 'made-up',
      reasonText: 'Command failed: /Applications/Orca.app/Contents/MacOS/orca ENOENT',
      source: 'bogus',
      attempts: -5,
      lastAttemptAt: 'yesterday',
      quarantinedAt: null,
    },
    'chat-empty': { chatId: '   ' },
    'chat-array': ['not', 'a', 'record'],
    'chat-string': 'not-a-record',
  })

  assert.deepEqual(Object.keys(cleaned).sort(), ['chat-dirty', 'chat-good', 'chat-key-only'])
  assert.equal(cleaned['chat-good']?.sessionTitle, '执行任务')
  assert.equal(cleaned['chat-good']?.rootCardId, 'card-root')
  assert.equal(cleaned['chat-good']?.ignoredAt, NOW + 5)
  assert.equal(cleaned['chat-key-only']?.chatId, 'chat-key-only', 'a valid map key supplies the chatId')
  assert.equal(cleaned['chat-key-only']?.source, 'watchdog')

  const dirty = cleaned['chat-dirty']
  assert.ok(dirty)
  assert.equal(dirty.botName, '未知 Bot')
  assert.equal(dirty.reasonKind, 'unknown')
  assert.equal(dirty.source, 'cleanup')
  assert.equal(dirty.attempts, 0)
  assert.equal(dirty.quarantinedAt, 0)
  assert.equal(dirty.lastAttemptAt, 0)
  assert.match(dirty.reasonText, /[\u4e00-\u9fff]/)
  assert.doesNotMatch(dirty.reasonText, /\/Applications|Command failed|ENOENT|chat-dirty/i)

  // A legacy array form is also tolerated.
  const fromArray = sanitizeLegacyChatStore([
    record({ chatId: 'chat-a' }),
    'junk',
    record({ chatId: 'chat-b', reasonKind: 'blocked', reasonText: '仍有未关闭 Item' }),
  ])
  assert.deepEqual(Object.keys(fromArray).sort(), ['chat-a', 'chat-b'])
})

test('upsertLegacyChat adds/replaces records without mutating the input store', () => {
  const empty: LegacyChatStore = {}
  const added = upsertLegacyChat(empty, record({ chatId: 'chat-a', reasonText: '系统保护：/Users/me/secret' }))
  assert.deepEqual(empty, {}, 'input store is untouched')
  assert.notEqual(added, empty)
  assert.equal(added['chat-a']?.reasonText.includes('/Users/me'), false)
  assert.match(added['chat-a']?.reasonText ?? '', /[\u4e00-\u9fff]/)

  const before = clone(added)
  const replaced = upsertLegacyChat(added, record({ chatId: 'chat-a', reasonKind: 'manual', reasonText: '该会话需人工处理' }))
  assert.deepEqual(added, before, 'existing store is not mutated by replace')
  assert.equal(replaced['chat-a']?.reasonKind, 'manual')
  assert.equal(replaced['chat-a']?.reasonText, '该会话需人工处理')
  assert.notEqual(replaced, added)
})

test('removeLegacyChat removes one entry and returns a new store', () => {
  const store: LegacyChatStore = {
    'chat-a': record({ chatId: 'chat-a' }),
    'chat-b': record({ chatId: 'chat-b' }),
  }
  const before = clone(store)
  const removed = removeLegacyChat(store, 'chat-a')
  assert.deepEqual(Object.keys(removed), ['chat-b'])
  assert.deepEqual(store, before)
  assert.notEqual(removed, store)
  // Removing an absent id is a pure no-op copy.
  const noop = removeLegacyChat(store, 'chat-missing')
  assert.deepEqual(noop, store)
  assert.notEqual(noop, store)
})

test('ignoreLegacyChat and restoreLegacyChat toggle ignoredAt purely', () => {
  const store: LegacyChatStore = { 'chat-a': record({ chatId: 'chat-a' }) }
  const before = clone(store)
  const ignored = ignoreLegacyChat(store, 'chat-a', NOW + 10)
  assert.equal(ignored['chat-a']?.ignoredAt, NOW + 10)
  assert.deepEqual(store, before, 'ignore never mutates the input')
  assert.notEqual(ignored, store)

  const restored = restoreLegacyChat(ignored, 'chat-a')
  assert.equal(restored['chat-a']?.ignoredAt, undefined)
  assert.equal('ignoredAt' in (restored['chat-a'] ?? {}), false)
  assert.equal(ignored['chat-a']?.ignoredAt, NOW + 10, 'restore never mutates the input')
  assert.equal(restored['chat-a']?.chatId, 'chat-a')
  assert.equal(restored['chat-a']?.reasonText, store['chat-a']?.reasonText)

  // Absent ids are pure no-op copies.
  assert.deepEqual(ignoreLegacyChat(store, 'chat-missing', NOW), store)
  assert.deepEqual(restoreLegacyChat(store, 'chat-missing'), store)
})

test('toLegacyWindows projects the minimal display fields', () => {
  const store: LegacyChatStore = {
    'chat-a': record({
      chatId: 'chat-a',
      sessionTitle: '执行任务',
      rootCardId: 'card-root',
      ignoredAt: NOW + 1,
    }),
    'chat-b': record({
      chatId: 'chat-b',
      botName: 'Other',
      reasonKind: 'manual',
      reasonText: '该会话需人工处理',
      source: 'watchdog',
      quarantinedAt: NOW - 500,
    }),
  }
  const before = clone(store)
  const windows = toLegacyWindows(store)
  assert.deepEqual(store, before, 'projection never mutates the input')
  assert.deepEqual(
    windows.map((item) => item.chatId),
    ['chat-a', 'chat-b'],
  )
  assert.deepEqual(windows[0], {
    chatId: 'chat-a',
    botName: 'PM',
    sessionTitle: '执行任务',
    reasonKind: 'platform_locked',
    reasonText: store['chat-a']?.reasonText,
    rootCardId: 'card-root',
    source: 'cleanup',
    detectedAt: NOW,
    ignored: true,
  })
  assert.deepEqual(windows[1], {
    chatId: 'chat-b',
    botName: 'Other',
    reasonKind: 'manual',
    reasonText: '该会话需人工处理',
    source: 'watchdog',
    detectedAt: NOW - 500,
    ignored: false,
  })
  assert.equal('attempts' in (windows[0] ?? {}), false)
  assert.equal('quarantinedAt' in (windows[0] ?? {}), false)
  assert.equal('lastAttemptAt' in (windows[0] ?? {}), false)
  assert.equal('ignoredAt' in (windows[0] ?? {}), false)
})

test('ignoredLegacyChatIds lists only currently ignored chat ids in store order', () => {
  const store: LegacyChatStore = {
    'chat-a': record({ chatId: 'chat-a' }),
    'chat-b': record({ chatId: 'chat-b', ignoredAt: NOW }),
    'chat-c': record({ chatId: 'chat-c', ignoredAt: NOW + 10 }),
  }
  assert.deepEqual(ignoredLegacyChatIds(store), ['chat-b', 'chat-c'])
  const ignored = ignoreLegacyChat(store, 'chat-a', NOW + 20)
  assert.deepEqual(ignoredLegacyChatIds(ignored), ['chat-a', 'chat-b', 'chat-c'])
  const restored = restoreLegacyChat(ignored, 'chat-b')
  assert.deepEqual(ignoredLegacyChatIds(restored), ['chat-a', 'chat-c'])
  assert.deepEqual(ignoredLegacyChatIds({}), [])
})

test('legacy chat botId is optional: preserved when present, projected to the item, absent on old records', () => {
  const store: LegacyChatStore = {
    'chat-with-bot': record({ chatId: 'chat-with-bot', botId: 'bot-pm' }),
    'chat-old': record({ chatId: 'chat-old' }),
  }
  const cleaned = sanitizeLegacyChatStore(store)
  assert.equal(cleaned['chat-with-bot']?.botId, 'bot-pm', 'sanitisation keeps a real botId')
  assert.equal('botId' in (cleaned['chat-old'] ?? {}), false, 'a record written before v0.10.1 has no botId')

  const windows = toLegacyWindows(store)
  assert.equal(windows.find((item) => item.chatId === 'chat-with-bot')?.botId, 'bot-pm')
  assert.equal(
    'botId' in (windows.find((item) => item.chatId === 'chat-old') ?? {}),
    false,
    'an unknown bot stays absent instead of a fabricated empty string',
  )

  // A blank/whitespace botId is dropped, never persisted as a bogus owner.
  const dirty = sanitizeLegacyChatStore({ 'chat-dirty-bot': record({ chatId: 'chat-dirty-bot', botId: '   ' }) })
  assert.equal('botId' in (dirty['chat-dirty-bot'] ?? {}), false)
})
