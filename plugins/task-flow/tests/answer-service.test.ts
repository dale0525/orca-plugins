import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assignDecisionsToItems,
  batchIdempotencyKey,
  createAnswerService,
  parseBatchInput,
  parseSharedAnswerInput,
  validateSharedAnswers,
  type AnswerChatInfo,
  type AnswerServiceDeps,
} from '../src/answer-service.ts'
import type { OrcaCli } from '../src/orca-cli.ts'
import { buildOwnerAnswerMessage } from '../src/mobile-chat.ts'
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

function makeService(
  overrides: Partial<AnswerServiceDeps> & {
    send?: OrcaCli['agentSend']
    decisions?: StoredDecision[]
    items?: RawItem[]
  } = {},
) {
  const { send: sendOverride, decisions: decisionsOverride, items: itemsOverride, ...depsOverrides } = overrides
  const sent: { chatId: string; text: string }[] = []
  const locks = new Set<string>()
  const decisions: StoredDecision[] = decisionsOverride ?? [decision()]
  const items: RawItem[] = itemsOverride ?? [needsYouItem()]
  let nowValue = 1_000
  const cli = {
    async agentSend(chatId: string, text: string) {
      sent.push({ chatId, text })
      if (sendOverride) return sendOverride(chatId, text)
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
    ...depsOverrides,
  }
  const service = createAnswerService(deps)
  return {
    service,
    sent,
    locks,
    decisions,
    items,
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


test('assignDecisionsToItems matches all sub-questions by normalized prompt+option sets regardless of order', () => {
  const item = needsYouItem({
    uid: 'multi-item',
    number: 5,
    title: '合并发布',
    question: {
      text: '请逐题确认',
      decisions: [
        { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持（推荐）' }] },
        { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
        { question: '是否归档？', options: [{ label: '归档' }, { label: '不归档' }] },
      ],
    },
  })
  const decisions = [
    decision({
      decisionId: 'd-q2',
      ask: '是否归档？',
      options: [{ label: '不归档' }, { label: '归档（推荐）' }],
      createdAt: 1,
    }),
    decision({
      decisionId: 'd-q1',
      ask: '通知渠道？',
      options: [{ label: '短信' }, { label: '邮件 (recommended)' }],
      createdAt: 2,
    }),
    decision({
      decisionId: 'd-q0',
      ask: '是否灰度？',
      options: [{ label: '保持' }, { label: '切换' }],
      createdAt: 3,
    }),
    decision({
      decisionId: 'd-unmatched',
      ask: '别的',
      options: [{ label: 'x' }],
      createdAt: 4,
    }),
  ]
  const assigned = assignDecisionsToItems([item], decisions)
  assert.deepEqual(assigned.slotsByItemNumber.get(5)?.map((slot) => slot.questionIndex), [0, 1, 2])
  assert.deepEqual(
    assigned.slotsByItemNumber.get(5)?.map((slot) => slot.decision.decisionId),
    ['d-q0', 'd-q1', 'd-q2'],
  )
  assert.deepEqual(
    assigned.byItemNumberAll.get(5)?.map((entry) => entry.decisionId),
    ['d-q0', 'd-q1', 'd-q2'],
  )
  assert.equal(assigned.byItemNumber.get(5)?.decisionId, 'd-q0')
  assert.deepEqual(assigned.unmatched.map((entry) => entry.decisionId), ['d-unmatched'])
})

test('assignDecisionsToItems handles partial coverage, title/question fallbacks and unique ownership', () => {
  const items: RawItem[] = [
    needsYouItem({
      uid: 'i2',
      number: 2,
      title: '单题标题',
      question: { text: '单题问题', decisions: [{ question: '选A？', options: [{ label: 'A' }] }] },
    }),
    needsYouItem({
      uid: 'i1',
      number: 1,
      title: '合并卡',
      question: {
        text: '多个问题',
        decisions: [
          { question: '是否灰度？', options: [{ label: '是' }, { label: '否' }] },
          { question: '未匹配的问题？', options: [{ label: '甲' }, { label: '乙' }] },
        ],
      },
    }),
    needsYouItem({
      uid: 'i3',
      number: 3,
      title: '标题兜底',
      question: { text: '标题兜底问题', decisions: [{ question: '不同？', options: [{ label: 'X' }] }] },
    }),
    needsYouItem({
      uid: 'i4',
      number: 4,
      title: '无子题文案',
      question: { text: '无子题文案', decisions: [] },
    }),
    needsYouItem({
      uid: 'i6',
      number: 6,
      title: '无子题文案',
      question: { text: '无子题文案', decisions: [] },
    }),
  ]
  const decisions = [
    decision({ decisionId: 'd-gray', ask: '是否灰度？', options: [{ label: '否' }, { label: '是' }], createdAt: 10 }),
    decision({ decisionId: 'd-single', ask: '单题标题', options: [{ label: 'Z' }], createdAt: 11 }),
    decision({ decisionId: 'd-title', ask: '标题兜底问题', options: [{ label: 'Z' }], createdAt: 12 }),
    decision({ decisionId: 'd-nosub', ask: '无子题文案', options: [{ label: 'Z' }], createdAt: 13 }),
    decision({ decisionId: 'd-orphan', ask: '无人认领', options: [{ label: 'Z' }], createdAt: 14 }),
  ]
  const assigned = assignDecisionsToItems(items, decisions)
  assert.deepEqual(assigned.slotsByItemNumber.get(1), [{ questionIndex: 0, decision: decisions[0] }])
  assert.deepEqual(assigned.slotsByItemNumber.get(2), [{ questionIndex: 0, decision: decisions[1] }])
  assert.deepEqual(assigned.slotsByItemNumber.get(3), [{ questionIndex: 0, decision: decisions[2] }])
  assert.deepEqual(assigned.slotsByItemNumber.get(4), [{ questionIndex: -1, decision: decisions[3] }])
  assert.equal(assigned.slotsByItemNumber.has(6), false, 'a second identical item cannot reuse the decision')
  assert.equal(assigned.byItemNumber.get(4)?.decisionId, 'd-nosub')
  assert.deepEqual(assigned.unmatched.map((entry) => entry.decisionId), ['d-orphan'])
})

test('assignDecisionsToItems supports a 2+1 mixed item (two matched sub-questions, one left unmatched)', () => {
  const item = needsYouItem({
    uid: 'mixed-2-1',
    number: 3,
    title: '三题混合卡',
    question: {
      text: '请逐题确认',
      decisions: [
        { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] },
        { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
        { question: '是否归档？', options: [{ label: '归档' }, { label: '不归档' }] },
      ],
    },
  })
  const decisions = [
    decision({ decisionId: 'm-q0', ask: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }], createdAt: 1 }),
    decision({ decisionId: 'm-q1', ask: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }], createdAt: 2 }),
    decision({ decisionId: 'm-orphan', ask: '别的问题', options: [{ label: 'X' }], createdAt: 3 }),
  ]
  const assigned = assignDecisionsToItems([item], decisions)
  assert.deepEqual(assigned.slotsByItemNumber.get(3)?.map((slot) => slot.questionIndex), [0, 1])
  assert.deepEqual(assigned.byItemNumberAll.get(3)?.map((entry) => entry.decisionId), ['m-q0', 'm-q1'])
  assert.equal(assigned.byItemNumber.get(3)?.decisionId, 'm-q0')
  assert.deepEqual(assigned.unmatched.map((entry) => entry.decisionId), ['m-orphan'])
})

test('parseSharedAnswerInput/ParsedBatchInput validate decisionIds and normalize batch idempotency keys', () => {
  const ok = parseSharedAnswerInput('chat-pm', {
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: [' d-b ', 'd-a', 'd-b'],
    answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'd-a' }],
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.ok && ok.value.decisionIds, ['d-b', 'd-a'])
  assert.equal(ok.ok && ok.value.answers[0]?.decisionId, 'd-a')

  assert.equal(parseSharedAnswerInput('chat-pm', { itemNumber: 5, itemVersion: 2, decisionIds: [], answers: [{ questionIndex: 0, optionIndexes: [0] }] }).ok, false)
  assert.equal(parseSharedAnswerInput('chat-pm', { itemNumber: 5, itemVersion: 2, decisionIds: ['', 'd-a'], answers: [{ questionIndex: 0, optionIndexes: [0] }] }).ok, false)
  assert.equal(parseSharedAnswerInput('chat-pm', { itemNumber: 5, itemVersion: 2, decisionId: 'd-x', decisionIds: ['d-a', 'd-b'], answers: [{ questionIndex: 0, optionIndexes: [0] }] }).ok, false)
  const consistent = parseSharedAnswerInput('chat-pm', {
    itemNumber: 5,
    itemVersion: 2,
    decisionId: 'd-a',
    decisionIds: ['d-b', 'd-a'],
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(consistent.ok, true)

  const batchOne = parseBatchInput('chat-pm', {
    clientRequestId: 'r-multi',
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d-b', 'd-a'],
        answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'd-a' }],
      },
    ],
  })
  const batchTwo = parseBatchInput('chat-pm', {
    clientRequestId: 'r-multi',
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d-a', 'd-b'],
        answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'd-a' }],
      },
    ],
  })
  assert.equal(batchOne.ok && batchTwo.ok, true)
  if (batchOne.ok && batchTwo.ok) {
    assert.equal(batchIdempotencyKey(batchOne.value), batchIdempotencyKey(batchTwo.value))
  }
  assert.equal(
    parseBatchInput('chat-pm', {
      entries: [
        { decisionId: 'd-a', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { itemNumber: 5, itemVersion: 2, decisionIds: ['d-a', 'd-b'], answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    }).ok,
    false,
    'duplicate decision ids across entries are rejected even when one uses decisionIds[]',
  )
})

test('submitNeedsYouAnswer multi-decision: mixed state, skipped closed, all-closed and idempotency', async () => {
  const items: RawItem[] = [
    needsYouItem({
      uid: 'multi-5',
      number: 5,
      version: 2,
      title: '合并拍板',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] },
          { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
        ],
      },
    }),
    needsYouItem({
      uid: 'other-6',
      number: 6,
      version: 1,
      title: '别的卡',
      question: { text: '别的', decisions: [{ question: '别的？', options: [{ label: 'A' }] }] },
    }),
  ]
  const d0 = decision({ decisionId: 'd0', ask: '是否灰度？', options: [{ label: '保持' }, { label: '切换' }], createdAt: 1 })
  const d1 = decision({ decisionId: 'd1', ask: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }], createdAt: 2 })
  const dOther = decision({ decisionId: 'd-other', ask: '别的？', options: [{ label: 'A' }], createdAt: 3 })
  const svc = makeService({ items, decisions: [d1, d0, dOther] })
  const parsed = parseSharedAnswerInput('chat-pm', {
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d1', 'd0'],
    clientRequestId: 'multi-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [1] }],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const first = await svc.service.submitNeedsYouAnswer(parsed.value)
  assert.equal(first.ok, true)
  assert.deepEqual(first.decisionIds, ['d0', 'd1'])
  assert.equal(svc.sent.length, 1)
  const message = svc.sent[0]!.text
  assert.match(message, /decisionIds: d0,d1/)
  assert.equal(message.includes('decisionId: d0'), false)
  const payload = JSON.parse(/```json\n(.+)\n```/.exec(message)![1]!) as {
    decisionIds: string[]
    answers: { questionIndex: number; decisionId?: string }[]
  }
  assert.deepEqual(payload.decisionIds, ['d0', 'd1'])
  assert.equal(payload.answers.find((answer) => answer.questionIndex === 0)?.decisionId, 'd0')
  assert.equal(payload.answers.find((answer) => answer.questionIndex === 1)?.decisionId, 'd1')

  const reversed = parseSharedAnswerInput('chat-pm', {
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1'],
    clientRequestId: 'multi-1',
    answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [1] }],
  })
  assert.equal(reversed.ok, true)
  if (reversed.ok) {
    const cached = await svc.service.submitNeedsYouAnswer(reversed.value)
    assert.equal(cached.ok, true)
    assert.equal(svc.sent.length, 1, 'normalized ascending decisionIds make the idempotency key order-independent')
  }

  d0.status = 'resolved'
  const partial = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1'],
    clientRequestId: 'multi-2',
    now: false,
    answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [1] }],
  })
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.decisionIds, ['d1'])
  assert.deepEqual(partial.skippedClosedDecisionIds, ['d0'])
  assert.equal(svc.sent.length, 2)
  const partialMessage = svc.sent[1]!.text
  assert.match(partialMessage, /decisionIds: d1/)
  assert.match(partialMessage, /已提前关闭（无需重复结算）：d0/)
  const partialPayload = JSON.parse(/```json\n(.+)\n```/.exec(partialMessage)![1]!) as {
    skippedClosedDecisionIds?: string[]
    answers: { questionIndex: number; decisionId?: string }[]
  }
  assert.deepEqual(partialPayload.skippedClosedDecisionIds, ['d0'])
  assert.equal(partialPayload.answers.find((answer) => answer.questionIndex === 0)?.decisionId, undefined)
  assert.equal(partialPayload.answers.find((answer) => answer.questionIndex === 1)?.decisionId, 'd1')

  d1.status = 'dismissed'
  const allClosed = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1'],
    clientRequestId: 'multi-3',
    now: false,
    answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [1] }],
  })
  assert.equal(allClosed.ok, true)
  assert.equal(allClosed.decisionIds, undefined)
  assert.deepEqual(allClosed.skippedClosedDecisionIds, ['d0', 'd1'])
  assert.equal(svc.sent.length, 3)
  assert.equal(/\ndecisionIds:/.test(svc.sent[2]!.text), false)
  assert.match(svc.sent[2]!.text, /已提前关闭（无需重复结算）：d0, d1/)

  const missing = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d1', 'd-ghost'],
    now: false,
    answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [1] }],
  })
  assert.equal(missing.ok, false)
  assert.equal(missing.status, 404)
  assert.equal(missing.code, 'decision_not_found')
  assert.equal(svc.sent.length, 3, 'a never-existing decision is not silently skipped')
})

