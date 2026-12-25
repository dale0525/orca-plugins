import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeParticipants, dedupeActiveWorkers, FOCUSABLE_SELECTOR, focusTrapTarget, trapFocusTargetElement, workerFocusPlan } from '../src/ui/format.ts'
import {
  buildNeedsYouAnswers,
  cycleNeedsYouIndex,
  needsYouCanSubmit,
  needsYouConflictText,
  needsYouCoreCardHtml,
  needsYouCoreEntry,
  needsYouDownstreamLabel,
  needsYouHasDownstreamSource,
  needsYouHasStructuredExplanation,
  needsYouItems,
  needsYouNormalizeText,
  needsYouPriorHtml,
  needsYouSourceChainHtml,
  needsYouSpeakerLabel,
  needsYouSubmitLabel,
  contextMatchesItem,
  mergeNeedsYouItemList,
  resolveContextItemIndex,
  mountNeedsYouDrawer,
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
  assert.equal(synthetic[0]?.title, '', 'the question text must never become the drawer title')
  assert.deepEqual(needsYouItems(null), [])
})

test('a pager keeps its first item list when later payloads only echo the current item', () => {
  const full = [
    { itemNumber: 1, itemVersion: 1, decisionId: 'd1', title: '第一条', ask: '问一' },
    { itemNumber: 2, itemVersion: 1, decisionId: 'd2', title: '第二条', ask: '问二' },
  ]
  const seeded = mergeNeedsYouItemList([], context({ items: full }))
  assert.equal(seeded.length, 2)
  const onlyCurrent = mergeNeedsYouItemList(seeded, context({
    items: [{ itemNumber: 2, itemVersion: 3, decisionId: 'd2', title: '第二条（更新）', ask: '问二' }],
  }))
  assert.equal(onlyCurrent.length, 2, 'a current-only response never collapses the pager')
  assert.equal(onlyCurrent[1]?.title, '第二条（更新）')
  assert.equal(onlyCurrent[0]?.title, '第一条')
  assert.equal(mergeNeedsYouItemList(seeded, context({ items: [] })).length, 2)
})

test('a full multi-item response replaces the list and drops already-answered items', () => {
  const previous = [
    { itemNumber: 1, itemVersion: 1, decisionId: 'd1', title: '已拍板', ask: '问一' },
    { itemNumber: 2, itemVersion: 1, decisionId: 'd2', title: '保留', ask: '问二' },
  ]
  const merged = mergeNeedsYouItemList(previous, context({
    items: [
      { itemNumber: 2, itemVersion: 2, decisionId: 'd2', title: '保留（更新）', ask: '问二' },
      { itemNumber: 3, itemVersion: 1, decisionId: 'd3', title: '新增', ask: '问三' },
    ],
  }))
  assert.deepEqual(merged.map((entry) => entry.decisionId), ['d2', 'd3'], 'the authoritative list drops stale d1')
  assert.equal(merged[0]?.title, '保留（更新）')
})

test('a single authoritative item with a new identity replaces stale pager entries', () => {
  const previous = [
    { itemNumber: 1, itemVersion: 1, decisionId: 'd1', title: '已拍板', ask: '问一' },
    { itemNumber: 2, itemVersion: 1, decisionId: 'd2', title: '旧待拍板', ask: '问二' },
  ]
  const merged = mergeNeedsYouItemList(previous, context({
    items: [{ itemNumber: 3, itemVersion: 1, decisionId: 'd3', title: '唯一剩余', ask: '问三' }],
  }))
  assert.deepEqual(merged.map((entry) => entry.decisionId), ['d3'], 'an unmatched single item is authoritative, not appended')
})

