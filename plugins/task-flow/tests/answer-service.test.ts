import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assignDecisionsToItems,
  createAnswerService,
  parseBatchInput,
  parseSharedAnswerInput,
  validateSharedAnswers,
  type AnswerChatInfo,
  type AnswerServiceDeps,
} from '../src/answer-service.ts'
import type { OrcaCli } from '../src/orca-cli.ts'
import type { RawItem, StoredDecision } from '../src/protocol.ts'

const chatInfo: AnswerChatInfo = {
  chatId: 'chat-pm',
  title: 'PM',
  botId: 'bot-pm',
  botName: 'PM',
  closed: false,
}

function decision(overrides: Partial<StoredDecision> = {}): StoredDecision {
  return {
    decisionId: 'dec-1',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '要不要合并',
    options: [{ label: '合并' }, { label: '先观察' }],
    status: 'open',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function needsYouItem(overrides: Partial<RawItem> = {}): RawItem {
  return {
    uid: 'item-1',
    number: 7,
    title: '要不要合并',
    status: 'needs_you',
    version: 3,
    chat: { id: 'chat-pm' },
    question: {
      text: '要不要合并',
      decisions: [
        {
          question: '要不要合并',
          replies: [{ label: '合并' }, { label: '先观察' }],
        },
      ],
    },
    ...overrides,
  } as RawItem
}

test('parseSharedAnswerInput accepts 2000-char text, rejects 2001 and keeps batch validation', () => {
  const full = '补'.repeat(2000)
  const ok = parseSharedAnswerInput('chat-pm', {
    decisionId: 'dec-1',
    clientRequestId: 'req-1',
    answers: [{ questionIndex: 0, optionIndexes: [], text: ` ${full} ` }],
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.ok && ok.value.answers[0]?.text, full)

  const tooLong = parseSharedAnswerInput('chat-pm', {
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [], text: 'x'.repeat(2001) }],
  })
  assert.equal(tooLong.ok, false)

  const emoji1001 = parseSharedAnswerInput('chat-pm', {
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [], text: '😀'.repeat(1001) }],
  })
  assert.equal(emoji1001.ok, true, '1001 emoji count as 1001 code points')
  const emoji2000 = parseSharedAnswerInput('chat-pm', {
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [], text: '😀'.repeat(2000) }],
  })
  assert.equal(emoji2000.ok, true)
  assert.equal(emoji2000.ok && emoji2000.value.answers[0]?.text, '😀'.repeat(2000))
  const emoji2001 = parseSharedAnswerInput('chat-pm', {
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [], text: '😀'.repeat(2001) }],
  })
  assert.equal(emoji2001.ok, false)

  const item = parseSharedAnswerInput('chat-pm', {
    itemNumber: 7,
    itemVersion: 3,
    answers: [{ questionIndex: 0, optionIndexes: [1] }],
  })
  assert.equal(item.ok, true)
  assert.equal(item.ok && item.value.itemNumber, 7)
  assert.equal(item.ok && item.value.itemVersion, 3)

  assert.equal(parseSharedAnswerInput('', { decisionId: 'dec-1', answers: [] }).ok, false)
  assert.equal(parseSharedAnswerInput('chat-pm', { answers: [] }).ok, false)
  assert.equal(
    parseSharedAnswerInput('chat-pm', { itemNumber: 7, answers: [{ questionIndex: 0, optionIndexes: [0] }] }).ok,
    false,
    'item submissions require itemVersion',
  )
  assert.equal(
    parseSharedAnswerInput('chat-pm', {
      decisionId: 'dec-1',
      answers: [{ questionIndex: 0, optionIndexes: [0, 0] }],
    }).ok,
    false,
    'duplicate option indexes are rejected',
  )

  const batch = parseBatchInput('chat-pm', {
    clientRequestId: 'req-batch',
    entries: [
      { itemNumber: 7, itemVersion: 3, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      { itemNumber: null, itemVersion: 0, decisionId: 'dec-1', answers: [{ questionIndex: 0, optionIndexes: [1] }] },
    ],
  })
  assert.equal(batch.ok, true)
  assert.equal(batch.ok && batch.value.entries.length, 2)
  assert.equal(
    parseBatchInput('chat-pm', {
      entries: [
        { itemNumber: 7, itemVersion: 3, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { itemNumber: 7, itemVersion: 3, answers: [{ questionIndex: 0, optionIndexes: [1] }] },
      ],
    }).ok,
    false,
    'duplicate item numbers in one batch are rejected',
  )
})