test('submitNeedsYouAnswer multi-decision rejects cross-item ids and keeps single-decision closed 409', async () => {
  const items = [
    needsYouItem({
      uid: 'multi-5',
      number: 5,
      version: 2,
      title: '合并拍板',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] },
          { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
        ],
      },
    }),
    needsYouItem({
      uid: 'other-6',
      number: 6,
      version: 1,
      title: '别的卡',
      question: { text: '别的', decisions: [{ question: '别的？', options: [{ label: 'A' }] }] },
    }),
  ]
  const d0 = decision({ decisionId: 'd0', ask: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }], createdAt: 1 })
  const d1 = decision({ decisionId: 'd1', ask: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }], createdAt: 2 })
  const dOther = decision({ decisionId: 'd-other', ask: '别的？', options: [{ label: 'A' }], createdAt: 3 })
  const svc = makeService({ items, decisions: [d0, d1, dOther] })
  const mixed = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd-other'],
    now: false,
    answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [0] }],
  })
  assert.equal(mixed.ok, false)
  assert.equal(mixed.status, 409)
  assert.equal(mixed.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 0)

  const parsedMixedBatch = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d0', 'd-other'],
        answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [0] }],
      },
    ],
  })
  assert.equal(parsedMixedBatch.ok, true)
  if (parsedMixedBatch.ok) {
    const outcome = await svc.service.submitNeedsYouBatchAnswer(parsedMixedBatch.value)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 409)
    assert.equal(outcome.code, 'batch_conflict')
    if (!outcome.ok) assert.equal(outcome.conflicts?.[0]?.code, 'invalid_entry')
  }
  assert.equal(svc.sent.length, 0)

  d0.status = 'resolved'
  const closedSingle = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionId: 'd0',
    now: false,
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal(closedSingle.ok, false)
  assert.equal(closedSingle.status, 409)
  assert.equal(closedSingle.code, 'decision_closed')
  assert.equal(closedSingle.conflict, 'decision_closed')
  assert.equal(svc.sent.length, 0)
})

