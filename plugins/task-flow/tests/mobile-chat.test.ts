import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildOwnerAnswerBlock,
  buildOwnerAnswerMessage,
  escapeControlChars,
  escapeFences,
  isNeedsYouStatus,
  normalizeAgentReadEntries,
  normalizeDecisionItem,
  normalizeStoredDecision,
} from '../src/mobile-chat.ts'
import {
  OWNER_ANSWER_MARKER,
  OWNER_ANSWER_PROTOCOL_MARKER,
  type RawItem,
  type StoredDecision,
} from '../src/protocol.ts'

test('normalizeAgentReadEntries merges consecutive tools and keeps message/approval/question shapes', () => {
  const entries = normalizeAgentReadEntries([
    { kind: 'message', role: 'user', text: '帮我修一下' },
    { kind: 'tool', name: 'read', state: 'done' },
    { kind: 'tool', name: 'bash', state: 'running' },
    { kind: 'message', role: 'assistant', text: '正在检查', tools: [{ name: 'grep', state: 'done' }] },
    { kind: 'approval', text: '允许执行？', pending: true },
    { kind: 'question', text: '选哪一个？', resolution: { state: 'pending' } },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [
        { type: 'text', text: '看截图' },
        { type: 'image-ref', path: '/tmp/a.png' },
      ],
    },
    { kind: 'status', text: '任务完成' },
    { kind: 'tool', name: 'write', state: 'done' },
  ])
  assert.deepEqual(entries, [
    { kind: 'message', role: 'user', text: '帮我修一下' },
    { kind: 'tools', count: 2, tools: [{ name: 'read', state: 'done' }, { name: 'bash', state: 'running' }] },
    { kind: 'message', role: 'assistant', text: '正在检查' },
    { kind: 'tools', count: 1, tools: [{ name: 'grep', state: 'done' }] },
    { kind: 'approval', text: '允许执行？', pending: true },
    { kind: 'question', text: '选哪一个？', pending: true },
    { kind: 'message', role: 'assistant', text: '看截图\n[image]' },
    { kind: 'message', role: 'system', text: '任务完成' },
    { kind: 'tools', count: 1, tools: [{ name: 'write', state: 'done' }] },
  ])
})

test('normalizeAgentReadEntries accepts the read result envelope and drops empty messages', () => {
  const entries = normalizeAgentReadEntries({
    entries: [
      { kind: 'message', role: 'assistant', text: '   ' },
      { kind: 'message', role: 'tool', text: '工具回复' },
      { kind: 'unknown' },
    ],
  })
  assert.deepEqual(entries, [{ kind: 'message', role: 'assistant', text: '工具回复' }])
  assert.deepEqual(normalizeAgentReadEntries(null), [])
})

test('buildOwnerAnswerMessage is deterministic, marked and escapes control characters', () => {
  const input = {
    chatId: 'chat-root',
    itemNumber: 7,
    itemVersion: 3,
    itemTitle: '发布策略',
    decisionId: 'dec-1',
    questions: [
      {
        question: '是否切换灰度？',
        options: [{ label: '切换' }, { label: '保持' }],
        multi: false,
      },
      {
        question: '通知哪些渠道？',
        options: [{ label: '邮件' }, { label: '短信' }, { label: '站内信' }],
        multi: true,
      },
    ],
    answers: [
      { questionIndex: 0, optionIndexes: [0], text: '注意\u0000回滚' },
      { questionIndex: 1, optionIndexes: [0, 2] },
    ],
  }
  const first = buildOwnerAnswerMessage(input)
  const second = buildOwnerAnswerMessage(input)
  assert.equal(first, second)
  assert.ok(first.startsWith(`${OWNER_ANSWER_MARKER}\n`))
  assert.ok(first.includes(OWNER_ANSWER_PROTOCOL_MARKER))
  assert.ok(first.includes(buildOwnerAnswerBlock()))
  assert.ok(first.includes('itemNumber: 7'))
  assert.ok(first.includes('itemVersion: 3'))
  assert.ok(first.includes('decisionId: dec-1'))
  assert.ok(first.includes('是否切换灰度？'))
  assert.ok(first.includes('切换'))
  assert.ok(first.includes('（多选）'))
  assert.ok(first.includes('邮件、站内信'))
  assert.ok(first.includes('补充说明：注意\\u0000回滚'))
  assert.equal(first.includes('\u0000'), false, 'raw control char is escaped')
  const jsonMatch = /```json\n(.+)\n```/.exec(first)
  assert.ok(jsonMatch)
  const payload = JSON.parse(jsonMatch![1]!) as {
    itemNumber: number
    itemVersion: number
    decisionId: string
    answers: { questionIndex: number; optionIndexes: number[]; text?: string }[]
  }
  assert.equal(payload.itemNumber, 7)
  assert.equal(payload.itemVersion, 3)
  assert.equal(payload.decisionId, 'dec-1')
  assert.deepEqual(payload.answers[0]?.optionIndexes, [0])
  assert.equal(payload.answers[0]?.text, '注意\\u0000回滚')
  assert.deepEqual(payload.answers[1]?.optionIndexes, [0, 2])
  assert.equal(escapeControlChars('a\u001b[31m'), 'a\\u001b[31m')
})

