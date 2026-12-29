import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountNeedsYouDrawer, needsYouTextLength } from '../src/ui/drawer.ts'
import type { NeedsYouContextResponse, NeedsYouExplanationEntry, OrchestratorBrief } from '../src/protocol.ts'

type FakeHandler = (event: unknown) => void

function makeFakeRoot(options: { scrollHeight?: number; clientHeight?: number } = {}) {
  let html = ''
  const classes = new Set<string>()
  const handlers: Record<string, FakeHandler> = {}
  const bodyMeasure = {
    scrollHeight: options.scrollHeight ?? 0,
    clientHeight: options.clientHeight ?? 0,
  }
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
    querySelector(selector: string) {
      if (selector === '[data-ny-brief-body]') return bodyMeasure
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
    bodyMeasure,
    getHtml: () => html,
    isFocusedInside: () => activeElement === innerFocus,
  }
}

function actionTarget(options: { ny?: string; disabled?: boolean }): unknown {
  const target: any = {
    dataset: { ...(options.ny != null ? { ny: options.ny } : {}) },
    disabled: Boolean(options.disabled),
    closest(selector: string) {
      if (selector === '[data-ny-deny]') return null
      if (selector === '[data-ny-option]') return null
      if (selector === '[data-ny-source]') return null
      if (selector === '[data-ny-summary]') return null
      if (selector === '[data-ny-refresh-card]') return null
      if (selector === '[data-ny]') return options.ny != null ? target : null
      if (selector === '[data-ny="backdrop"]') return options.ny === 'backdrop' ? target : null
      return null
    },
  }
  return target
}

function replyInputTarget(value: string): unknown {
  return {
    dataset: { nyReply: '1' },
    value,
    closest() {
      return null
    },
  }
}

function replyNowTarget(checked: boolean): unknown {
  return {
    dataset: { nyReplyNow: '1' },
    checked,
    closest() {
      return null
    },
  }
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function brief(overrides: Partial<OrchestratorBrief> = {}): OrchestratorBrief {
  return {
    botName: '编排助手',
    latestBurst: [{ role: 'assistant', markdown: '## 最新说明\n\n已核对当前发布计划。' }],
    waitingForReply: false,
    hasMoreEarlier: false,
    windowLimited: false,
    closed: false,
    ...overrides,
  }
}

function entry(index: number, markdown: string): NeedsYouExplanationEntry {
  return {
    role: index % 2 === 0 ? 'assistant' : 'user',
    markdown,
    index,
    timestamp: `14:${String(index).padStart(2, '0')}`,
    speakerName: index % 2 === 0 ? '编排助手' : '你',
  }
}

function context(
  overrides: Partial<NeedsYouContextResponse> = {},
): NeedsYouContextResponse {
  const item = {
    itemNumber: 501,
    itemVersion: 1,
    decisionId: 'dec-501',
    title: '导出默认排序',
    ask: '是否启用按更新时间倒序？',
    status: 'needs_you',
    question: {
      text: '是否启用按更新时间倒序？',
      decisions: [
        {
          question: '是否启用按更新时间倒序？',
          options: [
            { label: '统一倒序', recommended: true },
            { label: '仅新视图倒序' },
          ],
          multi: false,
        },
      ],
      imageCount: 0,
    },
    coreSummary: '导出排序口径需要拍板。',
  }
  return {
    chatId: 'chat-tf85',
    closed: false,
    itemNumber: 501,
    itemVersion: 1,
    decisionId: 'dec-501',
    items: [item],
    storedDecisions: [],
    question: item.question,
    explanation: {
      source: 'orchestrator',
      sourceChatId: 'chat-tf85',
      sourceBotName: '编排助手',
      entries: [],
      hasMore: false,
    },
    orchestratorBrief: brief(),
    ...overrides,
  }
}

function installOrca(options: {
  onContext: (input: Record<string, unknown>) => unknown | Promise<unknown>
  onSend?: (input: Record<string, unknown>) => unknown | Promise<unknown>
}) {
  const calls: { name: string; input: Record<string, unknown> }[] = []
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        if (name === 'taskflow.getNeedsYouContext') return options.onContext(input)
        if (name === 'taskflow.sendChatMessage') {
          return options.onSend ? options.onSend(input) : { ok: true, requestId: 'req-1' }
        }
        if (name === 'taskflow.answerNeedsYouBatch') return { ok: true, sent: 1 }
        if (name === 'taskflow.getWorkerApproval') return { ok: true }
        return { ok: true }
      },
    },
  }
  return calls
}

function withRuntime(): {
  restore: () => void
} {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const prevWindow = (globalThis as { window?: unknown }).window
  const prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  return {
    restore() {
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { orca?: unknown }).orca = prevOrca
      ;(globalThis as { window?: unknown }).window = prevWindow
      ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevResizeObserver
    },
  }
}

test('needsYouTextLength counts code points so one emoji is one character', () => {
  assert.equal(needsYouTextLength('😀'), 1)
  assert.equal(needsYouTextLength('👨‍👩‍👧‍👦'), 7)
  assert.equal(needsYouTextLength('😀'.repeat(2000)), 2000)
  assert.equal(needsYouTextLength('😀'.repeat(2001)), 2001)
  assert.equal(needsYouTextLength(''), 0)
})