test('submitNeedsYouBatchAnswer tolerates early-closed decisions inside a multi-decision entry', async () => {
  const items = [
    needsYouItem({
      uid: 'multi-5',
      number: 5,
      version: 2,
      title: '合并拍板',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] },
          { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
        ],
      },
    }),
  ]
  const d0 = decision({ decisionId: 'd0', ask: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }], createdAt: 1 })
  const d1 = decision({ decisionId: 'd1', ask: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }], createdAt: 2 })
  const svc = makeService({ items, decisions: [d0, d1] })
  d1.status = 'resolved'
  const parsed = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d0', 'd1'],
        answers: [{ questionIndex: 0, optionIndexes: [0] }, { questionIndex: 1, optionIndexes: [0] }],
      },
    ],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const outcome = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(outcome.ok, true)
  assert.equal(svc.sent.length, 1)
  const message = svc.sent[0]!.text
  assert.match(message, /decisionIds: d0/)
  assert.match(message, /已提前关闭（无需重复结算）：d1/)
  const payload = JSON.parse(/```json\n(.+)\n```/.exec(message)![1]!) as {
    decisionIds: string[]
    skippedClosedDecisionIds?: string[]
    answers: { decisionId?: string }[]
  }
  assert.deepEqual(payload.decisionIds, ['d0'])
  assert.deepEqual(payload.skippedClosedDecisionIds, ['d1'])
  assert.equal(payload.answers[0]?.decisionId, 'd0')
  assert.equal(payload.answers[1]?.decisionId, undefined)
})