test('normalizeDecisionItem handles question/prompt, replies/options, recommended, multi and images', () => {
  const raw: RawItem = {
    uid: 'item-1',
    number: 4,
    title: '确认发布',
    status: 'needs_you',
    version: 2,
    chat: { id: 'chat-root' },
    question: {
      text: '补充背景',
      gist: '简短摘要',
      images: [{}, {}],
      decisions: [
        {
          prompt: '选方案',
          options: [
            { label: 'A', detail: '快速', recommended: true },
            { label: 'B' },
          ],
          multi: true,
        },
      ],
    },
  }
  assert.deepEqual(normalizeDecisionItem(raw), {
    number: 4,
    title: '确认发布',
    status: 'needs_you',
    version: 2,
    question: {
      text: '补充背景',
      gist: '简短摘要',
      decisions: [
        {
          question: '选方案',
          options: [
            { label: 'A', detail: '快速', recommended: true },
            { label: 'B' },
          ],
          multi: true,
        },
      ],
      imageCount: 2,
    },
  })
  const plain = normalizeDecisionItem({ uid: 'x', title: 't', status: 'planned' })
  assert.equal(plain.version, 0)
  assert.equal(plain.question, null)
  assert.equal(isNeedsYouStatus('needs_you'), true)
  assert.equal(isNeedsYouStatus('needs-you'), true)
  assert.equal(isNeedsYouStatus('in_progress'), false)
})

test('normalizeStoredDecision maps recommended options and optional context/answer', () => {
  const stored: StoredDecision = {
    decisionId: 'dec-1',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '选方案',
    options: [{ label: 'A', detail: '快' }, { label: 'B' }],
    recommended: 'A',
    multi: true,
    context: '背景',
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  assert.deepEqual(normalizeStoredDecision(stored), {
    decisionId: 'dec-1',
    ask: '选方案',
    options: [
      { label: 'A', detail: '快', recommended: true },
      { label: 'B' },
    ],
    multi: true,
    context: '背景',
    status: 'open',
  })
  const resolved = normalizeStoredDecision({ ...stored, status: 'resolved', answer: '选 A' })
  assert.equal(resolved.status, 'resolved')
  assert.equal(resolved.answer, '选 A')
})

test('buildOwnerAnswerMessage supports decision-only answers with fences escaped and no item instructions', () => {
  const input = {
    chatId: 'chat-root',
    decisionId: 'dec-1',
    questions: [
      {
        question: '选方案 ``` 说明',
        options: [{ label: '方案 ```A' }, { label: '方案 B' }],
        multi: false,
      },
    ],
    answers: [{ questionIndex: 0, optionIndexes: [0], text: '补充 ```json 代码' }],
  }
  const first = buildOwnerAnswerMessage(input)
  const second = buildOwnerAnswerMessage(input)
  assert.equal(first, second)
  assert.ok(first.startsWith(`${OWNER_ANSWER_MARKER}\n`))
  assert.ok(first.includes('decisionId: dec-1'))
  assert.ok(first.includes('decision=dec-1'))
  assert.equal(first.includes('itemNumber:'), false)
  assert.equal(first.includes('itemVersion:'), false)
  assert.ok(first.includes(OWNER_ANSWER_PROTOCOL_MARKER))
  assert.match(first, /taskflow_answer_decision/)
  assert.equal(first.includes('把该 Item 从 needs-you 改为 in_progress'), false)
  assert.equal(first.includes('选方案 ``` 说明'), false)
  assert.equal(first.includes('方案 ```A'), false)
  assert.equal(first.includes('补充 ```json 代码'), false)
  const jsonMatch = /```json\n(.+)\n```/.exec(first)
  assert.ok(jsonMatch)
  const payload = JSON.parse(jsonMatch![1]!) as {
    decisionId: string
    itemNumber?: number
    itemVersion?: number
    answers: { text?: string }[]
  }
  assert.equal(payload.decisionId, 'dec-1')
  assert.equal(payload.itemNumber, undefined)
  assert.equal(payload.itemVersion, undefined)
  assert.equal(payload.answers[0]?.text?.includes('```'), false)
  assert.equal(escapeFences('a ``` b ``` c'), 'a ``\u200b` b ``\u200b` c')
  assert.equal(escapeFences('a ``` b'), escapeFences('a ``` b'))
})

test('owner-answer JSON payload escapes decisionId/chatId fences and stays parseable in both branches', () => {
  const cases = [
    {
      itemNumber: 7,
      itemVersion: 2,
      decisionId: 'dec```id\u0000',
      chatId: 'chat```root',
      questions: [{ question: '问 ``` 题', options: [{ label: '选 ``` 项' }], multi: false }],
      answers: [{ questionIndex: 0, optionIndexes: [0], text: '补充 ``` 文本' }],
    },
    {
      decisionId: 'dec```only',
      chatId: 'chat```only',
      questions: [{ question: '问题', options: [{ label: '选项' }], multi: false }],
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    },
  ]
  for (const input of cases) {
    const message = buildOwnerAnswerMessage(input)
    const fenceCount = message.match(/```/g)?.length ?? 0
    assert.equal(fenceCount, 2, JSON.stringify(input))
    assert.equal(message.includes('\u0000'), false)
    const jsonMatch = /```json\n(.+)\n```/.exec(message)
    assert.ok(jsonMatch, 'the JSON fenced block is still intact')
    const payload = JSON.parse(jsonMatch![1]!) as { decisionId?: string; chatId?: string }
    assert.equal(payload.decisionId?.includes('```'), false)
    assert.equal(payload.chatId?.includes('```'), false)
  }
})