test('scene A renders a short orchestrator brief above approved cards without fold or follow-up box', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  const calls = installOrca({
    onContext: () =>
      context({
        orchestratorBrief: brief({
          botName: '编排员甲',
          latestBurst: [{ role: 'assistant', markdown: '## 说明\n\n这是简短背景。' }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85', title: '卡片标题', summary: '卡片摘要' })
    await tick()
    const html = harness.getHtml()
    assert.equal(harness.isFocusedInside(), true)
    assert.match(html, /编排员甲最新说明/)
    assert.match(html, /这是简短背景/)
    assert.match(html, /data-card-key="item:501"/)
    assert.ok(html.indexOf('data-ny-brief-card') < html.indexOf('data-card-key="item:501"'))
    assert.doesNotMatch(html, /data-ny="brief-expand"/)
    assert.doesNotMatch(html, /tf-ny-brief__fade/)
    assert.doesNotMatch(html, /data-ny-reply/)
    assert.doesNotMatch(html, /没有待确认项/)
    const firstContext = calls.find((call) => call.name === 'taskflow.getNeedsYouContext')
    assert.equal(firstContext?.input.includeOrchestratorBrief, true)
    assert.equal(firstContext?.input.chatId, 'chat-tf85')
  } finally {
    runtime.restore()
  }
})

test('scene A falls back to a dynamic default bot name and shows no_readable_messages empty copy while cards stay usable', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  installOrca({
    onContext: () =>
      context({
        orchestratorBrief: brief({
          botName: undefined,
          latestBurst: [],
          emptyReason: 'no_readable_messages',
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    const html = harness.getHtml()
    assert.match(html, /编排助手最新说明/)
    assert.match(html, /tf-ny-brief__avatar[^>]*>编</)
    assert.match(html, /暂未读取到 编排助手 的可展示发言/)
    assert.match(html, /data-ny="brief-refresh"/)
    assert.match(html, /data-ny="jump"/)
    assert.match(html, /data-card-key="item:501"/)
    assert.doesNotMatch(html, /没有待确认项/)
  } finally {
    runtime.restore()
  }
})

test('scene A measures real overflow (>8px) to show the 56px fade and expand toggle, keeping card drafts intact', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot({ scrollHeight: 400, clientHeight: 250 })
  const calls = installOrca({
    onContext: () =>
      context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '长说明正文。'.repeat(80) }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /tf-ny-brief__fade"/)
    assert.match(html, /data-ny="brief-expand"[^>]*aria-expanded="false"/)
    assert.match(html, /展开全文 ▾/)
    assert.doesNotMatch(html, /data-ny-brief-body is-expanded/)
    const contextCountBefore = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext').length
    harness.handlers.input!({ target: {
      dataset: { nyAnswer: '0' },
      value: '保留原排序口径',
      closest: (selector: string) => (selector === '[data-card-key]' ? { dataset: { cardKey: 'item:501' } } : null),
    } })
    assert.match(harness.getHtml(), /自定义回复已就绪/)
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-expand' }) })
    html = harness.getHtml()
    assert.match(html, /class="tf-ny-brief__body is-expanded"/)
    assert.match(html, /data-ny="brief-expand"[^>]*aria-expanded="true"/)
    assert.match(html, /收起 ▴/)
    assert.doesNotMatch(html, /tf-ny-brief__fade/)
    assert.match(html, /自定义回复已就绪/, 'expand/collapse never reconciles or clears the decision draft')
    assert.equal(
      calls.filter((call) => call.name === 'taskflow.getNeedsYouContext').length,
      contextCountBefore,
      'expand/collapse is local and does not refetch',
    )
  } finally {
    runtime.restore()
  }

  // An overflow within the 8px tolerance must not show the fade mask.
  const runtime2 = withRuntime()
  const harness2 = makeFakeRoot({ scrollHeight: 258, clientHeight: 250 })
  installOrca({
    onContext: () =>
      context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '短说明正文。'.repeat(20) }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness2.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    assert.doesNotMatch(harness2.getHtml(), /tf-ny-brief__fade/)
    assert.doesNotMatch(harness2.getHtml(), /data-ny="brief-expand"/)
  } finally {
    runtime2.restore()
  }
})

test('scene A waiting state shows owner message plus previous burst, refresh failure retry keeps cards and drafts', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let refreshMode: 'fail' | 'success' = 'fail'
  installOrca({
    onContext: (input) => {
      if (input.source === 'orchestrator' && input.includeOrchestratorBrief === true) {
        if (refreshMode === 'fail') throw new Error('暂时读取失败')
        return context({
          orchestratorBrief: brief({
            latestBurst: [{ role: 'assistant', markdown: '刷新后的最新回复。' }],
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          waitingForReply: true,
          latestUserMarkdown: '请补充发布窗口的验收清单。',
          latestBurst: [{ role: 'assistant', markdown: '上一轮回复：发布清单已整理。' }],
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /已发送最新消息，等待 编排助手 回复…/)
    assert.match(html, /请补充发布窗口的验收清单。/)
    assert.match(html, /上一轮回复：发布清单已整理。/)
    assert.match(html, /data-ny="brief-refresh"/)
    harness.handlers.input!({ target: {
      dataset: { nyAnswer: '0' },
      value: '草稿不应被刷新清掉',
      closest: (selector: string) => (selector === '[data-card-key]' ? { dataset: { cardKey: 'item:501' } } : null),
    } })
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-refresh' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /刷新说明失败：暂时读取失败/)
    assert.match(html, /data-ny="brief-retry"/)
    assert.match(html, /data-card-key="item:501"/)
    assert.match(html, /草稿不应被刷新清掉/)
    refreshMode = 'success'
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-retry' }) })
    await tick()
    html = harness.getHtml()
    assert.doesNotMatch(html, /刷新说明失败/)
    assert.doesNotMatch(html, /已发送最新消息，等待/)
    assert.match(html, /刷新后的最新回复。/)
    assert.match(html, /草稿不应被刷新清掉/)
  } finally {
    runtime.restore()
  }
})

test('scene A earlier dialogue paginates with includeEarlier and windowLimited hint without dropping drafts', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  const calls = installOrca({
    onContext: (input) => {
      if (input.includeEarlier === true) {
        if (input.earlierBeforeIndex === 18) {
          return context({
            orchestratorBrief: brief({
              latestBurst: [{ role: 'assistant', markdown: '当前说明。' }],
              earlierEntries: Array.from({ length: 10 }, (_, offset) => entry(8 + offset, `更早记录-${8 + offset}`)),
              hasMoreEarlier: false,
              windowLimited: true,
            }),
          })
        }
        return context({
          orchestratorBrief: brief({
            latestBurst: [{ role: 'assistant', markdown: '当前说明。' }],
            earlierEntries: Array.from({ length: 10 }, (_, offset) => entry(18 + offset, `更早记录-${18 + offset}`)),
            hasMoreEarlier: true,
            windowLimited: true,
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '当前说明。' }],
          hasMoreEarlier: true,
          windowLimited: true,
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /data-ny="brief-earlier"[^>]*aria-expanded="false"/)
    assert.match(html, /查看更早对话/)
    harness.handlers.input!({ target: {
      dataset: { nyAnswer: '0' },
      value: '早先对话也不丢草稿',
      closest: (selector: string) => (selector === '[data-card-key]' ? { dataset: { cardKey: 'item:501' } } : null),
    } })
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    html = harness.getHtml()
    const firstEarlier = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext').slice(-1)[0]
    assert.deepEqual(firstEarlier?.input, {
      chatId: 'chat-tf85',
      source: 'orchestrator',
      includeOrchestratorBrief: true,
      includeEarlier: true,
      earlierLimit: 10,
    })
    assert.match(html, /更早记录-18/)
    assert.match(html, /更早记录-27/)
    assert.match(html, /data-ny="brief-earlier-more"/)
    assert.match(html, /加载更早/)
    assert.match(html, /早先对话也不丢草稿/)
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier-more' }) })
    await tick()
    html = harness.getHtml()
    const secondEarlier = calls.filter((call) => call.name === 'taskflow.getNeedsYouContext').slice(-1)[0]
    assert.equal(secondEarlier?.input.chatId, 'chat-tf85')
    assert.equal(secondEarlier?.input.source, 'orchestrator')
    assert.equal(secondEarlier?.input.includeOrchestratorBrief, true)
    assert.equal(secondEarlier?.input.includeEarlier, true)
    assert.equal(secondEarlier?.input.earlierBeforeIndex, 18)
    assert.match(String(secondEarlier?.input.earlierBeforeAnchor), /^18:[0-9a-f]{8}$/)
    assert.equal(secondEarlier?.input.earlierLimit, 10)
    assert.match(html, /更早记录-8/)
    assert.match(html, /更早记录-17/)
    assert.match(html, /更早记录-27/)
    assert.equal((html.match(/更早记录-18/g) ?? []).length, 1, 'merged earlier pages never duplicate entries')
    assert.doesNotMatch(html, /data-ny="brief-earlier-more"/)
    assert.match(html, /更早记录请去原对话查看 ↗/)
    assert.match(html, /早先对话也不丢草稿/)
  } finally {
    runtime.restore()
  }
})

test('A to B mode switch: when pending items drain to empty the drawer renders delivery closeout, never an empty list message', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let drained = false
  installOrca({
    onContext: () =>
      drained
        ? context({
            items: [],
            storedDecisions: [],
            question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
            orchestratorBrief: brief({
              latestBurst: [{ role: 'assistant', markdown: '拍板项已全部处理，交付总结如下。' }],
            }),
          })
        : context({
            orchestratorBrief: brief({
              waitingForReply: true,
              latestUserMarkdown: '请汇总本轮交付。',
              latestBurst: [{ role: 'assistant', markdown: '正在等待你确认拍板项。' }],
            }),
          }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85', cardId: 'card-85', title: '交付卡片' })
    await tick()
    assert.match(harness.getHtml(), /data-card-key="item:501"/)
    drained = true
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-refresh' }) })
    await tick()
    const html = harness.getHtml()
    assert.doesNotMatch(html, /data-card-key="item:501"/)
    assert.doesNotMatch(html, /data-ny="submit"/)
    assert.match(html, /拍板项已全部处理，交付总结如下。/)
    assert.match(html, /data-ny-reply="1"/)
    assert.match(html, /data-ny="finish"/)
    assert.match(html, /data-ny-brief-card/)
    assert.doesNotMatch(html, /没有待确认项/)
  } finally {
    runtime.restore()
  }
})

test('scene B delivery summary renders full markdown, reply idempotency, 2000 code-point counter and waiting transition', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let waiting = false
  let sendAttempts = 0
  let sentFollowUps = 0
  const sendInputs: Record<string, unknown>[] = []
  const calls = installOrca({
    onContext: () => {
      if (waiting) {
        return context({
          items: [],
          storedDecisions: [],
          question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
          orchestratorBrief: brief({
            waitingForReply: true,
            latestUserMarkdown: '请补充验收清单',
            latestBurst: [{ role: 'assistant', markdown: '默认排序与缓存策略已升级完成。' }],
          }),
        })
      }
      return context({
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          botName: '编排助手',
          latestBurst: [{ role: 'assistant', markdown: '## 交付总结\n\n默认排序与缓存策略已升级完成。\n\n- 验收通过' }],
        }),
      })
    },
    onSend: (input) => {
      sendAttempts += 1
      sendInputs.push(input)
      if (sendAttempts === 1) {
        throw Object.assign(new Error('服务暂时不可用'), { code: 'send_failed', status: 502 })
      }
      waiting = true
      return { ok: true, requestId: 'req-ok', delivery: input.now === true ? 'interrupted' : 'sent' }
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onSentFollowUp() {
        sentFollowUps += 1
      },
    })
    drawer.open({
      chatId: 'chat-tf85',
      cardId: 'card-85',
      title: '交付总结卡片',
      subStatus: '已交付·待收尾',
      isDeliveredPendingClose: true,
    })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /交付总结卡片/)
    assert.match(html, /已交付·待收尾/)
    assert.match(html, /编排助手交付总结/)
    assert.match(html, /默认排序与缓存策略已升级完成/)
    assert.doesNotMatch(html, /没有待确认项/)
    assert.doesNotMatch(html, /tf-ny-brief__fade/)
    assert.doesNotMatch(html, /data-ny="brief-expand"/)
    assert.match(html, /data-ny-reply="1"/)
    assert.match(html, /0 \/ 2000/)
    assert.match(html, /data-ny-reply-now="1"/)
    assert.match(html, /data-ny="reply-send"[^>]*disabled/)
    assert.match(html, /data-ny="finish"/)
    assert.match(html, /✓ 完成收尾/)
    assert.match(html, /data-ny="jump"/)
    assert.doesNotMatch(html, /data-ny="submit"/)
    const firstContext = calls.find((call) => call.name === 'taskflow.getNeedsYouContext')
    assert.equal(firstContext?.input.includeOrchestratorBrief, true)

    // 2000 code points allowed; 2001 emoji blocked with red over-limit and disabled send.
    harness.handlers.input!({ target: replyInputTarget('😀'.repeat(2001)) })
    html = harness.getHtml()
    assert.match(html, /2001 \/ 2000/)
    assert.match(html, /tf-ny-reply-count is-over/)
    assert.match(html, /data-ny="reply-send"[^>]*disabled/)
    harness.handlers.input!({ target: replyInputTarget('😀'.repeat(2000)) })
    html = harness.getHtml()
    assert.match(html, /2000 \/ 2000/)
    assert.doesNotMatch(html, /tf-ny-reply-count is-over/)
    assert.doesNotMatch(html, /data-ny="reply-send"[^>]*disabled/)

    harness.handlers.input!({ target: replyInputTarget('请补充验收清单') })
    harness.handlers.change!({ target: replyNowTarget(true) })
    html = harness.getHtml()
    assert.match(html, /7 \/ 2000/)
    assert.match(html, /data-ny-reply-now="1" checked/)

    // First send fails: draft and requestId survive.
    harness.handlers.click!({ target: actionTarget({ ny: 'reply-send' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /发送失败：服务暂时不可用/)
    assert.match(html, /data-ny="reply-retry"/)
    assert.match(html, /data-ny-reply="1"[^>]*>请补充验收清单<\/textarea>/)
    assert.equal(sendInputs.length, 1)
    const firstRequestId = sendInputs[0]?.clientRequestId
    assert.equal(typeof firstRequestId, 'string')
    assert.equal(sendInputs[0]?.now, true)

    // Retry reuses the exact clientRequestId and immediately refreshes into waiting state.
    harness.handlers.click!({ target: actionTarget({ ny: 'reply-retry' }) })
    await tick()
    html = harness.getHtml()
    assert.equal(sendInputs.length, 2)
    assert.equal(sendInputs[1]?.clientRequestId, firstRequestId)
    assert.equal(sendInputs[1]?.now, true)
    assert.match(html, /已发送给 编排助手/)
    assert.match(html, /data-ny-reply="1"[^>]*><\/textarea>/)
    assert.match(html, /已发送最新消息，等待 编排助手 回复…/)
    assert.match(html, /请补充验收清单/)
    assert.equal(sentFollowUps, 1)

    // Editing the draft after success creates a fresh requestId.
    harness.handlers.input!({ target: replyInputTarget('新的追问') })
    harness.handlers.click!({ target: actionTarget({ ny: 'reply-send' }) })
    await tick()
    assert.equal(sentFollowUps, 2)
    assert.notEqual(sendInputs[2]?.clientRequestId, firstRequestId)
  } finally {
    runtime.restore()
  }
})

test('scene B closed shows read-only notice and disables input, checkbox and send while finish stays available', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let finishCalls = 0
  installOrca({
    onContext: () =>
      context({
        closed: true,
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          closed: true,
          latestBurst: [{ role: 'assistant', markdown: '已交付并关闭的会话总结。' }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onFinishCard: () => {
        finishCalls += 1
        return { ok: true }
      },
    })
    drawer.open({
      chatId: 'chat-tf85',
      cardId: 'card-85',
      title: '已关闭交付卡片',
      isDeliveredPendingClose: true,
    })
    await tick()
    const html = harness.getHtml()
    assert.match(html, /该会话已关闭，仅支持查看历史/)
    assert.match(html, /data-ny-reply="1"[^>]*disabled/)
    assert.match(html, /data-ny-reply-now="1"[^>]*disabled/)
    assert.match(html, /data-ny="reply-send"[^>]*disabled/)
    assert.match(html, /data-ny="finish"(?![^>]*disabled)/)
    // Input/change while closed are ignored even if dispatched programmatically.
    harness.handlers.input!({ target: replyInputTarget('不应写入') })
    harness.handlers.change!({ target: replyNowTarget(true) })
    assert.doesNotMatch(harness.getHtml(), /不应写入/)
    harness.handlers.click!({ target: actionTarget({ ny: 'finish' }) })
    await tick()
    assert.equal(finishCalls, 1)
    assert.equal(drawer.isOpen(), false)
  } finally {
    runtime.restore()
  }
})

test('scene B finish refusal keeps the drawer open with inline reasons, and success locks then closes', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let mode: 'blocked' | 'pending' | 'ok' = 'blocked'
  let finishCalls = 0
  let resolveFinish: ((value: { ok: boolean }) => void) | null = null
  let closedCalls = 0
  installOrca({
    onContext: () =>
      context({
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '本轮任务已完成并通过验收。' }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onFinishCard: () => {
        finishCalls += 1
        if (mode === 'blocked') {
          return {
            ok: false,
            requiresInspection: true,
            reasons: ['仍有 1 个活跃 Worker：codex(ctx-demo)', '仍有 1 个下游会话尚未回传交付结论'],
          }
        }
        if (mode === 'pending') {
          return new Promise((resolve) => {
            resolveFinish = resolve
          })
        }
        return { ok: true }
      },
      onClosed: () => {
        closedCalls += 1
      },
    })
    drawer.open({
      chatId: 'chat-tf85',
      cardId: 'card-85',
      title: '待收尾卡片',
      subStatus: '已交付·待收尾',
      isDeliveredPendingClose: true,
    })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'finish' }) })
    await tick()
    let html = harness.getHtml()
    assert.equal(finishCalls, 1)
    assert.equal(drawer.isOpen(), true)
    assert.match(html, /tf-ny-finish-error/)
    assert.match(html, /当前无法收尾：仍有 1 个活跃 Worker：codex\(ctx-demo\)；仍有 1 个下游会话尚未回传交付结论/)
    assert.match(html, /data-ny-reply="1"/)

    // While a finish request is in flight a second click cannot start another.
    mode = 'pending'
    harness.handlers.click!({ target: actionTarget({ ny: 'finish' }) })
    await tick()
    assert.equal(finishCalls, 2)
    assert.match(harness.getHtml(), /收尾中…/)
    assert.match(harness.getHtml(), /data-ny="finish"[^>]*disabled/)
    harness.handlers.click!({ target: actionTarget({ ny: 'finish' }) })
    await tick()
    assert.equal(finishCalls, 2)

    resolveFinish?.({ ok: true })
    await tick()
    assert.equal(drawer.isOpen(), false)
    assert.equal(closedCalls, 1)
    assert.equal(harness.getHtml(), '')
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P1-3 翻页响应只更新历史区且主刷新作废在途 earlier 并重置游标', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let earlierResolve: ((value: unknown) => void) | null = null
  let earlierMode: 'defer-rollback' | 'fresh-history-only' = 'defer-rollback'
  let mainBrief = brief({
    latestBurst: [{ role: 'assistant', markdown: '主区最新说明' }],
    hasMoreEarlier: true,
  })
  const calls = installOrca({
    onContext: (input) => {
      if (input.includeEarlier === true) {
        if (earlierMode === 'defer-rollback') {
          return new Promise((resolve) => {
            earlierResolve = resolve
          })
        }
        return context({
          closed: true,
          orchestratorBrief: brief({
            closed: true,
            waitingForReply: false,
            latestUserMarkdown: '不应回写',
            latestBurst: [{ role: 'assistant', markdown: '不应回写主区' }],
            earlierEntries: [entry(18, '更早记录-18')],
            hasMoreEarlier: false,
          }),
        })
      }
      return context({ orchestratorBrief: mainBrief })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    assert.match(harness.getHtml(), /主区最新说明/)
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    assert.ok(earlierResolve, 'earlier request is in flight')
    const resolveStale = earlierResolve!
    earlierResolve = null

    mainBrief = brief({
      waitingForReply: true,
      latestUserMarkdown: '等待回复中的提问',
      latestBurst: [{ role: 'assistant', markdown: '刷新后的主区说明' }],
      hasMoreEarlier: false,
    })
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-refresh' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /刷新后的主区说明/)
    assert.match(html, /等待 编排助手 回复/)

    // Stale earlier page resolves after the main refresh: it must be discarded entirely.
    resolveStale(
      context({
        orchestratorBrief: brief({
          waitingForReply: false,
          latestBurst: [{ role: 'assistant', markdown: '陈旧回滚说明' }],
          earlierEntries: [entry(18, '陈旧更早记录')],
          hasMoreEarlier: true,
        }),
      }),
    )
    await tick()
    html = harness.getHtml()
    assert.doesNotMatch(html, /陈旧回滚说明/)
    assert.doesNotMatch(html, /陈旧更早记录/)
    assert.match(html, /刷新后的主区说明/)
    assert.match(html, /等待 编排助手 回复/)

    // A fresh earlier response may update history fields only; main brief/closed stay authoritative.
    earlierMode = 'fresh-history-only'
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /更早记录-18/)
    assert.match(html, /刷新后的主区说明/)
    assert.match(html, /等待 编排助手 回复/)
    assert.match(html, /等待回复中的提问/)
    assert.doesNotMatch(html, /不应回写主区/)
    assert.doesNotMatch(html, /该会话已关闭/)
    const lastEarlier = calls.filter((call) => call.input.includeEarlier === true).slice(-1)[0]
    assert.equal(lastEarlier?.input.earlierBeforeAnchor, undefined, 'reset page starts without a cursor')
    assert.equal(lastEarlier?.input.earlierBeforeIndex, undefined)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P1-4 场景 A 简报 loadError 就地显示失败与重试，表单保持可答', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let retried = false
  const calls = installOrca({
    onContext: () => {
      if (!retried) {
        return context({
          orchestratorBrief: brief({
            loadError: '读取会话消息失败：boom',
            latestBurst: [],
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '重试后的说明正文' }],
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /读取最新说明失败：读取会话消息失败：boom/)
    assert.match(html, /data-ny="brief-retry"/)
    assert.doesNotMatch(html, /暂未读取到 编排助手/)
    assert.match(html, /data-card-key="item:501"/)
    assert.doesNotMatch(html, /data-ny-answer="0"[^>]*disabled/)
    assert.doesNotMatch(html, /tf-ny-closed-banner/)
    retried = true
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-retry' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /重试后的说明正文/)
    assert.doesNotMatch(html, /读取最新说明失败/)
    assert.match(html, /data-card-key="item:501"/)
    assert.equal(calls.filter((call) => call.name === 'taskflow.getNeedsYouContext').length, 2)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P2-1 IME 组合输入期间 Cmd/Ctrl+Enter 不发送，普通 Cmd+Enter 仍发送', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let sendCount = 0
  installOrca({
    onContext: () =>
      context({
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '交付总结正文。' }],
        }),
      }),
    onSend: () => {
      sendCount += 1
      return { ok: true, requestId: 'req-ime' }
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85', cardId: 'card-85', isDeliveredPendingClose: true })
    await tick()
    harness.handlers.input!({ target: replyInputTarget('请继续推进') })
    let prevented = false
    harness.handlers.keydown!({
      target: replyInputTarget('请继续推进'),
      metaKey: true,
      key: 'Enter',
      isComposing: true,
      keyCode: 13,
      preventDefault() {
        prevented = true
      },
    })
    await tick()
    assert.equal(sendCount, 0)
    assert.equal(prevented, false)
    harness.handlers.keydown!({
      target: replyInputTarget('请继续推进'),
      ctrlKey: true,
      key: 'Enter',
      isComposing: false,
      keyCode: 229,
      preventDefault() {},
    })
    await tick()
    assert.equal(sendCount, 0)
    harness.handlers.keydown!({
      target: replyInputTarget('请继续推进'),
      metaKey: true,
      key: 'Enter',
      isComposing: false,
      keyCode: 13,
      preventDefault() {},
    })
    await tick()
    assert.equal(sendCount, 1)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P2-2 发送遇 409 chat_closed 保留草稿并锁定输入/复选框/发送为只读', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  installOrca({
    onContext: () =>
      context({
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '已交付总结。' }],
        }),
      }),
    onSend: () => {
      throw Object.assign(new Error('该会话已关闭'), { code: 'chat_closed', status: 409 })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onFinishCard: () => ({ ok: true }),
    })
    drawer.open({ chatId: 'chat-tf85', cardId: 'card-85', isDeliveredPendingClose: true })
    await tick()
    harness.handlers.input!({ target: replyInputTarget('请补充验收清单') })
    harness.handlers.click!({ target: actionTarget({ ny: 'reply-send' }) })
    await tick()
    const html = harness.getHtml()
    assert.match(html, /该会话已关闭，仅支持查看历史/)
    assert.match(html, /data-ny-reply="1"[^>]*disabled/)
    assert.match(html, /data-ny-reply="1"[^>]*>请补充验收清单<\/textarea>/)
    assert.match(html, /data-ny-reply-now="1"[^>]*disabled/)
    assert.match(html, /data-ny="reply-send"[^>]*disabled/)
    assert.doesNotMatch(html, /data-ny="reply-retry"/)
    assert.match(html, /data-ny="finish"(?![^>]*disabled)/)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P2-3 翻页携带边界锚点且保留重复短消息不按正文去重', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  const calls = installOrca({
    onContext: (input) => {
      if (input.includeEarlier === true) {
        if (typeof input.earlierBeforeAnchor === 'string') {
          return context({
            orchestratorBrief: brief({
              earlierEntries: [
                { role: 'assistant', markdown: '更早一条', index: 6 },
                { role: 'assistant', markdown: '漂移重复条目', index: 7 },
              ],
              hasMoreEarlier: false,
            }),
          })
        }
        return context({
          orchestratorBrief: brief({
            earlierEntries: [
              { role: 'assistant', markdown: '漂移重复条目', index: 8 },
              { role: 'assistant', markdown: '本页末尾', index: 9 },
            ],
            hasMoreEarlier: true,
          }),
        })
      }
      return context({ orchestratorBrief: brief({ hasMoreEarlier: true }) })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier-more' }) })
    await tick()
    const secondCall = calls.filter((call) => call.input.includeEarlier === true).slice(-1)[0]
    assert.match(String(secondCall?.input.earlierBeforeAnchor), /^8:[0-9a-f]{8}$/)
    assert.equal(secondCall?.input.earlierBeforeIndex, 8)
    const html = harness.getHtml()
    assert.equal((html.match(/漂移重复条目/g) ?? []).length, 2, 'repeated short messages are never content-deduped')
    assert.match(html, /更早一条/)
    assert.match(html, /本页末尾/)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P2-5 ResizeObserver 防抖重测溢出并在折叠/关闭时断连', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot({ scrollHeight: 100, clientHeight: 100 })
  const instances: Array<{
    callback: () => void
    target: unknown
    disconnectCount: number
  }> = []
  class FakeResizeObserver {
    callback: () => void
    target: unknown = null
    disconnectCount = 0
    constructor(callback: () => void) {
      this.callback = callback
      instances.push(this)
    }
    observe(target: unknown) {
      this.target = target
    }
    disconnect() {
      this.disconnectCount += 1
    }
  }
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  installOrca({
    onContext: () =>
      context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '长说明正文。'.repeat(60) }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    assert.equal(instances.length, 1)
    assert.equal(instances[0]!.target, harness.bodyMeasure)
    assert.doesNotMatch(harness.getHtml(), /tf-ny-brief__fade/)

    harness.bodyMeasure.scrollHeight = 400
    harness.bodyMeasure.clientHeight = 250
    instances[0]!.callback()
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.match(harness.getHtml(), /tf-ny-brief__fade/)
    assert.match(harness.getHtml(), /data-ny="brief-expand"/)

    // Expanding disconnects the observer; collapsing re-attaches a fresh one.
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-expand' }) })
    assert.ok(instances[0]!.disconnectCount >= 1)
    assert.equal(instances.length, 1)
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-expand' }) })
    assert.equal(instances.length, 2)
    const attached = instances[1]!
    harness.handlers.click!({ target: actionTarget({ ny: 'close' }) })
    assert.ok(attached.disconnectCount >= 1)
    assert.equal(harness.getHtml(), '')
  } finally {
    runtime.restore()
  }
})

test('#85 FIX1 P2-5 ResizeObserver 不可用时回退 window resize 并在关闭时移除监听', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot({ scrollHeight: 100, clientHeight: 100 })
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined
  const listeners: Record<string, Array<(event: unknown) => void>> = { resize: [] }
  const removed: string[] = []
  ;(globalThis as { window?: unknown }).window = {
    addEventListener(type: string, handler: (event: unknown) => void) {
      listeners[type] = listeners[type] ?? []
      listeners[type]!.push(handler)
    },
    removeEventListener(type: string, handler: (event: unknown) => void) {
      removed.push(type)
      const list = listeners[type] ?? []
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
  }
  installOrca({
    onContext: () =>
      context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '长说明正文。'.repeat(60) }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    assert.equal(listeners.resize!.length, 1)
    harness.bodyMeasure.scrollHeight = 400
    harness.bodyMeasure.clientHeight = 250
    listeners.resize![0]!({})
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.match(harness.getHtml(), /data-ny="brief-expand"/)
    drawer.close()
    assert.equal(listeners.resize!.length, 0)
    assert.ok(removed.includes('resize'))
  } finally {
    runtime.restore()
  }
})

function makeLiveDomHarness() {
  const handlers: Record<string, FakeHandler> = {}
  let rootHtml = ''
  let rootRenderCount = 0
  let regionRenderCount = 0
  let regionHtml = ''
  const cardNode: any = {
    dataset: { cardKey: 'item:501' },
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const bodyMeasure = { scrollHeight: 0, clientHeight: 0 }
  const region: any = {
    get innerHTML() {
      return regionHtml
    },
    set innerHTML(value: string) {
      regionHtml = value
      regionRenderCount += 1
    },
  }
  const root: any = {
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type: string, handler: FakeHandler) {
      handlers[type] = handler
    },
    get innerHTML() {
      return rootHtml
    },
    set innerHTML(value: string) {
      rootHtml = value
      rootRenderCount += 1
      // A full render replaces the form controls with fresh DOM nodes.
      textarea = makeTextarea()
    },
    querySelector(selector: string) {
      if (selector === '[data-ny-brief-region]') return region
      if (selector === '[data-ny-brief-body]') return bodyMeasure
      if (selector.includes('[data-ny-answer="0"]')) return textarea
      return null
    },
    querySelectorAll(selector: string) {
      if (selector === '[data-card-key]') return [cardNode]
      return []
    },
    contains(node: unknown) {
      return node === textarea || node === region
    },
  }
  let textarea: any = null
  function makeTextarea() {
    return {
      dataset: { nyAnswer: '0' },
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      closest(selector: string) {
        return selector === '[data-card-key]' ? cardNode : null
      },
      focus() {
        ;(globalThis as { document?: { activeElement?: unknown } }).document!.activeElement = textarea
      },
    }
  }
  const document = {
    activeElement: null as unknown,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  ;(globalThis as { document?: unknown }).document = document
  return {
    root,
    handlers,
    document,
    getTextarea: () => textarea,
    getRootRenderCount: () => rootRenderCount,
    getRegionRenderCount: () => regionRenderCount,
    getRegionHtml: () => regionHtml,
    getRootHtml: () => rootHtml,
  }
}

test('#85 FIX1 P2-6 翻页只更新简报区域，保留 textarea 实例、选区、焦点与草稿', async () => {
  const runtime = withRuntime()
  const harness = makeLiveDomHarness()
  installOrca({
    onContext: (input) => {
      if (input.includeEarlier === true) {
        return context({
          orchestratorBrief: brief({
            earlierEntries: [
              { role: 'assistant', markdown: '更早记录三十', index: 30 },
              { role: 'assistant', markdown: '更早记录三十一', index: 31 },
            ],
            hasMoreEarlier: false,
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '当前最新说明' }],
          hasMoreEarlier: true,
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    const textarea = harness.getTextarea()
    assert.ok(textarea, 'initial render created a textarea')
    harness.handlers.input!({ target: Object.assign(textarea, { value: '未提交的草稿' }) })
    textarea.selectionStart = 2
    textarea.selectionEnd = 5
    harness.document.activeElement = textarea
    const rootRendersBefore = harness.getRootRenderCount()
    const regionRendersBefore = harness.getRegionRenderCount()

    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    assert.equal(harness.getRootRenderCount(), rootRendersBefore, 'no full-page innerHTML render')
    assert.ok(harness.getRegionRenderCount() > regionRendersBefore, 'brief region updated locally')
    assert.equal(harness.getTextarea(), textarea, 'textarea node identity preserved')
    assert.equal(textarea.value, '未提交的草稿', 'draft persisted')
    assert.equal(textarea.selectionStart, 2)
    assert.equal(textarea.selectionEnd, 5)
    assert.equal(harness.document.activeElement, textarea, 'focus preserved')
    assert.match(harness.getRegionHtml(), /更早记录三十/)
    assert.match(harness.getRegionHtml(), /更早记录三十一/)
    assert.match(harness.getRegionHtml(), /当前最新说明/)
  } finally {
    runtime.restore()
  }
})


test('#85 FIX2 P2-6 同模式主刷新 closed 变化同步底部只读控件并保留草稿（真实 brief-region DOM）', async () => {
  const runtime = withRuntime()
  const harness = makeLiveDomHarness()
  let closed = false
  installOrca({
    onContext: () =>
      context({
        closed,
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          closed,
          latestBurst: [{ role: 'assistant', markdown: '已交付总结。' }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onFinishCard: () => ({ ok: true }),
    })
    drawer.open({
      chatId: 'chat-tf85',
      cardId: 'card-85',
      title: '交付总结卡片',
      subStatus: '已交付·待收尾',
      isDeliveredPendingClose: true,
    })
    await tick()
    assert.match(harness.getRootHtml(), /data-ny-brief-region/)
    assert.ok(harness.root.querySelector('[data-ny-brief-region]'), 'real brief region exists in DOM')
    harness.handlers.input!({ target: replyInputTarget('保留的草稿') })
    const rendersBefore = harness.getRootRenderCount()
    closed = true
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-refresh' }) })
    await tick()
    assert.ok(harness.getRootRenderCount() > rendersBefore, 'closed transition triggers full bottom refresh')
    const html = harness.getRootHtml()
    assert.match(html, /该会话已关闭，仅支持查看历史/)
    assert.match(html, /data-ny-reply="1"[^>]*disabled/)
    assert.match(html, /data-ny-reply="1"[^>]*>保留的草稿<\/textarea>/)
    assert.match(html, /data-ny-reply-now="1"[^>]*disabled/)
    assert.match(html, /data-ny="reply-send"[^>]*disabled/)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX2 P2-6 同模式 A 场景 closed 变化同步只读提交态并保留答案草稿', async () => {
  const runtime = withRuntime()
  const harness = makeLiveDomHarness()
  let closed = false
  installOrca({
    onContext: () =>
      context({
        closed,
        orchestratorBrief: brief({ closed }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    const textarea = harness.getTextarea()
    assert.ok(textarea)
    harness.handlers.input!({ target: Object.assign(textarea, { value: '保留答案草稿' }) })
    closed = true
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-refresh' }) })
    await tick()
    const html = harness.getRootHtml()
    assert.match(html, /tf-ny-closed-banner/)
    assert.match(html, /data-ny-answer="0"[^>]*disabled/)
    assert.match(html, /data-ny-answer="0"[^>]*>保留答案草稿<\/textarea>/)
    assert.match(html, /data-ny-now="1"[^>]*disabled/)
    assert.match(html, /data-ny="submit"[^>]*disabled/)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX2 P2-7 分页 200 loadError 保留既有历史/游标/hasMore 并可重试恢复（首批失败）', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let earlierAttempts = 0
  const calls = installOrca({
    onContext: (input) => {
      if (input.includeEarlier !== true) {
        return context({ orchestratorBrief: brief({ hasMoreEarlier: true }) })
      }
      earlierAttempts += 1
      if (earlierAttempts === 1) {
        return context({
          orchestratorBrief: brief({
            loadError: '读取 <bad> 失败',
            latestBurst: [],
            hasMoreEarlier: false,
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          earlierEntries: [entry(24, '首批恢复条目')],
          hasMoreEarlier: false,
          earlierCursor: '24:aaaaaaaa:bbbbbbbb',
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /读取 &lt;bad&gt; 失败/)
    assert.doesNotMatch(html, /读取 <bad> 失败/)
    assert.match(html, /data-ny="brief-earlier-retry"/)
    assert.doesNotMatch(html, /暂无更早对话/)

    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier-retry' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /首批恢复条目/)
    assert.doesNotMatch(html, /读取 &lt;bad&gt; 失败/)
    const earlierCalls = calls.filter((call) => call.input.includeEarlier === true)
    assert.equal(earlierCalls.length, 2)
    assert.equal(earlierCalls[1]?.input.earlierBeforeAnchor, undefined)
  } finally {
    runtime.restore()
  }
})

test('#85 FIX2 P2-7 分页 200 loadError 保留第 1 页/游标/hasMore 并按原游标重试第 2 页', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  let earlierAttempts = 0
  const calls = installOrca({
    onContext: (input) => {
      if (input.includeEarlier !== true) {
        return context({ orchestratorBrief: brief({ hasMoreEarlier: true }) })
      }
      earlierAttempts += 1
      if (earlierAttempts === 1) {
        return context({
          orchestratorBrief: brief({
            earlierEntries: [entry(30, '第一批-30'), entry(31, '第一批-31')],
            hasMoreEarlier: true,
            earlierCursor: '30:11111111:22222222',
          }),
        })
      }
      if (earlierAttempts === 2) {
        return context({
          orchestratorBrief: brief({
            loadError: '读取第二页失败',
            earlierEntries: [],
            hasMoreEarlier: false,
            windowShifted: false,
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          earlierEntries: [entry(28, '第二批-28'), entry(29, '第二批-29')],
          hasMoreEarlier: false,
          earlierCursor: '28:33333333:44444444',
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier' }) })
    await tick()
    assert.match(harness.getHtml(), /第一批-30/)
    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier-more' }) })
    await tick()
    let html = harness.getHtml()
    assert.match(html, /读取第二页失败/)
    assert.match(html, /第一批-30/)
    assert.match(html, /第一批-31/)
    assert.match(html, /data-ny="brief-earlier-retry"/)

    harness.handlers.click!({ target: actionTarget({ ny: 'brief-earlier-retry' }) })
    await tick()
    html = harness.getHtml()
    assert.match(html, /第二批-28/)
    assert.match(html, /第一批-30/)
    assert.doesNotMatch(html, /读取第二页失败/)
    const earlierCalls = calls.filter((call) => call.input.includeEarlier === true)
    assert.equal(earlierCalls.length, 3)
    assert.equal(earlierCalls[1]?.input.earlierBeforeAnchor, '30:11111111:22222222')
    assert.equal(
      earlierCalls[2]?.input.earlierBeforeAnchor,
      '30:11111111:22222222',
      'retry page 2 reuses the preserved cursor',
    )
    assert.equal(earlierCalls[2]?.input.earlierBeforeIndex, 30)
  } finally {
    runtime.restore()
  }
})

test('#85 UX R1 场景 A loadError 重试仅刷新说明并保留拍板草稿', async () => {
  const runtime = withRuntime()
  const harness = makeLiveDomHarness()
  let attempt = 0
  installOrca({
    onContext: () => {
      attempt += 1
      if (attempt === 1) {
        return context({
          orchestratorBrief: brief({
            loadError: '读取会话消息失败：boom',
            latestBurst: [],
          }),
        })
      }
      return context({
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '重试恢复的最新说明' }],
        }),
      })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({ chatId: 'chat-tf85' })
    await tick()
    const textarea = harness.getTextarea()
    assert.ok(textarea, 'answer textarea is rendered')
    harness.handlers.input!({ target: Object.assign(textarea, { value: '保留这份拍板草稿' }) })
    const rootRendersBefore = harness.getRootRenderCount()
    assert.match(harness.getRootHtml(), /读取最新说明失败：读取会话消息失败：boom/)

    harness.handlers.click!({ target: actionTarget({ ny: 'brief-retry' }) })
    await tick()
    assert.equal(harness.getRootRenderCount(), rootRendersBefore, 'retry only refreshes the brief region')
    assert.equal(harness.getTextarea(), textarea, 'form node identity is preserved')
    assert.equal(textarea.value, '保留这份拍板草稿', 'answer draft is preserved')
    assert.match(harness.getRegionHtml(), /重试恢复的最新说明/)
    assert.doesNotMatch(harness.getRegionHtml(), /读取最新说明失败/)
  } finally {
    runtime.restore()
  }
})

test('#85 UX R1 抽屉内收尾阻断只显示内联原因，不再调用宿主 Toast', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  const toasts: string[] = []
  installOrca({
    onContext: () =>
      context({
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '交付总结正文。' }],
        }),
      }),
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onFinishCard: () => ({
        ok: false,
        requiresInspection: true,
        reasons: ['仍有 1 个活跃 Worker：codex(ctx-demo)'],
      }),
      onToast: (message) => toasts.push(message),
    })
    drawer.open({
      chatId: 'chat-tf85',
      cardId: 'card-85',
      title: '交付总结卡片',
      subStatus: '已交付·待收尾',
      isDeliveredPendingClose: true,
    })
    await tick()
    harness.handlers.click!({ target: actionTarget({ ny: 'finish' }) })
    await tick()
    assert.match(harness.getHtml(), /当前无法收尾：仍有 1 个活跃 Worker：codex\(ctx-demo\)/)
    assert.deepEqual(toasts, [], 'inline warning replaces any duplicate toast')
    assert.equal(drawer.isOpen(), true)
  } finally {
    runtime.restore()
  }
})

test('#85 UX R1 send-fail 错误已含发送失败前缀时不重复拼接', async () => {
  const runtime = withRuntime()
  const harness = makeFakeRoot()
  installOrca({
    onContext: () =>
      context({
        items: [],
        storedDecisions: [],
        question: { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
        orchestratorBrief: brief({
          latestBurst: [{ role: 'assistant', markdown: '交付总结正文。' }],
        }),
      }),
    onSend: () => {
      throw Object.assign(new Error('发送失败，请稍后重试'), { code: 'send_failed', status: 502 })
    },
  })
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {})
    drawer.open({
      chatId: 'chat-tf85',
      cardId: 'card-85',
      title: '交付总结卡片',
      subStatus: '已交付·待收尾',
      isDeliveredPendingClose: true,
    })
    await tick()
    harness.handlers.input!({ target: replyInputTarget('追问内容') })
    harness.handlers.click!({ target: actionTarget({ ny: 'reply-send' }) })
    await tick()
    const html = harness.getHtml()
    assert.match(html, /发送失败，请稍后重试/)
    assert.doesNotMatch(html, /发送失败：发送失败/)
    assert.match(html, /data-ny="reply-retry"/)
  } finally {
    runtime.restore()
  }
})