test('validateSharedAnswers enforces ranges, single/multi choice and empty questions', () => {
  const single = { question: 'Q', options: [{ label: 'A' }, { label: 'B' }] }
  assert.equal(validateSharedAnswers([single], [{ questionIndex: 0, optionIndexes: [0] }]), null)
  assert.match(
    validateSharedAnswers([single], [{ questionIndex: 0, optionIndexes: [0, 1] }]) ?? '',
    /单选/,
  )
  assert.match(
    validateSharedAnswers([single], [{ questionIndex: 1, optionIndexes: [0] }]) ?? '',
    /超出范围/,
  )
  assert.match(
    validateSharedAnswers([single], [{ questionIndex: 0, optionIndexes: [9] }]) ?? '',
    /选项编号/,
  )
  const multi = { ...single, multi: true }
  assert.equal(validateSharedAnswers([multi], [{ questionIndex: 0, optionIndexes: [0, 1] }]), null)
  assert.equal(
    validateSharedAnswers([], [{ questionIndex: 0, optionIndexes: [], text: '补充' }]),
    null,
  )
  assert.match(validateSharedAnswers([], [{ questionIndex: 0, optionIndexes: [0] }]) ?? '', /没有可选项/)
})

test('assignDecisionsToItems matches one-to-one and keeps unmatched open decisions untouched', () => {
  const items = [
    needsYouItem({ uid: 'a', number: 2, title: '要不要合并' }),
    needsYouItem({ uid: 'b', number: 1, title: '要不要合并' }),
    needsYouItem({ uid: 'c', number: 3, title: '别的标题', status: 'planned' }),
  ]
  const decisions = [
    decision({ decisionId: 'd-1', ask: '要不要合并' }),
    decision({ decisionId: 'd-2', ask: '要不要合并' }),
    decision({ decisionId: 'd-3', ask: '其他问题' }),
  ]
  const assigned = assignDecisionsToItems(items, decisions)
  assert.equal(assigned.byItemNumber.get(1)?.decisionId, 'd-1')
  assert.equal(assigned.byItemNumber.get(2)?.decisionId, 'd-2')
  assert.equal(assigned.byItemNumber.has(3), false, 'non-needs-you items never receive a decision')
  assert.deepEqual(assigned.unmatched.map((entry) => entry.decisionId), ['d-3'])
})

function makeService(overrides: Partial<AnswerServiceDeps> & { send?: OrcaCli['agentSend'] } = {}) {
  const sent: { chatId: string; text: string }[] = []
  const locks = new Set<string>()
  const decisions: StoredDecision[] = [decision()]
  const items: RawItem[] = [needsYouItem()]
  let nowValue = 1_000
  const cli = {
    async agentSend(chatId: string, text: string) {
      sent.push({ chatId, text })
      if (overrides.send) return overrides.send(chatId, text)
      return { ok: true, requestId: 'req-sent', delivery: 'admitted_queued' }
    },
    async botItems() {
      return items
    },
    botItemsFailedBots() {
      return new Set<string>()
    },
  } as unknown as OrcaCli
  const deps: AnswerServiceDeps = {
    now: () => nowValue,
    getCli: () => cli,
    getDecisions: () => decisions,
    resolveSnapshot: async () => null,
    findMobileChat: (_snapshot, chatId) => (chatId === 'chat-pm' || chatId === 'orca_session_id:chat-pm' ? chatInfo : null),
    botIdForChat: () => 'bot-pm',
    sendLocks: locks,
    dedupeMs: 30_000,
    ...overrides,
  }
  const service = createAnswerService(deps)
  return {
    service,
    sent,
    locks,
    decisions,
    advance: (ms: number) => {
      nowValue += ms
    },
  }
}