test('#83 R3: early-closed sibling rebuilds original slots so swapping open slots is rejected', async () => {
  const items = [
    needsYouItem({
      uid: 'r3-5',
      number: 5,
      version: 2,
      title: '合并拍板',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否继续？', options: [{ label: '继续' }, { label: '停止' }] },
          { question: '是否继续？', options: [{ label: '继续' }, { label: '停止' }] },
          { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
        ],
      },
    }),
  ]
  const d0 = decision({ decisionId: 'd0', ask: '是否继续？', options: [{ label: '继续' }, { label: '停止' }], createdAt: 1 })
  const d1 = decision({ decisionId: 'd1', ask: '是否继续？', options: [{ label: '继续' }, { label: '停止' }], createdAt: 2 })
  const d2 = decision({
    decisionId: 'd2',
    ask: '通知渠道？',
    options: [{ label: '邮件' }, { label: '短信' }],
    createdAt: 3,
    status: 'resolved',
  })
  const svc = makeService({ items, decisions: [d0, d1, d2] })

  const swapped = parseSharedAnswerInput('chat-pm', {
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1', 'd2'],
    answers: [
      { questionIndex: 0, optionIndexes: [0], decisionId: 'd1' },
      { questionIndex: 1, optionIndexes: [0], decisionId: 'd0' },
      { questionIndex: 2, optionIndexes: [0], decisionId: 'd2' },
    ],
  })
  assert.equal(swapped.ok, true)
  if (!swapped.ok) return
  const swappedSingle = await svc.service.submitNeedsYouAnswer(swapped.value)
  assert.equal(swappedSingle.ok, false)
  assert.equal(swappedSingle.status, 409)
  assert.equal(swappedSingle.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 0)

  const swappedBatch = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d0', 'd1', 'd2'],
        answers: swapped.value.answers,
      },
    ],
  })
  assert.equal(swappedBatch.ok, true)
  if (swappedBatch.ok) {
    const outcome = await svc.service.submitNeedsYouBatchAnswer(swappedBatch.value)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 409)
    assert.equal(outcome.code, 'batch_conflict')
    if (!outcome.ok) assert.equal(outcome.conflicts?.[0]?.code, 'invalid_entry')
  }
  assert.equal(svc.sent.length, 0)

  const ordered = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1', 'd2'],
    now: false,
    answers: [
      { questionIndex: 0, optionIndexes: [0], decisionId: 'd0' },
      { questionIndex: 1, optionIndexes: [1], decisionId: 'd1' },
      { questionIndex: 2, optionIndexes: [0], decisionId: 'd2' },
    ],
  })
  assert.equal(ordered.ok, true)
  assert.deepEqual(ordered.decisionIds, ['d0', 'd1'])
  assert.deepEqual(ordered.skippedClosedDecisionIds, ['d2'])
  assert.equal(svc.sent.length, 1)
  const orderedPayload = JSON.parse(/```json\n(.+)\n```/.exec(svc.sent[0]!.text)![1]!) as {
    answers: { questionIndex: number; decisionId?: string; optionIndexes: number[] }[]
  }
  assert.equal(orderedPayload.answers.find((answer) => answer.questionIndex === 0)?.decisionId, 'd0')
  assert.equal(orderedPayload.answers.find((answer) => answer.questionIndex === 1)?.decisionId, 'd1')
  assert.deepEqual(orderedPayload.answers.find((answer) => answer.questionIndex === 1)?.optionIndexes, [1])
})

test('#83 R3: early-closed Q0 slot keeps its original binding and still lets open Q1 answer pass', async () => {
  const items = [
    needsYouItem({
      uid: 'r3-q0',
      number: 8,
      version: 1,
      title: '继续拍板',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否继续？', options: [{ label: '继续' }, { label: '停止' }] },
          { question: '是否继续？', options: [{ label: '继续' }, { label: '停止' }] },
        ],
      },
    }),
  ]
  const d0 = decision({
    decisionId: 'd0',
    ask: '是否继续？',
    options: [{ label: '继续' }, { label: '停止' }],
    createdAt: 1,
    status: 'resolved',
  })
  const d1 = decision({
    decisionId: 'd1',
    ask: '是否继续？',
    options: [{ label: '继续' }, { label: '停止' }],
    createdAt: 2,
  })
  const svc = makeService({ items, decisions: [d0, d1] })
  const outcome = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 8,
    itemVersion: 1,
    decisionIds: ['d0', 'd1'],
    now: false,
    answers: [
      { questionIndex: 0, optionIndexes: [0], decisionId: 'd0' },
      { questionIndex: 1, optionIndexes: [1], decisionId: 'd1' },
    ],
  })
  assert.equal(outcome.ok, true)
  assert.deepEqual(outcome.decisionIds, ['d1'])
  assert.deepEqual(outcome.skippedClosedDecisionIds, ['d0'])
  assert.equal(svc.sent.length, 1)
  const payload = JSON.parse(/```json\n(.+)\n```/.exec(svc.sent[0]!.text)![1]!) as {
    decisionIds: string[]
    skippedClosedDecisionIds?: string[]
    answers: { questionIndex: number; decisionId?: string; optionIndexes: number[] }[]
  }
  assert.deepEqual(payload.decisionIds, ['d1'])
  assert.deepEqual(payload.skippedClosedDecisionIds, ['d0'])
  const q1 = payload.answers.find((answer) => answer.questionIndex === 1)
  assert.equal(q1?.decisionId, 'd1')
  assert.deepEqual(q1?.optionIndexes, [1])
})