test('a single echoed item matches by either decisionId or itemNumber without dropping peers', () => {
  const previous = [
    { itemNumber: 1, itemVersion: 1, decisionId: 'd1', title: '第一条', ask: '问一' },
    { itemNumber: 2, itemVersion: 1, decisionId: 'd2', title: '第二条', ask: '问二' },
  ]
  const merged = mergeNeedsYouItemList(previous, context({
    items: [{ itemNumber: 2, itemVersion: 3, title: '第二条新标题', ask: '问二' }],
  }))
  assert.equal(merged.length, 2, 'itemNumber-only echo still matches d2 and keeps d1')
  assert.equal(merged[1]?.title, '第二条新标题')
  assert.equal(merged[1]?.decisionId, 'd2')
})

test('contextMatchesItem rejects a cached explanation from another item', () => {
  const item = { itemNumber: 406, itemVersion: 1, decisionId: 'dec-406', title: '新条目', ask: '新问题' }
  assert.equal(contextMatchesItem(context(), item), false)
  assert.equal(contextMatchesItem(context({ itemNumber: 406, decisionId: 'dec-406' }), item), true)
  assert.equal(contextMatchesItem(null, item), false)
  assert.equal(
    contextMatchesItem(context({ itemNumber: undefined, decisionId: undefined }), { itemNumber: 406, decisionId: 'dec-406', title: 'x', ask: 'x' }),
    false,
    'a context lacking identity cannot satisfy an item that has one',
  )
  assert.equal(contextMatchesItem(context({ itemNumber: 406 }), { itemNumber: 406, title: 'x', ask: 'x' }), true)
  assert.equal(
    contextMatchesItem(
      context({ itemNumber: 406, decisionId: 'dec-OTHER' }),
      { itemNumber: 406, decisionId: 'dec-406', title: 'x', ask: 'x' },
    ),
    false,
    'when both sides carry both fields, a conflict in either field rejects the context',
  )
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
      // Minimal selector surface that mirrors the real focusable query enough to prove links enter
      // the order: if a[href] were missing, the link would be filtered out and the sequence would fail.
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

test('resolveContextItemIndex follows the fetched identity through an authoritative reorder', () => {
  const items = [
    { itemNumber: 2, itemVersion: 2, decisionId: 'd2', title: '第二条', ask: '问二' },
    { itemNumber: 3, itemVersion: 1, decisionId: 'd3', title: '第三条', ask: '问三' },
  ]
  assert.equal(resolveContextItemIndex(items, context({ itemNumber: 2, decisionId: 'd2' }), 1), 0)
  assert.equal(resolveContextItemIndex(items, context({ itemNumber: 3, decisionId: 'd3' }), 0), 1)
  assert.equal(resolveContextItemIndex(items, null, 5), 1, 'unknown context clamps the fallback')
})

test('the focusable selector includes rendered Markdown links and contenteditable nodes', () => {
  assert.match(FOCUSABLE_SELECTOR, /a\[href\]/)
  assert.match(FOCUSABLE_SELECTOR, /contenteditable/)
  assert.match(FOCUSABLE_SELECTOR, /button:not\(:disabled\)/)
})

test('focusTrapTarget pulls a focus on the container shell back in by direction', () => {
  // activeIndex -1 == outside/container-shell itself; Shift+Tab must land on last, Tab on first.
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

test('the mounted drawer runs open/fetch/source/expand/switch/submit/409 state and keeps the title', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const outside = { dataset: {}, focus() {} }
  ;(globalThis as { document?: unknown }).document = { activeElement: outside }

  const calls: { name: string; input: Record<string, unknown> }[] = []
  const items = [
    { itemNumber: 405, itemVersion: 3, decisionId: 'dec-405', title: '手机端头像与详情改版', ask: '请选择落地策略？' },
    { itemNumber: 406, itemVersion: 1, decisionId: 'dec-406', title: 'Worker 直达按钮热区', ask: '可多选需要保留的交互能力？' },
  ]
  const answers: unknown[] = [
    { ok: false, conflict: 'item_changed' },
    { ok: false, conflict: 'item_changed' },
    { ok: false, error: '网络异常，未提交' },
  ]
  let failFetch = false
  let singleReplacement = false
  const ctxFor = (input: Record<string, unknown>): NeedsYouContextResponse => {
    if (singleReplacement) {
      return context({
        chatId: String(input.chatId),
        itemNumber: 999,
        itemVersion: 1,
        decisionId: 'dec-999',
        items: [{ itemNumber: 999, itemVersion: 1, decisionId: 'dec-999', title: '全新条目', ask: '全新问题？' }],
        downstreamChatId: 'chat-qa',
        downstreamBotName: '产品经理',
        question: {
          text: '全新问题？',
          gist: '新摘要',
          decisions: [
            {
              question: '全新单选',
              options: [
                { label: '新选项 A', detail: '新 A', recommended: true },
                { label: '新选项 B', detail: '新 B' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        explanation: {
          source: 'orchestrator',
          sourceChatId: 'chat-ny-review',
          entries: [{ role: 'assistant', markdown: '新解释正文' }],
          hasMore: false,
        },
      })
    }
    const selected = items.find((item) => item.decisionId === input.decisionId) || items[0]!
    const multi = selected.decisionId === 'dec-406'
    return context({
      chatId: String(input.chatId),
      itemNumber: selected.itemNumber,
      itemVersion: selected.itemVersion,
      decisionId: selected.decisionId,
      items,
      downstreamChatId: 'chat-qa',
      downstreamBotName: '产品经理',
      question: {
        text: selected.ask,
        gist: '摘要',
        decisions: [
          {
            question: multi ? '可多选' : '单选',
            options: [
              { label: '选项 A', detail: 'A 说明', recommended: true },
              { label: '选项 B', detail: 'B 说明' },
            ],
            multi,
          },
        ],
        imageCount: 0,
      },
      explanation: {
        source: 'orchestrator',
        sourceChatId: String(input.chatId),
        entries: [{ role: 'assistant', markdown: '旧版解释正文' }],
        hasMore: true,
      },
    })
  }
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') {
          if (failFetch) throw new Error('预览模拟的 agentRead 拉取失败')
          return ctxFor(input)
        }
        if (name === 'taskflow.answerNeedsYou') return answers.shift() ?? { ok: true }
        return { ok: true }
      },
    },
  }

  const handlers: Record<string, (event: unknown) => void> = {}
  let html = ''
  const bodyFocus = { dataset: {} as Record<string, string>, focus() {} }
  const innerFocus = {
    dataset: {} as Record<string, string>,
    focus() {
      ;(globalThis as { document: { activeElement: unknown } }).document.activeElement = innerFocus
    },
  }
  const root = {
    classList: { add() {}, remove() {}, contains() { return false } },
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
      // Mirror the browser: replacing innerHTML detaches the focused node, dropping focus to body.
      if ((globalThis as { document: { activeElement: unknown } }).document.activeElement === innerFocus) {
        ;(globalThis as { document: { activeElement: unknown } }).document.activeElement = bodyFocus
      }
    },
    addEventListener(type: string, handler: (event: unknown) => void) {
      handlers[type] = handler
    },
    querySelector() {
      return innerFocus
    },
    contains(node: unknown) {
      return node === innerFocus
    },
  }
  const actionTarget = (ny: string, extra: Record<string, string> = {}): unknown => {
    const target = {
      dataset: { ny, ...extra },
      closest(selector: string) {
        if (selector === '[data-ny]') return target
        if (selector === '[data-ny="backdrop"]') return null
        return null
      },
    }
    return target
  }
  const tick = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  try {
    const drawer = mountNeedsYouDrawer(root as unknown as HTMLElement, {
      onToast() {},
      onSubmitted() {},
      onClosed: (chatId) => chatId === 'chat-ny-review',
    })

    drawer.open({ chatId: 'chat-ny-review', title: '手机端头像与详情改版', summary: '卡片摘要' })
    await tick()
    assert.equal((globalThis as { document: { activeElement: unknown } }).document.activeElement, innerFocus, 'open keeps focus inside the drawer')
    assert.match(html, /tf-ny-title[^>]*>手机端头像与详情改版/, 'the card title is the drawer header, not the question')
    assert.match(html, /1 \/ 2/, 'two pending items show the pager')
    let contextCalls = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext')
    assert.equal(contextCalls.length, 1)
    assert.equal(contextCalls[0]?.input.limit, 8)
    assert.equal(contextCalls[0]?.input.source, undefined)
    assert.equal(contextCalls[0]?.input.decisionId, undefined, 'the initial fetch has no item list yet')

    handlers.click!({ target: actionTarget('source', { source: 'downstream' }) })
    await tick()
    contextCalls = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext')
    assert.equal(contextCalls[contextCalls.length - 1]?.input.source, 'downstream')

    handlers.click!({ target: actionTarget('more') })
    await tick()
    contextCalls = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext')
    assert.equal(contextCalls[contextCalls.length - 1]?.input.limit, 16)

    handlers.click!({ target: actionTarget('next') })
    await tick()
    contextCalls = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext')
    const switched = contextCalls[contextCalls.length - 1]
    assert.equal(switched?.input.decisionId, 'dec-406')
    assert.equal(switched?.input.source, undefined, 'switching items resets source')
    assert.equal(switched?.input.limit, 8, 'switching items resets the read window')

    handlers.click!({ target: actionTarget('submit') })
    await tick()
    let answerCalls = calls.filter((call) => call.name === 'taskflow.answerNeedsYou')
    const firstClientId = String(answerCalls[answerCalls.length - 1]?.input.clientRequestId ?? '')
    assert.ok(firstClientId.length > 0)
    assert.match(html, /这张卡片的状态已更新/, '409 item_changed is shown in Chinese')

    handlers.click!({ target: actionTarget('prev') })
    await tick()
    handlers.click!({ target: actionTarget('submit') })
    await tick()
    answerCalls = calls.filter((call) => call.name === 'taskflow.answerNeedsYou')
    const secondClientId = String(answerCalls[answerCalls.length - 1]?.input.clientRequestId ?? '')
    assert.notEqual(secondClientId, firstClientId, 'switching items resets the idempotency key')

    handlers.click!({ target: actionTarget('submit') })
    await tick()
    assert.match(html, /网络异常/, 'a submit failure appears in the lower decision area')
    assert.match(html, /旧版解释正文/, 'a submit failure keeps the already-loaded explanation')
    assert.doesNotMatch(html, /拉取解释失败/, 'a submit failure is not mislabelled as a fetch failure')

    // Switching to another item while its fetch fails must clear the old options/answers and never
    // submit the old item's decision under the new item's CAS fields.
    failFetch = true
    const answersBeforeSwitchFail = calls.filter((call) => call.name === 'taskflow.answerNeedsYou').length
    handlers.click!({ target: actionTarget('next') })
    await tick()
    assert.doesNotMatch(html, /data-ny-option=/, 'a failed switch renders no old-item options')
    handlers.click!({ target: actionTarget('submit') })
    await tick()
    assert.equal(
      calls.filter((call) => call.name === 'taskflow.answerNeedsYou').length,
      answersBeforeSwitchFail,
      'a failed switch cannot submit the previous item answers',
    )
    assert.match(html, /拉取解释失败/)
    assert.match(html, /重试拉取/)

    // A failed source switch keeps the previous source highlighted and its explanation on screen,
    // with a non-blocking error strip + retry.
    failFetch = false
    handlers.click!({ target: actionTarget('retry') })
    await tick()
    failFetch = true
    handlers.click!({ target: actionTarget('source', { source: 'downstream' }) })
    await tick()
    assert.match(html, /is-active[^>]*data-source="orchestrator"/, 'failed source switch keeps the old tab active')
    assert.match(html, /旧版解释正文/, 'failed source switch keeps the previous explanation')
    assert.match(html, /tf-ny-read-error/, 'failed source switch shows a non-blocking error strip')
    failFetch = false

    // Same-index authoritative replacement: an authoritative single item replaces item 1 with a new
    // identity while the index stays 0. Old note/conflict/idempotency key must all be reset.
    handlers.click!({ target: actionTarget('prev') })
    await tick()
    handlers.input!({ target: { dataset: { nyNote: '' }, value: '旧备注' } })
    answers.push({ ok: false, conflict: 'item_changed' })
    handlers.click!({ target: actionTarget('submit') })
    await tick()
    const oldSubmit = calls.filter((call) => call.name === 'taskflow.answerNeedsYou').slice(-1)[0]?.input
    assert.ok(String(oldSubmit?.clientRequestId ?? '').length > 0)
    assert.match(html, /旧备注/)
    assert.match(html, /这张卡片的状态已更新/)

    singleReplacement = true
    handlers.click!({ target: actionTarget('more') })
    await tick()
    assert.doesNotMatch(html, /tf-ny-pager/, 'a single authoritative item hides the pager')
    assert.doesNotMatch(html, /旧备注/, 'same-index identity replacement clears the old note')
    assert.doesNotMatch(html, /这张卡片的状态已更新/, 'same-index replacement clears the old conflict')
    assert.doesNotMatch(html, /旧版解释正文/, 'same-index replacement swaps the old explanation')
    assert.match(html, /新解释正文/)
    assert.match(html, /新选项 A/)
    assert.match(html, /data-ny-option="0:0" checked/, 'the new item preselects its recommended option')

    answers.push({ ok: false, conflict: 'decision_closed' })
    handlers.click!({ target: actionTarget('submit') })
    await tick()
    const newSubmit = calls.filter((call) => call.name === 'taskflow.answerNeedsYou').slice(-1)[0]?.input
    assert.notEqual(newSubmit?.clientRequestId, oldSubmit?.clientRequestId, 'new item gets a fresh idempotency key')
    assert.equal(newSubmit?.decisionId, 'dec-999')
    assert.equal(newSubmit?.itemNumber, 999)
    assert.deepEqual(newSubmit?.answers, [{ questionIndex: 0, optionIndexes: [0] }])

    drawer.close()
    failFetch = true
    drawer.open({ chatId: 'chat-worktree-gc', title: '重构多工作树并发清理策略', summary: '摘要' })
    await tick()
    assert.match(html, /tf-ny-title[^>]*>重构多工作树并发清理策略/, 'fallback keeps the card title')
    assert.match(html, /拉取解释失败/, 'a fetch failure degrades to the summary fallback')
    assert.match(html, /重试拉取/, 'the fallback offers a retry')
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

/* ------------------------------------------------------------------ v0.9.1 #38 four-layer reading */

function structuredContext(): NeedsYouContextResponse {
  return context({
    question: {
      text: '请选择通知中心聚合与分页的落地策略？',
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
      coreSummary: '方案 A 兼顾一致性与信息密度。',
      sourceChain: [
        { role: 'originator', kind: 'bot', botName: '产品经理', botId: 'bot-pm' },
        { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator' },
      ],
      entries: [
        {
          role: 'user',
          markdown: '消息列表超过 50 条后翻页卡顿。',
          timestamp: '2026-01-01T10:00:00.000Z',
          index: 0,
          speakerKind: 'owner',
          speakerName: '你',
          isLatest: false,
          isCore: false,
        },
        {
          role: 'assistant',
          markdown: '已排查接口与索引，建议优先方案 A。',
          timestamp: '2026-01-01T10:05:00.000Z',
          index: 1,
          speakerKind: 'bot',
          speakerName: '产品经理',
          speakerBotId: 'bot-pm',
          isLatest: false,
          isCore: false,
        },
        {
          role: 'assistant',
          markdown: '核心方案：会话聚合 + 游标分页。',
          index: 2,
          speakerKind: 'bot',
          speakerName: '编排助手',
          speakerBotId: 'bot-orchestrator',
          isLatest: true,
          isCore: true,
        },
      ],
      hasMore: true,
    },
  })
}

test('speaker kinds map to Chinese role chips and unknown renders none', () => {
  assert.equal(needsYouSpeakerLabel('owner'), '你')
  assert.equal(needsYouSpeakerLabel('bot'), 'Bot')
  assert.equal(needsYouSpeakerLabel('plugin'), '插件')
  assert.equal(needsYouSpeakerLabel('worker'), 'Worker')
  assert.equal(needsYouSpeakerLabel('run'), '运行')
  assert.equal(needsYouSpeakerLabel('unknown'), '')
  assert.equal(needsYouSpeakerLabel(undefined), '')
})

test('text normalisation collapses whitespace and strips markdown noise for dedupe', () => {
  assert.equal(needsYouNormalizeText('## 方案 A\n\n- 双端   同构'), needsYouNormalizeText('方案 A 双端 同构'))
})

test('the core entry prefers isCore, then isLatest, then the final entry', () => {
  const ctx = structuredContext()
  assert.equal(needsYouCoreEntry(ctx.explanation.entries)?.speakerName, '编排助手')
  const noCore = [
    { role: 'assistant' as const, markdown: 'a' },
    { role: 'assistant' as const, markdown: 'b', isLatest: true },
  ]
  assert.equal(needsYouCoreEntry(noCore)?.markdown, 'b')
  assert.equal(needsYouCoreEntry([{ role: 'user' as const, markdown: 'only' }])?.markdown, 'only')
  assert.equal(needsYouCoreEntry([]), undefined)
})

test('a v0.9.0 flat payload is not treated as structured; new fields are', () => {
  assert.equal(needsYouHasStructuredExplanation(context()), false, 'old fixture keeps the flat read')
  assert.equal(needsYouHasStructuredExplanation(structuredContext()), true)
  assert.equal(
    needsYouHasStructuredExplanation(context({ explanation: { source: 'orchestrator', sourceChatId: 'x', entries: [], hasMore: false, coreSummary: '摘要' } })),
    true,
    'a lone coreSummary is structured too',
  )
})

test('the source chain bar renders a two-hop chain and hides on a single hop', () => {
  const chain = needsYouSourceChainHtml([
    { role: 'originator', kind: 'bot', botName: '产品经理', botId: 'bot-pm' },
    { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator' },
  ])
  assert.match(chain, /tf-ny-chain/)
  assert.match(chain, /产品经理/)
  assert.match(chain, /编排助手/)
  assert.match(chain, /提出方案/)
  assert.match(chain, /整理待拍板/)
  assert.match(chain, /→/)
  assert.equal(needsYouSourceChainHtml([{ role: 'originator', kind: 'bot', botName: '只有一跳' }]), '')
  assert.equal(needsYouSourceChainHtml(undefined), '')
})

test('the pinned core card shows avatar, name, role, badge and hides a fake time when none exists', () => {
  const ctx = structuredContext()
  const core = needsYouCoreEntry(ctx.explanation.entries)
  const html = needsYouCoreCardHtml(core, ctx.explanation.coreSummary)
  assert.match(html, /tf-ny-core__badge">最新 · 对应下方选项/)
  assert.match(html, /编排助手/)
  assert.match(html, /tf-ny-role">Bot/)
  assert.match(html, /data-bot-id="bot-orchestrator"/, 'the bot face is a hydratable placeholder')
  assert.doesNotMatch(html, /tf-ny-core__time/, 'a missing timestamp must not fabricate a time')
  assert.match(html, /tf-ny-core__summary/, 'a distinct coreSummary renders as a weaker background note')
  const withTime = needsYouCoreCardHtml({ role: 'assistant', markdown: 'x', timestamp: '刚刚', speakerKind: 'bot', speakerName: 'A' }, undefined)
  assert.match(withTime, /tf-ny-core__time">刚刚/)
})

test('identical coreSummary and core body are de-duplicated, never stacked', () => {
  const text = '方案 A 兼顾一致性与信息密度。'
  const html = needsYouCoreCardHtml({ role: 'assistant', markdown: text, speakerKind: 'bot', speakerName: '编排助手' }, text)
  assert.equal(html.split(text).length - 1, 1, 'the duplicated text appears exactly once')
  assert.doesNotMatch(html, /tf-ny-core__summary/)
  // The summary being a superset promotes it to the body and drops the shorter copy.
  const promoted = needsYouCoreCardHtml({ role: 'assistant', markdown: '短句', speakerKind: 'bot', speakerName: 'A' }, '短句，以及更多完整说明')
  assert.doesNotMatch(promoted, /tf-ny-core__summary/)
  assert.match(promoted, /更多完整说明/)
})

test('prior dialogue is a default-collapsed details block with a correct count and #index rows', () => {
  const prior = structuredContext().explanation.entries.filter((entry) => entry.isCore !== true)
  const html = needsYouPriorHtml(prior, true)
  assert.match(html, /<details class="tf-ny-prior">/)
  assert.doesNotMatch(html, /<details class="tf-ny-prior" open>/, 'it starts collapsed')
  assert.match(html, /前序对话脉络（2 条）/)
  assert.match(html, /#1/)
  assert.match(html, /#2/)
  assert.match(html, /data-ny="more"/, 'hasMore keeps the「展开更早对话」button at the list bottom')
  assert.equal(needsYouPriorHtml([], false), '', 'no prior entries hides the block')
})

test('the mounted drawer renders the four-layer structured read and de-dupes the gist', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  ;(globalThis as { document?: unknown }).document = { activeElement: null }
  const ctx = structuredContext()
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string) => {
        if (name === 'taskflow.getNeedsYouContext') return ctx
        return { ok: true }
      },
    },
  }
  let html = ''
  const root = {
    classList: { add() {}, remove() {}, contains() { return false } },
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
    },
    addEventListener: () => undefined,
    querySelector: () => null,
    contains: () => true,
  }
  try {
    const drawer = mountNeedsYouDrawer(root as unknown as HTMLElement, {})
    drawer.open({ chatId: 'chat-root', title: '通知中心消息聚合与分页策略' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.match(html, /tf-ny-chain/, 'layer 1 source chain')
    assert.match(html, /产品经理[\s\S]*→[\s\S]*编排助手/)
    assert.match(html, /tf-ny-core__badge">最新 · 对应下方选项/)
    assert.match(html, /tf-ny-core__body/)
    assert.match(html, /<details class="tf-ny-prior">/, 'layer 3 prior timeline present and collapsed')
    assert.match(html, /前序对话脉络（2 条）/)
    assert.match(html, /基于以上说明，请拍板：/, 'layer 4 transition anchor')
    assert.doesNotMatch(html, /tf-ny-question__gist/, 'a coreSummary suppresses the duplicated gist')
    assert.doesNotMatch(html, /tf-ny-core__time/, 'the pinned core entry has no timestamp, so no fake time')
    assert.match(html, /tf-ny-role">你/, 'owner role chip')
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('a missing timestamp never fabricates a relative time on prior rows', () => {
  const html = needsYouPriorHtml(
    [{ role: 'assistant', markdown: '无时间戳', index: 0, speakerKind: 'bot', speakerName: '产品经理' }],
    false,
  )
  assert.match(html, /产品经理/)
  assert.doesNotMatch(html, /tf-ny-tl__time/)
  assert.doesNotMatch(html, /刚刚|分钟前/)
})
