import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeParticipants, dedupeActiveWorkers, FOCUSABLE_SELECTOR, focusTrapTarget, trapFocusTargetElement, workerFocusPlan } from '../src/ui/format.ts'
import {
  buildNeedsYouAnswers,
  buildNeedsYouBatchEntries,
  buildNeedsYouCards,
  buildStrictNeedsYouBatch,
  cardDecisionIdsOf,
  emptyNeedsYouDraft,
  isStaleNeedsYouContextError,
  mountNeedsYouDrawer,
  needsYouBatchSummary,
  needsYouCanSubmit,
  needsYouCardHasDownstreamSource,
  needsYouCardQuestions,
  needsYouCardStatusInfo,
  needsYouConflictText,
  needsYouErrorInfo,
  needsYouFreeTextReady,
  needsYouHasDownstreamSource,
  needsYouQuestionAnswered,
  needsYouSourceLabel,
  needsYouSummaryLikelyLong,
  reconcileNeedsYouDraft,
  toggleNeedsYouOption,
} from '../src/ui/drawer.ts'
import type { NeedsYouCard, NeedsYouCardState, NeedsYouQuestion } from '../src/ui/drawer.ts'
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

function question(overrides: Partial<NeedsYouQuestion> = {}): NeedsYouQuestion {
  return {
    question: '选择落地策略',
    options: [
      { label: '方案 A', detail: '双端同构', recommended: true },
      { label: '方案 B', detail: '仅桌面' },
    ],
    multi: false,
    ...overrides,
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
      decisions: [question()],
      imageCount: 0,
    },
    explanation: {
      source: 'orchestrator',
      sourceChatId: 'chat-root',
      sourceBotName: '小秘书',
      entries: [{ role: 'assistant', markdown: '解释正文' }],
      hasMore: false,
    },
    ...overrides,
  }
}

function item(
  itemNumber: number,
  overrides: Record<string, unknown> = {},
): NonNullable<NeedsYouContextResponse['items']>[number] {
  return {
    itemNumber,
    itemVersion: 1,
    decisionId: `dec-${itemNumber}`,
    title: `事项 ${itemNumber}`,
    ask: `问题 ${itemNumber}？`,
    status: 'needs_you',
    question: {
      text: `问题 ${itemNumber}？`,
      decisions: [
        {
          question: `问题 ${itemNumber}？`,
          options: [
            { label: '推荐选项', recommended: true },
            { label: '普通选项' },
          ],
          multi: false,
        },
      ],
      imageCount: 0,
    },
    coreSummary: `背景摘要 ${itemNumber}`,
    ...overrides,
  }
}

/* ------------------------------------------------------------------ board helpers (unchanged) */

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

test('trapFocusTargetElement walks links, options and submit inside the drawer without escaping', () => {
  const makeEl = (tag: string, extra: Record<string, unknown> = {}): any => ({
    tag,
    dataset: {},
    offsetParent: {},
    href: null,
    getAttribute(name: string) {
      if (name === 'tabindex') return extra.tabindex ?? null
      if (name === 'href') return this.href
      return null
    },
    focus() {
      active = this
    },
    ...extra,
  })
  let active: any = null
  const prev = makeEl('button', { text: 'prev' })
  const link = makeEl('a', { href: 'https://example.com/md', text: 'link', tabindex: 0 })
  const option = makeEl('input', { text: 'option', tabindex: 0 })
  const note = makeEl('textarea', { text: 'note', tabindex: 0 })
  const submit = makeEl('button', { text: 'submit' })
  const all = [prev, link, option, note, submit]
  const container: any = {
    tag: 'aside',
    getAttribute: (name: string) => (name === 'tabindex' ? '-1' : null),
    contains(node: any) {
      return node === container || all.includes(node)
    },
    querySelectorAll(selector: string) {
      return all.filter((element) => {
        if (element.tag === 'button') return selector.includes('button')
        if (element.tag === 'input') return selector.includes('input')
        if (element.tag === 'textarea') return selector.includes('textarea')
        if (element.tag === 'a') return Boolean(element.href) && selector.includes('a[href]')
        return false
      })
    },
  }
  const pressTab = (shift: boolean): any => {
    const target = trapFocusTargetElement(container, active, FOCUSABLE_SELECTOR, shift)
    if (target) {
      target.focus()
      return target
    }
    const index = all.indexOf(active)
    const next = shift ? (index - 1 + all.length) % all.length : (index + 1) % all.length
    active = all[next]
    return active
  }
  active = container
  const forward = [pressTab(false), pressTab(false), pressTab(false), pressTab(false), pressTab(false)]
  assert.deepEqual(forward.map((element) => element.text), ['prev', 'link', 'option', 'note', 'submit'])
  active = container
  const backward = [pressTab(true), pressTab(true), pressTab(true)]
  assert.deepEqual(backward.map((element) => element.text), ['submit', 'note', 'option'])
})

test('the focusable selector includes rendered Markdown links and contenteditable nodes', () => {
  assert.match(FOCUSABLE_SELECTOR, /a\[href\]/)
  assert.match(FOCUSABLE_SELECTOR, /contenteditable/)
  assert.match(FOCUSABLE_SELECTOR, /button:not\(:disabled\)/)
})

test('focusTrapTarget pulls a focus on the container shell back in by direction', () => {
  assert.equal(focusTrapTarget(-1, 3, true), 2)
  assert.equal(focusTrapTarget(-1, 3, false), 0)
  assert.equal(focusTrapTarget(0, 3, true), 2)
  assert.equal(focusTrapTarget(2, 3, false), 0)
  assert.equal(focusTrapTarget(1, 3, true), null)
  assert.equal(focusTrapTarget(1, 3, false), null)
  assert.equal(focusTrapTarget(0, 0, false), null)
})

test('worker focus plan always targets the worker terminal, not the owning bot chat', () => {
  const plan = workerFocusPlan({
    kind: 'worker',
    chatId: 'chat-pm',
    botId: 'bot-pm',
    terminalId: 'term-front',
    dispatchId: 'ctx-front',
  })
  assert.equal(plan?.method, 'focusNode')
  if (plan?.method === 'focusNode') {
    assert.equal(plan.nodeId, 'worker:ctx-front')
    assert.equal(plan.focusTarget.kind, 'worker')
    assert.equal(plan.focusTarget.terminalId, 'term-front')
    assert.equal(plan.focusTarget.chatId, 'chat-pm')
  }
  const chatPlan = workerFocusPlan({ kind: 'chat', chatId: 'chat-pm', botId: 'bot-pm' })
  assert.deepEqual(chatPlan, { method: 'openNode', chatId: 'chat-pm', botId: 'bot-pm' })
  const terminalWithChatKind = workerFocusPlan({ kind: 'chat', chatId: 'chat-pm', terminalId: 'term-x' })
  assert.equal(terminalWithChatKind?.method, 'focusNode')
  assert.equal(workerFocusPlan({ kind: 'chat' }), null)
  const enriched = workerFocusPlan({
    kind: 'worker', dispatchId: 'ctx-1', terminalId: 'term-1', botName: '项目经理', workspaceId: 'ws-1',
  })
  if (enriched?.method === 'focusNode') {
    assert.equal(enriched.focusTarget.botName, '项目经理')
    assert.equal(enriched.focusTarget.workspaceId, 'ws-1')
  }
  assert.equal(workerFocusPlan({ kind: 'worker' }), null, 'a worker target with no identity cannot fake a terminal')
})

/* ------------------------------------------------------------------ v0.14.0 model */

test('buildNeedsYouCards flattens items plus unmatched open stored decisions without duplicates', () => {
  const cards = buildNeedsYouCards(
    context({
      items: [
        item(405, {
          coreSummary: '产品经理背景摘要',
          sourceChain: [
            { role: 'originator', kind: 'bot', botName: '产品经理' },
            { role: 'relay', kind: 'bot', botName: '小秘书' },
          ],
          downstreamChatId: 'chat-pm',
          downstreamBotName: '产品经理',
        }),
        item(406, { decisionId: 'dec-406', downstreamChatId: undefined, downstreamBotName: undefined }),
        item(407, { decisionId: 'dec-407', question: { text: '多题？', decisions: [question(), question({ question: '第二题' })], imageCount: 0 } }),
      ],
      storedDecisions: [
        { decisionId: 'dec-405', ask: '重复匹配', options: [], multi: false, status: 'open' },
        { decisionId: 'dec-unmatched', ask: '独立待确认？', options: [{ label: '是' }], multi: false, context: '独立背景', status: 'open' },
        { decisionId: 'dec-resolved', ask: '已处理', options: [], multi: false, status: 'resolved' },
      ],
    }),
  )
  assert.deepEqual(cards.map((card) => card.key), ['item:405', 'item:406', 'item:407', 'dec:dec-unmatched'])
  assert.equal(cards[0]?.decisionId, 'dec-405')
  assert.equal(cards[0]?.summary, '产品经理背景摘要')
  assert.equal(cards[0]?.downstreamChatId, 'chat-pm')
  assert.equal(needsYouCardHasDownstreamSource(cards[0]), true)
  assert.equal(needsYouCardHasDownstreamSource(cards[1]), false)
  assert.equal(needsYouHasDownstreamSource(cards[1]), false)
  assert.equal(cards[1]?.rootBotName, '小秘书')
  assert.equal(needsYouSourceLabel(cards[0]!), '产品经理 发起 · 小秘书转呈')
  assert.equal(needsYouSourceLabel(cards[1]!), '小秘书')
  assert.equal(cards[2]?.questions.length, 2)
  assert.equal(cards[3]?.kind, 'decision')
  assert.equal(cards[3]?.itemNumber, undefined)
  assert.equal(cards[3]?.coreQuestion, '独立待确认？')
  assert.equal(cards[3]?.summary, '独立背景')
})

test('buildNeedsYouCards dedupes duplicate item numbers and keeps free-text/no-option items', () => {
  const cards = buildNeedsYouCards(
    context({
      items: [
        item(405),
        item(405, { title: '重复编号' }),
        item(406, {
          question: { text: '请直接写下发布说明', decisions: [], imageCount: 0 },
        }),
      ],
    }),
  )
  assert.deepEqual(cards.map((card) => card.key), ['item:405', 'item:406'])
  assert.equal(needsYouCardQuestions(cards[1]!).length, 1)
  assert.deepEqual(needsYouCardQuestions(cards[1]!)[0]?.options, [])
})

test('single-choice toggles off on a second click; multi-choice keeps multi semantics', () => {
  assert.deepEqual(toggleNeedsYouOption([], 0, false), [0])
  assert.deepEqual(toggleNeedsYouOption([0], 1, false), [1])
  assert.deepEqual(toggleNeedsYouOption([0], 0, false), [])
  assert.deepEqual(toggleNeedsYouOption([], 0, true), [0])
  assert.deepEqual(toggleNeedsYouOption([0], 2, true), [0, 2])
  assert.deepEqual(toggleNeedsYouOption([0, 2], 2, true), [0])
})

test('card status capsule derives recommended / selected / custom / pending and half-filled hint', () => {
  const card: NeedsYouCard = buildNeedsYouCards(context({ items: [item(405)] }))[0]!
  const draft = emptyNeedsYouDraft(card)
  let info = needsYouCardStatusInfo(card, draft)
  assert.equal(info.kind, 'pending')
  assert.equal(info.label, '待作答')
  assert.equal(info.ready, false)

  draft[0]!.optionIndexes = [0]
  info = needsYouCardStatusInfo(card, draft)
  assert.equal(info.kind, 'recommended')
  assert.equal(info.label, '已选推荐')
  assert.equal(info.ready, true)
  assert.equal(needsYouFreeTextReady(card, draft, 0), false)

  draft[0]!.optionIndexes = [1]
  info = needsYouCardStatusInfo(card, draft)
  assert.equal(info.kind, 'selected')
  assert.equal(info.label, '已选选项')

  draft[0]!.optionIndexes = []
  draft[0]!.text = '  自定义决定  '
  info = needsYouCardStatusInfo(card, draft)
  assert.equal(info.kind, 'custom')
  assert.equal(info.label, '自定义回复已就绪')
  assert.equal(needsYouFreeTextReady(card, draft, 0), true)
  assert.equal(needsYouQuestionAnswered(card, draft, 0), true)

  const multiCard: NeedsYouCard = buildNeedsYouCards(
    context({
      items: [
        item(407, {
          question: {
            text: '两个问题？',
            decisions: [
              question({ question: '第一题', multi: false }),
              question({ question: '第二题', multi: true, options: [{ label: '选项 X' }, { label: '选项 Y' }] }),
            ],
            imageCount: 0,
          },
        }),
      ],
    }),
  )[0]!
  const multiDraft = emptyNeedsYouDraft(multiCard)
  multiDraft[0]!.optionIndexes = [0]
  info = needsYouCardStatusInfo(multiCard, multiDraft)
  assert.equal(info.kind, 'pending')
  assert.equal(info.ready, false)
  assert.equal(info.unanswered, 1)
  assert.equal(info.halfFilledHint, '还有 1 题未填写')
  assert.equal(needsYouQuestionAnswered(multiCard, multiDraft, 1), false)
  multiDraft[1]!.text = '第二题自由文字'
  info = needsYouCardStatusInfo(multiCard, multiDraft)
  assert.equal(info.kind, 'recommended')
  assert.equal(info.ready, true)
  assert.equal(info.halfFilledHint, null)
})

test('free-text-only answers submit with empty optionIndexes and per-question text', () => {
  const card: NeedsYouCard = {
    key: 'item:406',
    kind: 'item',
    itemNumber: 406,
    itemVersion: 1,
    decisionId: 'dec-406',
    title: '无选项项',
    ask: '请写自由文本',
    coreQuestion: '请写自由文本',
    summary: '',
    questions: [
      { question: '第一题', options: [], multi: false },
      { question: '第二题', options: [{ label: '可选' }], multi: false },
    ],
  }
  const draft = emptyNeedsYouDraft(card)
  assert.equal(needsYouCanSubmit(card, draft, false), false)
  draft[0]!.text = ' 完全自定义一 '
  assert.equal(needsYouCanSubmit(card, draft, false), false, 'a half-filled multi-question card is not ready')
  draft[1]!.text = '完全自定义二'
  assert.equal(needsYouCanSubmit(card, draft, false), true)
  assert.equal(needsYouCanSubmit(card, draft, true), false, 'submitting locks the card')
  assert.deepEqual(buildNeedsYouAnswers(card, draft), [
    { questionIndex: 0, optionIndexes: [], text: '完全自定义一' },
    { questionIndex: 1, optionIndexes: [], text: '完全自定义二' },
  ])
})