test('R1 P1-1: per-answer decisionId requires validated top-level binding and matching bound slot', async () => {
  assert.equal(
    parseSharedAnswerInput('chat-pm', {
      itemNumber: 5,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'forged' }],
    }).ok,
    false,
    'per-answer decisionId without top-level binding is rejected',
  )
  for (const bad of ['', 'e'.repeat(129), 123]) {
    assert.equal(
      parseSharedAnswerInput('chat-pm', {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d0', 'd1'],
        answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: bad }],
      }).ok,
      false,
      `invalid answer decisionId ${String(bad)}`,
    )
  }
  assert.equal(
    parseSharedAnswerInput('chat-pm', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['d0', 'd1'],
      answers: [
        { questionIndex: 0, optionIndexes: [0], decisionId: 'd0' },
        { questionIndex: 1, optionIndexes: [0], decisionId: 'd0' },
      ],
    }).ok,
    false,
    'duplicate per-answer decisionId inside an entry is rejected',
  )
  assert.equal(
    parseSharedAnswerInput('chat-pm', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['d0', 'd1'],
      answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'forged' }],
    }).ok,
    false,
  )
  assert.equal(
    parseBatchInput('chat-pm', {
      entries: [
        {
          itemNumber: 5,
          itemVersion: 2,
          decisionIds: ['d0', 'd1'],
          answers: [
            { questionIndex: 0, optionIndexes: [0], decisionId: 'd0' },
            { questionIndex: 1, optionIndexes: [0], decisionId: 'd1' },
          ],
        },
        {
          itemNumber: 6,
          itemVersion: 1,
          decisionIds: ['d2', 'd3'],
          answers: [
            { questionIndex: 0, optionIndexes: [0], decisionId: 'd2' },
            { questionIndex: 1, optionIndexes: [0], decisionId: 'd2' },
          ],
        },
      ],
    }).ok,
    false,
    'cross-entry duplicate per-answer decisionId is rejected',
  )

  const items = [
    needsYouItem({
      number: 5,
      version: 2,
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '题A', options: [{ label: 'A1' }, { label: 'A2' }] },
          { question: '题B', options: [{ label: 'B1' }, { label: 'B2' }] },
        ],
      },
    }),
  ]
  const d0 = decision({ decisionId: 'd0', ask: '题A', options: [{ label: 'A1' }, { label: 'A2' }], createdAt: 1 })
  const d1 = decision({ decisionId: 'd1', ask: '题B', options: [{ label: 'B1' }, { label: 'B2' }], createdAt: 2 })
  const svc = makeService({ items, decisions: [d0, d1] })
  const forged = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1'],
    now: false,
    answers: [
      { questionIndex: 0, optionIndexes: [0], decisionId: 'forged' },
      { questionIndex: 1, optionIndexes: [0], decisionId: 'd1' },
    ],
  })
  assert.equal(forged.ok, false)
  assert.equal(forged.status, 400)
  assert.equal(forged.code, 'invalid_answers')
  assert.equal(svc.sent.length, 0)

  const wrongSlot = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1'],
    now: false,
    answers: [
      { questionIndex: 0, optionIndexes: [0], decisionId: 'd1' },
      { questionIndex: 1, optionIndexes: [0], decisionId: 'd0' },
    ],
  })
  assert.equal(wrongSlot.ok, false)
  assert.equal(wrongSlot.status, 409)
  assert.equal(wrongSlot.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 0)

  const batch = await svc.service.submitNeedsYouBatchAnswer({
    chatId: 'chat-pm',
    now: false,
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d0', 'd1'],
        answers: [
          { questionIndex: 0, optionIndexes: [0], decisionId: 'forged' },
          { questionIndex: 1, optionIndexes: [0], decisionId: 'd1' },
        ],
      },
    ],
  })
  assert.equal(batch.ok, false)
  assert.equal(batch.status, 409)
  assert.equal(batch.code, 'batch_conflict')
  if (!batch.ok) {
    assert.equal(batch.conflicts?.[0]?.code, 'invalid_entry')
  }
  assert.equal(svc.sent.length, 0)
})

test('R1 P1-2 + P2-5: single and batch binding validation requires full open coverage and allows closed skipped superset', async () => {
  const items = [
    needsYouItem({
      uid: 'three-5',
      number: 5,
      version: 2,
      title: '三题卡',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '题A', options: [{ label: 'A1' }, { label: 'A2' }] },
          { question: '题B', options: [{ label: 'B1' }, { label: 'B2' }] },
          { question: '题C', options: [{ label: 'C1' }, { label: 'C2' }] },
        ],
      },
    }),
  ]
  const dA = decision({ decisionId: 'dA', ask: '题A', options: [{ label: 'A1' }, { label: 'A2' }], createdAt: 1 })
  const dB = decision({ decisionId: 'dB', ask: '题B', options: [{ label: 'B1' }, { label: 'B2' }], createdAt: 2 })
  const dC = decision({ decisionId: 'dC', ask: '题C', options: [{ label: 'C1' }, { label: 'C2' }], createdAt: 3 })
  const fullAnswers = [
    { questionIndex: 0, optionIndexes: [0] },
    { questionIndex: 1, optionIndexes: [0] },
    { questionIndex: 2, optionIndexes: [0] },
  ]
  const svc = makeService({ items, decisions: [dA, dB, dC] })
  const missingSubset = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['dA', 'dB'],
    now: false,
    answers: fullAnswers,
  })
  assert.equal(missingSubset.ok, false)
  assert.equal(missingSubset.status, 409)
  assert.equal(missingSubset.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 0)

  const missingSingle = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionId: 'dA',
    now: false,
    answers: fullAnswers,
  })
  assert.equal(missingSingle.ok, false)
  assert.equal(missingSingle.status, 409)
  assert.equal(missingSingle.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 0)

  const batchMissing = await svc.service.submitNeedsYouBatchAnswer({
    chatId: 'chat-pm',
    now: false,
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['dA', 'dB'],
        answers: fullAnswers,
      },
    ],
  })
  assert.equal(batchMissing.ok, false)
  assert.equal(batchMissing.status, 409)
  assert.equal(batchMissing.code, 'batch_conflict')
  if (!batchMissing.ok) {
    assert.equal(batchMissing.conflicts?.[0]?.code, 'invalid_entry')
    assert.match(batchMissing.conflicts?.[0]?.message ?? '', /未覆盖|刷新/)
  }

  dA.status = 'resolved'
  const supersetWithClosed = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['dA', 'dB', 'dC'],
    now: false,
    answers: fullAnswers,
  })
  assert.equal(supersetWithClosed.ok, true)
  assert.deepEqual(supersetWithClosed.decisionIds, ['dB', 'dC'])
  assert.deepEqual(supersetWithClosed.skippedClosedDecisionIds, ['dA'])
  assert.equal(svc.sent.length, 1)

  const missingAfterClosed = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['dB'],
    now: false,
    answers: fullAnswers,
  })
  assert.equal(missingAfterClosed.ok, false)
  assert.equal(missingAfterClosed.status, 409)
  assert.equal(missingAfterClosed.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 1)

  const batchMissingAfterClosed = await svc.service.submitNeedsYouBatchAnswer({
    chatId: 'chat-pm',
    now: false,
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['dB'],
        answers: fullAnswers,
      },
    ],
  })
  assert.equal(batchMissingAfterClosed.ok, false)
  assert.equal(batchMissingAfterClosed.status, 409)
  if (!batchMissingAfterClosed.ok) {
    assert.equal(batchMissingAfterClosed.conflicts?.[0]?.code, 'invalid_entry')
  }
  assert.equal(svc.sent.length, 1)
})

