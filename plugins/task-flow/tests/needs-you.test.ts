import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeParticipants, dedupeActiveWorkers } from '../src/ui/format.ts'
import {
  buildNeedsYouAnswers,
  cycleNeedsYouIndex,
  needsYouCanSubmit,
  needsYouConflictText,
  needsYouDownstreamLabel,
  needsYouHasDownstreamSource,
  needsYouItems,
  needsYouSubmitLabel,
  toggleNeedsYouOption,
} from '../src/ui/drawer.ts'
import type { NeedsYouContextResponse, WorkerSummary } from '../src/protocol.ts'

function summary(dispatchId: string, title = dispatchId): WorkerSummary {
  return {
    dispatchId,
    title,
    state: 'working',
    elapsedMs: 60_000,
    agent: 'codex',
    focusTarget: { kind: 'worker', chatId: 'chat-pm', terminalId: `term-${dispatchId}` },
  }
}

function context(overrides: Partial<NeedsYouContextResponse> = {}): NeedsYouContextResponse {
  return {
    chatId: 'chat-root',
    itemNumber: 405,
    itemVersion: 2,
    decisionId: 'dec-405',
    question: {
      text: '请选择落地策略？',
      gist: '对比两种方案',
      decisions: [
        {
          question: '选择落地策略',
          options: [
            { label: '方案 A', detail: '双端同构', recommended: true },
            { label: '方案 B', detail: '仅桌面' },
          ],
          multi: false,
        },
      ],
      imageCount: 0,
    },
    explanation: {
      source: 'orchestrator',
      sourceChatId: 'chat-root',
      entries: [{ role: 'assistant', markdown: '解释正文' }],
      hasMore: false,
    },
    ...overrides,
  }
}

test('the clean main card keeps only unresolved active participants (delivered rows vanish)', () => {
  const participants = [
    { status: 'working' as const },
    { status: 'blocked' as const },
    { status: 'needs_you' as const },
    { status: 'done' as const, isDelivered: true },
    { status: 'planned' as const, isDelivered: true },
    { status: 'idle' as const },
  ]
  assert.deepEqual(
    activeParticipants(participants).map((entry) => entry.status),
    ['working', 'blocked', 'needs_you'],
  )
  assert.deepEqual(activeParticipants([]), [])
})

test('subtree worker lists dedupe by dispatchId and drop blank ids', () => {
  const workers = [summary('ctx-1'), summary('ctx-2'), summary('ctx-1'), summary('  ')]
  assert.deepEqual(
    dedupeActiveWorkers(workers).map((worker) => worker.dispatchId),
    ['ctx-1', 'ctx-2'],
  )
  assert.deepEqual(dedupeActiveWorkers(null), [])
})

test('needs-you items fall back to a single item when the payload has no items list', () => {
  const fromItems = needsYouItems(
    context({
      items: [
        { itemNumber: 1, itemVersion: 1, decisionId: 'd1', title: '第一条', ask: '问一' },
        { itemNumber: 2, itemVersion: 1, decisionId: 'd2', title: '第二条', ask: '问二' },
      ],
    }),
  )
  assert.equal(fromItems.length, 2)
  assert.equal(fromItems[1]?.title, '第二条')
  const synthetic = needsYouItems(context())
  assert.equal(synthetic.length, 1)
  assert.equal(synthetic[0]?.title, '请选择落地策略？')
  assert.deepEqual(needsYouItems(null), [])
})

test('the multi-item pager wraps in both directions and an empty list stays at 0', () => {
  assert.equal(cycleNeedsYouIndex(0, 2, 1), 1)
  assert.equal(cycleNeedsYouIndex(1, 2, 1), 0)
  assert.equal(cycleNeedsYouIndex(0, 2, -1), 1)
  assert.equal(cycleNeedsYouIndex(3, 0, 1), 0)
})

test('single choice replaces and multi choice toggles option indexes', () => {
  assert.deepEqual(toggleNeedsYouOption([2], 1, false), [1])
  assert.deepEqual(toggleNeedsYouOption([], 0, true), [0])
  assert.deepEqual(toggleNeedsYouOption([0], 2, true), [0, 2])
  assert.deepEqual(toggleNeedsYouOption([0, 2], 2, true), [0])
})

test('answers require a choice per question and attach the free-text note once', () => {
  const decisions = [{ question: 'q1' }, { question: 'q2' }]
  assert.deepEqual(
    buildNeedsYouAnswers(
      decisions,
      [
        { questionIndex: 0, optionIndexes: [1] },
        { questionIndex: 1, optionIndexes: [0, 2] },
      ],
      '补充说明',
    ),
    [
      { questionIndex: 0, optionIndexes: [1], text: '补充说明' },
      { questionIndex: 1, optionIndexes: [0, 2] },
    ],
  )
  assert.deepEqual(
    buildNeedsYouAnswers(decisions, [{ questionIndex: 0, optionIndexes: [] }], ''),
    [],
  )
})

test('the submit button is disabled while busy or incomplete and enabled once every question is answered', () => {
  const decisions = [{ question: 'q1' }]
  assert.equal(needsYouCanSubmit(decisions, [], false), false)
  assert.equal(needsYouCanSubmit(decisions, [{ questionIndex: 0, optionIndexes: [0] }], false), true)
  assert.equal(needsYouCanSubmit(decisions, [{ questionIndex: 0, optionIndexes: [0] }], true), false)
  assert.equal(needsYouCanSubmit([], [], false), false)
  assert.equal(needsYouSubmitLabel(true), '提交中…')
  assert.equal(needsYouSubmitLabel(false), '确认提交')
})

test('CAS conflicts get explicit Chinese notices and the source tab only appears for downstream', () => {
  assert.match(needsYouConflictText('item_changed'), /状态已更新/)
  assert.match(needsYouConflictText('decision_closed'), /已经处理过/)
  assert.match(needsYouConflictText(undefined), /重试/)
  assert.equal(needsYouHasDownstreamSource(context()), false)
  const downstream = context({
    downstreamChatId: 'chat-qa',
    downstreamBotName: '产品经理',
    explanation: {
      source: 'downstream',
      sourceBotName: '产品经理',
      sourceChatId: 'chat-qa',
      entries: [],
      hasMore: true,
    },
  })
  assert.equal(needsYouHasDownstreamSource(downstream), true)
  assert.equal(needsYouDownstreamLabel(downstream), '来源 Bot 原话（产品经理）')
  assert.equal(needsYouDownstreamLabel(context()), '来源 Bot 原话')
})