test('batch entries keep itemVersion/item.decisionId and only include ready cards', () => {
  const cards = buildNeedsYouCards(
    context({
      items: [
        item(405, { itemVersion: 3, decisionId: 'dec-405' }),
        item(406, { question: { text: '纯自由', decisions: [], imageCount: 0 }, decisionId: 'dec-406' }),
        item(407),
      ],
      storedDecisions: [
        { decisionId: 'dec-unmatched', ask: '独立？', options: [{ label: '可以' }], multi: false, status: 'open' },
      ],
    }),
  )
  const states = cards.map((card) => ({ card, draft: emptyNeedsYouDraft(card), summaryExpanded: false }))
  states[0]!.draft[0]!.optionIndexes = [0]
  states[1]!.draft[0]!.text = '只写自由文本'
  states[3]!.draft[0]!.optionIndexes = [0]
  const entries = buildNeedsYouBatchEntries(states)
  assert.equal(entries.length, 3)
  assert.deepEqual(entries[0], {
    itemNumber: 405,
    itemVersion: 3,
    decisionId: 'dec-405',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.deepEqual(entries[1], {
    itemNumber: 406,
    itemVersion: 1,
    decisionId: 'dec-406',
    answers: [{ questionIndex: 0, optionIndexes: [], text: '只写自由文本' }],
  })
  assert.deepEqual(entries[2], {
    decisionId: 'dec-unmatched',
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  assert.equal('itemNumber' in entries[2]!, false)
})

test('footer batch summary follows filled count, total, submitting and closed labels', () => {
  const cards = buildNeedsYouCards(
    context({
      items: [item(405), item(406), item(407)],
    }),
  )
  const states = cards.map((card) => ({ card, draft: emptyNeedsYouDraft(card), summaryExpanded: false }))
  let summary = needsYouBatchSummary(states, false)
  assert.equal(summary.label, '请至少填写 1 项')
  assert.equal(summary.disabled, true)
  assert.equal(needsYouBatchSummary([], false).disabled, true)
  assert.equal(needsYouBatchSummary([], false).label, '请至少填写 1 项')

  states[0]!.draft[0]!.optionIndexes = [0]
  summary = needsYouBatchSummary(states, false)
  assert.equal(summary.filled, 1)
  assert.equal(summary.label, '提交已填写的 1 项（共 3 项）')
  assert.equal(summary.disabled, false)

  states[0]!.draft[0]!.text = '自由文字'
  states[1]!.draft[0]!.optionIndexes = [0]
  summary = needsYouBatchSummary(states, false)
  assert.equal(summary.label, '提交已填写的 2 项（共 3 项）')
  states[2]!.draft[0]!.optionIndexes = [0]
  assert.equal(needsYouBatchSummary(states, false).label, '提交全部 3 项')
  assert.equal(needsYouBatchSummary(states, true).label, '提交中…')
  assert.equal(needsYouBatchSummary(states, true).disabled, true)
  assert.equal(needsYouBatchSummary(states, false, true).label, '会话已关闭')
  assert.equal(needsYouBatchSummary(states, false, true).disabled, true)
  assert.equal(needsYouBatchSummary(states.slice(0, 1), false).label, '确认提交')
})

test('conflict text and stale-context detection cover 404/409 and mismatch payloads', () => {
  assert.match(needsYouConflictText('item_changed'), /该决策状态已更新/)
  assert.match(needsYouConflictText('item_changed'), /草稿已保留/)
  assert.match(needsYouConflictText('decision_closed'), /已关闭或已处理/)
  assert.match(needsYouConflictText('not_found'), /未找到该待确认项/)
  assert.match(needsYouConflictText('invalid_entry', '选项无效'), /选项无效/)
  assert.match(needsYouConflictText(undefined, undefined), /刷新后重试/)

  assert.equal(isStaleNeedsYouContextError(Object.assign(new Error('missing'), { status: 404 })), true)
  assert.equal(isStaleNeedsYouContextError(Object.assign(new Error('冲突'), { status: 409 })), true)
  assert.equal(isStaleNeedsYouContextError(Object.assign(new Error('bad'), { code: 'decision_mismatch' })), true)
  assert.equal(isStaleNeedsYouContextError(new Error('decisionId 与该拍板项不匹配')), true)
  assert.equal(isStaleNeedsYouContextError(new Error('网络断开')), false)
  assert.deepEqual(needsYouErrorInfo(Object.assign(new Error('该拍板项已变化'), { status: 409, code: 'item_changed' })), {
    status: 409,
    code: 'item_changed',
    message: '该拍板项已变化',
  })
})


test('open-item filtering normalizes explicit status, keeps no-status compatibility, and never resurrects filtered cards', () => {
  const cards = buildNeedsYouCards(
    context({
      items: [
        item(405, { status: 'in_progress' }),
        item(406, { status: 'DONE' }),
        item(407, { status: 'cancelled' }),
        item(408, { status: 'NEEDS-YOU' }),
        item(409, { status: undefined }),
      ],
      storedDecisions: [],
    }),
  )
  assert.deepEqual(cards.map((card) => card.key), ['item:408', 'item:409'])
  assert.equal(cards[0]?.status, 'needs_you')

  const onlyFiltered = buildNeedsYouCards(
    context({
      items: [item(405, { status: 'in_progress', question: { text: '历史问题？', decisions: [question()], imageCount: 0 } })],
      storedDecisions: [],
    }),
  )
  assert.deepEqual(onlyFiltered, [], 'top-level fallback must not resurrect a filtered non-open Item')

  const closedReadOnly = buildNeedsYouCards(
    context({
      closed: true,
      items: [item(405, { status: 'in_progress' }), item(406, { status: 'needs_you' })],
      storedDecisions: [],
    }),
  )
  assert.deepEqual(closedReadOnly.map((card) => card.key), ['item:406'], 'closed chats still render open cards read-only')
})

test('reconcileNeedsYouDraft preserves version-only/reorder answers and clears semantic mismatches', () => {
  const makeCard = (
    overrides: {
      question?: string
      text?: string
      options?: { label: string; detail?: string }[]
      multi?: boolean
    } = {},
  ): NeedsYouCard =>
    buildNeedsYouCards(
      context({
        items: [
          item(405, {
            itemVersion: 2,
            question: {
              text: overrides.text ?? '选择策略？',
              decisions: [
                {
                  question: overrides.question ?? '选择策略？',
                  options: overrides.options ?? [
                    { label: '允许', detail: '放行' },
                    { label: '拒绝', detail: '拦截' },
                  ],
                  multi: overrides.multi ?? false,
                },
              ],
              imageCount: 0,
            },
          }),
        ],
      }),
    )[0]!

  const baseCard = makeCard()
  const baseDraft = [{ optionIndexes: [0], text: '补充备注' }]

  const versionOnly = reconcileNeedsYouDraft(baseCard, makeCard(), baseDraft)
  assert.deepEqual(versionOnly.draft, baseDraft)
  assert.equal(versionOnly.reconfirmNotice, undefined)
  assert.equal(versionOnly.clearedSelection, false)

  const reordered = reconcileNeedsYouDraft(
    baseCard,
    makeCard({ options: [{ label: '拒绝', detail: '拦截' }, { label: '允许', detail: '放行' }] }),
    baseDraft,
  )
  assert.deepEqual(reordered.draft, [{ optionIndexes: [1], text: '补充备注' }])
  assert.equal(reordered.reconfirmNotice, undefined)
  assert.equal(reordered.clearedSelection, false)

  const rewritten = reconcileNeedsYouDraft(
    baseCard,
    makeCard({ options: [{ label: '拒绝', detail: '拦截' }, { label: '改为部分允许' }] }),
    baseDraft,
  )
  assert.deepEqual(rewritten.draft, [{ optionIndexes: [], text: '补充备注', reconfirm: true }])
  assert.match(rewritten.reconfirmNotice ?? '', /选项已更新/)
  assert.match(rewritten.reconfirmNotice ?? '', /原选择已清空/)
  assert.equal(rewritten.clearedSelection, true)

  const added = reconcileNeedsYouDraft(
    baseCard,
    makeCard({ options: [{ label: '允许', detail: '放行' }, { label: '拒绝', detail: '拦截' }, { label: '新增' }] }),
    baseDraft,
  )
  assert.deepEqual(added.draft, [{ optionIndexes: [], text: '补充备注', reconfirm: true }])

  const duplicated = reconcileNeedsYouDraft(
    baseCard,
    makeCard({ options: [{ label: '允许', detail: '放行' }, { label: '允许', detail: '放行' }] }),
    baseDraft,
  )
  assert.deepEqual(duplicated.draft, [{ optionIndexes: [], text: '补充备注', reconfirm: true }])

  const duplicateSource = reconcileNeedsYouDraft(
    makeCard({ options: [{ label: '允许' }, { label: '允许' }, { label: '拒绝' }] }),
    makeCard({ options: [{ label: '允许' }, { label: '拒绝' }, { label: '允许' }] }),
    [{ optionIndexes: [0], text: '' }],
  )
  assert.deepEqual(duplicateSource.draft, [{ optionIndexes: [], text: '', reconfirm: true }])

  const changedQuestion = reconcileNeedsYouDraft(baseCard, makeCard({ question: '新的题目？' }), baseDraft)
  assert.deepEqual(changedQuestion.draft, [{ optionIndexes: [], text: '补充备注', reconfirm: true }])
  assert.match(changedQuestion.reconfirmNotice ?? '', /题目已更新/)
  assert.match(changedQuestion.reconfirmNotice ?? '', /原选择已清空/)

  const changedMulti = reconcileNeedsYouDraft(baseCard, makeCard({ multi: true }), baseDraft)
  assert.deepEqual(changedMulti.draft, [{ optionIndexes: [], text: '补充备注', reconfirm: true }])
  assert.match(changedMulti.reconfirmNotice ?? '', /题目已更新/)

  const textOnly = reconcileNeedsYouDraft(
    baseCard,
    makeCard({ options: [{ label: '全新选项' }] }),
    [{ optionIndexes: [], text: '只写了文本' }],
  )
  assert.deepEqual(textOnly.draft, [{ optionIndexes: [], text: '只写了文本', reconfirm: true }])
  assert.match(textOnly.reconfirmNotice ?? '', /选项已更新/)
  assert.doesNotMatch(textOnly.reconfirmNotice ?? '', /原选择已清空/)

  const noPriorAnswer = reconcileNeedsYouDraft(baseCard, makeCard({ question: '换题？' }), [{ optionIndexes: [], text: '' }])
  assert.deepEqual(noPriorAnswer.draft, [{ optionIndexes: [], text: '' }])
  assert.equal(noPriorAnswer.reconfirmNotice, undefined)

  const staleCard = makeCard()
  const staleDraft = [{ optionIndexes: [], text: '被保留文本', reconfirm: true }]
  const staleInfo = needsYouCardStatusInfo(staleCard, staleDraft)
  assert.equal(staleInfo.kind, 'reconfirm')
  assert.equal(staleInfo.label, '待重新确认')
  assert.equal(staleInfo.ready, false)
  assert.equal(needsYouQuestionAnswered(staleCard, staleDraft, 0), false)
  assert.equal(needsYouFreeTextReady(staleCard, staleDraft, 0), false)
  assert.deepEqual(buildNeedsYouAnswers(staleCard, staleDraft), [])
})

test('batch summary disables submit while a card is refreshing and batch entries never duplicate keys', () => {
  const card: NeedsYouCard = buildNeedsYouCards(context({ items: [item(405)] }))[0]!
  const state: NeedsYouCardState = {
    card,
    draft: [{ optionIndexes: [0], text: '' }],
    summaryExpanded: false,
  }
  let summary = needsYouBatchSummary([state], false)
  assert.equal(summary.disabled, false)
  state.refreshing = true
  summary = needsYouBatchSummary([state], false)
  assert.equal(summary.disabled, true)
  state.refreshing = false
  const duplicateEntries = buildNeedsYouBatchEntries([state, state, { ...state, card: { ...card, key: 'item:405-copy' } }])
  assert.equal(duplicateEntries.length, 1)
  assert.equal(duplicateEntries[0]?.itemNumber, 405)
})

test('short summaries stay unclamped and only long content triggers the fallback expand affordance', () => {
  assert.equal(needsYouSummaryLikelyLong('短摘要'), false)
  assert.equal(needsYouSummaryLikelyLong('a'.repeat(90)), false)
  assert.equal(needsYouSummaryLikelyLong('说明'.repeat(70)), true)
  assert.equal(needsYouSummaryLikelyLong('一行\n两行\n三行\n四行'), true)
})

/* ------------------------------------------------------------------ mounted drawer integration */

type FakeHandler = (event: unknown) => void

function makeFakeRoot() {
  let html = ''
  let inside = false
  const classes = new Set<string>()
  const handlers: Record<string, FakeHandler> = {}
  let activeElement: any = {
    dataset: {},
    focus() {
      activeElement = innerFocus
    },
  }
  const innerFocus = {
    dataset: {} as Record<string, string>,
    scrollTop: 0,
    focus() {
      activeElement = innerFocus
    },
  }
  const root: any = {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
      if (activeElement === innerFocus) activeElement = { dataset: {}, focus() {} }
    },
    classList: {
      add(name: string) {
        classes.add(name)
      },
      remove(name: string) {
        classes.delete(name)
      },
      contains(name: string) {
        return classes.has(name)
      },
    },
    addEventListener(type: string, handler: FakeHandler) {
      handlers[type] = handler
    },
    querySelector() {
      return innerFocus
    },
    contains(node: unknown) {
      return node === innerFocus
    },
  }
  ;(globalThis as { document?: unknown }).document = {
    get activeElement() {
      return activeElement
    },
    set activeElement(value: unknown) {
      activeElement = value
    },
  }
  return {
    root,
    handlers,
    classes,
    getHtml: () => html,
    isFocusedInside: () => activeElement === innerFocus,
  }
}

function actionTarget(options: {
  cardKey?: string
  nyOption?: string
  nySource?: string
  nySummary?: string
  nyRefreshCard?: string
  ny?: string
  disabled?: boolean
}): unknown {
  const target: any = {
    dataset: {
      ...(options.nyOption != null ? { nyOption: options.nyOption } : {}),
      ...(options.nySource != null ? { nySource: options.nySource } : {}),
      ...(options.nySummary != null ? { nySummary: options.nySummary } : {}),
      ...(options.nyRefreshCard != null ? { nyRefreshCard: options.nyRefreshCard } : {}),
      ...(options.ny != null ? { ny: options.ny } : {}),
    },
    disabled: Boolean(options.disabled),
    closest(selector: string) {
      if (selector === '[data-ny-option]') return options.nyOption != null ? target : null
      if (selector === '[data-card-key]') {
        return options.cardKey ? { dataset: { cardKey: options.cardKey } } : null
      }
      if (selector === '[data-ny-source]') return options.nySource != null ? target : null
      if (selector === '[data-ny-summary]') return options.nySummary != null ? target : null
      if (selector === '[data-ny-refresh-card]') return options.nyRefreshCard != null ? target : null
      if (selector === '[data-ny]') return options.ny != null ? target : null
      if (selector === '[data-ny="backdrop"]') return options.ny === 'backdrop' ? target : null
      return null
    },
  }
  return target
}

function inputTarget(cardKey: string, questionIndex: number, value: string): unknown {
  const target: any = {
    dataset: { nyAnswer: String(questionIndex) },
    value,
    closest(selector: string) {
      if (selector === '[data-card-key]') return { dataset: { cardKey } }
      return null
    },
  }
  return target
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

test('mounted drawer renders all cards at once, supports cancel/free-text/source/partial submit', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  const toasts: string[] = []
  let submittedCount = 0
  let batchReply: unknown = { ok: true, sent: 2 }
  let sourceError: unknown = null
  const ctx = context({
    chatId: 'chat-ny-review',
    items: [
      item(405, {
        itemVersion: 3,
        decisionId: 'dec-405',
        question: { text: '默认排序？', decisions: [{ question: '默认排序？', options: [{ label: '是，按更新时间倒序', recommended: true }, { label: '仅新建视图' }], multi: false }], imageCount: 0 },
        coreSummary: '新版工作台导出的报表列顺序调整，需确认默认排序是否生效。',
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: '产品经理', botId: 'bot-pm' },
          { role: 'relay', kind: 'bot', botName: '小秘书', botId: 'bot-orchestrator' },
        ],
        downstreamChatId: 'chat-ny-pm',
        downstreamBotName: '产品经理',
      }),
      item(406, {
        itemVersion: 1,
        decisionId: 'dec-406',
        question: { text: '缓存清理？', decisions: [{ question: '缓存清理？', options: [{ label: '发布脚本自动清理旧键', recommended: true }, { label: '保留双写过渡' }], multi: false }], imageCount: 0 },
        coreSummary: '自动化巡检发现测试环境缓存策略存在两种兼容写法。',
        downstreamChatId: undefined,
        downstreamBotName: undefined,
      }),
      item(407, {
        itemVersion: 1,
        decisionId: 'dec-407',
        question: { text: '日志周期？', decisions: [{ question: '日志周期？', options: [{ label: '缩短为 14 天', recommended: true }, { label: '维持 30 天' }], multi: false }], imageCount: 0 },
        coreSummary: '日志归档任务默认保留周期目前为 30 天。',
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: '架构师' },
          { role: 'relay', kind: 'bot', botName: '小秘书' },
        ],
        downstreamChatId: 'chat-ny-arch',
        downstreamBotName: '架构师',
      }),
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') {
          if (input.source === 'downstream' && sourceError) throw sourceError
          if (input.source === 'downstream') {
            return context({
              chatId: 'chat-ny-review',
              explanation: {
                source: 'downstream',
                sourceChatId: 'chat-ny-pm',
                sourceBotName: '产品经理',
                entries: [{ role: 'assistant', markdown: '## 产品经理的原始说明（来源 Bot 原话）\n\n- 倾向于方案 A。' }],
                hasMore: false,
              },
            })
          }
          return ctx
        }
        if (name === 'taskflow.answerNeedsYouBatch') return batchReply
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onToast(message) {
        toasts.push(message)
      },
      onSubmitted() {
        submittedCount += 1
      },
    })
    drawer.open({ chatId: 'chat-ny-review', title: '卡片标题', summary: '卡片摘要' })
    await tick()
    let html = harness.getHtml()
    assert.equal(harness.isFocusedInside(), true, 'focus lands inside the drawer')
    assert.match(html, /待确认/)
    assert.match(html, /3 项/)
    assert.match(html, /已填 <span class="tf-ny-progress__num" data-ny-progress>0 \/ 3/)
    assert.doesNotMatch(html, /tf-ny-pager|前序对话脉络|展开更早对话/)
    assert.match(html, /data-card-key="item:405"/)
    assert.match(html, /data-card-key="item:406"/)
    assert.match(html, /data-card-key="item:407"/)
    assert.match(html, /data-has-source="true"/)
    assert.match(html, /data-card-key="item:406" data-has-source="false"/)
    assert.doesNotMatch(html, /data-ny-source="item:406"/)
    assert.match(html, /data-ny-source="item:405"/)
    assert.match(html, /data-ny-source="item:407"/)
    assert.doesNotMatch(html, /tf-ny-option is-selected/, 'no recommended option is preselected')
    let contextCalls = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext')
    assert.equal(contextCalls.length, 1)
    assert.deepEqual(contextCalls[0]?.input, { chatId: 'chat-ny-review', limit: 8, includeOrchestratorBrief: true })

    // Card 1 · select recommended option -> green recommended pill + cancel hint.
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    html = harness.getHtml()
    assert.match(html, /tf-ny-pill--recommended">已选推荐/)
    assert.match(html, /tf-ny-cancel-hint"[^>]*>再次点击已选项可取消选择/)
    assert.match(html, /已填 <span class="tf-ny-progress__num" data-ny-progress>1 \/ 3/)

    // Card 2 · select then click again to cancel; then type free text -> blue ready border + custom pill.
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    html = harness.getHtml()
    assert.match(html, /data-card-key="item:406"[\s\S]*?tf-ny-pill--pending">待作答/)
    harness.handlers.input!({ target: inputTarget('item:406', 0, '先保留旧键并加一条启动告警日志') })
    html = harness.getHtml()
    assert.match(html, /data-card-key="item:406"[\s\S]*?tf-ny-pill--custom">自定义回复已就绪/)
    assert.match(html, /class="tf-ny-answer is-ready"[^>]*data-ny-answer="0"/)
    assert.match(html, /已填 <span class="tf-ny-progress__num" data-ny-progress>2 \/ 3/)
    assert.match(html, /提交已填写的 2 项（共 3 项）/)

    // Downstream source words fetch both itemNumber + decisionId; drafts survive.
    harness.handlers.click!({ target: actionTarget({ nySource: 'item:405' }) })
    await tick()
    const sourceCall = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext').slice(-1)[0]
    assert.deepEqual(sourceCall?.input, {
      chatId: 'chat-ny-review',
      source: 'downstream',
      limit: 8,
      itemNumber: 405,
      decisionId: 'dec-405',
    })
    html = harness.getHtml()
    assert.match(html, /产品经理的原始说明（来源 Bot 原话）/)
    assert.match(html, /先保留旧键并加一条启动告警日志/)

    // A stale 404/409 source fetch shows a Chinese notice + refresh affordance and keeps drafts.
    sourceError = Object.assign(new Error('decisionId 与该拍板项不匹配'), { status: 409, code: 'decision_mismatch' })
    harness.handlers.click!({ target: actionTarget({ nySource: 'item:407' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /来源原话暂不可用：该待确认项可能已更新或已关闭/)
    assert.match(html, /data-ny-refresh-card="item:407"/)
    assert.match(html, /先保留旧键并加一条启动告警日志/, 'source failure never drops drafts')
    sourceError = null

    // Partial submit sends exactly the two ready entries and keeps the drawer open with card 3.
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const batchCall = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]
    assert.ok(batchCall)
    const entries = batchCall?.input.entries as Record<string, unknown>[]
    assert.equal(entries.length, 2)
    assert.deepEqual(entries[0], {
      itemNumber: 405,
      itemVersion: 3,
      decisionId: 'dec-405',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.deepEqual(entries[1], {
      itemNumber: 406,
      itemVersion: 1,
      decisionId: 'dec-406',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '先保留旧键并加一条启动告警日志' }],
    })
    html = harness.getHtml()
    assert.equal(drawer.isOpen(), true, 'partial success keeps the drawer open')
    assert.match(html, /1 项/)
    assert.match(html, /已填 <span class="tf-ny-progress__num" data-ny-progress>0 \/ 1/)
    assert.match(html, /请至少填写 1 项/)
    assert.doesNotMatch(html, /data-card-key="item:405"/)
    assert.doesNotMatch(html, /data-card-key="item:406"/)
    assert.match(html, /data-card-key="item:407"/)
    assert.equal(submittedCount, 1)

    // Finish the last card -> auto-close + toast.
    harness.handlers.input!({ target: inputTarget('item:407', 0, '缩短为 14 天并观察一周') })
    html = harness.getHtml()
    assert.match(html, /确认提交/)
    batchReply = { ok: true, sent: 1 }
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(drawer.isOpen(), false)
    assert.equal(harness.getHtml(), '')
    assert.equal(harness.classes.has('tf-hidden'), true)
    assert.deepEqual(toasts, ['已提交全部待确认项'])
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('batch conflict keeps every draft, highlights only the conflicting card, and refresh clears it', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  let batchMode: 'conflict' | 'network' | 'ok' = 'conflict'
  let refreshedVersion = 1
  const ctxFor = (): NeedsYouContextResponse =>
    context({
      chatId: 'chat-ny-conflict',
      items: [
        item(405, { itemVersion: 3, decisionId: 'dec-405' }),
        item(406, { itemVersion: refreshedVersion, decisionId: 'dec-406' }),
      ],
    })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return ctxFor()
        if (name === 'taskflow.answerNeedsYouBatch') {
          if (batchMode === 'conflict') {
            return {
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                {
                  index: 1,
                  itemNumber: 406,
                  decisionId: 'dec-406',
                  code: 'item_changed',
                  message: '该拍板项版本已变化，请刷新后重试',
                  currentVersion: 2,
                },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            }
          }
          if (batchMode === 'network') return { ok: false, error: '网络异常，未提交' }
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, { onToast() {}, onSubmitted() {} })
    drawer.open({ chatId: 'chat-ny-conflict' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    harness.handlers.input!({ target: inputTarget('item:405', 0, '卡片 1 草稿') })
    harness.handlers.input!({ target: inputTarget('item:406', 0, '卡片 2 草稿') })
    let html = harness.getHtml()
    assert.match(html, /提交全部 2 项/)

    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const firstBatch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    const firstId = String(firstBatch.input.clientRequestId)
    assert.ok(firstId.length > 0)
    html = harness.getHtml()
    assert.match(html, /提交冲突：该决策状态已更新，你的自定义草稿已保留，刷新后可直接重试/)
    assert.match(html, /data-card-key="item:406"[\s\S]*?tf-ny-card-conflict/)
    assert.equal((html.match(/class="tf-ny-card-conflict tf-ny-conflict"/g) ?? []).length, 1, 'only the conflicting card is highlighted')
    assert.equal((html.match(/class="tf-ny-option is-selected"/g) ?? []).length, 2, 'both selected drafts are preserved')
    assert.match(html, /卡片 1 草稿/)
    assert.match(html, /卡片 2 草稿/)

    // Same draft retry reuses the same clientRequestId.
    batchMode = 'network'
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const secondBatch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    assert.equal(secondBatch.input.clientRequestId, firstId)
    html = harness.getHtml()
    assert.match(html, /提交失败：网络异常，未提交/)
    assert.match(html, /卡片 1 草稿/)
    assert.match(html, /卡片 2 草稿/)

    // A draft change refreshes the idempotency key.
    harness.handlers.input!({ target: inputTarget('item:405', 0, '卡片 1 草稿-已修改') })
    batchMode = 'ok'
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const thirdBatch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    assert.notEqual(thirdBatch.input.clientRequestId, firstId)
    // That submit succeeded and closed the drawer; reopen to exercise refresh-card in isolation.
    assert.equal(drawer.isOpen(), false)

    drawer.open({ chatId: 'chat-ny-conflict' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    batchMode = 'conflict'
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.match(harness.getHtml(), /class="tf-ny-card-conflict tf-ny-conflict"/)
    refreshedVersion = 2
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:406' }) })
    await tick()
    html = harness.getHtml()
    assert.doesNotMatch(html, /tf-ny-card-conflict/, 'refresh-card clears the conflict')
    assert.equal((html.match(/class="tf-ny-option is-selected"/g) ?? []).length, 2, 'refresh keeps both drafts')
    batchMode = 'ok'
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const finalBatch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    const finalEntries = finalBatch.input.entries as Record<string, unknown>[]
    assert.equal(finalEntries[1]?.itemVersion, 2, 'refreshed version is sent back')
    assert.equal(drawer.isOpen(), false)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refresh-card removes a disappeared card with a notice while keeping other drafts', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  let returnItems: NonNullable<NeedsYouContextResponse['items']> = [
    item(405),
    item(406),
  ]
  const toasts: string[] = []
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string) => {
        if (name === 'taskflow.getNeedsYouContext') {
          return context({ chatId: 'chat-ny-gone', items: returnItems })
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onToast(message) {
        toasts.push(message)
      },
      onSubmitted() {},
    })
    drawer.open({ chatId: 'chat-ny-gone' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:405', 0, '保留的草稿') })
    returnItems = [item(405)]
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:406' }) })
    await tick()
    const html = harness.getHtml()
    assert.doesNotMatch(html, /data-card-key="item:406"/)
    assert.match(html, /data-card-key="item:405"/)
    assert.match(html, /保留的草稿/)
    assert.match(html, /该待确认项已关闭或已被处理，已从列表移除/)
    assert.deepEqual(toasts, ['该待确认项已关闭或已被处理，已从列表移除'])
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('multi-question, no-option and unmatched stored decision cards render and batch submit', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  const ctx = context({
    chatId: 'chat-ny-mixed',
    items: [
      item(405, {
        itemVersion: 2,
        decisionId: 'dec-405',
        question: {
          text: '请确定本次改版范围？',
          decisions: [
            {
              question: '桌面端保留哪些交互能力？',
              options: [
                { label: '原地展开 Worker 清单', recommended: true },
                { label: '仅纯文本摘要' },
              ],
              multi: true,
            },
            {
              question: '手机端发布节奏如何安排？',
              options: [{ label: '双端同周发布' }, { label: '手机端延后一个版本' }],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        coreSummary: '两个问题分别作答。',
      }),
      item(406, {
        itemVersion: 1,
        decisionId: 'dec-406',
        question: { text: '请直接写下发布说明', decisions: [], imageCount: 0 },
        coreSummary: '无预设选项。',
      }),
    ],
    storedDecisions: [
      {
        decisionId: 'dec-unmatched',
        ask: '日志压缩是否启用 gzip？',
        options: [{ label: '启用 gzip', recommended: true }, { label: '保持原始日志' }],
        multi: false,
        context: '独立背景说明',
        status: 'open',
      },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return ctx
        if (name === 'taskflow.answerNeedsYouBatch') return { ok: true, sent: (input.entries as unknown[]).length }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-ny-mixed' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /3 项/)
    assert.match(html, /已填 <span class="tf-ny-progress__num" data-ny-progress>0 \/ 3/)
    assert.match(html, /data-card-key="dec:dec-unmatched"/)
    assert.equal((html.match(/data-ny-answer="/g) ?? []).length, 4, 'two sub-questions + one free-text item + standalone decision')
    assert.match(html, /独立背景说明/)

    // Half-filled multi-question card: inline hint, not counted as ready.
    harness.handlers.input!({ target: inputTarget('item:405', 0, '只填第一题') })
    html = harness.getHtml()
    assert.match(html, /还有 1 题未填写/)
    assert.match(html, /data-ny-progress>0 \/ 3/)
    assert.match(html, /请至少填写 1 项/)

    harness.handlers.input!({ target: inputTarget('item:405', 1, '第二题也写了自由文本') })
    html = harness.getHtml()
    assert.doesNotMatch(html, /还有 1 题未填写/)
    assert.match(html, /data-ny-progress>1 \/ 3/)
    assert.match(html, /data-card-key="item:405"[\s\S]*?tf-ny-pill--custom/)

    harness.handlers.input!({ target: inputTarget('item:406', 0, '发布说明补充自由文本') })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'dec:dec-unmatched', nyOption: 'dec:dec-unmatched|0:0' }) })
    html = harness.getHtml()
    assert.match(html, /data-ny-progress>3 \/ 3/)
    assert.match(html, /提交全部 3 项/)

    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const batch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    const entries = batch.input.entries as Record<string, unknown>[]
    assert.equal(entries.length, 3)
    assert.deepEqual(entries[0], {
      itemNumber: 405,
      itemVersion: 2,
      decisionId: 'dec-405',
      answers: [
        { questionIndex: 0, optionIndexes: [], text: '只填第一题' },
        { questionIndex: 1, optionIndexes: [], text: '第二题也写了自由文本' },
      ],
    })
    assert.deepEqual(entries[1], {
      itemNumber: 406,
      itemVersion: 1,
      decisionId: 'dec-406',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '发布说明补充自由文本' }],
    })
    assert.deepEqual(entries[2], {
      decisionId: 'dec-unmatched',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(drawer.isOpen(), false)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('closed context and initial fetch failure show clear Chinese states and keep the drawer usable', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  let mode: 'error' | 'closed' | 'ok' = 'error'
  let calls = 0
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string) => {
        if (name !== 'taskflow.getNeedsYouContext') return { ok: true }
        calls += 1
        if (mode === 'error') throw new Error('预览模拟的 agentRead 拉取失败')
        if (mode === 'closed') {
          return context({ chatId: 'chat-closed', closed: true, items: [item(405)] })
        }
        return context({ chatId: 'chat-closed', items: [item(405)] })
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-closed', summary: '宿主摘要' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /加载待确认项失败：预览模拟的 agentRead 拉取失败/)
    assert.match(html, /宿主摘要/)
    assert.match(html, /class="tf-ny-retry"/)
    assert.equal(html.includes('data-ny="backdrop"'), true)

    mode = 'closed'
    harness.handlers.click!({ target: actionTarget({ ny: 'retry' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /该会话已关闭，仅支持查看历史，无法继续提交待确认项。/)
    assert.match(html, /data-card-key="item:405"/)
    assert.match(html, /<button class="tf-ny-submit" type="button" data-ny="submit" disabled[^>]*>会话已关闭<\/button>/)
    assert.match(html, /<textarea[^>]*disabled/)
    assert.equal(calls >= 2, true)

    // Esc/close path remains usable; reopening fresh works.
    drawer.close()
    assert.equal(drawer.isOpen(), false)
    mode = 'ok'
    drawer.open({ chatId: 'chat-closed' })
    await tick()
    html = harness.getHtml()
    assert.doesNotMatch(html, /该会话已关闭/)
    assert.match(html, /data-ny-progress>0 \/ 1/)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

/* ------------------------------------------------------------------ v0.14.0 review R1 regressions */

test('jump passes the saved chatId and botId after close clears drawer state', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const jumpCalls: Array<[string, string | undefined]> = []
  const closedChats: string[] = []
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async () =>
        context({
          chatId: 'chat-jump',
          items: [item(405)],
        }),
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      botIdForChat(chatId) {
        return chatId === 'chat-jump' ? 'bot-jump' : undefined
      },
      onJump(chatId, botId) {
        jumpCalls.push([chatId, botId])
      },
      onClosed(chatId) {
        closedChats.push(chatId)
        return true
      },
    })
    drawer.open({ chatId: 'chat-jump' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'jump' }) })
    assert.equal(drawer.isOpen(), false)
    assert.deepEqual(jumpCalls, [['chat-jump', 'bot-jump']])
    assert.deepEqual(closedChats, ['chat-jump'])
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('in-progress item carrying a historical question never enters the list or batch', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') {
          return context({
            chatId: 'chat-filter',
            items: [
              item(405, {
                status: 'in_progress',
                question: { text: '历史问题？', decisions: [question({ question: '历史问题？' })], imageCount: 0 },
              }),
              item(406, { status: 'needs_you' }),
              item(407, { status: 'done' }),
            ],
          })
        }
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-filter' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /1 项/)
    assert.match(html, /data-ny-progress>0 \/ 1/)
    assert.doesNotMatch(html, /data-card-key="item:405"/)
    assert.doesNotMatch(html, /data-card-key="item:407"/)
    assert.match(html, /data-card-key="item:406"/)
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.equal(entries[0]?.itemNumber, 406)
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refresh remaps uniquely reordered options but clears rewritten options into re-confirm state', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let nextQuestion: { text: string; decisions: NeedsYouQuestion[]; imageCount: number } = {
    text: '选择策略？',
    decisions: [
      {
        question: '选择策略？',
        options: [{ label: '允许', detail: '放行' }, { label: '拒绝', detail: '拦截' }],
        multi: false,
      },
    ],
    imageCount: 0,
  }
  const ctxFor = (itemVersion: number): NeedsYouContextResponse =>
    context({
      chatId: 'chat-reconcile',
      items: [
        item(405, {
          itemVersion,
          decisionId: 'dec-405',
          question: nextQuestion,
        }),
      ],
    })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return ctxFor(1)
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-reconcile' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.input!({ target: inputTarget('item:405', 0, '保留备注') })
    nextQuestion = {
      text: '选择策略？',
      decisions: [
        {
          question: '选择策略？',
          options: [{ label: '拒绝', detail: '拦截' }, { label: '允许', detail: '放行' }],
          multi: false,
        },
      ],
      imageCount: 0,
    }
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /<button class="tf-ny-option is-selected"[^>]*aria-checked="true" data-ny-option="item:405\|0:1"/)
    assert.doesNotMatch(html, /<button class="tf-ny-option is-selected"[^>]*data-ny-option="item:405\|0:0"/)
    assert.match(html, /保留备注/)
    assert.doesNotMatch(html, /tf-ny-pill--reconfirm/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const reorderEntries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.deepEqual(reorderEntries[0]?.answers, [{ questionIndex: 0, optionIndexes: [1], text: '保留备注' }])
    assert.equal(drawer.isOpen(), false)

    // Reopen and refresh with a rewritten option: selection clears, free text stays but needs re-confirm.
    nextQuestion = {
      text: '选择策略？',
      decisions: [
        {
          question: '选择策略？',
          options: [{ label: '允许', detail: '放行' }, { label: '拒绝', detail: '拦截' }],
          multi: false,
        },
      ],
      imageCount: 0,
    }
    drawer.open({ chatId: 'chat-reconcile' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.input!({ target: inputTarget('item:405', 0, '保留备注') })
    nextQuestion = {
      text: '选择策略？',
      decisions: [
        {
          question: '选择策略？',
          options: [{ label: '允许', detail: '放行' }, { label: '改为部分允许' }],
          multi: false,
        },
      ],
      imageCount: 0,
    }
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    html = harness.getHtml()
    assert.doesNotMatch(html, /tf-ny-option is-selected/)
    assert.match(html, /保留备注/)
    assert.match(html, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(html, /tf-ny-reconfirm-hint[^>]*>选项已更新，原选择已清空，请核对并重新确认作答；如需沿用原自定义回复，请编辑确认或重新选择该题。/)
    assert.match(html, /<button class="tf-ny-submit"[^>]*disabled[^>]*>请至少填写 1 项<\/button>/)
    const batchCountBeforeEdit = batchCalls.length
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, batchCountBeforeEdit, 'a card needing re-confirmation cannot be submitted silently')
    harness.handlers.input!({ target: inputTarget('item:405', 0, '核对后的文本') })
    html = harness.getHtml()
    assert.match(html, /tf-ny-pill--custom">自定义回复已就绪/)
    assert.doesNotMatch(html, /tf-ny-pill--reconfirm/)
    assert.match(html, /确认提交/)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refresh key swap merges into one card/order position and blocks duplicate submission', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  const decisionOptions = [{ label: '允许', detail: '放行' }, { label: '拒绝', detail: '拦截' }]
  let returnContext = context({
    chatId: 'chat-merge',
    items: [
      item(405, {
        decisionId: undefined,
        itemVersion: 1,
        question: {
          text: '选择策略？',
          decisions: [{ question: '选择策略？', options: decisionOptions, multi: false }],
          imageCount: 0,
        },
      }),
    ],
    storedDecisions: [
      {
        decisionId: 'dec-405',
        ask: '选择策略？',
        options: decisionOptions,
        multi: false,
        context: '背景',
        status: 'open',
      },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-merge' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /2 项/)
    assert.match(html, /data-card-key="item:405"/)
    assert.match(html, /data-card-key="dec:dec-405"/)
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.input!({ target: inputTarget('item:405', 0, '原卡片草稿') })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'dec:dec-405', nyOption: 'dec:dec-405|0:1' }) })
    harness.handlers.input!({ target: inputTarget('dec:dec-405', 0, '旧卡草稿') })
    returnContext = context({
      chatId: 'chat-merge',
      items: [
        item(405, {
          decisionId: 'dec-405',
          itemVersion: 2,
          question: {
            text: '选择策略？',
            decisions: [{ question: '选择策略？', options: decisionOptions, multi: false }],
            imageCount: 0,
          },
        }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'dec:dec-405' }) })
    await tick()
    html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:405"/g) ?? []).length, 1)
    assert.equal((html.match(/data-card-key="dec:dec-405"/g) ?? []).length, 0)
    assert.match(html, /1 项/)
    assert.match(html, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(html, /合并冲突/)
    assert.match(html, /原卡片草稿/)
    assert.match(html, /旧卡草稿/)
    assert.match(html, /tf-ny-option is-selected/)
    const batchCountBefore = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').length
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(
      calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').length,
      batchCountBefore,
      'merged conflicting draft is not submitted',
    )
    harness.handlers.input!({ target: inputTarget('item:405', 0, '核对后的草稿') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const batch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    const entries = batch.input.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1, 'no duplicate submission for the merged target')
    assert.equal(entries[0]?.itemNumber, 405)
    assert.equal(entries[0]?.decisionId, 'dec-405')
    assert.equal(entries[0]?.itemVersion, 2)
    assert.deepEqual(entries[0]?.answers, [{ questionIndex: 0, optionIndexes: [0], text: '核对后的草稿' }])
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refresh key swap adopts the only draft when the existing target card is empty', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: Record<string, unknown>[] = []
  let returnContext = context({
    chatId: 'chat-merge-empty',
    items: [item(405, { decisionId: undefined, itemVersion: 1 })],
    storedDecisions: [
      {
        decisionId: 'dec-405',
        ask: '问题 405？',
        options: [{ label: '推荐选项' }, { label: '普通选项' }],
        multi: false,
        status: 'open',
      },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          calls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-merge-empty' })
    await tick()
    harness.handlers.input!({ target: inputTarget('dec:dec-405', 0, '唯一草稿') })
    returnContext = context({
      chatId: 'chat-merge-empty',
      items: [item(405, { decisionId: 'dec-405', itemVersion: 2 })],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'dec:dec-405' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:405"/g) ?? []).length, 1)
    assert.doesNotMatch(html, /data-card-key="dec:dec-405"/)
    assert.doesNotMatch(html, /tf-ny-pill--reconfirm/)
    assert.match(html, /唯一草稿/)
    assert.match(html, /tf-ny-pill--custom">自定义回复已就绪/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(calls.length, 1)
    const entries = calls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0]?.answers, [{ questionIndex: 0, optionIndexes: [], text: '唯一草稿' }])
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('submit is disabled and gated while any card refresh is in flight', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  let contextCalls = 0
  let releaseRefresh: ((value: NeedsYouContextResponse) => void) | null = null
  const batchCalls: Record<string, unknown>[] = []
  const ctx = context({
    chatId: 'chat-race',
    items: [item(405, { itemVersion: 1 }), item(406, { itemVersion: 1 })],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') {
          contextCalls += 1
          if (contextCalls === 1) return ctx
          return new Promise((resolve) => {
            releaseRefresh = resolve
          })
        }
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-race' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:406' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /<button class="tf-ny-submit"[^>]*disabled[^>]*>提交已填写的 1 项（共 2 项）<\/button>/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0, 'submit entry shares the same refreshing gate')
    assert.ok(releaseRefresh)
    releaseRefresh!(ctx)
    await tick()
    html = harness.getHtml()
    assert.match(html, /<button class="tf-ny-submit"[^>]*>提交已填写的 1 项（共 2 项）<\/button>/)
    assert.doesNotMatch(html, /<button class="tf-ny-submit"[^>]*disabled/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('partial submit keeps conflicts on cards that were not in the submitted batch', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const ctx = context({
    chatId: 'chat-conflict-keep',
    items: [item(405, { itemVersion: 1 }), item(406, { itemVersion: 1 })],
  })
  let first = true
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return ctx
        if (name === 'taskflow.answerNeedsYouBatch') {
          if (first) {
            first = false
            return {
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                { index: 0, itemNumber: 405, code: 'item_changed', message: '该拍板项版本已变化，请刷新后重试' },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            }
          }
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-conflict-keep' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /data-card-key="item:405"[\s\S]*?tf-ny-card-conflict/)
    // Drop 405 from the ready set without clearing its conflict, then submit only 406.
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    html = harness.getHtml()
    assert.equal(drawer.isOpen(), true)
    assert.match(html, /1 项/)
    assert.match(html, /data-card-key="item:405"[\s\S]*?tf-ny-card-conflict/)
    assert.match(html, /data-ny-refresh-card="item:405"/)
    assert.doesNotMatch(html, /data-card-key="item:406"/)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('single-question multi renders the multi hint, square checkbox marker, and escaped option detail', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async () =>
        context({
          chatId: 'chat-multi-hint',
          items: [
            item(405, {
              question: {
                text: '选择能力？',
                decisions: [
                  {
                    question: '选择能力？',
                    options: [
                      { label: '能力 A', detail: '<script>alert(1)</script>', recommended: true },
                      { label: '能力 B', detail: '说明 B' },
                    ],
                    multi: true,
                  },
                ],
                imageCount: 0,
              },
            }),
            item(406, {
              question: {
                text: '单选？',
                decisions: [
                  {
                    question: '单选？',
                    options: [{ label: '是' }, { label: '否' }],
                    multi: false,
                  },
                ],
                imageCount: 0,
              },
            }),
          ],
        }),
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-multi-hint' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /data-card-key="item:405"[\s\S]*?data-ny-multi-hint="single">可多选/)
    assert.equal((html.match(/tf-ny-option__checkbox/g) ?? []).length, 2)
    const card405Html = html.split('data-card-key="item:406"')[0] ?? ''
    assert.doesNotMatch(card405Html, /tf-ny-option__radio/)
    assert.equal((html.match(/tf-ny-option__radio/g) ?? []).length, 2, 'the single-choice card keeps round radio markers')
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
    assert.match(html, /说明 B/)
    assert.doesNotMatch(html, /data-card-key="item:406"[\s\S]*?可多选/)
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:1' }) })
    html = harness.getHtml()
    assert.equal((html.match(/tf-ny-option is-selected/g) ?? []).length, 2)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('downstream source words reject a mismatched source identity and recover on matching refresh', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  let sourceChatId = 'chat-other'
  let markdown = 'MISMATCHED_WORDS'
  const ctx = context({
    chatId: 'chat-source-id',
    items: [
      item(405, {
        itemVersion: 1,
        downstreamChatId: 'chat-owner',
        downstreamBotName: '负责 Bot',
        coreSummary: '来源校验场景',
      }),
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name !== 'taskflow.getNeedsYouContext') return { ok: true }
        if (input.source === 'downstream') {
          return context({
            chatId: 'chat-source-id',
            explanation: {
              source: 'downstream',
              sourceChatId,
              sourceBotName: '负责 Bot',
              entries: [{ role: 'assistant', markdown }],
              hasMore: false,
            },
          })
        }
        return ctx
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-source-id' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:405', 0, '草稿保留') })
    harness.handlers.click!({ target: actionTarget({ nySource: 'item:405' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /来源原话暂不可用：来源会话已更新，请刷新此项后重试。/)
    assert.doesNotMatch(html, /MISMATCHED_WORDS/)
    assert.match(html, /草稿保留/)
    assert.match(html, /data-ny-refresh-card="item:405"/)
    sourceChatId = 'chat-owner'
    markdown = 'MATCHED_WORDS'
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    await tick()
    html = harness.getHtml()
    assert.match(html, /MATCHED_WORDS/)
    assert.doesNotMatch(html, /来源会话已更新/)
    assert.match(html, /草稿保留/)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

function makeLiveFakeRoot() {
  let html = ''
  let renderCount = 0
  let cards: any[] = []
  let progressNode: any = null
  let submitNode: any = null
  let alertsNode: any = null
  let listNode: any = null
  let drawerNode: any = null
  const handlers: Record<string, FakeHandler> = {}
  const classes = new Set<string>()
  let activeElement: any = {
    dataset: {},
    closest() {
      return null
    },
    focus() {},
  }
  const camel = (value: string): string => value.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
  const attrsOf = (openTag: string): Record<string, string> => {
    const attrs: Record<string, string> = {}
    const re = /([a-zA-Z0-9_:-]+)(?:="([^"]*)")?/g
    let match: RegExpExecArray | null
    let first = true
    while ((match = re.exec(openTag))) {
      if (first) {
        first = false
        continue
      }
      attrs[match[1]!] = match[2] ?? ''
    }
    return attrs
  }
  const makeClassList = (initial: string) => {
    const set = new Set(initial.split(/\s+/).filter(Boolean))
    return {
      add(name: string) {
        set.add(name)
      },
      remove(name: string) {
        set.delete(name)
      },
      contains(name: string) {
        return set.has(name)
      },
      toggle(name: string, force?: boolean) {
        const next = force === undefined ? !set.has(name) : Boolean(force)
        if (next) set.add(name)
        else set.delete(name)
        return next
      },
      values: () => [...set],
    }
  }
  const makeNode = (tag: string, className: string, attrs: Record<string, string>, text = '') => {
    const classList = makeClassList(className)
    const node: any = {
      tagName: tag.toUpperCase(),
      dataset: {} as Record<string, string>,
      attrs: { ...attrs },
      textContent: text,
      innerHTML: '',
      scrollTop: 0,
      disabled: Object.prototype.hasOwnProperty.call(attrs, 'disabled'),
      classList,
      setAttribute(name: string, value: string) {
        node.attrs[name] = String(value)
      },
      getAttribute(name: string) {
        return node.attrs[name] ?? null
      },
      focus() {
        activeElement = node
      },
      closest() {
        return null
      },
    }
    Object.defineProperty(node, 'className', {
      get() {
        return classList.values().join(' ')
      },
      set(value: string) {
        classList.values().forEach((name: string) => classList.remove(name))
        for (const name of String(value).split(/\s+/).filter(Boolean)) classList.add(name)
      },
    })
    for (const [name, value] of Object.entries(attrs)) {
      if (name.startsWith('data-')) node.dataset[camel(name.slice(5))] = value
    }
    return node
  }
  const parse = () => {
    cards = []
    progressNode = null
    submitNode = null
    alertsNode = null
    listNode = makeNode('div', 'tf-ny-list', {})
    drawerNode = makeNode('aside', 'tf-ny-drawer', {})
    if (!html) return
    const progressMatch = /<span[^>]*\bdata-ny-progress\b[^>]*>([\s\S]*?)<\/span>/.exec(html)
    if (progressMatch) {
      progressNode = makeNode('span', 'tf-ny-progress__num', { 'data-ny-progress': '' }, progressMatch[1] ?? '')
    }
    const submitMatch = /<button([^>]*class="[^"]*tf-ny-submit[^"]*"[^>]*)>([\s\S]*?)<\/button>/.exec(html)
    if (submitMatch) {
      const attrs = attrsOf('button' + submitMatch[1])
      submitNode = makeNode('button', attrs.class ?? 'tf-ny-submit', attrs, (submitMatch[2] ?? '').replace(/<[^>]*>/g, ''))
      submitNode.disabled = /\bdisabled\b/.test(submitMatch[1] ?? '')
    }
    const alertsMatch = /<div class="([^"]*tf-ny-alerts[^"]*)"[^>]*>([\s\S]*?)<\/div>\s*<footer/.exec(html)
    if (alertsMatch) {
      alertsNode = makeNode('div', alertsMatch[1] ?? 'tf-ny-alerts', {})
      alertsNode.innerHTML = alertsMatch[2] ?? ''
    }
    const cardRe = /<section class="([^"]*tf-ny-card[^"]*)" data-card-key="([^"]*)"[^>]*>([\s\S]*?)<\/section>/g
    let cardMatch: RegExpExecArray | null
    while ((cardMatch = cardRe.exec(html))) {
      const key = cardMatch[2]!
      const inner = cardMatch[3] ?? ''
      const cardNode = makeNode('section', cardMatch[1] ?? 'tf-ny-card', { 'data-card-key': key })
      cardNode.dataset.cardKey = key
      const pillMatch = /<span class="([^"]*tf-ny-pill[^"]*)"[^>]*>([\s\S]*?)<\/span>/.exec(inner)
      const pillNode = pillMatch ? makeNode('span', pillMatch[1]!, {}, pillMatch[2] ?? '') : null
      const halfMatch = /<div class="([^"]*tf-ny-half-hint[^"]*)"[^>]*data-ny-half="([^"]*)"[^>]*>([\s\S]*?)<\/div>/.exec(inner)
      const halfNode = halfMatch
        ? makeNode('div', halfMatch[1]!, { 'data-ny-half': halfMatch[2]! }, halfMatch[3] ?? '')
        : null
      const reconfirmMatch = /<div class="([^"]*tf-ny-reconfirm-hint[^"]*)"[^>]*data-ny-reconfirm="([^"]*)"[^>]*>([\s\S]*?)<\/div>/.exec(inner)
      const reconfirmNode = reconfirmMatch
        ? makeNode('div', reconfirmMatch[1]!, { 'data-ny-reconfirm': reconfirmMatch[2]! }, reconfirmMatch[3] ?? '')
        : null
      const summaryWrapMatch = /<div class="([^"]*tf-ny-summary[^"]*)"/.exec(inner)
      const summaryWrap = summaryWrapMatch ? makeNode('div', summaryWrapMatch[1]!, {}) : null
      const summaryBody = /<div class="tf-ny-summary__body">/.test(inner) ? makeNode('div', 'tf-ny-summary__body', {}) : null
      const summaryToggleMatch = /<button class="([^"]*tf-ny-summary__toggle[^"]*)"[^>]*data-ny-summary="([^"]*)"[^>]*>([\s\S]*?)<\/button>/.exec(inner)
      const summaryToggle = summaryToggleMatch
        ? makeNode('button', summaryToggleMatch[1]!, { 'data-ny-summary': summaryToggleMatch[2]! }, summaryToggleMatch[3] ?? '')
        : null
      const optionNodes: any[] = []
      const optionRe = /<button class="([^"]*tf-ny-option[^"]*)"[^>]*data-ny-option="([^"]*)"[^>]*>/g
      let optionMatch: RegExpExecArray | null
      while ((optionMatch = optionRe.exec(inner))) {
        optionNodes.push(makeNode('button', optionMatch[1]!, { 'data-ny-option': optionMatch[2]! }))
      }
      const hintNodes: any[] = []
      const hintRe = /<div class="([^"]*tf-ny-cancel-hint[^"]*)"[^>]*data-ny-cancel-hint="([^"]*)"[^>]*>/g
      let hintMatch: RegExpExecArray | null
      while ((hintMatch = hintRe.exec(inner))) {
        hintNodes.push(makeNode('div', hintMatch[1]!, { 'data-ny-cancel-hint': hintMatch[2]! }))
      }
      const textareaNodes: any[] = []
      const textareaRe = /<textarea([^>]*class="[^"]*tf-ny-answer[^"]*"[^>]*)>/g
      let textareaMatch: RegExpExecArray | null
      while ((textareaMatch = textareaRe.exec(inner))) {
        const attrs = attrsOf('textarea' + textareaMatch[1])
        textareaNodes.push(makeNode('textarea', attrs.class ?? 'tf-ny-answer', attrs))
      }
      cardNode.querySelector = (selector: string) => {
        if (selector === '.tf-ny-pill') return pillNode
        if (selector === '[data-ny-half]') return halfNode
        if (selector === '[data-ny-reconfirm]') return reconfirmNode
        if (selector === '.tf-ny-summary') return summaryWrap
        if (selector === '.tf-ny-summary__body') return summaryBody
        if (selector === '[data-ny-summary]') return summaryToggle
        return null
      }
      cardNode.querySelectorAll = (selector: string) => {
        if (selector === '[data-ny-option]') return optionNodes
        if (selector === '[data-ny-cancel-hint]') return hintNodes
        if (selector === '[data-ny-answer]') return textareaNodes
        return []
      }
      cards.push(cardNode)
    }
  }
  const root: any = {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
      renderCount += 1
      parse()
      if (activeElement && !root.contains(activeElement)) activeElement = null
    },
    classList: {
      add(name: string) {
        classes.add(name)
      },
      remove(name: string) {
        classes.delete(name)
      },
      contains(name: string) {
        return classes.has(name)
      },
    },
    addEventListener(type: string, handler: FakeHandler) {
      handlers[type] = handler
    },
    contains(node: unknown) {
      return node === drawerNode || cards.includes(node as any)
    },
    querySelector(selector: string) {
      if (selector === '[data-ny-progress]') return progressNode
      if (selector === '[data-ny="submit"]') return submitNode
      if (selector === '.tf-ny-alerts') return alertsNode
      if (selector === '.tf-ny-list') return listNode
      if (selector === '.tf-ny-drawer') return drawerNode
      return null
    },
    querySelectorAll(selector: string) {
      if (selector === '[data-card-key]') return cards
      return []
    },
  }
  ;(globalThis as { document?: unknown }).document = {
    get activeElement() {
      return activeElement
    },
    set activeElement(value: unknown) {
      activeElement = value
    },
  }
  return {
    root,
    handlers,
    classes,
    getHtml: () => html,
    getRenderCount: () => renderCount,
    getProgressNode: () => progressNode,
    getSubmitNode: () => submitNode,
    findCard: (key: string) => cards.find((node) => node.dataset.cardKey === key) ?? null,
    isFocusedInside: () => activeElement === drawerNode,
  }
}

test('live fake root exercises local partial-update paths without a full re-render', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeLiveFakeRoot()
  let itemVersion = 1
  let questionText = '问题 405？'
  const ctxFor = () =>
    context({
      chatId: 'chat-live',
      items: [
        item(405, {
          itemVersion,
          decisionId: 'dec-405',
          question: {
            text: questionText,
            decisions: [
              {
                question: questionText,
                options: [
                  { label: '推荐选项', recommended: true },
                  { label: '普通选项' },
                ],
                multi: false,
              },
            ],
            imageCount: 0,
          },
          coreSummary: '用于局部刷新测试的卡片背景',
        }),
        item(406, {
          itemVersion: 1,
          decisionId: 'dec-406',
          question: { text: '请直接填写', decisions: [], imageCount: 0 },
          coreSummary: '',
        }),
      ],
    })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string) => {
        if (name === 'taskflow.getNeedsYouContext') return ctxFor()
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-live' })
    await tick()
    let renders = harness.getRenderCount()
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    assert.equal(harness.getRenderCount(), renders, 'option toggle takes the local DOM sync path')
    let card405 = harness.findCard('item:405')
    assert.equal(card405.querySelector('.tf-ny-pill').textContent, '已选推荐')
    assert.equal(card405.querySelector('.tf-ny-pill').classList.contains('tf-ny-pill--recommended'), true)
    assert.equal(
      card405.querySelectorAll('[data-ny-option]').find((node: any) => node.dataset.nyOption === 'item:405|0:0').classList.contains('is-selected'),
      true,
    )
    assert.equal(card405.querySelectorAll('[data-ny-cancel-hint]')[0].classList.contains('tf-hidden'), false)
    assert.equal(harness.getProgressNode().textContent, '1 / 2')
    assert.equal(harness.getSubmitNode().disabled, false)
    assert.equal(harness.getSubmitNode().textContent, '提交已填写的 1 项（共 2 项）')

    harness.handlers.input!({ target: inputTarget('item:406', 0, '自由文本') })
    assert.equal(harness.getRenderCount(), renders, 'free-text input takes the local DOM sync path')
    const card406 = harness.findCard('item:406')
    assert.equal(card406.querySelector('.tf-ny-pill').textContent, '自定义回复已就绪')
    assert.equal(card406.querySelector('.tf-ny-pill').classList.contains('tf-ny-pill--custom'), true)
    assert.equal(card406.querySelectorAll('[data-ny-answer]')[0].classList.contains('is-ready'), true)
    assert.equal(harness.getProgressNode().textContent, '2 / 2')
    assert.equal(harness.getSubmitNode().textContent, '提交全部 2 项')

    // A semantic refresh re-renders into the reconfirm state, then editing clears it via local sync.
    itemVersion = 2
    questionText = '已更新的问题？'
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    renders = harness.getRenderCount()
    card405 = harness.findCard('item:405')
    assert.equal(card405.querySelector('.tf-ny-pill').textContent, '待重新确认')
    assert.equal(card405.querySelector('.tf-ny-pill').classList.contains('tf-ny-pill--reconfirm'), true)
    assert.equal(card405.querySelector('[data-ny-reconfirm]').classList.contains('tf-hidden'), false)
    harness.handlers.input!({ target: inputTarget('item:405', 0, '确认新题文本') })
    assert.equal(harness.getRenderCount(), renders, 'clearing reconfirm uses the local DOM sync path')
    card405 = harness.findCard('item:405')
    assert.equal(card405.querySelector('.tf-ny-pill').textContent, '自定义回复已就绪')
    assert.equal(card405.querySelector('[data-ny-reconfirm]').classList.contains('tf-hidden'), true)
    assert.equal(card405.querySelectorAll('[data-ny-answer]')[0].classList.contains('is-ready'), true)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})


/* ------------------------------------------------------------------ v0.14.0 review R2 regressions */

test('re-confirm state survives repeated refreshes and source retry until the question is edited', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let itemVersion = 1
  let questionText = '批准？'
  const options = [{ label: '批准', detail: '放行' }, { label: '拒绝', detail: '拦截' }]
  const ctxFor = (): NeedsYouContextResponse =>
    context({
      chatId: 'chat-reconfirm-repeat',
      items: [
        item(405, {
          itemVersion,
          decisionId: 'dec-405',
          downstreamChatId: 'chat-source-repeat',
          downstreamBotName: '来源 Bot',
          coreSummary: '连续刷新测试',
          question: {
            text: questionText,
            decisions: [{ question: questionText, options, multi: false }],
            imageCount: 0,
          },
        }),
      ],
    })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        if (name !== 'taskflow.getNeedsYouContext') return { ok: true }
        if (input.source === 'downstream') {
          const error = new Error('来源原话服务暂时不可用')
          ;(error as { status?: number }).status = 503
          throw error
        }
        return ctxFor()
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-reconfirm-repeat' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:405', 0, '同意') })
    questionText = '拒绝？'
    itemVersion = 2
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(html, /题目已更新/)
    assert.match(html, /如需沿用原自定义回复，请编辑确认或重新选择该题/)
    assert.match(html, />同意<\/textarea>/)

    // Opening source words fails -> visible source retry button; clicking it refreshes the card twice.
    harness.handlers.click!({ target: actionTarget({ nySource: 'item:405' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /拉取来源原话失败：来源原话服务暂时不可用/)
    assert.match(html, /data-ny-refresh-card="item:405"[^>]*>重试<\/button>/)
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    await tick()
    await tick()
    html = harness.getHtml()
    assert.match(html, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(html, /题目已更新/)
    assert.match(html, />同意<\/textarea>/)
    assert.match(html, /<button class="tf-ny-submit"[^>]*disabled/)
    // A second unchanged refresh (source retry again) still must not silently resolve reconfirm.
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    await tick()
    await tick()
    html = harness.getHtml()
    assert.match(html, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(html, /题目已更新/)
    assert.match(html, />同意<\/textarea>/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0, 'repeated refresh cannot unlock a pending re-confirmation')

    // Only explicitly editing that question clears the flag and unlocks submit.
    harness.handlers.input!({ target: inputTarget('item:405', 0, '同意（已确认）') })
    html = harness.getHtml()
    assert.match(html, /tf-ny-pill--custom">自定义回复已就绪/)
    assert.doesNotMatch(html, /tf-ny-pill--reconfirm/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0], {
      itemNumber: 405,
      itemVersion: 2,
      decisionId: 'dec-405',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '同意（已确认）' }],
    })
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refreshing an item that binds an existing decision reverse-merges all overlap and keeps full alternate text', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  const options = [{ label: '允许', detail: '放行' }, { label: '拒绝', detail: '拦截' }]
  const questionPayload = {
    text: '选择策略？',
    decisions: [{ question: '选择策略？', options, multi: false }],
    imageCount: 0,
  }
  let returnContext = context({
    chatId: 'chat-reverse-merge',
    items: [item(405, { decisionId: undefined, itemVersion: 1, question: questionPayload })],
    storedDecisions: [
      {
        decisionId: 'dec-405',
        ask: '选择策略？',
        options,
        multi: false,
        context: '背景',
        status: 'open',
      },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-reverse-merge' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /2 项/)
    assert.match(html, /data-card-key="item:405"/)
    assert.match(html, /data-card-key="dec:dec-405"/)
    const sharedPrefix = '这是一段非常长的前置说明用于验证合并冲突时不会截断备选草稿内容而丢失结尾结论'
    const textA = `${sharedPrefix}，A方结论：立即执行`
    const textB = `${sharedPrefix}，B方结论：暂缓执行`
    harness.handlers.input!({ target: inputTarget('item:405', 0, textA) })
    harness.handlers.input!({ target: inputTarget('dec:dec-405', 0, textB) })
    returnContext = context({
      chatId: 'chat-reverse-merge',
      items: [
        item(405, {
          decisionId: 'dec-405',
          itemVersion: 2,
          question: questionPayload,
        }),
      ],
      storedDecisions: [],
    })
    // Refresh the Item side (same key, newly bound decisionId): this must find the dec: state too.
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:405"/g) ?? []).length, 1)
    assert.equal((html.match(/data-card-key="dec:dec-405"/g) ?? []).length, 0)
    assert.match(html, /1 项/)
    assert.match(html, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(html, /合并冲突/)
    assert.match(html, /B方结论：暂缓执行/)
    assert.doesNotMatch(html, /文本「[^」]*…/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0, 'merged pending drafts cannot be submitted silently')
    harness.handlers.input!({ target: inputTarget('item:405', 0, 'A方结论已确认执行') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0], {
      itemNumber: 405,
      itemVersion: 2,
      decisionId: 'dec-405',
      answers: [{ questionIndex: 0, optionIndexes: [], text: 'A方结论已确认执行' }],
    })
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('reverse-merge batch targets and conflict indexes stay 1:1 with entries', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  const options = [{ label: '允许' }, { label: '拒绝' }]
  const questionPayload = {
    text: '选择策略？',
    decisions: [{ question: '选择策略？', options, multi: false }],
    imageCount: 0,
  }
  let returnContext = context({
    chatId: 'chat-reverse-index',
    items: [
      item(405, { decisionId: undefined, itemVersion: 1, question: questionPayload }),
      item(406, { decisionId: 'dec-406', itemVersion: 1 }),
    ],
    storedDecisions: [
      { decisionId: 'dec-405', ask: '选择策略？', options, multi: false, status: 'open' },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return {
            ok: false,
            conflict: 'batch_conflict',
            conflicts: [
              {
                index: 1,
                itemNumber: 406,
                decisionId: 'dec-406',
                code: 'item_changed',
                message: '该拍板项版本已变化，请刷新后重试',
                currentVersion: 2,
              },
            ],
            error: '部分拍板项已变化，请刷新后重试',
          }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-reverse-index' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:405', 0, 'A') })
    harness.handlers.input!({ target: inputTarget('dec:dec-405', 0, 'B') })
    returnContext = context({
      chatId: 'chat-reverse-index',
      items: [
        item(405, { decisionId: 'dec-405', itemVersion: 2, question: questionPayload }),
        item(406, { decisionId: 'dec-406', itemVersion: 1 }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:405', 0, 'A 已确认') })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:406', nyOption: 'item:406|0:0' }) })
    let html = harness.getHtml()
    assert.match(html, /提交全部 2 项/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 2)
    assert.equal(entries[0]?.itemNumber, 405)
    assert.equal(entries[0]?.decisionId, 'dec-405')
    assert.equal(entries[1]?.itemNumber, 406)
    const [before406, from406] = harness.getHtml().split('data-card-key="item:406"')
    assert.doesNotMatch(before406 ?? '', /tf-ny-card-conflict/, 'conflict index 1 must not land on item 405')
    assert.match(from406 ?? '', /tf-ny-card-conflict/)
    assert.match(from406 ?? '', /刷新此项/)
    assert.equal(drawer.isOpen(), true)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('merging into a refreshing target invalidates the old response and keeps the submit gate closed until it settles', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const options = [{ label: '允许' }, { label: '拒绝' }]
  const questionPayload = {
    text: '选择策略？',
    decisions: [{ question: '选择策略？', options, multi: false }],
    imageCount: 0,
  }
  const initial = context({
    chatId: 'chat-merge-race',
    items: [item(405, { decisionId: undefined, itemVersion: 1, question: questionPayload })],
    storedDecisions: [
      { decisionId: 'dec-405', ask: '选择策略？', options, multi: false, status: 'open' },
    ],
  })
  const fresh = context({
    chatId: 'chat-merge-race',
    items: [item(405, { decisionId: 'dec-405', itemVersion: 2, question: questionPayload })],
    storedDecisions: [],
  })
  const stale = context({
    chatId: 'chat-merge-race',
    items: [
      item(405, {
        decisionId: 'dec-405',
        itemVersion: 3,
        question: questionPayload,
        coreSummary: 'STALE_RESPONSE_MUST_NOT_OVERWRITE',
      }),
    ],
    storedDecisions: [],
  })
  let contextCalls = 0
  let releaseTargetRefresh: ((value: NeedsYouContextResponse) => void) | null = null
  const batchCalls: Record<string, unknown>[] = []
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') {
          contextCalls += 1
          if (contextCalls === 1) return initial
          if (contextCalls === 2) {
            return new Promise((resolve) => {
              releaseTargetRefresh = resolve
            })
          }
          return fresh
        }
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-merge-race' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:405', 0, '先填 A') })
    harness.handlers.input!({ target: inputTarget('dec:dec-405', 0, '后填 B') })
    // Start a slow refresh on item:405 (the surviving target), then refresh the dec side.
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:405' }) })
    await tick()
    assert.ok(releaseTargetRefresh)
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'dec:dec-405' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:405"/g) ?? []).length, 1)
    assert.match(html, /1 项/)
    assert.match(html, /合并冲突/)
    assert.match(html, /<button class="tf-ny-submit"[^>]*disabled/)
    // Release the stale target response: it must not overwrite the merged state.
    releaseTargetRefresh!(stale)
    await tick()
    await tick()
    html = harness.getHtml()
    assert.doesNotMatch(html, /STALE_RESPONSE_MUST_NOT_OVERWRITE/)
    assert.match(html, /合并冲突/)
    assert.match(html, /后填 B/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0, 're-confirm still blocks after stale response settles')
    harness.handlers.input!({ target: inputTarget('item:405', 0, '核对后提交') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})


/* ------------------------------------------------------------------ v0.14.0 review R3 regressions */

function cardMarkupForTest(html: string, cardKey: string): string {
  const marker = `data-card-key="${cardKey}"`
  const start = html.indexOf(marker)
  if (start < 0) return ''
  const next = html.indexOf('data-card-key="', start + marker.length)
  return html.slice(start, next < 0 ? undefined : next)
}

const migrationQuestion = (text: string) => ({
  text,
  decisions: [{ question: text, options: [{ label: '允许' }, { label: '拒绝' }], multi: false }],
  imageCount: 0,
})

test('cross-open item decision migration forward keeps both items and never moves item 6 draft to item 5', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let conflictFirst = true
  let returnContext = context({
    chatId: 'chat-migrate-forward',
    items: [
      item(5, {
        decisionId: undefined,
        itemVersion: 1,
        title: 'other',
        question: migrationQuestion('选择策略？'),
        coreSummary: '背景 5',
      }),
      item(6, {
        decisionId: 'D',
        itemVersion: 1,
        title: 'D',
        question: migrationQuestion('选择策略？'),
        coreSummary: '背景 6',
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          if (conflictFirst) {
            conflictFirst = false
            return {
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                { index: 0, itemNumber: 5, code: 'item_changed', message: '该拍板项版本已变化，请刷新后重试' },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            }
          }
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-migrate-forward' })
    await tick()
    assert.match(harness.getHtml(), /data-card-key="item:5"/)
    assert.match(harness.getHtml(), /data-card-key="item:6"/)
    harness.handlers.input!({ target: inputTarget('item:5', 0, '5') })
    harness.handlers.input!({ target: inputTarget('item:6', 0, 'only six') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.match(harness.getHtml(), /tf-ny-card-conflict/)
    harness.handlers.input!({ target: inputTarget('item:5', 0, '') })
    returnContext = context({
      chatId: 'chat-migrate-forward',
      items: [
        item(5, {
          decisionId: 'D',
          itemVersion: 2,
          title: 'D',
          question: migrationQuestion('选择策略？'),
          coreSummary: '背景 5',
        }),
        item(6, {
          decisionId: undefined,
          itemVersion: 2,
          title: 'other',
          question: migrationQuestion('选择策略？'),
          coreSummary: '背景 6',
        }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:5' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:5"/g) ?? []).length, 1)
    assert.equal((html.match(/data-card-key="item:6"/g) ?? []).length, 1)
    const card5 = cardMarkupForTest(html, 'item:5')
    const card6 = cardMarkupForTest(html, 'item:6')
    assert.doesNotMatch(card5, /only six/)
    assert.match(card6, />only six<\/textarea>/)
    assert.doesNotMatch(card5, /绑定决定/)
    assert.match(card6, /绑定决定已移除[^<]*「D」/)
    assert.match(card6, /tf-ny-pill--reconfirm">待重新确认/)
    // Fill item 5 only; item 6 stays pending re-confirmation and cannot leak "only six" into item 5.
    harness.handlers.input!({ target: inputTarget('item:5', 0, 'five') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const firstEntries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(firstEntries.length, 1)
    assert.deepEqual(firstEntries[0], {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'D',
      answers: [{ questionIndex: 0, optionIndexes: [], text: 'five' }],
    })
    assert.doesNotMatch(JSON.stringify(firstEntries), /only six/)
    assert.equal(firstEntries.filter((entry) => entry.decisionId === 'D').length, 1)
    html = harness.getHtml()
    assert.equal(drawer.isOpen(), true)
    assert.match(cardMarkupForTest(html, 'item:6'), />only six<\/textarea>/)
    // Confirm item 6 after its binding was removed: it must submit without D, and D never duplicates.
    harness.handlers.input!({ target: inputTarget('item:6', 0, 'only six confirmed') })
    html = harness.getHtml()
    assert.doesNotMatch(cardMarkupForTest(html, 'item:6'), /tf-ny-pill--reconfirm/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 2)
    const secondEntries = batchCalls[1]!.entries as Record<string, unknown>[]
    assert.equal(secondEntries.length, 1)
    assert.deepEqual(secondEntries[0], {
      itemNumber: 6,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [], text: 'only six confirmed' }],
    })
    assert.equal('decisionId' in secondEntries[0]!, false)
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('cross-open migration with both drafts and different questions keeps each draft under its own item and blocks silent submit', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let returnContext = context({
    chatId: 'chat-migrate-both',
    items: [
      item(5, {
        decisionId: undefined,
        itemVersion: 1,
        title: 'other',
        question: migrationQuestion('问题五？'),
        coreSummary: '背景 5',
      }),
      item(6, {
        decisionId: 'D',
        itemVersion: 1,
        title: 'D',
        question: migrationQuestion('问题六？'),
        coreSummary: '背景 6',
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-migrate-both' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:5', 0, '回答五') })
    harness.handlers.input!({ target: inputTarget('item:6', 0, '回答六') })
    returnContext = context({
      chatId: 'chat-migrate-both',
      items: [
        item(5, {
          decisionId: 'D',
          itemVersion: 2,
          title: 'D',
          question: migrationQuestion('问题五？'),
          coreSummary: '背景 5',
        }),
        item(6, {
          decisionId: undefined,
          itemVersion: 2,
          title: 'other',
          question: migrationQuestion('问题六？'),
          coreSummary: '背景 6',
        }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:5' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:5"/g) ?? []).length, 1)
    assert.equal((html.match(/data-card-key="item:6"/g) ?? []).length, 1)
    const card5 = cardMarkupForTest(html, 'item:5')
    const card6 = cardMarkupForTest(html, 'item:6')
    assert.match(card5, />回答五<\/textarea>/)
    assert.doesNotMatch(card5, /回答六/)
    assert.match(card6, />回答六<\/textarea>/)
    assert.doesNotMatch(card6, /回答五/)
    assert.match(card5, /绑定决定已切换[^<]*「D」/)
    assert.match(card6, /绑定决定已移除[^<]*「D」/)
    assert.match(card5, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(card6, /tf-ny-pill--reconfirm">待重新确认/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0, 'binding-changed drafts must not submit without explicit reconfirmation')
    harness.handlers.input!({ target: inputTarget('item:5', 0, '回答五确认') })
    harness.handlers.input!({ target: inputTarget('item:6', 0, '回答六确认') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 2)
    const entry5 = entries.find((entry) => entry.itemNumber === 5)!
    const entry6 = entries.find((entry) => entry.itemNumber === 6)!
    assert.deepEqual(entry5, {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'D',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '回答五确认' }],
    })
    assert.deepEqual(entry6, {
      itemNumber: 6,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [], text: '回答六确认' }],
    })
    assert.equal(entries.filter((entry) => entry.decisionId === 'D').length, 1)
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('cross-open item decision migration reverse refresh updates both sides and keeps one D owner', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let returnContext = context({
    chatId: 'chat-migrate-reverse',
    items: [
      item(5, {
        decisionId: undefined,
        itemVersion: 1,
        title: 'other',
        question: migrationQuestion('问题五？'),
        coreSummary: '背景 5',
      }),
      item(6, {
        decisionId: 'D',
        itemVersion: 1,
        title: 'D',
        question: migrationQuestion('问题六？'),
        coreSummary: '背景 6',
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-migrate-reverse' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:5', 0, '5') })
    harness.handlers.input!({ target: inputTarget('item:6', 0, 'only six') })
    returnContext = context({
      chatId: 'chat-migrate-reverse',
      items: [
        item(5, {
          decisionId: 'D',
          itemVersion: 2,
          title: 'D',
          question: migrationQuestion('问题五？'),
          coreSummary: '背景 5',
        }),
        item(6, {
          decisionId: undefined,
          itemVersion: 2,
          title: 'other',
          question: migrationQuestion('问题六？'),
          coreSummary: '背景 6',
        }),
      ],
      storedDecisions: [],
    })
    // Refresh only the losing side (item 6): item 5 must be synced from the full freshCards list.
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:6' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:5"/g) ?? []).length, 1)
    assert.equal((html.match(/data-card-key="item:6"/g) ?? []).length, 1)
    const card5 = cardMarkupForTest(html, 'item:5')
    const card6 = cardMarkupForTest(html, 'item:6')
    assert.match(card5, />5<\/textarea>/)
    assert.doesNotMatch(card5, /only six/)
    assert.match(card6, />only six<\/textarea>/)
    assert.doesNotMatch(card6, />5<\/textarea>/)
    assert.match(card5, /绑定决定已切换[^<]*「D」/)
    assert.match(card6, /绑定决定已移除[^<]*「D」/)
    assert.match(card5, /tf-ny-pill--reconfirm">待重新确认/)
    assert.match(card6, /tf-ny-pill--reconfirm">待重新确认/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0)
    harness.handlers.input!({ target: inputTarget('item:5', 0, '5 已确认') })
    harness.handlers.input!({ target: inputTarget('item:6', 0, 'only six 已确认') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 2)
    assert.deepEqual(entries.find((entry) => entry.itemNumber === 5), {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'D',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '5 已确认' }],
    })
    assert.deepEqual(entries.find((entry) => entry.itemNumber === 6), {
      itemNumber: 6,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [], text: 'only six 已确认' }],
    })
    assert.equal(entries.filter((entry) => entry.decisionId === 'D').length, 1)
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})


/* ------------------------------------------------------------------ v0.14.0 review R4 regressions */

test('missing original holder item merge preserves the only-six draft with original item hint and blocks silent submit', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let conflictFirst = true
  let returnContext = context({
    chatId: 'chat-r4-missing-holder',
    items: [
      item(5, {
        decisionId: undefined,
        itemVersion: 1,
        title: 'other',
        question: migrationQuestion('选择策略？'),
        coreSummary: '背景 5',
      }),
      item(6, {
        decisionId: 'D',
        itemVersion: 1,
        title: 'D',
        question: migrationQuestion('选择策略？'),
        coreSummary: '背景 6',
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          if (conflictFirst) {
            conflictFirst = false
            return {
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                { index: 0, itemNumber: 5, code: 'item_changed', message: '该拍板项版本已变化，请刷新后重试' },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            }
          }
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-r4-missing-holder' })
    await tick()
    harness.handlers.input!({ target: inputTarget('item:5', 0, '5') })
    harness.handlers.input!({ target: inputTarget('item:6', 0, 'only six') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.match(harness.getHtml(), /tf-ny-card-conflict/)
    harness.handlers.input!({ target: inputTarget('item:5', 0, '') })
    // v2 no longer lists item 6 independently; item 5 is now bounded to D.
    returnContext = context({
      chatId: 'chat-r4-missing-holder',
      items: [
        item(5, {
          decisionId: 'D',
          itemVersion: 2,
          title: 'D',
          question: migrationQuestion('选择策略？'),
          coreSummary: '背景 5',
        }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:5' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal((html.match(/data-card-key=/g) ?? []).length, 1)
    assert.match(html, /data-card-key="item:5"/)
    assert.doesNotMatch(html, /data-card-key="item:6"/)
    const card5 = cardMarkupForTest(html, 'item:5')
    assert.match(card5, />only six<\/textarea>/)
    assert.match(card5, /合并自原第 6 项，请核对/)
    assert.match(card5, /tf-ny-pill--reconfirm">待重新确认/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 0, 'cross-item merged draft must not submit silently')
    harness.handlers.input!({ target: inputTarget('item:5', 0, 'five confirmed') })
    html = harness.getHtml()
    assert.doesNotMatch(cardMarkupForTest(html, 'item:5'), /合并自原第 6 项/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0], {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'D',
      answers: [{ questionIndex: 0, optionIndexes: [], text: 'five confirmed' }],
    })
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refreshing a third item folds a newly bound pure dec:D into item:5 without identity-less orphan cards', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  let conflictFirst = true
  let returnContext = context({
    chatId: 'chat-r4-orphan',
    items: [
      item(5, {
        decisionId: undefined,
        itemVersion: 1,
        title: 'other',
        question: migrationQuestion('决定问题？'),
        coreSummary: '背景 5',
      }),
      item(7, {
        decisionId: 'dec-7',
        itemVersion: 1,
        title: '事项 7',
        question: migrationQuestion('第七项？'),
        coreSummary: '背景 7',
      }),
    ],
    storedDecisions: [
      { decisionId: 'D', ask: '决定问题？', options: [{ label: '允许' }, { label: '拒绝' }], multi: false, status: 'open' },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          if (conflictFirst) {
            conflictFirst = false
            return {
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                { index: 0, itemNumber: 7, code: 'item_changed', message: '该拍板项版本已变化，请刷新后重试' },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            }
          }
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-r4-orphan' })
    await tick()
    assert.match(harness.getHtml(), /data-card-key="dec:D"/)
    harness.handlers.input!({ target: inputTarget('item:7', 0, '七草稿') })
    harness.handlers.input!({ target: inputTarget('dec:D', 0, '决定草稿') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.match(harness.getHtml(), /tf-ny-card-conflict/)
    harness.handlers.input!({ target: inputTarget('item:5', 0, '五项草稿') })
    // v2 binds D to item 5, while the extra refresh is only for item 7.
    returnContext = context({
      chatId: 'chat-r4-orphan',
      items: [
        item(5, {
          decisionId: 'D',
          itemVersion: 2,
          title: 'D',
          question: migrationQuestion('决定问题？'),
          coreSummary: '背景 5',
        }),
        item(7, {
          decisionId: 'dec-7',
          itemVersion: 2,
          title: '事项 7',
          question: migrationQuestion('第七项？'),
          coreSummary: '背景 7',
        }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:7' }) })
    await tick()
    let html = harness.getHtml()
    const cardKeys = [...html.matchAll(/data-card-key="([^"]+)"/g)].map((match) => match[1])
    assert.deepEqual(cardKeys, ['item:5', 'item:7'])
    assert.doesNotMatch(html, /data-card-key="dec:D"/)
    const card5 = cardMarkupForTest(html, 'item:5')
    assert.match(card5, />五项草稿<\/textarea>/)
    assert.match(card5, /合并冲突/)
    assert.match(card5, /决定草稿/)
    assert.match(card5, /绑定决定已切换[^<]*「D」/)
    assert.match(card5, /tf-ny-pill--reconfirm">待重新确认/)
    harness.handlers.input!({ target: inputTarget('item:5', 0, '最终决定') })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 2)
    for (const entry of entries) {
      assert.ok(
        entry.itemNumber != null || (typeof entry.decisionId === 'string' && entry.decisionId.trim().length > 0),
        `every batch entry needs an identity: ${JSON.stringify(entry)}`,
      )
    }
    assert.deepEqual(entries.find((entry) => entry.itemNumber === 5), {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'D',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '最终决定' }],
    })
    assert.deepEqual(entries.find((entry) => entry.itemNumber === 7), {
      itemNumber: 7,
      itemVersion: 2,
      decisionId: 'dec-7',
      answers: [{ questionIndex: 0, optionIndexes: [], text: '七草稿' }],
    })
    assert.equal(entries.filter((entry) => entry.decisionId === 'D').length, 1)
    assert.equal(drawer.isOpen(), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('late stale sibling refresh cannot roll back newer item binding or leak the refresh gate', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeLiveFakeRoot()
  const batchCalls: Record<string, unknown>[] = []
  const questionPayload = migrationQuestion('选择策略？')
  const initial = context({
    chatId: 'chat-r4-race',
    items: [
      item(5, { decisionId: undefined, itemVersion: 1, title: 'other', question: questionPayload }),
      item(6, { decisionId: 'D', itemVersion: 1, title: 'D', question: questionPayload }),
    ],
    storedDecisions: [],
  })
  const fresh = context({
    chatId: 'chat-r4-race',
    items: [
      item(5, { decisionId: 'D', itemVersion: 2, title: 'D', question: questionPayload }),
      item(6, { decisionId: undefined, itemVersion: 2, title: 'other', question: questionPayload }),
    ],
    storedDecisions: [],
  })
  const stale = context({
    chatId: 'chat-r4-race',
    items: [
      item(5, {
        decisionId: undefined,
        itemVersion: 1,
        title: 'STALE_ROLLBACK_ITEM_5',
        question: questionPayload,
      }),
      item(6, {
        decisionId: 'D',
        itemVersion: 1,
        title: 'STALE_ROLLBACK_ITEM_6',
        question: questionPayload,
      }),
    ],
    storedDecisions: [],
  })
  let contextCalls = 0
  let releaseStaleItem6: ((value: NeedsYouContextResponse) => void) | null = null
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        if (name === 'taskflow.getNeedsYouContext') {
          contextCalls += 1
          if (contextCalls === 1) return initial
          if (contextCalls === 2) {
            return new Promise((resolve) => {
              releaseStaleItem6 = resolve
            })
          }
          return fresh
        }
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-r4-race' })
    await tick()
    // Start item:6 first so it holds an older in-flight token.
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:6' }) })
    await tick()
    assert.ok(releaseStaleItem6)
    assert.equal(harness.getSubmitNode().disabled, true)
    // item:5 returns v2 first and synchronizes the sibling item:6 (invalidating only older token).
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:5' }) })
    await tick()
    assert.equal(harness.getSubmitNode().disabled, true, 'pending older item:6 response keeps the gate closed')
    harness.handlers.input!({ target: inputTarget('item:5', 0, 'five v2') })
    assert.equal(harness.getSubmitNode().disabled, true, 'refresh gate stays closed until the older request settles')
    const rendersBeforeLate = harness.getRenderCount()
    releaseStaleItem6!(stale)
    await tick()
    await tick()
    assert.equal(
      harness.getRenderCount(),
      rendersBeforeLate,
      'invalidated late response must not re-render the drawer',
    )
    assert.equal(harness.getSubmitNode().disabled, false, 'gate reopens when the older request settles')
    assert.doesNotMatch(harness.getHtml(), /STALE_ROLLBACK_ITEM_/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    assert.equal(batchCalls.length, 1)
    const entries = batchCalls[0]!.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0], {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'D',
      answers: [{ questionIndex: 0, optionIndexes: [], text: 'five v2' }],
    })
    assert.equal(drawer.isOpen(), true, 'item:6 remains open while item:5 was submitted')
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('buildStrictNeedsYouBatch rejects identity-less orphan cards as a final defense', () => {
  const card = buildNeedsYouCards(context({ items: [item(405)] }))[0]!
  const orphan: NeedsYouCard = {
    ...card,
    key: 'orphan:1',
    kind: 'decision',
    itemNumber: undefined,
    itemVersion: undefined,
    decisionId: undefined,
  }
  const orphanState: NeedsYouCardState = {
    card: orphan,
    draft: [{ optionIndexes: [0], text: '' }],
    summaryExpanded: false,
  }
  assert.equal(buildStrictNeedsYouBatch([orphanState]), null)
  const whitespaceDecision: NeedsYouCardState = {
    ...orphanState,
    card: { ...orphan, decisionId: '   ' },
  }
  assert.equal(buildStrictNeedsYouBatch([whitespaceDecision]), null)
  const validState: NeedsYouCardState = {
    card,
    draft: [{ optionIndexes: [0], text: '' }],
    summaryExpanded: false,
  }
  const plan = buildStrictNeedsYouBatch([validState])
  assert.ok(plan)
  assert.equal(plan.entries.length, 1)
  assert.equal(plan.entries[0]?.itemNumber, 405)
})

/* ------------------------------------------------------------------ v0.16.1 multi-decision (#83) */

test('multi-decision full coverage absorbs stored decisions and renders each sub-question context', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const fullContext = context({
    chatId: 'chat-ny-multi-full',
    items: [
      item(1002, {
        itemVersion: 3,
        decisionId: undefined,
        decisionIds: ['D1', 'D2', 'D3'],
        title: '三题合并决策',
        ask: '请逐题确认三项决定',
        question: {
          text: '请逐题确认三项决定',
          decisions: [
            {
              question: '第一题：导出排序？',
              options: [{ label: '统一按更新时间倒序', recommended: true }, { label: '仅新建视图生效' }],
              multi: false,
              decisionId: 'D1',
              context: '第一题背景：所有视图导出排序需统一。',
            },
            {
              question: '第二题：发布缓存清理？',
              options: [{ label: '自动清理旧键' }, { label: '保留双写过渡' }],
              multi: false,
              decisionId: 'D2',
              context: '第二题背景：<script>alert(1)</script> 旧键需确认处理方式。',
            },
            {
              question: '第三题：桌面审阅能力？',
              options: [{ label: '逐题背景说明', recommended: true }, { label: '只显示题目' }],
              multi: true,
              decisionId: 'D3',
              context: '第三题背景：紧凑布局里逐题展示背景与答案。',
            },
          ],
          imageCount: 0,
        },
        coreSummary: undefined,
      }),
    ],
    storedDecisions: [
      { decisionId: 'D1', ask: '不应重复 D1？', options: [], multi: false, context: '不应出现', status: 'open' },
      { decisionId: 'D2', ask: '不应重复 D2？', options: [], multi: false, context: '不应出现', status: 'open' },
      { decisionId: 'D3', ask: '不应重复 D3？', options: [], multi: false, context: '不应出现', status: 'open' },
    ],
  })
  const cards = buildNeedsYouCards(fullContext)
  assert.equal(cards.length, 1)
  assert.equal(cards[0]?.key, 'item:1002')
  assert.equal(cards[0]?.decisionId, undefined)
  assert.deepEqual(cards[0]?.decisionIds, ['D1', 'D2', 'D3'])
  assert.deepEqual(cardDecisionIdsOf(cards[0]!), ['D1', 'D2', 'D3'])
  assert.equal(cards[0]?.summary, '')
  assert.deepEqual(cards[0]?.questions.map((slot) => slot.context), [
    '第一题背景：所有视图导出排序需统一。',
    '第二题背景：<script>alert(1)</script> 旧键需确认处理方式。',
    '第三题背景：紧凑布局里逐题展示背景与答案。',
  ])
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string) => {
        if (name === 'taskflow.getNeedsYouContext') return fullContext
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-ny-multi-full' })
    await tick()
    const html = harness.getHtml()
    assert.match(html, /1 项/)
    assert.match(html, /data-ny-progress>0 \/ 1/)
    assert.equal((html.match(/data-card-key="item:1002"/g) ?? []).length, 1)
    assert.doesNotMatch(html, /data-card-key="dec:D1"/)
    assert.doesNotMatch(html, /tf-ny-summary/)
    assert.equal((html.match(/class="tf-ny-question-context"/g) ?? []).length, 3)
    assert.match(html, /第一题背景：所有视图导出排序需统一。/)
    assert.match(html, /第二题背景：/)
    assert.match(html, /第三题背景：紧凑布局里逐题展示背景与答案。/)
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.doesNotMatch(html, /不应出现/)
    assert.doesNotMatch(html, /data-ny-source=/)
    assert.doesNotMatch(html, /tf-ny-option is-selected/)
    assert.match(html, /<button class="tf-ny-submit"[^>]*disabled/)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('mixed 2+1 submits decisionIds with per-answer decisionId and maps conflicts by bound decisionId', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  let batchMode: 'conflict' | 'ok' = 'conflict'
  const mixedContext = context({
    chatId: 'chat-ny-multi-mixed',
    items: [
      item(1003, {
        itemVersion: 2,
        decisionId: undefined,
        decisionIds: ['D1', 'D2'],
        title: '两项合并 + 一项独立',
        ask: '请分别确认合并的两项决定与独立事项 D3',
        question: {
          text: '请分别确认合并的两项决定与独立事项 D3',
          decisions: [
            {
              question: '第一题：默认主题？',
              options: [{ label: '跟随系统', recommended: true }, { label: '固定暗色' }],
              multi: false,
              decisionId: 'D1',
              context: '第一题背景：桌面与手机端统一跟随系统。',
            },
            {
              question: '第二题：手机端逐题背景？',
              options: [{ label: '同步展示', recommended: true }, { label: '仅整卡摘要' }],
              multi: false,
              decisionId: 'D2',
              context: '第二题背景：手机端也需逐题展示自身背景。',
            },
          ],
          imageCount: 0,
        },
        coreSummary: '整卡背景：两项合并并附带独立事项。',
      }),
    ],
    storedDecisions: [
      {
        decisionId: 'D3',
        ask: '独立事项：归档日志是否启用 gzip 压缩？',
        options: [{ label: '启用 gzip 压缩', recommended: true }, { label: '保持原始日志' }],
        multi: false,
        context: '独立事项背景：磁盘占用接近阈值。',
        status: 'open',
      },
    ],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return mixedContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          if (batchMode === 'conflict') {
            return {
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                {
                  index: 0,
                  decisionId: 'D2',
                  code: 'item_changed',
                  message: '该拍板项版本已变化，请刷新后重试',
                },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            }
          }
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-ny-multi-mixed' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /2 项/)
    assert.match(html, /data-ny-progress>0 \/ 2/)
    assert.match(html, /data-card-key="item:1003"/)
    assert.match(html, /data-card-key="dec:D3"/)
    assert.match(html, /第一题背景：桌面与手机端统一跟随系统。/)
    assert.match(html, /第二题背景：手机端也需逐题展示自身背景。/)
    assert.match(html, /独立事项背景：磁盘占用接近阈值。/)
    assert.equal((html.match(/class="tf-ny-question-context"/g) ?? []).length, 2)
    assert.equal((html.match(/tf-ny-option is-selected/g) ?? []).length, 0)

    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:1003', nyOption: 'item:1003|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:1003', nyOption: 'item:1003|1:0' }) })
    harness.handlers.click!({ target: actionTarget({ cardKey: 'dec:D3', nyOption: 'dec:D3|0:0' }) })
    html = harness.getHtml()
    assert.match(html, /data-ny-progress>2 \/ 2/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    html = harness.getHtml()
    const itemCard = cardMarkupForTest(html, 'item:1003')
    const decisionCard = cardMarkupForTest(html, 'dec:D3')
    assert.match(itemCard, /tf-ny-card-conflict/)
    assert.doesNotMatch(decisionCard, /tf-ny-card-conflict/)

    batchMode = 'ok'
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const batchCalls = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch')
    assert.equal(batchCalls.length, 2)
    const entries = batchCalls[1]!.input.entries as Record<string, unknown>[]
    assert.equal(entries.length, 2)
    const itemEntry = entries.find((entry) => entry.itemNumber === 1003)!
    const decisionEntry = entries.find((entry) => entry.decisionId === 'D3')!
    assert.equal('decisionId' in itemEntry, false)
    assert.deepEqual(itemEntry, {
      itemNumber: 1003,
      itemVersion: 2,
      decisionIds: ['D1', 'D2'],
      answers: [
        { questionIndex: 0, optionIndexes: [0], decisionId: 'D1' },
        { questionIndex: 1, optionIndexes: [0], decisionId: 'D2' },
      ],
    })
    assert.deepEqual(decisionEntry, {
      decisionId: 'D3',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(drawer.isOpen(), false)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('single-decision card keeps legacy summary placement and minimal batch shape', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  const singleContext = context({
    chatId: 'chat-ny-single',
    items: [
      item(405, {
        itemVersion: 1,
        decisionId: 'dec-405',
        question: {
          text: '选择落地策略？',
          decisions: [
            {
              question: '选择落地策略？',
              options: [{ label: '方案 A', recommended: true }, { label: '方案 B' }],
              multi: false,
              decisionId: 'dec-405',
              context: '子题背景不应作为逐题块重复展示。',
            },
          ],
          imageCount: 0,
        },
        coreSummary: '整卡背景说明：沿用现有摘要位置。',
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return singleContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-ny-single' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /1 项/)
    assert.match(html, /tf-ny-summary__body/)
    assert.match(html, /整卡背景说明：沿用现有摘要位置。/)
    assert.equal((html.match(/class="tf-ny-question-context"/g) ?? []).length, 0)
    assert.doesNotMatch(html, /子题背景不应作为逐题块重复展示。/)
    assert.doesNotMatch(html, /tf-ny-option is-selected/)
    assert.match(html, /<button class="tf-ny-submit"[^>]*disabled/)
    harness.handlers.click!({ target: actionTarget({ cardKey: 'item:405', nyOption: 'item:405|0:0' }) })
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const batch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    const entries = batch.input.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0], {
      itemNumber: 405,
      itemVersion: 1,
      decisionId: 'dec-405',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal('decisionIds' in entries[0]!, false)
    assert.equal(drawer.isOpen(), false)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('refresh matches a multi-decision card without single decisionId by its id set and keeps drafts', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const calls: { name: string; input: Record<string, unknown> }[] = []
  const questionPayload = {
    text: '请分别确认两项决定',
    decisions: [
      {
        question: '第一题：导出排序？',
        options: [{ label: '统一按更新时间倒序', recommended: true }, { label: '仅新建视图生效' }],
        multi: false,
        decisionId: 'D1',
        context: '第一题背景：导出排序统一。',
      },
      {
        question: '第二题：缓存清理？',
        options: [{ label: '自动清理旧键', recommended: true }, { label: '保留双写过渡' }],
        multi: false,
        decisionId: 'D2',
        context: '第二题背景：旧缓存键处理。',
      },
    ],
    imageCount: 0,
  }
  let returnContext = context({
    chatId: 'chat-ny-multi-refresh',
    items: [
      item(1002, {
        itemNumber: undefined,
        itemVersion: 1,
        decisionId: undefined,
        decisionIds: ['D1', 'D2'],
        title: '多决策刷新匹配',
        ask: '请分别确认两项决定',
        question: questionPayload,
        coreSummary: undefined,
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return returnContext
        if (name === 'taskflow.answerNeedsYouBatch') {
          return { ok: true, sent: (input.entries as unknown[]).length }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-ny-multi-refresh' })
    await tick()
    assert.match(harness.getHtml(), /data-card-key="item:D1"/)
    harness.handlers.input!({ target: inputTarget('item:D1', 0, '第一题草稿') })
    harness.handlers.input!({ target: inputTarget('item:D1', 1, '第二题草稿') })
    returnContext = context({
      chatId: 'chat-ny-multi-refresh',
      items: [
        item(1002, {
          itemVersion: 2,
          decisionId: undefined,
          decisionIds: ['D1', 'D2'],
          title: '多决策刷新匹配',
          ask: '请分别确认两项决定',
          question: questionPayload,
          coreSummary: undefined,
        }),
      ],
      storedDecisions: [],
    })
    harness.handlers.click!({ target: actionTarget({ nyRefreshCard: 'item:D1' }) })
    await tick()
    const html = harness.getHtml()
    assert.equal((html.match(/data-card-key="item:1002"/g) ?? []).length, 1)
    assert.doesNotMatch(html, /data-card-key="item:D1"/)
    assert.match(html, />第一题草稿<\/textarea>/)
    assert.match(html, />第二题草稿<\/textarea>/)
    assert.doesNotMatch(html, /tf-ny-pill--reconfirm/)
    assert.match(html, /data-ny-progress>1 \/ 1/)
    harness.handlers.click!({ target: actionTarget({ ny: 'submit' }) })
    await tick()
    const batch = calls.filter((call) => call.name === 'taskflow.answerNeedsYouBatch').slice(-1)[0]!
    const entries = batch.input.entries as Record<string, unknown>[]
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0], {
      itemNumber: 1002,
      itemVersion: 2,
      decisionIds: ['D1', 'D2'],
      answers: [
        { questionIndex: 0, optionIndexes: [], text: '第一题草稿', decisionId: 'D1' },
        { questionIndex: 1, optionIndexes: [], text: '第二题草稿', decisionId: 'D2' },
      ],
    })
    assert.equal('decisionId' in entries[0]!, false)
    assert.equal(drawer.isOpen(), false)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('R1 P2-3: multi-decision drawer card summary filters raw gist and coreSummary matching sub-questions', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const ctx = context({
    chatId: 'chat-ny-multi-summary',
    items: [
      item(406, {
        decisionId: undefined,
        decisionIds: ['D1', 'D2'],
        title: '多决策摘要过滤',
        ask: '请逐题确认',
        coreSummary: '第二题背景',
        question: {
          text: '请逐题确认',
          gist: '第一题：导出排序？',
          imageCount: 0,
          decisions: [
            {
              question: '第一题：导出排序？',
              options: [{ label: '统一按更新时间倒序', recommended: true }, { label: '仅新建视图生效' }],
              multi: false,
              decisionId: 'D1',
              context: '第一题背景',
            },
            {
              question: '第二题：缓存清理？',
              options: [{ label: '自动清理旧键', recommended: true }, { label: '保留双写过渡' }],
              multi: false,
              decisionId: 'D2',
              context: '第二题背景',
            },
          ],
        },
      }),
    ],
    storedDecisions: [],
  })
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string) => {
        if (name === 'taskflow.getNeedsYouContext') return ctx
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-ny-multi-summary' })
    await tick()
    const html = harness.getHtml()
    assert.match(html, /data-card-key="item:406"/)
    assert.doesNotMatch(html, /tf-ny-summary__body/, 'raw gist/coreSummary matching sub-question text must not render as summary')
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})