test('R1 P1-3: multi-decision entries require a valid answer for every open bound sub-question', async () => {
  const items = [
    needsYouItem({
      uid: 'multi-5',
      number: 5,
      version: 2,
      title: '两题卡',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '题A', options: [{ label: 'A1' }, { label: 'A2' }] },
          { question: '题B', options: [{ label: 'B1' }, { label: 'B2' }] },
        ],
      },
    }),
  ]
  const d0 = decision({ decisionId: 'd0', ask: '题A', options: [{ label: 'A1' }, { label: 'A2' }], createdAt: 1 })
  const d1 = decision({ decisionId: 'd1', ask: '题B', options: [{ label: 'B1' }, { label: 'B2' }], createdAt: 2 })
  const svc = makeService({ items, decisions: [d0, d1] })
  const partialAnswers = [{ questionIndex: 0, optionIndexes: [0] }]
  const singlePartial = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['d0', 'd1'],
    now: false,
    answers: partialAnswers,
  })
  assert.equal(singlePartial.ok, false)
  assert.equal(singlePartial.status, 400)
  assert.equal(singlePartial.code, 'invalid_answers')
  assert.match(singlePartial.error ?? '', /请先完成全部待拍板子题再提交/)
  assert.equal(svc.sent.length, 0)

  const parsedBatch = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['d0', 'd1'],
        answers: partialAnswers,
      },
    ],
  })
  assert.equal(parsedBatch.ok, true)
  if (!parsedBatch.ok) return
  const batchPartial = await svc.service.submitNeedsYouBatchAnswer(parsedBatch.value)
  assert.equal(batchPartial.ok, false)
  assert.equal(batchPartial.status, 409)
  assert.equal(batchPartial.code, 'batch_conflict')
  if (!batchPartial.ok) {
    assert.equal(batchPartial.conflicts?.[0]?.code, 'invalid_entry')
    assert.match(batchPartial.conflicts?.[0]?.message ?? '', /请先完成全部待拍板子题再提交/)
  }
  assert.equal(svc.sent.length, 0)
})

test('R1 P1-4: identical-title/options sub-questions keep explicit closed/open bindings after early close', async () => {
  const items = [
    needsYouItem({
      uid: 'identical-5',
      number: 5,
      version: 2,
      title: '相同子题',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否合并且选项相同？', options: [{ label: '合并' }, { label: '先观察' }] },
          { question: '是否合并且选项相同？', options: [{ label: '合并' }, { label: '先观察' }] },
        ],
      },
    }),
  ]
  const d0 = decision({
    decisionId: 'D0',
    ask: '是否合并且选项相同？',
    options: [{ label: '合并' }, { label: '先观察' }],
    status: 'resolved',
    createdAt: 1,
  })
  const d1 = decision({
    decisionId: 'D1',
    ask: '是否合并且选项相同？',
    options: [{ label: '合并' }, { label: '先观察' }],
    createdAt: 2,
  })
  const svc = makeService({ items, decisions: [d0, d1] })
  const input = {
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['D0', 'D1'],
    now: false,
    answers: [
      { questionIndex: 0, optionIndexes: [0], decisionId: 'D0' },
      { questionIndex: 1, optionIndexes: [1], decisionId: 'D1' },
    ],
  }
  const single = await svc.service.submitNeedsYouAnswer(input)
  assert.equal(single.ok, true)
  assert.deepEqual(single.decisionIds, ['D1'])
  assert.deepEqual(single.skippedClosedDecisionIds, ['D0'])
  const singleText = svc.sent[0]!.text
  assert.match(singleText, /decisionIds: D1/)
  assert.match(singleText, /已提前关闭（无需重复结算）：D0/)
  const singlePayload = JSON.parse(/```json\n(.+)\n```/.exec(singleText)![1]!) as {
    decisionIds: string[]
    skippedClosedDecisionIds?: string[]
    answers: { questionIndex: number; optionIndexes: number[]; decisionId?: string }[]
  }
  assert.deepEqual(singlePayload.decisionIds, ['D1'])
  assert.deepEqual(singlePayload.skippedClosedDecisionIds, ['D0'])
  assert.equal(singlePayload.answers[0]?.decisionId, undefined)
  assert.equal(singlePayload.answers[1]?.decisionId, 'D1')
  assert.deepEqual(singlePayload.answers[1]?.optionIndexes, [1])

  const parsedBatch = parseBatchInput('chat-pm', { entries: [input] })
  assert.equal(parsedBatch.ok, true)
  if (!parsedBatch.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsedBatch.value)
  assert.equal(batch.ok, true)
  assert.equal(svc.sent.length, 2)
  const batchText = svc.sent[1]!.text
  // One-entry batches keep the legacy single-target message shape; the batch binder produced its payload.
  const batchPayload = JSON.parse(/```json\n(.+)\n```/.exec(batchText)![1]!) as {
    decisionIds?: string[]
    skippedClosedDecisionIds?: string[]
    answers: { questionIndex: number; optionIndexes: number[]; decisionId?: string }[]
  }
  assert.deepEqual(batchPayload.decisionIds, ['D1'])
  assert.deepEqual(batchPayload.skippedClosedDecisionIds, ['D0'])
  assert.equal(batchPayload.answers[0]?.decisionId, undefined)
  assert.equal(batchPayload.answers[1]?.decisionId, 'D1')
  assert.deepEqual(batchPayload.answers[1]?.optionIndexes, [1])
})

test('R1 P2-1: comma-containing decisionIds never collide in single-submit idempotency keys', async () => {
  const items = [
    needsYouItem({
      uid: 'comma-5',
      number: 5,
      version: 2,
      title: '三题卡',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '题一', options: [{ label: 'A' }] },
          { question: '题二', options: [{ label: 'A' }] },
          { question: '题三', options: [{ label: 'A' }] },
        ],
      },
    }),
  ]
  const makeDecision = (decisionId: string, ask: string, createdAt: number) =>
    decision({ decisionId, ask, options: [{ label: 'A' }], createdAt })
  const svc = makeService({
    items,
    decisions: [makeDecision('D0,D1', '题一', 1), makeDecision('D2', '题二', 2)],
  })
  const answers = [
    { questionIndex: 0, optionIndexes: [0] },
    { questionIndex: 1, optionIndexes: [0] },
    { questionIndex: 2, optionIndexes: [0] },
  ]
  const first = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['D0,D1', 'D2'],
    clientRequestId: 'same-request',
    now: false,
    answers,
  })
  assert.equal(first.ok, true)
  assert.deepEqual(first.decisionIds, ['D0,D1', 'D2'])
  assert.equal(svc.sent.length, 1)

  svc.decisions.splice(
    0,
    svc.decisions.length,
    makeDecision('D0', '题一', 1),
    makeDecision('D1,D2', '题二', 2),
  )
  const second = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['D0', 'D1,D2'],
    clientRequestId: 'same-request',
    now: false,
    answers,
  })
  assert.equal(second.ok, true)
  assert.deepEqual(second.decisionIds, ['D0', 'D1,D2'])
  assert.equal(svc.sent.length, 2)

  svc.decisions.splice(
    0,
    svc.decisions.length,
    makeDecision('D0', '题一', 1),
    makeDecision('D1', '题二', 2),
    makeDecision('D2', '题三', 3),
  )
  const third = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['D0', 'D1', 'D2'],
    clientRequestId: 'same-request',
    now: false,
    answers,
  })
  assert.equal(third.ok, true)
  assert.deepEqual(third.decisionIds, ['D0', 'D1', 'D2'])
  assert.equal(svc.sent.length, 3)
})