test('createAnswerService submits stored decisions, caches idempotent retries and releases locks', async () => {
  const { service, sent, locks, advance } = makeService()
  const input = {
    chatId: 'chat-pm',
    itemNumber: null,
    itemVersion: 0,
    decisionId: 'dec-1',
    clientRequestId: 'req-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  }
  const first = await service.submitNeedsYouAnswer(input)
  assert.equal(first.ok, true)
  assert.equal(first.requestId, 'req-sent')
  assert.equal(first.decisionId, 'dec-1')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.chatId, 'chat-pm')
  assert.match(sent[0]?.text ?? '', /合并/)
  assert.equal(locks.size, 0)

  const retry = await service.submitNeedsYouAnswer(input)
  assert.deepEqual(retry, first)
  assert.equal(sent.length, 1, 'same clientRequestId within dedupe window is served from cache')

  advance(30_001)
  const afterWindow = await service.submitNeedsYouAnswer(input)
  assert.equal(afterWindow.ok, true)
  assert.equal(sent.length, 2, 'expired idempotency cache re-submits')
})

test('createAnswerService submits item answers with version checks and structured failures', async () => {
  const { service, sent } = makeService()
  const ok = await service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 7,
    itemVersion: 3,
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.itemNumber, 7)
  assert.equal(sent.length, 1)
  assert.match(sent[0]?.text ?? '', /合并/)

  const stale = await service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 7,
    itemVersion: 2,
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'item_changed')
  assert.equal(stale.conflict, 'item_changed')

  const missingChat = await service.submitNeedsYouAnswer({
    chatId: 'chat-other',
    itemNumber: null,
    itemVersion: 0,
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(missingChat.ok, false)
  assert.equal(missingChat.code, 'chat_not_found')
})

test('createAnswerService rejects closed chats and concurrent sends without calling the CLI', async () => {
  const { service, sent, locks } = makeService({
    findMobileChat: () => ({ ...chatInfo, closed: true }),
  })
  const closed = await service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: null,
    itemVersion: 0,
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(closed.ok, false)
  assert.equal(closed.code, 'chat_closed')

  const busy = makeService({ sendLocks: locks })
  locks.add('chat-pm')
  const inFlight = await busy.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: null,
    itemVersion: 0,
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(inFlight.ok, false)
  assert.equal(inFlight.code, 'send_in_flight')
  assert.equal(sent.length, 0)
})

test('createAnswerService maps agentSend failures to send_failed and batch submits once', async () => {
  const failed = makeService({
    send: async () => ({ ok: false, requestId: null, delivery: null, error: 'boom' }),
  })
  const outcome = await failed.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: null,
    itemVersion: 0,
    decisionId: 'dec-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.status, 502)
  assert.equal(outcome.code, 'send_failed')

  const batchService = makeService()
  const batch = await batchService.service.submitNeedsYouBatchAnswer({
    chatId: 'chat-pm',
    clientRequestId: 'batch-1',
    entries: [
      { itemNumber: 7, itemVersion: 3, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      { itemNumber: null, itemVersion: 0, decisionId: 'dec-1', answers: [{ questionIndex: 0, optionIndexes: [1] }] },
    ],
  })
  assert.equal(batch.ok, true)
  assert.equal(batch.ok && batch.sent, 2)
  assert.equal(batchService.sent.length, 1, 'batch sends one combined owner message')
  assert.equal(batchService.locks.size, 0)
})