test('R2 P1-1: 3 bound open decisions reject a pure item-only submit with no decision ids (single + batch)', async () => {
  const items = [
    needsYouItem({
      uid: 'three-open',
      number: 5,
      version: 2,
      title: '三题卡',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '题A', options: [{ label: 'A1' }, { label: 'A2' }] },
          { question: '题B', options: [{ label: 'B1' }, { label: 'B2' }] },
          { question: '题C', options: [{ label: 'C1' }, { label: 'C2' }] },
        ],
      },
    }),
  ]
  const decisions = [
    decision({ decisionId: 'dA', ask: '题A', options: [{ label: 'A1' }, { label: 'A2' }], createdAt: 1 }),
    decision({ decisionId: 'dB', ask: '题B', options: [{ label: 'B1' }, { label: 'B2' }], createdAt: 2 }),
    decision({ decisionId: 'dC', ask: '题C', options: [{ label: 'C1' }, { label: 'C2' }], createdAt: 3 }),
  ]
  const svc = makeService({ items, decisions })
  const answers = [
    { questionIndex: 0, optionIndexes: [0] },
    { questionIndex: 1, optionIndexes: [0] },
    { questionIndex: 2, optionIndexes: [0] },
  ]
  const single = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    now: false,
    answers,
  })
  assert.equal(single.ok, false)
  assert.equal(single.status, 409)
  assert.equal(single.code, 'decision_mismatch')
  assert.equal(single.error, '该待确认项绑定多条决策，请刷新后重新提交')
  assert.equal(svc.sent.length, 0)

  const parsed = parseBatchInput('chat-pm', {
    entries: [{ itemNumber: 5, itemVersion: 2, answers }],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(batch.ok, false)
  assert.equal(batch.status, 409)
  assert.equal(batch.code, 'batch_conflict')
  if (!batch.ok) {
    assert.equal(batch.conflicts?.[0]?.code, 'invalid_entry')
    assert.equal(batch.conflicts?.[0]?.message, '该待确认项绑定多条决策，请刷新后重新提交')
  }
  assert.equal(svc.sent.length, 0)
})

test('R2 P1-2: a single remaining open bound slot still requires its own valid answer (single + batch)', async () => {
  const items = [
    needsYouItem({
      uid: 'one-open-left',
      number: 5,
      version: 2,
      title: '两题卡',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '题A', options: [{ label: 'A1' }, { label: 'A2' }] },
          { question: '题B', options: [{ label: 'B1' }, { label: 'B2' }] },
        ],
      },
    }),
  ]
  const dA = decision({
    decisionId: 'dA',
    ask: '题A',
    options: [{ label: 'A1' }, { label: 'A2' }],
    status: 'resolved',
    createdAt: 1,
  })
  const dB = decision({
    decisionId: 'dB',
    ask: '题B',
    options: [{ label: 'B1' }, { label: 'B2' }],
    createdAt: 2,
  })
  const svc = makeService({ items, decisions: [dA, dB] })
  const closedOnlyAnswers = [{ questionIndex: 0, optionIndexes: [0] }]

  const withSkipped = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['dA', 'dB'],
    now: false,
    answers: closedOnlyAnswers,
  })
  assert.equal(withSkipped.ok, false)
  assert.equal(withSkipped.status, 400)
  assert.equal(withSkipped.code, 'invalid_answers')
  assert.match(withSkipped.error ?? '', /请先完成全部待拍板子题再提交/)

  const singleOnly = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionId: 'dB',
    now: false,
    answers: closedOnlyAnswers,
  })
  assert.equal(singleOnly.ok, false)
  assert.equal(singleOnly.status, 400)
  assert.equal(singleOnly.code, 'invalid_answers')
  assert.match(singleOnly.error ?? '', /请先完成全部待拍板子题再提交/)
  assert.equal(svc.sent.length, 0)

  const parsed = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['dA', 'dB'],
        answers: closedOnlyAnswers,
      },
    ],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(batch.ok, false)
  assert.equal(batch.status, 409)
  assert.equal(batch.code, 'batch_conflict')
  if (!batch.ok) {
    assert.equal(batch.conflicts?.[0]?.code, 'invalid_entry')
    assert.match(batch.conflicts?.[0]?.message ?? '', /请先完成全部待拍板子题再提交/)
  }
  assert.equal(svc.sent.length, 0)
})

test('R2 P1-3: same-prompt sub-questions reject swapped forged slot ids while all open', async () => {
  const items = [
    needsYouItem({
      uid: 'identical-open',
      number: 5,
      version: 2,
      title: '相同子题',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否合并且选项相同？', options: [{ label: '合并' }, { label: '先观察' }] },
          { question: '是否合并且选项相同？', options: [{ label: '合并' }, { label: '先观察' }] },
        ],
      },
    }),
  ]
  const d0 = decision({
    decisionId: 'D0',
    ask: '是否合并且选项相同？',
    options: [{ label: '合并' }, { label: '先观察' }],
    createdAt: 1,
  })
  const d1 = decision({
    decisionId: 'D1',
    ask: '是否合并且选项相同？',
    options: [{ label: '合并' }, { label: '先观察' }],
    createdAt: 2,
  })
  const svc = makeService({ items, decisions: [d0, d1] })
  const answers = [
    { questionIndex: 0, optionIndexes: [0], decisionId: 'D1' },
    { questionIndex: 1, optionIndexes: [1], decisionId: 'D0' },
  ]
  const swapped = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['D0', 'D1'],
    now: false,
    answers,
  })
  assert.equal(swapped.ok, false)
  assert.equal(swapped.status, 409)
  assert.equal(swapped.code, 'decision_mismatch')
  assert.equal(svc.sent.length, 0)

  const parsed = parseBatchInput('chat-pm', {
    entries: [{ itemNumber: 5, itemVersion: 2, decisionIds: ['D0', 'D1'], answers }],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(batch.ok, false)
  assert.equal(batch.status, 409)
  assert.equal(batch.code, 'batch_conflict')
  if (!batch.ok) assert.equal(batch.conflicts?.[0]?.code, 'invalid_entry')
  assert.equal(svc.sent.length, 0)
})

test('R2 P1-3: identical-prompt sub-questions with an early-closed decision fail closed when per-answer ids are omitted', async () => {
  const items = [
    needsYouItem({
      uid: 'identical-early',
      number: 5,
      version: 2,
      title: '相同子题',
      question: {
        text: '请逐题确认',
        decisions: [
          { question: '是否合并且选项相同？', options: [{ label: '合并' }, { label: '先观察' }] },
          { question: '是否合并且选项相同？', options: [{ label: '合并' }, { label: '先观察' }] },
        ],
      },
    }),
  ]
  const d0 = decision({
    decisionId: 'D0',
    ask: '是否合并且选项相同？',
    options: [{ label: '合并' }, { label: '先观察' }],
    status: 'resolved',
    createdAt: 1,
  })
  const d1 = decision({
    decisionId: 'D1',
    ask: '是否合并且选项相同？',
    options: [{ label: '合并' }, { label: '先观察' }],
    createdAt: 2,
  })
  const svc = makeService({ items, decisions: [d0, d1] })
  const omittedAnswerIds = [{ questionIndex: 1, optionIndexes: [0] }]
  const single = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['D0', 'D1'],
    now: false,
    answers: omittedAnswerIds,
  })
  assert.equal(single.ok, false)
  assert.equal(single.status, 409)
  assert.equal(single.code, 'decision_mismatch')
  assert.match(single.error ?? '', /刷新后按最新题目逐题作答/)
  assert.equal(svc.sent.length, 0)

  const parsed = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionIds: ['D0', 'D1'],
        answers: omittedAnswerIds,
      },
    ],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(batch.ok, false)
  assert.equal(batch.status, 409)
  assert.equal(batch.code, 'batch_conflict')
  if (!batch.ok) {
    assert.equal(batch.conflicts?.[0]?.code, 'invalid_entry')
    assert.match(batch.conflicts?.[0]?.message ?? '', /刷新后按最新题目逐题作答/)
  }
  assert.equal(svc.sent.length, 0)
})

test('R2 P1-4: Pass 2 prompt-only bound decisions accept UI per-answer decisionId with different option labels', async () => {
  const items = [
    needsYouItem({
      uid: 'pass2-item',
      number: 5,
      version: 2,
      title: 'Pass2',
      question: {
        text: '请确认',
        decisions: [{ question: '部署策略？', options: [{ label: '立即' }, { label: '暂缓' }] }],
      },
    }),
  ]
  const dPass2 = decision({
    decisionId: 'dPass2',
    ask: '部署策略？',
    options: [{ label: '蓝绿' }, { label: '滚动' }],
    createdAt: 1,
  })
  const svc = makeService({ items, decisions: [dPass2] })
  const answers = [{ questionIndex: 0, optionIndexes: [0], decisionId: 'dPass2' }]
  const single = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionIds: ['dPass2'],
    now: false,
    answers,
  })
  assert.equal(single.ok, true)
  assert.equal(svc.sent.length, 1)

  const parsed = parseBatchInput('chat-pm', {
    entries: [{ itemNumber: 5, itemVersion: 2, decisionIds: ['dPass2'], answers }],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(batch.ok, true)
  assert.equal(svc.sent.length, 2)
})

test('R2 P2-2: single-binding item submit keeps readable and JSON output byte-for-byte identical to the baseline', async () => {
  const item = needsYouItem({
    uid: 'single-baseline',
    number: 5,
    version: 2,
    title: '单题卡',
    question: {
      text: '请确认',
      decisions: [{ question: '是否同意？', options: [{ label: '同意' }, { label: '拒绝' }] }],
    },
  })
  const d1 = decision({
    decisionId: 'd-single',
    ask: '是否同意？',
    options: [{ label: '同意' }, { label: '拒绝' }],
    createdAt: 1,
  })
  const svc = makeService({ items: [item], decisions: [d1] })
  const inputAnswers = [{ questionIndex: 0, optionIndexes: [0] }]
  const baselineMessage = buildOwnerAnswerMessage({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    itemTitle: '单题卡',
    decisionId: 'd-single',
    questions: [{ question: '是否同意？', options: [{ label: '同意' }, { label: '拒绝' }] }],
    answers: inputAnswers,
  })
  const single = await svc.service.submitNeedsYouAnswer({
    chatId: 'chat-pm',
    itemNumber: 5,
    itemVersion: 2,
    decisionId: 'd-single',
    now: false,
    answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'd-single' }],
  })
  assert.equal(single.ok, true)
  assert.equal(svc.sent[0]?.text, baselineMessage)
  assert.equal(svc.sent[0]?.text.includes('Q1：是否同意？ [d-single]'), false)
  const parsedPayload = JSON.parse(/```json\n(.+)\n```/.exec(svc.sent[0]!.text)![1]!) as {
    answers: { questionIndex: number; optionIndexes: number[]; decisionId?: string }[]
  }
  assert.deepEqual(parsedPayload.answers, [{ questionIndex: 0, optionIndexes: [0] }])

  const parsed = parseBatchInput('chat-pm', {
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        decisionId: 'd-single',
        answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'd-single' }],
      },
    ],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = await svc.service.submitNeedsYouBatchAnswer(parsed.value)
  assert.equal(batch.ok, true)
  assert.equal(svc.sent[1]?.text, baselineMessage)
})
