import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { renderMarkdown } from '../src/mobile/markdown.js'

const mobileDir = new URL('../src/mobile/', import.meta.url)
const read = (relative: string): string => readFileSync(new URL(relative, mobileDir), 'utf8')

type PureApi = {
  needsYouContextPath: (chatId: string, opts?: Record<string, unknown>) => string
  orchestratorBriefBotName: (brief: unknown) => string
  orchestratorBriefLatestEntries: (brief: unknown) => { markdown?: string }[]
  mergeOrchestratorEarlierEntries: (existing: unknown, incoming: unknown) => { index?: number; markdown?: string }[]
  orchestratorEarlierCursor: (entries: unknown) => number | null
  orchestratorEarlierAnchor: (entries: unknown) => string | null
  orchestratorEntryAnchor: (entry: unknown) => string
  orchestratorBriefOverflows: (body: unknown) => boolean
  decisionFormsModel: (data: unknown) => { key: string; decisionIds?: string[]; question: { decisions: { question: string }[] } }[]
}

function pureApi(): PureApi {
  const source = read('app.js')
  const start = source.indexOf('pure helpers (unit-test seam)')
  const end = source.indexOf('end pure helpers')
  assert.ok(start >= 0 && end > start, 'the pure-helper block markers exist')
  const block = source.slice(source.indexOf('\n', start) + 1, source.lastIndexOf('\n', end))
  const factory = new Function(
    `${block}; return { needsYouContextPath, orchestratorBriefBotName, orchestratorBriefLatestEntries, mergeOrchestratorEarlierEntries, orchestratorEarlierCursor, orchestratorEarlierAnchor, orchestratorEntryAnchor, orchestratorBriefOverflows, decisionFormsModel }`,
  )
  return factory() as PureApi
}

type Runtime = {
  api: Record<string, any>
  document: { getElementById: (id: string) => any; activeElement: any }
  documentListeners: Record<string, Array<(event: unknown) => void>>
  windowListeners: Record<string, Array<(event: unknown) => void>>
  fetchHandlers: unknown[]
  fetchCalls: { url: string; method: string; body: any }[]
  jsonResponse: (data: unknown, status?: number) => unknown
  deferred: () => { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void }
  runPendingTimers: () => void
  pendingTimers: () => { id: number; delay: number; kind: 'timeout' | 'interval' }[]
  runTimer: (id: number) => void
  elements: Map<string, any>
  makeElement: (id: string, props?: Record<string, unknown>) => any
  makeInput: (id: string, props?: Record<string, unknown>) => any
  makeTextArea: (id: string, props?: Record<string, unknown>) => any
  location: { search: string; href: string; pathname: string }
  history: {
    state: any
    entries: { state: any; url: string }[]
    index: number
    pushCalls: number
    replaceCalls: number
    reset: (url?: string) => void
  }
  localStorageWrites: [string, string][]
}

function appRuntime(): Runtime {
  const source = read('app.js')
  const boot = source.indexOf('async function bootstrap()')
  assert.ok(boot > 0, 'bootstrap marker exists')
  const body = source.slice(0, boot).replace(/^import .*$/m, '')
  const elements = new Map<string, any>()
  class MockClassList {
    set = new Set<string>()
    add(...names: string[]) {
      for (const name of names) this.set.add(name)
    }
    remove(...names: string[]) {
      for (const name of names) this.set.delete(name)
    }
    toggle(name: string, force?: boolean) {
      const next = force === undefined ? !this.set.has(name) : force
      if (next) this.set.add(name)
      else this.set.delete(name)
      return next
    }
    contains(name: string) {
      return this.set.has(name)
    }
  }
  class MockElement {
    id: string
    tagName = ''
    dataset: Record<string, string> = {}
    attributes: Record<string, string> = {}
    classList = new MockClassList()
    innerHTML = ''
    hidden = false
    value = ''
    textContent = ''
    checked = false
    scrollTop = 0
    scrollHeight = 0
    clientHeight = 0
    parentElement: MockElement | null = null
    children: MockElement[] = []
    disabled = false
    selectionStart: number | null = 0
    selectionEnd: number | null = 0
    selectionSetCalls = 0
    focusCalls = 0
    constructor(id = '') {
      this.id = id
    }
    setAttribute(name: string, value: string) {
      this.attributes[name] = String(value)
    }
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null
    }
    querySelector(selector: string) {
      if (typeof selector !== 'string') return null
      const html = String(this.innerHTML || '')
      if (selector.startsWith('.')) {
        const cls = selector.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(`class="[^"]*\\b${cls}\\b`).test(html) ? new MockElement() : null
      }
      if (selector.startsWith('#')) {
        return html.includes(`id="${selector.slice(1)}"`) ? new MockElement() : null
      }
      return null
    }
    querySelectorAll() {
      return []
    }
    closest() {
      return null
    }
    addEventListener() {}
    removeEventListener() {}
    click() {}
    remove() {}
    appendChild() {}
    focus() {
      this.focusCalls += 1
      if (document && typeof document === 'object') document.activeElement = this
    }
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start
      this.selectionEnd = end
      this.selectionSetCalls += 1
    }
  }
  class Element extends MockElement {}
  class HTMLElement extends Element {}
  class HTMLInputElement extends HTMLElement {
    constructor() {
      super()
      this.tagName = 'INPUT'
    }
  }
  class HTMLTextAreaElement extends HTMLElement {
    constructor() {
      super()
      this.tagName = 'TEXTAREA'
    }
  }
  class HTMLSelectElement extends HTMLElement {}
  class HTMLFormElement extends HTMLElement {}
  class HTMLImageElement extends HTMLElement {}
  const windowListeners: Record<string, Array<(event: unknown) => void>> = {}
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {}
  const document: any = {
    hidden: false,
    activeElement: null,
    documentElement: new MockElement('html'),
    body: new MockElement('body'),
    getElementById(id: string) {
      if (!elements.has(id)) {
        const el = new MockElement(id)
        if (id === 'view-root') {
          let html = ''
          Object.defineProperty(el, 'innerHTML', {
            get() {
              return html
            },
            set(value: unknown) {
              html = String(value)
              elements.delete('detail-scroll')
              elements.delete('chat-scroll')
              elements.delete('chat-list')
            },
          })
        }
        elements.set(id, el)
      }
      return elements.get(id)
    },
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    },
    addEventListener(type: string, handler: (event: unknown) => void) {
      documentListeners[type] = documentListeners[type] ?? []
      documentListeners[type]!.push(handler)
    },
  }
  const location = { search: '', href: 'http://localhost/mobile/', pathname: '/mobile/' }
  const applyUrl = (next: string) => {
    const parsed = new URL(next, 'http://localhost')
    location.pathname = parsed.pathname
    location.search = parsed.search
    location.href = `http://localhost${parsed.pathname}${parsed.search}`
  }
  const historyEntries: { state: any; url: string }[] = [{ state: null, url: '/mobile/' }]
  let historyIndex = 0
  const history = {
    state: null as any,
    entries: historyEntries,
    pushCalls: 0,
    replaceCalls: 0,
    get index() {
      return historyIndex
    },
    replaceState(state: any, _title: string, url?: string) {
      history.replaceCalls += 1
      let resolved = historyEntries[historyIndex]!.url
      if (url) {
        const parsed = new URL(url, 'http://localhost')
        resolved = parsed.pathname + parsed.search
      }
      historyEntries[historyIndex] = { state, url: resolved }
      history.state = state
      if (url) applyUrl(url)
    },
    pushState(state: any, _title: string, url?: string) {
      history.pushCalls += 1
      let resolved = historyEntries[historyIndex]!.url
      if (url) {
        const parsed = new URL(url, 'http://localhost')
        resolved = parsed.pathname + parsed.search
      }
      historyEntries.splice(historyIndex + 1)
      historyEntries.push({ state, url: resolved })
      historyIndex = historyEntries.length - 1
      history.state = state
      applyUrl(resolved)
    },
    back() {
      if (historyIndex <= 0) return
      historyIndex -= 1
      const entry = historyEntries[historyIndex]!
      history.state = entry.state
      applyUrl(entry.url)
      for (const listener of windowListeners.popstate || []) listener({ state: entry.state })
    },
    reset(url = '/mobile/') {
      historyEntries.splice(0, historyEntries.length, { state: null, url })
      historyIndex = 0
      history.state = null
      history.pushCalls = 0
      history.replaceCalls = 0
      applyUrl(url)
    },
  }
  const localStorageWrites: [string, string][] = []
  const localStorage = {
    getItem() {
      return null
    },
    setItem(key: string, value: string) {
      localStorageWrites.push([String(key), String(value)])
    },
  }
  const window = {
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} }
    },
    addEventListener(type: string, handler: (event: unknown) => void) {
      windowListeners[type] = windowListeners[type] ?? []
      windowListeners[type]!.push(handler)
    },
    removeEventListener(type: string, handler: (event: unknown) => void) {
      const list = windowListeners[type] ?? []
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    isSecureContext: false,
  }
  const fetchHandlers: unknown[] = []
  const fetchCalls: { url: string; method: string; body: any }[] = []
  const fetchFn = (url: string, init: any = {}) => {
    fetchCalls.push({
      url,
      method: String(init.method || 'GET').toUpperCase(),
      body: init.body ? JSON.parse(init.body) : null,
    })
    if (fetchHandlers.length === 0) return Promise.reject(new Error(`unexpected fetch ${url}`))
    const handler = fetchHandlers.shift()
    try {
      const result = typeof handler === 'function' ? (handler as (...args: any[]) => unknown)(url, init) : handler
      return Promise.resolve(result)
    } catch (error) {
      return Promise.reject(error)
    }
  }
  let timerSeq = 1
  const timers = new Map<
    number,
    { fn: (...args: any[]) => any; args: any[]; delay: number; kind: 'timeout' | 'interval' }
  >()
  const setTimeoutFn = (fn: (...args: any[]) => any, delay = 0, ...args: any[]) => {
    const id = timerSeq++
    timers.set(id, { fn, args, delay: Number(delay) || 0, kind: 'timeout' })
    return id
  }
  const setIntervalFn = (fn: (...args: any[]) => any, delay = 0, ...args: any[]) => {
    const id = timerSeq++
    timers.set(id, { fn, args, delay: Number(delay) || 0, kind: 'interval' })
    return id
  }
  const clearTimeoutFn = (id: number) => {
    timers.delete(id)
  }
  const clearIntervalFn = clearTimeoutFn
  const requestAnimationFrameFn = () => 0
  const suffix = `
function makeActionEl(dataset) {
  const el = new Element()
  el.dataset = Object.assign({}, dataset)
  el.closest = (selector) => (selector === '[data-action]' ? el : null)
  el.disabled = false
  return el
}
function makeInput(id, props) {
  const el = new HTMLInputElement()
  el.id = id
  Object.assign(el, props || {})
  return el
}
function makeTextArea(id, props) {
  const el = new HTMLTextAreaElement()
  el.id = id
  Object.assign(el, props || {})
  return el
}
;return {
  makeActionEl, makeInput, makeTextArea, saveChatDraft, state, createDetailState, getDecisionSession, applyDecisionData, loadDecision, loadDetailData,
  loadOrchestratorBrief, loadOrchestratorEarlier, renderDecisionZone, renderDetailMain, renderOrchestratorBrief,
  renderFooter, handleClick, selectOption, viewSourceQuote, clearDecisionTransientLoading,
  decisionFormsModel, decisionDetailClosed, showBoard, renderApp, renderHeader, renderChatView,
  showDetail, showBotChat, goBack, handleInitialOpen, handleInput, handleChange, sendChatFollowup,
  submitDecision, heartbeatTick, runConfirm, renderNeedsApprovalZone, enterDisconnected, exitDisconnected,
}`
  const factory = new Function(
    'document', 'window', 'fetch', 'localStorage', 'location', 'history', 'requestAnimationFrame',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLFormElement',
    'HTMLImageElement', 'renderMarkdown',
    body + suffix,
  )
  const makeElement = (id: string, props: Record<string, unknown> = {}) => {
    const el = new MockElement(id)
    Object.assign(el, props)
    return el
  }
  const api = factory(
    document, window, fetchFn, localStorage, location, history, requestAnimationFrameFn,
    setTimeoutFn, clearTimeoutFn, setIntervalFn, clearIntervalFn,
    Element, HTMLElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLFormElement,
    HTMLImageElement, renderMarkdown,
  )
  const jsonResponse = (data: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(data)
    },
  })
  const deferred = () => {
    let resolve!: (value: unknown) => void
    let reject!: (error: unknown) => void
    const promise = new Promise((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
  const runPendingTimers = () => {
    const pending = Array.from(timers.values())
    timers.clear()
    for (const timer of pending) timer.fn(...timer.args)
  }
  const pendingTimers = () =>
    Array.from(timers.entries()).map(([id, timer]) => ({ id, delay: timer.delay, kind: timer.kind }))
  const runTimer = (id: number) => {
    const timer = timers.get(id)
    if (!timer) return
    timers.delete(id)
    timer.fn(...timer.args)
  }
  return {
    api,
    document,
    documentListeners,
    windowListeners,
    fetchHandlers,
    fetchCalls,
    jsonResponse,
    deferred,
    runPendingTimers,
    pendingTimers,
    runTimer,
    elements,
    makeElement,
    makeInput: (id: string, props: Record<string, unknown> = {}) => api.makeInput(id, props),
    makeTextArea: (id: string, props: Record<string, unknown> = {}) => api.makeTextArea(id, props),
    location,
    history,
    localStorageWrites,
  }
}

const briefCard = {
  cardId: 'card-brief',
  orchestratorChatId: 'chat-brief',
  orchestratorBotId: 'bot-orc',
  lane: 'needs_confirm',
  title: '待确认任务',
  subStatus: '等待确认',
  participants: [{ chatId: 'chat-brief', botName: '编排助手', status: 'needs_you', isDelivered: false }],
  confirmSummary: '确认',
  projects: [],
  branches: [],
  workers: [],
  embeddedNodes: [],
  targetBots: [],
}

function decisionItem(number = 142, options = ['A', 'B']) {
  return {
    number,
    title: `待确认项 ${number}`,
    status: 'needs_you',
    version: 1,
    coreSummary: '核心摘要',
    sourceChain: [],
    downstreamChatId: 'chat-pm',
    downstreamBotName: '下游 Bot',
    question: {
      text: `问题 ${number}`,
      gist: '',
      imageCount: 0,
      decisions: [
        {
          question: `问题 ${number}`,
          options: options.map((label, index) => ({ label, recommended: index === 0 })),
          multi: false,
        },
      ],
    },
  }
}

function decisionData(items: unknown[], closed = false) {
  return { chatId: 'chat-brief', closed, items, storedDecisions: [] }
}

function setup(runtime: Runtime, options: { decision?: unknown; card?: unknown } = {}) {
  const card = options.card || briefCard
  const { api } = runtime
  api.state.snapshot = { cards: [card], todos: [] }
  api.state.view = 'detail'
  api.state.openCardId = (card as any).cardId
  const detail = api.createDetailState(card)
  api.state.detail = detail
  if (options.decision) api.applyDecisionData(detail, options.decision, { replace: true })
  return detail
}

function briefPayload(overrides: Record<string, unknown> = {}) {
  return {
    orchestratorBrief: {
      botName: '编排助手',
      latestBurst: [{ role: 'assistant', markdown: '最新说明正文', index: 1 }],
      waitingForReply: false,
      hasMoreEarlier: false,
      windowLimited: false,
      closed: false,
      ...overrides,
    },
  }
}

function clickAction(runtime: Runtime, action: string, dataset: Record<string, string> = {}) {
  const el = runtime.api.makeActionEl({ action, ...dataset })
  runtime.api.handleClick({ target: el })
  return el
}

function pushFetchRoute(
  runtime: Runtime,
  handler: (url: string, init?: unknown) => unknown,
  count = 24,
) {
  for (let i = 0; i < count; i += 1) runtime.fetchHandlers.push(handler)
}

function triggerDocumentEvent(runtime: Runtime, type: string, event: unknown) {
  for (const listener of runtime.documentListeners[type] || []) listener(event)
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

test('pure helpers: needsYouContextPath carries the four optional brief params and clamps earlierLimit', () => {
  const api = pureApi()
  assert.equal(
    api.needsYouContextPath('chat-brief', {
      source: 'orchestrator',
      limit: 6,
      includeOrchestratorBrief: true,
      includeEarlier: true,
      earlierBeforeIndex: 12,
      earlierLimit: 80,
    }),
    '/api/chat/chat-brief/needs-you-context?source=orchestrator&limit=6&includeOrchestratorBrief=true&includeEarlier=true&earlierBeforeIndex=12&earlierLimit=50',
  )
  assert.equal(
    api.needsYouContextPath('chat-brief', { source: 'downstream', limit: 10, itemNumber: 142 }),
    '/api/chat/chat-brief/needs-you-context?source=downstream&limit=10&itemNumber=142',
  )
  assert.equal(api.orchestratorBriefBotName({ botName: '  审阅助手 ' }), '审阅助手')
  assert.equal(api.orchestratorBriefBotName({ botName: '   ' }), '编排助手')
  assert.equal(api.orchestratorBriefLatestEntries({ latestBurst: [{ markdown: ' ok ' }, { markdown: '  ' }, null] }).length, 1)
  const merged = api.mergeOrchestratorEarlierEntries(
    [{ index: 5, markdown: '五' }, { index: 6, markdown: '六' }],
    [{ index: 3, markdown: '三' }, { index: 5, markdown: '五' }],
  )
  assert.deepEqual(merged.map((entry) => entry.index), [3, 5, 5, 6])
  assert.equal(api.orchestratorEarlierCursor(merged), 3)
  assert.equal(api.orchestratorBriefOverflows({ scrollHeight: 219, clientHeight: 210 }), true)
  assert.equal(api.orchestratorBriefOverflows({ scrollHeight: 218, clientHeight: 210 }), false)
})

test('scene A renders <botName>最新说明 above decision-zone, hides chat-section and has no second global input', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  const initialHtml = runtime.document.getElementById('view-root').innerHTML
  assert.match(initialHtml, /编排助手最新说明/, 'loading fallback uses 编排助手')
  assert.match(initialHtml, /data-role="orchestrator-brief"[^>]*data-brief-mode="review"/)
  assert.ok(initialHtml.indexOf('orchestrator-brief-zone') < initialHtml.indexOf('decision-zone'))
  assert.doesNotMatch(initialHtml, /id="chat-section"/)
  assert.doesNotMatch(initialHtml, /id="followup-form"/)

  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ botName: '审阅助手' })))
  await api.loadOrchestratorBrief()
  const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /审阅助手最新说明/)
  assert.match(html, /data-brief-mode="review"/)
  assert.match(html, /最新说明正文/)
  assert.equal(detail.orchestratorBrief.loaded, true)

  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ botName: '   ' })))
  await api.loadOrchestratorBrief()
  assert.match(runtime.document.getElementById('orchestrator-brief-zone').innerHTML, /编排助手最新说明/)

  api.renderFooter()
  assert.doesNotMatch(runtime.document.getElementById('detail-footer').innerHTML, /id="followup-form"/)
})

test('latestBurst renders in order with safe markdown and no XSS bypass', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  setup(runtime, { decision: decisionData([decisionItem()]) })
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        latestBurst: [
          { role: 'assistant', markdown: '第一条 <script>alert(1)</script>', index: 2 },
          { role: 'assistant', markdown: '第二条 **重点**', index: 3 },
        ],
      }),
    ),
  )
  await api.loadOrchestratorBrief()
  const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.ok(html.indexOf('第一条') >= 0 && html.indexOf('第一条') < html.indexOf('第二条'))
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /<strong>重点<\/strong>/)
  assert.match(html, /needs-source-entry__md/, 'reuses the shared markdown/source entry styling hook')
})

test('real overflow gates fade and expand/collapse; short content has no button; expanded hides fade and keeps drafts', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  const bodyEl = runtime.document.getElementById('orchestrator-brief-body')
  bodyEl.scrollHeight = 120
  bodyEl.clientHeight = 120
  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ latestBurst: [{ role: 'assistant', markdown: '短文', index: 1 }] })))
  await api.loadOrchestratorBrief()
  let html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.doesNotMatch(html, /orchestrator-brief-fade/)
  assert.doesNotMatch(html, /toggle-orchestrator-brief/)
  assert.doesNotMatch(html, /展开全文/)

  bodyEl.scrollHeight = 520
  bodyEl.clientHeight = 210
  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ latestBurst: [{ role: 'assistant', markdown: '长文\n\n'.repeat(80), index: 1 }] })))
  await api.loadOrchestratorBrief()
  html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /orchestrator-brief-fade/)
  assert.match(html, /展开全文 ▾/)
  assert.match(html, /is-collapsed/)

  const dec = detail.decision
  api.selectOption('item:142', 0, 1, false)
  dec.textByQuestion['item:142:0'] = '正在填写的草稿'
  dec.conflicts['item:142'] = { message: '提交冲突' }
  const decisionHtml = runtime.document.getElementById('decision-zone').innerHTML

  clickAction(runtime, 'toggle-orchestrator-brief')
  html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /收起 ▴/)
  assert.doesNotMatch(html, /orchestrator-brief-fade/)
  assert.doesNotMatch(html, /is-collapsed/)
  assert.deepEqual(dec.selections['item:142:0'], [1])
  assert.equal(dec.textByQuestion['item:142:0'], '正在填写的草稿')
  assert.deepEqual(dec.conflicts['item:142'], { message: '提交冲突' })
  assert.equal(runtime.document.getElementById('decision-zone').innerHTML, decisionHtml)
})

test('view earlier on demand pages earlierBeforeIndex, preserves duplicates and shows windowLimited hint when exhausted', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(
    runtime.jsonResponse(briefPayload({ hasMoreEarlier: true, windowLimited: true })),
  )
  await api.loadOrchestratorBrief()
  let html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /查看更早对话/)
  assert.doesNotMatch(html, /加载更早/)
  assert.doesNotMatch(html, /更早记录请去原对话查看/)

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: true,
        windowLimited: true,
        earlierEntries: [
          { role: 'user', markdown: '更早五', index: 5 },
          { role: 'assistant', markdown: '更早六', index: 6 },
        ],
      }),
    ),
  )
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  assert.equal(detail.orchestratorBrief.earlierOpen, true)
  const firstEarlierUrl = runtime.fetchCalls[runtime.fetchCalls.length - 1].url
  assert.match(firstEarlierUrl, /includeEarlier=true/)
  assert.match(firstEarlierUrl, /earlierLimit=10/)
  assert.doesNotMatch(firstEarlierUrl, /earlierBeforeIndex=/)
  html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /收起更早对话/)
  assert.match(html, /更早五/)
  assert.match(html, /更早六/)
  assert.match(html, /data-action="load-earlier-orchestrator-brief"/)

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: false,
        windowLimited: true,
        earlierEntries: [
          { role: 'user', markdown: '更早三', index: 3 },
          { role: 'assistant', markdown: '更早四', index: 4 },
          { role: 'user', markdown: '更早五', index: 5 },
        ],
      }),
    ),
  )
  clickAction(runtime, 'load-earlier-orchestrator-brief')
  await flush()
  const secondEarlierUrl = runtime.fetchCalls[runtime.fetchCalls.length - 1].url
  assert.match(secondEarlierUrl, /earlierBeforeIndex=5/)
  assert.match(secondEarlierUrl, /earlierLimit=10/)
  assert.deepEqual(
    detail.orchestratorBrief.earlierEntries.map((entry: any) => entry.index),
    [3, 4, 5, 5, 6],
  )
  html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.equal((html.match(/更早五/g) || []).length, 2, 'duplicate earlier entries are preserved')
  assert.match(html, /更早记录请去原对话查看 ↗/)
  assert.doesNotMatch(html, /data-action="load-earlier-orchestrator-brief"/)

  const callsBeforeCollapse = runtime.fetchCalls.length
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  assert.equal(detail.orchestratorBrief.earlierOpen, false)
  assert.equal(runtime.fetchCalls.length, callsBeforeCollapse, 'collapsing does not refetch')
  assert.match(runtime.document.getElementById('orchestrator-brief-zone').innerHTML, /查看更早对话/)
})

test('waiting status keeps previous reply, empty state guides origin/refresh, failure offers retry', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    setup(runtime, { decision: decisionData([decisionItem()]) })
    runtime.fetchHandlers.push(
      runtime.jsonResponse(
        briefPayload({
          botName: '流程助手',
          waitingForReply: true,
          latestBurst: [{ role: 'assistant', markdown: '上一轮回复内容', index: 1 }],
          latestUserMarkdown: '请继续',
        }),
      ),
    )
    await api.loadOrchestratorBrief()
    const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(html, /已发送最新消息，等待 流程助手 回复…/)
    assert.match(html, /data-action="refresh-orchestrator-brief"/)
    assert.match(html, /上一轮回复内容/)
  }
  {
    const runtime = appRuntime()
    const { api } = runtime
    setup(runtime, { decision: decisionData([decisionItem()]) })
    runtime.fetchHandlers.push(
      runtime.jsonResponse(briefPayload({ latestBurst: [], emptyReason: 'no_readable_messages' })),
    )
    await api.loadOrchestratorBrief()
    const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(html, /data-role="orchestrator-brief-empty"/)
    assert.match(html, /暂无可读/)
    assert.match(html, /去原对话 ↗/)
    assert.match(html, /data-action="refresh-orchestrator-brief"/)
  }
  {
    const runtime = appRuntime()
    const { api } = runtime
    setup(runtime, { decision: decisionData([decisionItem()]) })
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ error: 'orchestrator_brief_unavailable', message: '读取失败' }, 500),
    )
    await api.loadOrchestratorBrief()
    assert.match(
      runtime.fetchCalls[runtime.fetchCalls.length - 1].url,
      /\/api\/chat\/chat-brief\/needs-you-context\?source=orchestrator&limit=6&includeOrchestratorBrief=true$/,
    )
    let html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(html, /读取最新说明失败/)
    assert.match(html, /data-action="retry-orchestrator-brief"/)
    assert.match(html, /重试/)

    runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ latestBurst: [{ role: 'assistant', markdown: '重试成功正文', index: 1 }] })))
    clickAction(runtime, 'retry-orchestrator-brief')
    await flush()
    html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(html, /重试成功正文/)
    assert.doesNotMatch(html, /读取最新说明失败/)
  }
})

test('brief requests are race-isolated, preserve drafts/conflicts and downstream source quote still uses source=downstream', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  const bodyEl = runtime.document.getElementById('orchestrator-brief-body')
  bodyEl.scrollHeight = 500
  bodyEl.clientHeight = 210

  const late = runtime.deferred()
  const fresh = runtime.deferred()
  runtime.fetchHandlers.push(() => late.promise, () => fresh.promise)
  const firstRequest = api.loadOrchestratorBrief()
  const secondRequest = api.loadOrchestratorBrief()
  fresh.resolve(runtime.jsonResponse(briefPayload({ botName: '新助手', latestBurst: [{ role: 'assistant', markdown: '新回复', index: 1 }] })))
  await secondRequest
  assert.match(runtime.document.getElementById('orchestrator-brief-zone').innerHTML, /新助手最新说明/)
  late.resolve(runtime.jsonResponse(briefPayload({ botName: '旧助手', latestBurst: [{ role: 'assistant', markdown: '迟到的旧回复', index: 0 }] })))
  await firstRequest
  const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /新助手最新说明/)
  assert.doesNotMatch(html, /旧助手最新说明/)
  assert.doesNotMatch(html, /迟到的旧回复/)

  const dec = detail.decision
  api.selectOption('item:142', 0, 1, false)
  dec.textByQuestion['item:142:0'] = '已填草稿'
  dec.conflicts['item:142'] = { message: '冲突草稿' }
  api.renderDecisionZone()
  const decisionHtml = runtime.document.getElementById('decision-zone').innerHTML

  runtime.fetchHandlers.push(
    runtime.jsonResponse(briefPayload({ hasMoreEarlier: true, latestBurst: [{ role: 'assistant', markdown: '刷新后的说明', index: 2 }] })),
  )
  clickAction(runtime, 'refresh-orchestrator-brief')
  await flush()
  clickAction(runtime, 'toggle-orchestrator-brief')
  runtime.fetchHandlers.push(
    runtime.jsonResponse(briefPayload({ hasMoreEarlier: false, earlierEntries: [{ role: 'user', markdown: '更早记录', index: 1 }] })),
  )
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  assert.deepEqual(dec.selections['item:142:0'], [1])
  assert.equal(dec.textByQuestion['item:142:0'], '已填草稿')
  assert.deepEqual(dec.conflicts['item:142'], { message: '冲突草稿' })
  assert.equal(runtime.document.getElementById('decision-zone').innerHTML, decisionHtml)

  runtime.fetchHandlers.push(
    runtime.jsonResponse({
      downstreamBotName: '下游 Bot',
      explanation: { source: 'downstream', entries: [{ role: 'assistant', markdown: '下游来源原话内容' }] },
    }),
  )
  await api.viewSourceQuote('item:142')
  const downstreamCall = runtime.fetchCalls[runtime.fetchCalls.length - 1].url
  assert.match(downstreamCall, /source=downstream/)
  assert.match(downstreamCall, /itemNumber=142/)
  assert.doesNotMatch(downstreamCall, /includeOrchestratorBrief/)
  assert.match(runtime.document.getElementById('needs-context-zone').innerHTML, /下游来源原话内容/)

  // Session round trip preserves expanded state and stale responses from before the switch are discarded.
  assert.equal(detail.orchestratorBrief.expanded, true)
  const session = api.getDecisionSession(runtime.api.state.snapshot.cards[0])
  assert.equal(session.orchestratorBrief.expanded, true)
  const pending = runtime.deferred()
  runtime.fetchHandlers.push(() => pending.promise)
  const inFlight = api.loadOrchestratorBrief()
  api.clearDecisionTransientLoading(detail)
  pending.resolve(runtime.jsonResponse(briefPayload({ botName: '切换后迟到', latestBurst: [{ role: 'assistant', markdown: '不该出现', index: 9 }] })))
  await inFlight
  assert.equal(session.orchestratorBrief.expanded, true)
  assert.doesNotMatch(runtime.document.getElementById('orchestrator-brief-zone').innerHTML, /不该出现/)
})

test('scene B with zero open forms renders delivery summary brief, no chat-section and both footer actions', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([]) })
  api.renderDetailMain({ preserveScroll: false })
  const bodyEl = runtime.document.getElementById('orchestrator-brief-body')
  bodyEl.scrollHeight = 520
  bodyEl.clientHeight = 210
  runtime.fetchHandlers.push(
    runtime.jsonResponse(decisionData([])),
    runtime.jsonResponse(briefPayload({ latestBurst: [{ role: 'assistant', markdown: '交付总结正文', index: 1 }] })),
  )
  await api.loadDetailData()
  const urls = runtime.fetchCalls.map((call) => call.url)
  assert.ok(urls.some((url) => url.includes('/api/chat/chat-brief/decision')))
  assert.ok(
    urls.some((url) =>
      url.includes('/api/chat/chat-brief/needs-you-context?source=orchestrator&limit=6&includeOrchestratorBrief=true'),
    ),
  )
  assert.equal(urls.some((url) => url.includes('/messages')), false)
  assert.equal(detail.orchestratorBrief.loaded, true)
  const viewHtml = runtime.document.getElementById('view-root').innerHTML
  assert.match(viewHtml, /data-detail-state="summary"/)
  assert.doesNotMatch(viewHtml, /id="chat-section"/)
  assert.doesNotMatch(viewHtml, /id="followup-form"/)
  assert.match(viewHtml, /data-role="orchestrator-brief"[^>]*data-brief-mode="delivery"/)
  const zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(zone, /交付总结/)
  assert.match(zone, /data-role="orchestrator-brief-bot-badge"/)
  assert.match(zone, /交付总结正文/)
  assert.doesNotMatch(zone, /is-collapsed/)
  assert.doesNotMatch(zone, /orchestrator-brief-fade/)
  assert.doesNotMatch(zone, /toggle-orchestrator-brief/)
  assert.equal(detail.downstreamOpen, false)
  assert.match(viewHtml, /id="downstream-list" hidden/)
  assert.match(viewHtml, /data-role="downstream-summary"/)
  api.renderFooter()
  const footerHtml = runtime.document.getElementById('detail-footer').innerHTML
  assert.match(footerHtml, /data-role="detail-enter-chat"/)
  assert.match(footerHtml, /进入原对话 ↗/)
  assert.match(footerHtml, /data-role="detail-finish"/)
  assert.match(footerHtml, /完成收尾/)
  assert.doesNotMatch(footerHtml, /id="followup-form"/)

  // Non-needs-confirm lanes use <botName>最新说明, stay fully expanded and keep 进入原对话 in the footer.
  for (const lane of ['in_progress', 'blocked', 'done']) {
    const rt = appRuntime()
    const card = { ...briefCard, cardId: `card-${lane}`, lane }
    const d = setup(rt, { card, decision: decisionData([]) })
    rt.api.renderDetailMain({ preserveScroll: false })
    const body = rt.document.getElementById('orchestrator-brief-body')
    body.scrollHeight = 520
    body.clientHeight = 210
    rt.fetchHandlers.push(
      rt.jsonResponse(decisionData([])),
      rt.jsonResponse(briefPayload({ botName: '审阅助手', latestBurst: [{ role: 'assistant', markdown: '说明正文', index: 1 }] })),
    )
    await rt.api.loadDetailData()
    const z = rt.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(z, /审阅助手最新说明/)
    assert.doesNotMatch(z, /is-collapsed/)
    assert.doesNotMatch(z, /orchestrator-brief-fade/)
    assert.doesNotMatch(z, /toggle-orchestrator-brief/)
    assert.equal(d.downstreamOpen, false)
    rt.api.renderFooter()
    const f = rt.document.getElementById('detail-footer').innerHTML
    assert.match(f, /进入原对话 ↗/)
    if (lane === 'done') assert.doesNotMatch(f, /data-role="detail-finish"/)
    else assert.match(f, /data-role="detail-finish"/)
  }

  // Scene B empty brief text guides the reader into the origin chat.
  {
    const rt = appRuntime()
    setup(rt, { decision: decisionData([]) })
    rt.api.renderDetailMain({ preserveScroll: false })
    rt.fetchHandlers.push(
      rt.jsonResponse(decisionData([])),
      rt.jsonResponse(briefPayload({ latestBurst: [], emptyReason: 'no_readable_messages' })),
    )
    await rt.api.loadDetailData()
    const z = rt.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(z, /data-role="orchestrator-brief-empty"/)
    assert.match(z, /编排助手 暂未输出任务总结，可点击下方进入原对话查看实时消息/)
  }
})

test('v0.16.1 multi-question decisionIds keeps merged rendering and submit model unaffected by the brief', () => {
  const pure = pureApi()
  const multiItem = {
    number: 1002,
    title: '多决策',
    status: 'needs_you',
    version: 1,
    decisionIds: ['dec-a', 'dec-b'],
    question: {
      text: '请逐题确认',
      gist: '',
      imageCount: 0,
      decisions: [
        { question: '子题一', options: [{ label: 'A1' }, { label: 'A2' }], multi: false, decisionId: 'dec-a' },
        { question: '子题二', options: [{ label: 'B1' }, { label: 'B2' }], multi: true, decisionId: 'dec-b' },
      ],
    },
  }
  const forms = pure.decisionFormsModel({ items: [multiItem], storedDecisions: [] })
  assert.equal(forms.length, 1)
  assert.deepEqual(forms[0]?.decisionIds, ['dec-a', 'dec-b'])
  assert.equal(forms[0]?.question.decisions.length, 2)

  const runtime = appRuntime()
  const { api } = runtime
  setup(runtime, { decision: decisionData([multiItem]) })
  api.renderDetailMain({ preserveScroll: false })
  const decisionHtml = runtime.document.getElementById('decision-zone').innerHTML
  assert.match(decisionHtml, /data-form-key="item:1002"/)
  assert.match(decisionHtml, /子题一/)
  assert.match(decisionHtml, /子题二/)
  assert.match(decisionHtml, /data-q="0"/)
  assert.match(decisionHtml, /data-q="1"/)
})

test('CSS tokens, collapse/fade, internal markdown scrolling, 44px tap targets and contrast meet the contract', () => {
  const css = read('app.css')
  for (const token of [
    ['--tf-assistant-card-bg', '#f8fafc'],
    ['--tf-assistant-card-border', '#cbd5e1'],
    ['--tf-assistant-avatar-bg', '#eff6ff'],
    ['--tf-assistant-avatar-text', '#1d4ed8'],
    ['--tf-assistant-fade-to', '#f8fafc'],
  ]) {
    assert.match(css, new RegExp(`${token[0]}:\\s*${token[1]}`, 'i'))
  }
  for (const token of [
    ['--tf-assistant-card-bg', '#141b26'],
    ['--tf-assistant-card-border', '#2b384d'],
    ['--tf-assistant-avatar-bg', '#1e2f4d'],
    ['--tf-assistant-avatar-text', '#93c5fd'],
    ['--tf-assistant-fade-to', '#141b26'],
  ]) {
    assert.match(css, new RegExp(`${token[0]}:\\s*${token[1]}`, 'i'))
  }
  assert.match(css, /--tf-assistant-fade-from:\s*rgba\(248,\s*250,\s*252,\s*0\)/i)
  assert.match(css, /--tf-assistant-fade-from:\s*rgba\(20,\s*27,\s*38,\s*0\)/i)
  assert.match(css, /\.orchestrator-brief__body\.is-collapsed\s*\{[\s\S]*?max-height:\s*210px[\s\S]*?overflow:\s*hidden/)
  assert.match(css, /\.orchestrator-brief__fade\s*\{[\s\S]*?linear-gradient\([^;]*var\(--tf-assistant-fade-from\)[^;]*var\(--tf-assistant-fade-to\)/)
  assert.match(css, /\.orchestrator-brief__body pre[\s\S]*?max-width:\s*100%[\s\S]*?overflow-x:\s*auto/)
  assert.match(css, /\.orchestrator-brief__body table[\s\S]*?max-width:\s*100%[\s\S]*?overflow-x:\s*auto/)
  for (const selector of [
    '.orchestrator-brief__action',
    '.orchestrator-brief__toggle',
    '.orchestrator-brief__more',
    '.orchestrator-brief__origin-link',
  ]) {
    assert.match(css, new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?\\{[\\s\\S]*?min-height:\\s*44px`), selector)
  }
  assert.match(css, /\.orchestrator-brief__action,[\s\S]*?\.orchestrator-brief__origin-link\s*\{[\s\S]*?min-height:\s*44px;[\s\S]*?min-width:\s*44px/)

  const hexToRgb = (h: string): [number, number, number] => {
    const s = h.replace('#', '')
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
  }
  const lin = (v: number): number => {
    const x = v / 255
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
  }
  const lum = ([r, g, b]: [number, number, number]): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const contrast = (fg: string, bg: string): number => {
    const a = lum(hexToRgb(fg))
    const b = lum(hexToRgb(bg))
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  const cases: [string, string, string][] = [
    ['light card text', '#1f2328', '#f8fafc'],
    ['light card secondary text', '#4b5563', '#f8fafc'],
    ['light card avatar', '#1d4ed8', '#eff6ff'],
    ['light card accent action', '#2563eb', '#f8fafc'],
    ['dark card text', '#e6edf3', '#141b26'],
    ['dark card secondary text', '#a8b3c2', '#141b26'],
    ['dark card avatar', '#93c5fd', '#1e2f4d'],
    ['dark card accent action', '#70a8ff', '#141b26'],
  ]
  for (const [name, fg, bg] of cases) {
    assert.ok(contrast(fg, bg) >= 4.5, `${name} contrast ${contrast(fg, bg).toFixed(2)} must be >= 4.5`)
  }
})

test('#85 FIX1 P2-3 纯函数：anchor 路径、指纹去重与锚点生成', () => {
  const api = pureApi()
  assert.match(
    api.needsYouContextPath('chat-brief', {
      source: 'orchestrator',
      includeOrchestratorBrief: true,
      includeEarlier: true,
      earlierBeforeAnchor: '12:abcdef01',
      earlierLimit: 5,
    }),
    /earlierBeforeAnchor=12%3Aabcdef01/,
  )
  assert.equal(api.orchestratorEarlierAnchor(null), null)
  const merged = api.mergeOrchestratorEarlierEntries(
    [
      { role: 'assistant', index: 8, markdown: '同' },
      { role: 'assistant', index: 9, markdown: '尾' },
    ],
    [
      { role: 'assistant', index: 6, markdown: '新' },
      { role: 'assistant', index: 7, markdown: '同' },
    ],
  )
  assert.deepEqual(merged.map((entry) => entry.index), [6, 7, 8, 9])
  assert.match(api.orchestratorEarlierAnchor(merged) ?? '', /^6:[0-9a-f]{8}$/)
  assert.equal(
    api.orchestratorEntryAnchor({ role: 'assistant', index: 7, markdown: '同' }).split(':')[1],
    api.orchestratorEntryAnchor({ role: 'assistant', index: 8, markdown: '同' }).split(':')[1],
  )
})

test('#85 FIX1 P1-4 场景 A 简报 loadError 就地展示错误与重试，决策表单仍可答', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(
    runtime.jsonResponse(briefPayload({ loadError: '读取会话消息失败：boom', latestBurst: [] })),
  )
  await api.loadOrchestratorBrief()
  const zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(zone, /读取最新说明失败：读取会话消息失败：boom/)
  assert.match(zone, /data-action="retry-orchestrator-brief"/)
  assert.doesNotMatch(zone, /orchestrator-brief-empty/)
  assert.match(runtime.document.getElementById('decision-zone').innerHTML, /data-form-key="item:142"/)
})

test('#85 FIX1 P2-3 翻页携带边界锚点，windowShifted 重置历史并提示刷新', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ hasMoreEarlier: true })))
  await api.loadOrchestratorBrief()
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: true,
        earlierEntries: [
          { role: 'user', markdown: '更早五', index: 5 },
          { role: 'assistant', markdown: '更早六', index: 6 },
        ],
      }),
    ),
  )
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  runtime.fetchHandlers.push(
    runtime.jsonResponse(briefPayload({ windowShifted: true, hasMoreEarlier: false, earlierEntries: [] })),
  )
  clickAction(runtime, 'load-earlier-orchestrator-brief')
  await flush()
  const lastUrl = runtime.fetchCalls[runtime.fetchCalls.length - 1].url
  assert.match(lastUrl, /earlierBeforeAnchor=5%3A[0-9a-f]{8}/)
  assert.match(lastUrl, /earlierBeforeIndex=5/)
  assert.deepEqual(detail.orchestratorBrief.earlierEntries, [])
  const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /历史窗口已变化/)
  assert.match(html, /data-action="retry-orchestrator-earlier"/)
})

test('#85 FIX1 P2-5 移动端 ResizeObserver 防抖重测并在展开时断连', async () => {
  const instances: Array<{ cb: () => void; target: unknown; disconnectCount: number }> = []
  class FakeResizeObserver {
    cb: () => void
    target: unknown = null
    disconnectCount = 0
    constructor(cb: () => void) {
      this.cb = cb
      instances.push(this)
    }
    observe(target: unknown) {
      this.target = target
    }
    disconnect() {
      this.disconnectCount += 1
    }
  }
  const prevRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  try {
    const runtime = appRuntime()
    const { api } = runtime
    const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    const bodyEl = runtime.document.getElementById('orchestrator-brief-body')
    bodyEl.scrollHeight = 100
    bodyEl.clientHeight = 100
    runtime.fetchHandlers.push(
      runtime.jsonResponse(
        briefPayload({ latestBurst: [{ role: 'assistant', markdown: '长文内容', index: 1 }] }),
      ),
    )
    await api.loadOrchestratorBrief()
    assert.equal(instances.length, 1)
    assert.equal(instances[0]!.target, bodyEl)
    bodyEl.scrollHeight = 520
    bodyEl.clientHeight = 210
    instances[0]!.cb()
    runtime.runPendingTimers()
    const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(html, /orchestrator-brief-fade/)
    assert.match(html, /展开全文 ▾/)
    clickAction(runtime, 'toggle-orchestrator-brief')
    assert.equal(detail.orchestratorBrief.expanded, true)
    assert.ok(instances[0]!.disconnectCount >= 1)
  } finally {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevRO
  }
})

test('#85 FIX1 P2-5 移动端回退 window resize 并在离开详情时移除监听', async () => {
  const prevRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined
  try {
    const runtime = appRuntime()
    const { api } = runtime
    setup(runtime, { decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    const bodyEl = runtime.document.getElementById('orchestrator-brief-body')
    bodyEl.scrollHeight = 100
    bodyEl.clientHeight = 100
    runtime.fetchHandlers.push(
      runtime.jsonResponse(
        briefPayload({ latestBurst: [{ role: 'assistant', markdown: '长文内容', index: 1 }] }),
      ),
    )
    await api.loadOrchestratorBrief()
    assert.equal(runtime.windowListeners.resize?.length, 1)
    bodyEl.scrollHeight = 520
    bodyEl.clientHeight = 210
    runtime.windowListeners.resize![0]!({})
    runtime.runPendingTimers()
    assert.match(
      runtime.document.getElementById('orchestrator-brief-zone').innerHTML,
      /orchestrator-brief-fade/,
    )
    api.showBoard()
    assert.equal(runtime.windowListeners.resize?.length, 0)
  } finally {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevRO
  }
})


test('#85 FIX2 P2-5 同溢出状态整页重绘后观察器改绑新节点', async () => {
  const instances: Array<{ cb: () => void; target: unknown; disconnectCount: number }> = []
  class FakeResizeObserver {
    cb: () => void
    target: unknown = null
    disconnectCount = 0
    constructor(cb: () => void) {
      this.cb = cb
      instances.push(this)
    }
    observe(target: unknown) {
      this.target = target
    }
    disconnect() {
      this.disconnectCount += 1
    }
  }
  const prevRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  try {
    const runtime = appRuntime()
    const { api } = runtime
    setup(runtime, { decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    const oldBody = runtime.document.getElementById('orchestrator-brief-body')
    oldBody.scrollHeight = 520
    oldBody.clientHeight = 210
    runtime.fetchHandlers.push(
      runtime.jsonResponse(
        briefPayload({ latestBurst: [{ role: 'assistant', markdown: '长文内容', index: 1 }] }),
      ),
    )
    await api.loadOrchestratorBrief()
    assert.equal(instances.length, 1)
    assert.equal(instances[0]!.target, oldBody)

    const newBody = runtime.makeElement('orchestrator-brief-body', {
      scrollHeight: 520,
      clientHeight: 210,
    })
    runtime.elements.set('orchestrator-brief-body', newBody)
    api.renderApp()
    assert.ok(instances[0]!.disconnectCount >= 1, 'old detached body is disconnected')
    assert.ok(
      instances.some((instance, index) => index > 0 && instance.target === newBody),
      'new body is observed after same-overflow full render',
    )
  } finally {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevRO
  }
})

test('#85 FIX2 P2-5 A→B 切换解除折叠并断开观察器且保留已读总结', async () => {
  const instances: Array<{ cb: () => void; target: unknown; disconnectCount: number }> = []
  class FakeResizeObserver {
    cb: () => void
    target: unknown = null
    disconnectCount = 0
    constructor(cb: () => void) {
      this.cb = cb
      instances.push(this)
    }
    observe(target: unknown) {
      this.target = target
    }
    disconnect() {
      this.disconnectCount += 1
    }
  }
  const prevRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  try {
    const runtime = appRuntime()
    const { api } = runtime
    const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    const body = runtime.document.getElementById('orchestrator-brief-body')
    body.scrollHeight = 520
    body.clientHeight = 210
    runtime.fetchHandlers.push(
      runtime.jsonResponse(
        briefPayload({ latestBurst: [{ role: 'assistant', markdown: '已读长文内容', index: 1 }] }),
      ),
    )
    await api.loadOrchestratorBrief()
    assert.equal(instances.length, 1)
    assert.match(runtime.document.getElementById('orchestrator-brief-zone').innerHTML, /is-collapsed/)
    const loadedData = detail.orchestratorBrief.data
    runtime.fetchHandlers.push(
      runtime.jsonResponse({
        source: 'downstream',
        explanation: { source: 'downstream', entries: [{ role: 'assistant', markdown: '下游来源' }] },
      }),
    )
    api.applyDecisionData(detail, decisionData([]), { replace: true })
    await flush()
    const html = runtime.document.getElementById('view-root').innerHTML
    assert.match(html, /data-brief-mode="delivery"/)
    assert.match(html, /交付总结/)
    assert.match(html, /已读长文内容/)
    assert.doesNotMatch(html, /is-collapsed/)
    assert.doesNotMatch(html, /orchestrator-brief-fade/)
    assert.doesNotMatch(html, /toggle-orchestrator-brief/)
    assert.equal(detail.orchestratorBrief.overflowing, false)
    assert.equal(detail.orchestratorBrief.data, loadedData)
    assert.ok(instances[0]!.disconnectCount >= 1)
    assert.equal(
      runtime.fetchCalls.filter((call) => call.url.includes('includeOrchestratorBrief=true')).length,
      1,
      'switching to review mode reuses the already loaded brief',
    )
  } finally {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevRO
  }
})

test('#85 FIX2 P2-7 移动端首批查看更早 200 loadError 保留 hasMore 与历史并可重试', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ hasMoreEarlier: true })))
  await api.loadOrchestratorBrief()
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        loadError: '读取 <bad> 失败',
        earlierEntries: [],
        hasMoreEarlier: false,
      }),
    ),
  )
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  assert.deepEqual(detail.orchestratorBrief.earlierEntries, [])
  assert.equal(detail.orchestratorBrief.hasMoreEarlier, true)
  assert.equal(detail.orchestratorBrief.earlierError, '读取 <bad> 失败')
  let html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /读取 &lt;bad&gt; 失败/)
  assert.doesNotMatch(html, /读取 <bad> 失败/)
  assert.match(html, /data-action="retry-orchestrator-earlier"/)

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        earlierEntries: [{ role: 'assistant', markdown: '首批恢复', index: 24 }],
        earlierCursor: '24:aaaaaaaa:bbbbbbbb',
        hasMoreEarlier: false,
      }),
    ),
  )
  clickAction(runtime, 'retry-orchestrator-earlier')
  await flush()
  assert.equal(detail.orchestratorBrief.earlierEntries?.length, 1)
  const retryUrl = runtime.fetchCalls[runtime.fetchCalls.length - 1]?.url ?? ''
  assert.doesNotMatch(retryUrl, /earlierBeforeAnchor=/)
  html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /首批恢复/)
  assert.doesNotMatch(html, /读取 &lt;bad&gt; 失败/)
})

test('#85 FIX2 P2-7 移动端第 2 页 200 loadError 保留第 1 页/游标/hasMore 并按原游标重试', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(runtime.jsonResponse(briefPayload({ hasMoreEarlier: true })))
  await api.loadOrchestratorBrief()
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        earlierEntries: [
          { role: 'assistant', markdown: '第一批-30', index: 30 },
          { role: 'assistant', markdown: '第一批-31', index: 31 },
        ],
        earlierCursor: '30:11111111:22222222',
        hasMoreEarlier: true,
      }),
    ),
  )
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        loadError: '读取第二页失败',
        earlierEntries: [],
        hasMoreEarlier: false,
      }),
    ),
  )
  clickAction(runtime, 'load-earlier-orchestrator-brief')
  await flush()
  assert.deepEqual(detail.orchestratorBrief.earlierEntries?.map((entry: any) => entry.index), [30, 31])
  assert.equal(detail.orchestratorBrief.earlierCursor, '30:11111111:22222222')
  assert.equal(detail.orchestratorBrief.hasMoreEarlier, true)
  assert.match(
    runtime.document.getElementById('orchestrator-brief-zone').innerHTML,
    /读取第二页失败/,
  )
  assert.match(
    runtime.document.getElementById('orchestrator-brief-zone').innerHTML,
    /data-action="retry-orchestrator-earlier"/,
  )

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        earlierEntries: [
          { role: 'assistant', markdown: '第二批-28', index: 28 },
          { role: 'assistant', markdown: '第二批-29', index: 29 },
        ],
        earlierCursor: '28:33333333:44444444',
        hasMoreEarlier: false,
      }),
    ),
  )
  clickAction(runtime, 'retry-orchestrator-earlier')
  await flush()
  const contextCalls = runtime.fetchCalls.filter((call) => call.url.includes('needs-you-context'))
  assert.match(
    contextCalls[contextCalls.length - 2]?.url ?? '',
    /earlierBeforeAnchor=30%3A11111111%3A22222222/,
  )
  assert.match(
    contextCalls[contextCalls.length - 1]?.url ?? '',
    /earlierBeforeAnchor=30%3A11111111%3A22222222/,
  )
  assert.deepEqual(
    detail.orchestratorBrief.earlierEntries?.map((entry: any) => entry.index),
    [28, 29, 30, 31],
  )
  assert.equal(detail.orchestratorBrief.hasMoreEarlier, false)
})
test('#96 场景 B 非 needs-you 卡片 brief 502 就地错误与重试，且不阻塞进入原对话/下游/完成收尾', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = {
    ...briefCard,
    cardId: 'card-error',
    lane: 'in_progress',
    participants: [
      { chatId: 'chat-downstream', botName: '下游 Bot', status: 'working', isDelivered: false },
    ],
  }
  setup(runtime, { card, decision: decisionData([]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(
    runtime.jsonResponse(decisionData([])),
    runtime.jsonResponse({ error: 'agent_read_failed', message: '读取编排会话失败' }, 502),
  )
  await api.loadDetailData()
  const urls = runtime.fetchCalls.map((call) => call.url)
  assert.ok(urls.some((url) => url.includes('includeOrchestratorBrief=true')))
  assert.equal(urls.some((url) => url.includes('/messages')), false)
  let zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(zone, /data-role="orchestrator-brief-error"/)
  assert.match(zone, /读取最新说明失败：读取编排会话失败/)
  assert.match(zone, /data-action="retry-orchestrator-brief"/)
  api.renderFooter()
  let footer = runtime.document.getElementById('detail-footer').innerHTML
  assert.match(footer, /data-role="detail-enter-chat"/)
  assert.match(footer, /data-role="detail-finish"/)
  assert.match(runtime.document.getElementById('view-root').innerHTML, /data-action="toggle-downstream"/)

  clickAction(runtime, 'toggle-downstream')
  assert.equal(api.state.detail.downstreamOpen, true)
  assert.equal(runtime.document.getElementById('downstream-list').hidden, false)

  runtime.fetchHandlers.push(
    runtime.jsonResponse(briefPayload({ latestBurst: [{ role: 'assistant', markdown: '重试后恢复总结', index: 1 }] })),
  )
  clickAction(runtime, 'retry-orchestrator-brief')
  await flush()
  zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(zone, /重试后恢复总结/)
  assert.doesNotMatch(zone, /读取最新说明失败/)
  api.renderFooter()
  footer = runtime.document.getElementById('detail-footer').innerHTML
  assert.match(footer, /data-role="detail-enter-chat"/)
  assert.match(footer, /data-role="detail-finish"/)

  runtime.fetchHandlers.push(
    runtime.jsonResponse({
      chatId: 'chat-brief',
      closed: false,
      entries: [{ kind: 'message', role: 'user', text: '进入原对话' }],
    }),
  )
  clickAction(runtime, 'open-origin-chat', { chatId: 'chat-brief' })
  await flush()
  assert.equal(api.state.view, 'chat')
  assert.equal(api.state.chat.chatId, 'chat-brief')
  assert.ok(runtime.document.getElementById('chat-scroll'))
})

test('#96 三层历史栈 board→detail→chat 返回不重复入栈，冷启动 ?card&chat 返回 ?card', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    api.state.lane = 'in_progress'
    runtime.history.reset('/mobile/')
    api.showBoard({ updateUrl: true, pushedFrom: null })
    assert.equal(runtime.history.entries.length, 1)
    assert.equal(runtime.history.state.tfView, 'board')
    assert.equal(runtime.history.state.pushedFrom, null)

    runtime.fetchHandlers.push(runtime.jsonResponse(decisionData([])), runtime.jsonResponse(briefPayload()))
    api.showDetail('card-brief', { push: true })
    await flush()
    assert.equal(runtime.history.entries.length, 2)
    assert.equal(runtime.history.state.tfView, 'detail')
    assert.equal(runtime.history.state.pushedFrom, 'board')

    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
    )
    api.showBotChat('card-brief', 'chat-brief', '编排主对话', 'bot-orc', { push: true, from: 'detail' })
    await flush()
    assert.equal(runtime.history.entries.length, 3)
    assert.equal(runtime.history.state.tfView, 'chat')
    assert.equal(runtime.history.state.chatId, 'chat-brief')
    assert.equal(runtime.history.state.pushedFrom, 'detail')
    assert.deepEqual(
      runtime.history.entries.map((entry) => entry.state && entry.state.pushedFrom),
      [null, 'board', 'detail'],
    )

    runtime.fetchHandlers.push(runtime.jsonResponse(decisionData([])), runtime.jsonResponse(briefPayload()))
    api.goBack()
    await flush()
    assert.equal(runtime.history.entries.length, 3)
    assert.equal(runtime.history.index, 1)
    assert.equal(api.state.view, 'detail')
    assert.equal(api.state.openCardId, 'card-brief')

    runtime.fetchHandlers.push(runtime.jsonResponse(decisionData([])), runtime.jsonResponse(briefPayload()))
    api.goBack()
    await flush()
    assert.equal(runtime.history.entries.length, 3)
    assert.equal(runtime.history.index, 0)
    assert.equal(api.state.view, 'board')
    assert.equal(api.state.openCardId, null)
  }
  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.lane = 'in_progress'
    runtime.history.reset('/mobile/?card=card-brief&chat=chat-brief&lane=in_progress')
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
    )
    api.handleInitialOpen()
    await flush()
    assert.equal(api.state.view, 'chat')
    assert.equal(runtime.history.entries.length, 1)
    assert.equal(runtime.history.pushCalls, 0)
    assert.match(runtime.location.search, /chat=chat-brief/)

    runtime.fetchHandlers.push(runtime.jsonResponse(decisionData([])), runtime.jsonResponse(briefPayload()))
    api.goBack()
    await flush()
    assert.equal(api.state.view, 'detail')
    assert.equal(runtime.history.entries.length, 1)
    assert.equal(runtime.history.pushCalls, 0)
    assert.match(runtime.location.search, /card=card-brief/)
    assert.doesNotMatch(runtime.location.search, /chat=/)
    assert.equal(runtime.history.state.tfView, 'detail')
    assert.equal(runtime.history.state.pushedFrom, null)
  }
})

test('#96 chatDrafts 往返恢复草稿与立即插队，POST /send 成功后清除且不写 localStorage', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  api.state.snapshot = { cards: [briefCard], todos: [] }
  api.state.view = 'board'
  runtime.history.reset('/mobile/')
  runtime.fetchHandlers.push(
    runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
  )
  api.showBotChat('card-brief', 'chat-brief', '编排主对话', 'bot-orc', { push: false })
  await flush()
  assert.equal(api.state.view, 'chat')

  const input = runtime.makeInput('followup-input', { value: '未发送的草稿' })
  runtime.elements.set('followup-input', input)
  api.handleInput({ target: input })
  const now = runtime.makeInput('followup-now', { checked: true })
  runtime.elements.set('followup-now', now)
  api.handleChange({ target: now })
  assert.deepEqual(api.state.chatDrafts.get('chat-brief'), { text: '未发送的草稿', now: true })
  assert.equal(runtime.localStorageWrites.length, 0)

  api.showBoard({ updateUrl: false })
  assert.deepEqual(api.state.chatDrafts.get('chat-brief'), { text: '未发送的草稿', now: true })
  runtime.fetchHandlers.push(
    runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
  )
  api.showBotChat('card-brief', 'chat-brief', '编排主对话', 'bot-orc', { push: false })
  await flush()
  assert.equal(api.state.chat.followupText, '未发送的草稿')
  assert.equal(api.state.chat.followupNow, true)

  runtime.fetchHandlers.push(
    runtime.jsonResponse({ ok: true, requestId: 'req-1', delivery: 'sent' }),
    runtime.jsonResponse({
      chatId: 'chat-brief',
      closed: false,
      entries: [{ kind: 'message', role: 'user', text: '未发送的草稿' }],
    }),
  )
  await api.sendChatFollowup()
  const sendCall = runtime.fetchCalls.find((call) => call.url.endsWith('/send'))
  assert.ok(sendCall)
  assert.equal(sendCall.method, 'POST')
  assert.equal(sendCall.body.text, '未发送的草稿')
  assert.equal(sendCall.body.now, true)
  assert.equal(api.state.chatDrafts.has('chat-brief'), false)
  assert.equal(api.state.chat.followupText, '')
  assert.equal(api.state.chat.followupNow, false)
  assert.equal(runtime.localStorageWrites.length, 0)
})

test('#96 心跳重绘保留 #detail-scroll / #chat-scroll 滚动位置与 #followup-input 焦点光标', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    const detail = setup(runtime, { decision: decisionData([]) })
    api.renderDetailMain({ preserveScroll: false })
    const oldScroller = runtime.document.getElementById('detail-scroll')
    oldScroller.scrollTop = 240
    api.state.lastSignature = 'old'
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ ok: true, signature: 'new' }),
      runtime.jsonResponse({ cards: [briefCard], todos: [] }),
    )
    await api.heartbeatTick()
    const newScroller = runtime.document.getElementById('detail-scroll')
    assert.notEqual(newScroller, oldScroller)
    assert.equal(newScroller.scrollTop, 240)
    assert.equal(detail.cardId, 'card-brief')
  }
  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    runtime.fetchHandlers.push(
      runtime.jsonResponse({
        chatId: 'chat-brief',
        closed: false,
        entries: [{ kind: 'message', role: 'user', text: '历史消息' }],
      }),
    )
    api.showBotChat('card-brief', 'chat-brief', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const footer = runtime.document.getElementById('detail-footer')
    const footerHtmlBefore = footer.innerHTML
    assert.match(footerHtmlBefore, /id="followup-form"/)
    const oldScroller = runtime.document.getElementById('chat-scroll')
    oldScroller.scrollTop = 180
    const input = runtime.makeInput('followup-input', {
      value: '草稿焦点',
      selectionStart: 3,
      selectionEnd: 5,
    })
    runtime.elements.set('followup-input', input)
    runtime.document.activeElement = input
    api.state.lastSignature = 'old'
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ ok: true, signature: 'new' }),
      runtime.jsonResponse({ cards: [briefCard], todos: [] }),
    )
    await api.heartbeatTick()
    const newScroller = runtime.document.getElementById('chat-scroll')
    assert.notEqual(newScroller, oldScroller)
    assert.equal(newScroller.scrollTop, 180)
    assert.equal(footer.innerHTML, footerHtmlBefore)
    assert.equal(runtime.document.activeElement, input)
    assert.equal(input.value, '草稿焦点')
    assert.equal(input.selectionStart, 3)
    assert.equal(input.selectionEnd, 5)
    assert.ok(input.focusCalls >= 1)
  }
})

test('#96 态 B→A 保留已读总结并重新测量溢出；done/closed 只读；unassigned 待办卡无详情', async () => {
  const instances: Array<{ target: unknown; disconnectCount: number }> = []
  class FakeResizeObserver {
    target: unknown = null
    disconnectCount = 0
    constructor(_cb: () => void) {
      instances.push(this)
    }
    observe(target: unknown) {
      this.target = target
    }
    disconnect() {
      this.disconnectCount += 1
    }
  }
  const prevRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  try {
    const runtime = appRuntime()
    const { api } = runtime
    const card = { ...briefCard, cardId: 'card-switch', lane: 'in_progress', confirmSummary: '' }
    const detail = setup(runtime, { card, decision: decisionData([]) })
    api.renderDetailMain({ preserveScroll: false })
    runtime.fetchHandlers.push(
      runtime.jsonResponse(decisionData([])),
      runtime.jsonResponse(briefPayload({ latestBurst: [{ role: 'assistant', markdown: '已读总结正文', index: 1 }] })),
    )
    await api.loadDetailData()
    let zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(zone, /data-brief-mode="summary"/)
    assert.doesNotMatch(zone, /is-collapsed/)
    assert.notEqual(detail.orchestratorBrief.overflowing, true)
    assert.equal(instances.length, 0)
    const loadedData = detail.orchestratorBrief.data
    const body = runtime.document.getElementById('orchestrator-brief-body')
    body.scrollHeight = 520
    body.clientHeight = 210
    runtime.fetchHandlers.push(
      runtime.jsonResponse({
        source: 'downstream',
        explanation: { source: 'downstream', entries: [{ role: 'assistant', markdown: '下游来源' }] },
      }),
    )
    api.applyDecisionData(detail, decisionData([decisionItem()]), { replace: true })
    await flush()
    zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(zone, /data-brief-mode="review"/)
    assert.match(zone, /编排助手最新说明/)
    assert.match(zone, /已读总结正文/)
    assert.match(zone, /is-collapsed/)
    assert.match(zone, /orchestrator-brief-fade/)
    assert.match(zone, /toggle-orchestrator-brief/)
    assert.equal(detail.orchestratorBrief.data, loadedData)
    assert.equal(detail.orchestratorBrief.overflowing, true)
    assert.equal(instances.length, 1)
    assert.equal(instances[0]!.target, runtime.document.getElementById('orchestrator-brief-body'))
  } finally {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = prevRO
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = {
      ...briefCard,
      cardId: 'card-done',
      lane: 'done',
      archived: true,
      confirmSummary: '',
      participants: [{ chatId: 'chat-brief', botName: '编排助手', status: 'done', isDelivered: true }],
    }
    setup(runtime, { card, decision: decisionData([], true) })
    api.renderDetailMain({ preserveScroll: false })
    runtime.fetchHandlers.push(
      runtime.jsonResponse(decisionData([], true)),
      runtime.jsonResponse(
        briefPayload({ closed: true, latestBurst: [{ role: 'assistant', markdown: '已完成总结', index: 1 }] }),
      ),
    )
    await api.loadDetailData()
    const header = runtime.document.getElementById('app-header').innerHTML
    assert.match(header, /data-role="detail-status-chip"/)
    assert.match(header, /已完成/)
    api.renderFooter()
    const footer = runtime.document.getElementById('detail-footer').innerHTML
    assert.match(footer, /data-role="detail-enter-chat"/)
    assert.match(footer, /进入原对话 ↗/)
    assert.doesNotMatch(footer, /data-role="detail-finish"/)
    assert.doesNotMatch(footer, /data-role="detail-readonly-hint"/)
    const zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
    assert.match(zone, /data-role="orchestrator-brief-readonly"/)
    assert.equal((zone.match(/data-role="orchestrator-brief-readonly"/g) || []).length, 1)
    assert.match(zone, /已完成总结/)
    assert.doesNotMatch(zone, /data-action="toggle-downstream"[^>]*aria-expanded="true"/)
    const detailHtml = runtime.document.getElementById('view-root').innerHTML
    assert.doesNotMatch(detailHtml, /data-role="decision-closed-banner"/)
    assert.doesNotMatch(detailHtml, /data-role="detail-readonly-hint"/)

    api.state.view = 'chat'
    api.state.chat = {
      cardId: 'card-done',
      chatId: 'chat-brief',
      botName: '编排助手',
      expandedTools: new Set(),
      messages: {
        loading: false,
        loaded: true,
        error: null,
        data: { closed: true, entries: [{ kind: 'message', role: 'assistant', text: '已完成' }] },
      },
    }
    api.renderChatView()
    const chatHtml = runtime.document.getElementById('view-root').innerHTML
    assert.match(chatHtml, /class="chat-closed-banner"/)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = {
      cards: [],
      todos: [
        {
          id: 'todo-1',
          title: '整理验收清单',
          description: '补充断网重连验收步骤',
          project: { name: '示例项目' },
        },
      ],
    }
    api.state.view = 'board'
    api.state.loading = false
    api.state.lane = 'unassigned'
    runtime.history.reset('/mobile/?lane=unassigned')
    api.showBoard({ updateUrl: true, pushedFrom: null })
    const entriesBefore = runtime.history.entries.length
    api.showDetail('todo-1', { push: true })
    assert.equal(api.state.view, 'board')
    assert.equal(api.state.openCardId, null)
    assert.equal(runtime.history.entries.length, entriesBefore)
    assert.match(runtime.document.getElementById('toast-root').innerHTML, /找不到该任务/)
    api.renderApp()
    const boardHtml = runtime.document.getElementById('view-root').innerHTML
    assert.match(boardHtml, /card--unassigned/)
    assert.doesNotMatch(boardHtml, /card--clickable/)
  }
})

test('#96 heartbeat 签名变化静默刷新 decision：B→A 自动切换，submitting 跳过、waiting 保留草稿与等待锁', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = { ...briefCard, cardId: 'card-heartbeat-b-to-a', lane: 'needs_confirm' }
    const detail = setup(runtime, { card, decision: decisionData([]) })
    api.renderDetailMain({ preserveScroll: false })
    assert.equal(detail.needsReviewRendered, false)
    api.state.lastSignature = 'old'
    pushFetchRoute(runtime, (url) => {
      if (url === '/api/heartbeat') return runtime.jsonResponse({ ok: true, signature: 'new' })
      if (url === '/api/snapshot') return runtime.jsonResponse({ cards: [card], todos: [] })
      if (url.includes('/api/chat/chat-brief/decision')) {
        return runtime.jsonResponse(decisionData([decisionItem()]))
      }
      if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
      throw new Error(`unexpected fetch ${url}`)
    })
    await api.heartbeatTick()
    const decisionCalls = runtime.fetchCalls.filter((call) => call.url.includes('/api/chat/chat-brief/decision'))
    assert.equal(decisionCalls.length, 1)
    assert.equal(decisionCalls[0]!.method, 'GET')
    assert.equal(detail.needsReviewRendered, true)
    assert.equal(detail.decision.data.items.length, 1)
    const reviewHtml = runtime.document.getElementById('view-root').innerHTML
    assert.match(reviewHtml, /data-detail-state="review"/)
    assert.match(reviewHtml, /data-form-key="item:142"/)
    assert.match(runtime.document.getElementById('detail-footer').innerHTML, /data-action="submit-decision"/)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = { ...briefCard, cardId: 'card-heartbeat-submitting', lane: 'needs_confirm' }
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    detail.decision.submitting = true
    detail.decision.selections['item:142:0'] = [1]
    detail.decision.textByQuestion['item:142:0'] = '提交中的草稿'
    api.state.lastSignature = 'old'
    pushFetchRoute(runtime, (url) => {
      if (url === '/api/heartbeat') return runtime.jsonResponse({ ok: true, signature: 'new' })
      if (url === '/api/snapshot') return runtime.jsonResponse({ cards: [card], todos: [] })
      if (url.includes('/api/chat/chat-brief/decision')) {
        return runtime.jsonResponse(decisionData([decisionItem(142, ['A', 'B', 'C'])]))
      }
      throw new Error(`unexpected fetch ${url}`)
    })
    await api.heartbeatTick()
    assert.equal(
      runtime.fetchCalls.some((call) => call.url.includes('/api/chat/chat-brief/decision')),
      false,
    )
    assert.equal(detail.decision.submitting, true)
    assert.equal(detail.decision.data.items[0].question.decisions[0].options.length, 2)
    assert.deepEqual(detail.decision.selections['item:142:0'], [1])
    assert.equal(detail.decision.textByQuestion['item:142:0'], '提交中的草稿')
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = { ...briefCard, cardId: 'card-heartbeat-waiting', lane: 'needs_confirm' }
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    const dec = detail.decision
    dec.waitingByKey['item:142'] = {
      key: 'item:142',
      kind: 'item',
      itemNumber: 142,
      itemVersion: 1,
      decisionId: 'dec-142',
      decisionIds: ['dec-142'],
      sentAt: Date.now(),
      timedOut: false,
    }
    dec.textByQuestion['item:142:0'] = '等待中的草稿'
    dec.draftKeys.add('item:142:0')
    api.state.lastSignature = 'old'
    pushFetchRoute(runtime, (url) => {
      if (url === '/api/heartbeat') return runtime.jsonResponse({ ok: true, signature: 'new' })
      if (url === '/api/snapshot') return runtime.jsonResponse({ cards: [card], todos: [] })
      if (url.includes('/api/chat/chat-brief/decision')) {
        return runtime.jsonResponse(decisionData([decisionItem()]))
      }
      if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
      throw new Error(`unexpected fetch ${url}`)
    })
    await api.heartbeatTick()
    assert.equal(
      runtime.fetchCalls.filter((call) => call.url.includes('/api/chat/chat-brief/decision')).length,
      1,
    )
    assert.ok(dec.waitingByKey['item:142'])
    assert.equal(dec.waitingByKey['item:142'].timedOut, false)
    assert.equal(dec.textByQuestion['item:142:0'], '等待中的草稿')
    assert.ok(dec.draftKeys.has('item:142:0'))
    assert.equal(dec.data.items[0].version, 1)
  }
})

test('#96 详情页下游活跃 Worker 展开/收起保留 #detail-scroll 滚动并跳转 Worker 进展页', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = {
    ...briefCard,
    cardId: 'card-worker-branch',
    lane: 'in_progress',
    title: '下游 Worker 任务',
    confirmSummary: '',
    participants: [
      {
        chatId: 'chat-worker-branch',
        botName: '下游 Bot',
        status: 'working',
        isDelivered: false,
        directActiveWorkers: [
          {
            dispatchId: 'ctx-worker-branch-1',
            title: '实现接口分支',
            state: 'working',
            elapsedMs: 61000,
            ownerBotName: '下游 Bot',
          },
        ],
      },
    ],
  }
  setup(runtime, { card, decision: decisionData([]) })
  api.renderDetailMain({ preserveScroll: false })
  const oldScroller = runtime.document.getElementById('detail-scroll')
  oldScroller.scrollTop = 321
  assert.doesNotMatch(runtime.document.getElementById('view-root').innerHTML, /实现接口分支/)

  clickAction(runtime, 'toggle-workers', {
    cardId: 'card-worker-branch',
    chatId: 'chat-worker-branch',
  })
  assert.equal(api.state.expandedWorkers.has('card-worker-branch:chat-worker-branch'), true)
  let html = runtime.document.getElementById('view-root').innerHTML
  assert.match(html, /实现接口分支/)
  assert.match(html, /data-action="open-worker"/)
  assert.match(html, /data-dispatch-id="ctx-worker-branch-1"/)
  let nextScroller = runtime.document.getElementById('detail-scroll')
  assert.notEqual(nextScroller, oldScroller)
  assert.equal(nextScroller.scrollTop, 321)

  clickAction(runtime, 'toggle-workers', {
    cardId: 'card-worker-branch',
    chatId: 'chat-worker-branch',
  })
  assert.equal(api.state.expandedWorkers.has('card-worker-branch:chat-worker-branch'), false)
  html = runtime.document.getElementById('view-root').innerHTML
  assert.doesNotMatch(html, /实现接口分支/)
  nextScroller = runtime.document.getElementById('detail-scroll')
  assert.equal(nextScroller.scrollTop, 321)

  clickAction(runtime, 'toggle-workers', {
    cardId: 'card-worker-branch',
    chatId: 'chat-worker-branch',
  })
  runtime.fetchHandlers.push(
    runtime.jsonResponse({
      dispatchId: 'ctx-worker-branch-1',
      title: '实现接口分支',
      ownerChatId: 'chat-worker-branch',
      ownerBotName: '下游 Bot',
      status: { state: 'working', elapsedMs: 61000 },
      entries: [{ kind: 'message', role: 'assistant', text: '正在实现接口分支' }],
      truncated: false,
    }),
  )
  clickAction(runtime, 'open-worker', {
    dispatchId: 'ctx-worker-branch-1',
    cardId: 'card-worker-branch',
    ownerChatId: 'chat-worker-branch',
    ownerBotName: '下游 Bot',
    title: '实现接口分支',
  })
  await flush()
  assert.equal(api.state.view, 'worker')
  assert.equal(api.state.worker.dispatchId, 'ctx-worker-branch-1')
  assert.equal(runtime.history.state.tfView, 'worker')
  assert.equal(runtime.history.state.pushedFrom, 'detail')
  assert.ok(
    runtime.fetchCalls.some((call) =>
      call.url.includes('/api/worker/ctx-worker-branch-1/transcript?limit=20'),
    ),
  )
  const workerHtml = runtime.document.getElementById('view-root').innerHTML
  assert.match(workerHtml, /Worker 实时进展/)
  assert.match(workerHtml, /正在实现接口分支/)
})

test('#96 sendChatFollowup 竞态隔离：切到 B 不碰 B 输入与滚动，A 途中新草稿不被旧发送清空', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-a', closed: false, entries: [] }),
    )
    api.showBotChat('card-brief', 'chat-a', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const inputA = runtime.makeInput('followup-input', { value: 'A 发送内容' })
    runtime.elements.set('followup-input', inputA)
    api.handleInput({ target: inputA })
    assert.equal(api.state.chatDrafts.get('chat-a').text, 'A 发送内容')

    const sendDeferred = runtime.deferred()
    runtime.fetchHandlers.push(() => sendDeferred.promise)
    const sendPromise = api.sendChatFollowup()
    assert.equal(api.state.chat.sending, true)

    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-b', closed: false, entries: [] }),
    )
    api.showBotChat('card-brief', 'chat-b', '编排主对话', 'bot-orc', { push: false })
    await flush()
    assert.equal(api.state.chat.chatId, 'chat-b')
    const scrollerB = runtime.document.getElementById('chat-scroll')
    scrollerB.scrollTop = 77
    const inputB = runtime.makeInput('followup-input', { value: 'B 草稿' })
    runtime.elements.set('followup-input', inputB)
    api.handleInput({ target: inputB })
    assert.equal(api.state.chatDrafts.get('chat-b').text, 'B 草稿')
    const bMessagesBefore = runtime.fetchCalls.filter((call) =>
      call.url.includes('/api/chat/chat-b/messages'),
    ).length

    sendDeferred.resolve(runtime.jsonResponse({ ok: true, requestId: 'req-a', delivery: 'sent' }))
    await sendPromise
    await flush()

    assert.equal(api.state.view, 'chat')
    assert.equal(api.state.chat.chatId, 'chat-b')
    assert.equal(inputB.value, 'B 草稿')
    assert.equal(api.state.chat.followupText, 'B 草稿')
    assert.equal(api.state.chatDrafts.get('chat-b').text, 'B 草稿')
    assert.equal(api.state.chatDrafts.has('chat-a'), false)
    assert.equal(runtime.document.getElementById('chat-scroll').scrollTop, 77)
    assert.equal(
      runtime.fetchCalls.filter((call) => call.url.includes('/api/chat/chat-b/messages')).length,
      bMessagesBefore,
    )
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-a', closed: false, entries: [] }),
    )
    api.showBotChat('card-brief', 'chat-a', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const inputA = runtime.makeInput('followup-input', { value: 'A 原内容' })
    runtime.elements.set('followup-input', inputA)
    api.handleInput({ target: inputA })
    const scrollerA = runtime.document.getElementById('chat-scroll')
    scrollerA.scrollTop = 55
    const sendDeferred = runtime.deferred()
    runtime.fetchHandlers.push(() => sendDeferred.promise)
    const sendPromise = api.sendChatFollowup()
    assert.equal(api.state.chat.sending, true)

    inputA.value = 'A 新草稿'
    api.handleInput({ target: inputA })
    assert.equal(api.state.chat.followupText, 'A 新草稿')
    assert.equal(api.state.chatDrafts.get('chat-a').text, 'A 新草稿')
    const messagesBefore = runtime.fetchCalls.filter((call) =>
      call.url.includes('/api/chat/chat-a/messages'),
    ).length

    sendDeferred.resolve(runtime.jsonResponse({ ok: true, requestId: 'req-a2', delivery: 'sent' }))
    await sendPromise
    await flush()

    assert.equal(api.state.chat.sending, false)
    assert.equal(inputA.value, 'A 新草稿')
    assert.equal(api.state.chat.followupText, 'A 新草稿')
    assert.equal(api.state.chatDrafts.get('chat-a').text, 'A 新草稿')
    assert.equal(runtime.document.getElementById('chat-scroll').scrollTop, 55)
    assert.equal(
      runtime.fetchCalls.filter((call) => call.url.includes('/api/chat/chat-a/messages')).length,
      messagesBefore,
    )
  }
})

test('#96 冷启动/刷新 chat 页保留匹配 history.state.pushedFrom，返回不重复生成总结页', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.lane = 'in_progress'
    const detailUrl = '/mobile/?card=card-brief&lane=in_progress'
    const chatUrl = '/mobile/?card=card-brief&chat=chat-brief&lane=in_progress'
    runtime.history.reset(detailUrl)
    runtime.history.replaceState(
      {
        tfView: 'detail',
        cardId: 'card-brief',
        chatId: 'chat-brief',
        pushedFrom: null,
        tfRoute: { view: 'detail', cardId: 'card-brief', chatId: 'chat-brief', lane: 'in_progress' },
      },
      '',
      detailUrl,
    )
    runtime.history.pushState(
      {
        tfView: 'chat',
        cardId: 'card-brief',
        chatId: 'chat-brief',
        pushedFrom: 'detail',
        tfRoute: { view: 'chat', cardId: 'card-brief', chatId: 'chat-brief', lane: 'in_progress' },
      },
      '',
      chatUrl,
    )
    const pushCallsBefore = runtime.history.pushCalls
    api.state.view = 'board'
    api.state.openCardId = null
    api.state.chat = null
    api.state.detail = null

    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
    )
    api.handleInitialOpen()
    await flush()
    assert.equal(api.state.view, 'chat')
    assert.equal(api.state.chat.chatId, 'chat-brief')
    assert.equal(runtime.history.entries.length, 2)
    assert.equal(runtime.history.index, 1)
    assert.equal(runtime.history.pushCalls, pushCallsBefore)
    assert.equal(runtime.history.state.tfView, 'chat')
    assert.equal(runtime.history.state.pushedFrom, 'detail')
    assert.equal(runtime.history.state.chatId, 'chat-brief')

    runtime.fetchHandlers.push(
      runtime.jsonResponse(decisionData([])),
      runtime.jsonResponse(briefPayload()),
    )
    api.goBack()
    await flush()
    assert.equal(runtime.history.entries.length, 2)
    assert.equal(runtime.history.index, 0)
    assert.equal(api.state.view, 'detail')
    assert.equal(api.state.openCardId, 'card-brief')
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.lane = 'in_progress'
    const chatUrl = '/mobile/?card=card-brief&chat=chat-brief&lane=in_progress'
    runtime.history.reset(chatUrl)
    runtime.history.replaceState(
      {
        tfView: 'chat',
        cardId: 'card-brief',
        chatId: 'chat-other',
        pushedFrom: 'detail',
        tfRoute: { view: 'chat', cardId: 'card-brief', chatId: 'chat-other', lane: 'in_progress' },
      },
      '',
      chatUrl,
    )
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
    )
    api.handleInitialOpen()
    await flush()
    assert.equal(api.state.view, 'chat')
    assert.equal(runtime.history.state.pushedFrom, null)
  }
})

test('#96 态 A 按需拉取审批拒绝区 GET approval 并转义渲染 title/approvalId', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = {
    ...briefCard,
    cardId: 'card-approval',
    lane: 'needs_confirm',
    confirmSummary: '',
    participants: [
      {
        chatId: 'chat-approval',
        botName: '下游 Bot',
        status: 'working',
        isDelivered: false,
        directActiveWorkers: [
          {
            dispatchId: 'ctx-approval-1',
            title: '<img src=x onerror=alert(1)>',
            state: 'waiting',
            ownerBotName: '下游 Bot',
          },
          {
            dispatchId: 'ctx-approval-2',
            title: '等待权限请求',
            state: 'blocked',
            ownerBotName: '下游 Bot',
          },
        ],
      },
    ],
  }
  const detail = setup(runtime, { card, decision: decisionData([]) })
  api.renderDetailMain({ preserveScroll: false })
  await flush()
  assert.equal(
    runtime.fetchCalls.some((call) => call.url.includes('/api/worker/ctx-approval-1/approval')),
    false,
  )

  pushFetchRoute(runtime, (url) => {
    if (url.includes('/api/worker/ctx-approval-1/approval')) {
      return runtime.jsonResponse({
        ok: true,
        dispatchId: 'ctx-approval-1',
        approvalId: 'appr" onmouseover="alert(1)',
      })
    }
    if (url.includes('/api/worker/ctx-approval-2/approval')) {
      return runtime.jsonResponse({ ok: true, dispatchId: 'ctx-approval-2', approvalId: null })
    }
    if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
    throw new Error(`unexpected fetch ${url}`)
  })
  api.applyDecisionData(detail, decisionData([decisionItem()]), { replace: true })
  await flush()
  await flush()
  const approvalCalls = runtime.fetchCalls.filter((call) => call.url.includes('/approval'))
  assert.equal(approvalCalls.length, 2)
  for (const call of approvalCalls) assert.equal(call.method, 'GET')
  const zone = runtime.document.getElementById('needs-approval-zone').innerHTML
  assert.match(zone, /data-role="needs-approvals"/)
  assert.match(zone, /data-action="deny-approval"/)
  assert.match(zone, /拒绝并说明原因/)
  assert.match(zone, /权限请求待处理/)
  assert.match(zone, /前往 Orca 窗口处理/)
  assert.doesNotMatch(zone, /<img src=x onerror=alert\(1\)>/)
  assert.match(zone, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.doesNotMatch(zone, /onmouseover="alert/)
  assert.match(zone, /data-approval-id="appr&quot; onmouseover=&quot;alert\(1\)"/)
})

test('#96 真实 compositionstart/compositionend 延迟输入重建与选区恢复，结束后补一次渲染', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = { ...briefCard, cardId: 'card-ime-detail', lane: 'needs_confirm' }
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    const textarea = runtime.makeTextArea('decision-text-142', {
      value: '组合中的草稿',
      selectionStart: 3,
      selectionEnd: 5,
      dataset: { role: 'decision-text', formKey: 'item:142', q: '0' },
    })
    runtime.elements.set('decision-text-142', textarea)
    runtime.document.activeElement = textarea
    textarea.focusCalls = 0
    textarea.selectionSetCalls = 0

    triggerDocumentEvent(runtime, 'compositionstart', { target: textarea })
    assert.equal(textarea.dataset.composing, '1')
    detail.downstreamOpen = true
    const rootHtmlBefore = runtime.document.getElementById('view-root').innerHTML
    api.renderDetailMain({ preserveScroll: true })
    assert.equal(runtime.document.getElementById('view-root').innerHTML, rootHtmlBefore)
    assert.equal(textarea.focusCalls, 0)
    assert.equal(textarea.selectionSetCalls, 0)
    assert.equal(textarea.selectionStart, 3)
    assert.equal(textarea.selectionEnd, 5)

    triggerDocumentEvent(runtime, 'compositionend', { target: textarea })
    const rootHtmlAfter = runtime.document.getElementById('view-root').innerHTML
    assert.notEqual(rootHtmlAfter, rootHtmlBefore)
    assert.match(rootHtmlAfter, /data-action="toggle-downstream" aria-expanded="true"/)
    assert.equal(textarea.dataset.composing, undefined)
    assert.ok(textarea.focusCalls >= 1)
    assert.ok(textarea.selectionSetCalls >= 1)
    assert.equal(textarea.value, '组合中的草稿')
    assert.equal(textarea.selectionStart, 3)
    assert.equal(textarea.selectionEnd, 5)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    runtime.fetchHandlers.push(
      runtime.jsonResponse({ chatId: 'chat-brief', closed: false, entries: [] }),
    )
    api.showBotChat('card-brief', 'chat-brief', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const input = runtime.makeInput('followup-input', {
      value: '追问组合中',
      selectionStart: 2,
      selectionEnd: 4,
    })
    runtime.elements.set('followup-input', input)
    runtime.document.activeElement = input
    input.focusCalls = 0
    input.selectionSetCalls = 0
    const footer = runtime.document.getElementById('detail-footer')
    triggerDocumentEvent(runtime, 'compositionstart', { target: input })
    assert.equal(input.dataset.composing, '1')
    api.state.chat.botName = '新 Bot'
    footer.dataset.signature = 'stale'
    const footerHtmlBefore = footer.innerHTML
    api.renderFooter()
    assert.equal(footer.innerHTML, footerHtmlBefore)
    assert.equal(input.focusCalls, 0)
    assert.equal(input.selectionSetCalls, 0)

    triggerDocumentEvent(runtime, 'compositionend', { target: input })
    assert.notEqual(footer.innerHTML, footerHtmlBefore)
    assert.match(footer.innerHTML, /新 Bot/)
    assert.equal(input.dataset.composing, undefined)
    assert.ok(input.focusCalls >= 1)
    assert.ok(input.selectionSetCalls >= 1)
    assert.equal(input.value, '追问组合中')
    assert.equal(input.selectionStart, 2)
    assert.equal(input.selectionEnd, 4)
  }
})

test('#96 chatDrafts 超过上限 24 时优先淘汰空草稿，无空草稿才淘汰最旧', () => {
  const runtime = appRuntime()
  const { api } = runtime
  api.state.chatDrafts = new Map()
  api.state.chatDraftVersions = new Map()
  api.state.chatDraftSeq = 0
  api.state.view = 'chat'
  api.state.chat = {
    chatId: 'chat-empty',
    followupText: '',
    followupNow: false,
    messages: { loading: false, loaded: true, error: null, data: null },
  }
  const input = runtime.makeInput('followup-input', { value: '   ' })
  runtime.elements.set('followup-input', input)
  api.handleInput({ target: input })
  assert.deepEqual(api.state.chatDrafts.get('chat-empty'), { text: '   ', now: false })
  for (let i = 1; i <= 24; i += 1) {
    api.saveChatDraft(`chat-${i}`, { text: `草稿${i}`, now: false })
  }
  assert.equal(api.state.chatDrafts.size, 24)
  assert.equal(api.state.chatDrafts.has('chat-empty'), false)
  for (let i = 1; i <= 24; i += 1) {
    assert.equal(api.state.chatDrafts.has(`chat-${i}`), true)
  }

  api.state.chatDrafts = new Map()
  api.state.chatDraftVersions = new Map()
  api.state.chatDraftSeq = 0
  for (let i = 1; i <= 25; i += 1) {
    api.saveChatDraft(`chat-${i}`, { text: `草稿${i}`, now: false })
  }
  assert.equal(api.state.chatDrafts.size, 24)
  assert.equal(api.state.chatDrafts.has('chat-1'), false)
  assert.equal(api.state.chatDrafts.has('chat-2'), true)
  assert.equal(api.state.chatDrafts.has('chat-25'), true)
})

test('#96 renderDecisionZone IME 组合期间延迟局部重绘，结束后补绘；非组合重绘保留焦点/选区与滚动', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = { ...briefCard, cardId: 'card-ime-decision', lane: 'needs_confirm' }
  setup(runtime, { card, decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  const zone = runtime.document.getElementById('decision-zone')
  const scroller = runtime.document.getElementById('detail-scroll')
  const parseTextareaFromHtml = (html: string) => {
    const match = html.match(/<textarea\b[^>]*data-role="decision-text"[^>]*>/)
    assert.ok(match, 'decision zone renders a real decision textarea')
    const tag = match[0]
    const dataset: Record<string, string> = {}
    for (const attr of tag.matchAll(/\bdata-([a-z0-9-]+)="([^"]*)"/g)) {
      const key = attr[1]!.replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase())
      dataset[key] = attr[2]!
    }
    return runtime.makeTextArea('', {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      dataset,
    })
  }
  let zoneHtml = zone.innerHTML
  let currentTextarea: any = null
  Object.defineProperty(zone, 'innerHTML', {
    configurable: true,
    get() {
      return zoneHtml
    },
    set(value: unknown) {
      zoneHtml = String(value)
      currentTextarea = zoneHtml.includes('data-role="decision-text"')
        ? parseTextareaFromHtml(zoneHtml)
        : null
      scroller.scrollTop = 0
    },
  })
  const expectedSelector = '[data-role="decision-text"][data-form-key="item:142"][data-q="0"]'
  const queriedSelectors: string[] = []
  const documentAny = runtime.document as any
  const originalQuerySelector = documentAny.querySelector
  documentAny.querySelector = (selector: string) => {
    queriedSelectors.push(selector)
    if (selector === expectedSelector) return currentTextarea
    return typeof originalQuerySelector === 'function'
      ? originalQuerySelector.call(runtime.document, selector)
      : null
  }
  api.renderDecisionZone()
  const textarea = currentTextarea
  assert.ok(textarea)
  assert.equal(textarea.id, '')
  assert.equal(textarea.tagName, 'TEXTAREA')
  assert.equal(textarea.dataset.role, 'decision-text')
  assert.equal(textarea.dataset.formKey, 'item:142')
  assert.equal(textarea.dataset.itemNumber, '142')
  assert.equal(textarea.dataset.q, '0')
  textarea.value = '组合中的决定'
  textarea.selectionStart = 2
  textarea.selectionEnd = 4
  runtime.document.activeElement = textarea
  scroller.scrollTop = 333
  textarea.focusCalls = 0
  textarea.selectionSetCalls = 0
  const zoneBefore = zone.innerHTML

  triggerDocumentEvent(runtime, 'compositionstart', { target: textarea })
  assert.equal(textarea.dataset.composing, '1')
  api.selectOption('item:142', 0, 1, false)
  assert.deepEqual(api.state.detail.decision.selections['item:142:0'], [1])
  assert.equal(zone.innerHTML, zoneBefore)
  assert.equal(currentTextarea, textarea)
  assert.equal(textarea.focusCalls, 0)
  assert.equal(textarea.selectionSetCalls, 0)
  assert.equal(textarea.selectionStart, 2)
  assert.equal(textarea.selectionEnd, 4)
  assert.equal(scroller.scrollTop, 333)

  triggerDocumentEvent(runtime, 'compositionend', { target: textarea })
  const zoneAfter = zone.innerHTML
  assert.notEqual(zoneAfter, zoneBefore)
  assert.match(zoneAfter, /data-form-key="item:142"/)
  assert.match(zoneAfter, /data-opt="1"[^>]*aria-checked="true"/)
  assert.equal(textarea.dataset.composing, undefined)
  const textareaAfter = currentTextarea
  assert.notEqual(textareaAfter, textarea)
  assert.equal(textarea.focusCalls, 0)
  assert.ok(textareaAfter.focusCalls >= 1)
  assert.ok(textareaAfter.selectionSetCalls >= 1)
  assert.equal(textareaAfter.value, '组合中的决定')
  assert.equal(textareaAfter.selectionStart, 2)
  assert.equal(textareaAfter.selectionEnd, 4)
  assert.equal(runtime.document.activeElement, textareaAfter)
  assert.ok(queriedSelectors.includes(expectedSelector))
  assert.equal(scroller.scrollTop, 333)

  textareaAfter.focusCalls = 0
  textareaAfter.selectionSetCalls = 0
  textareaAfter.value = '普通输入'
  textareaAfter.selectionStart = 1
  textareaAfter.selectionEnd = 3
  runtime.document.activeElement = textareaAfter
  scroller.scrollTop = 333
  api.selectOption('item:142', 0, 0, false)
  const zoneAfterNormal = zone.innerHTML
  assert.notEqual(zoneAfterNormal, zoneAfter)
  assert.match(zoneAfterNormal, /data-opt="0"[^>]*aria-checked="true"/)
  const textareaNormal = currentTextarea
  assert.notEqual(textareaNormal, textareaAfter)
  assert.equal(textareaAfter.focusCalls, 0)
  assert.ok(textareaNormal.focusCalls >= 1)
  assert.ok(textareaNormal.selectionSetCalls >= 1)
  assert.equal(textareaNormal.value, '普通输入')
  assert.equal(textareaNormal.selectionStart, 1)
  assert.equal(textareaNormal.selectionEnd, 3)
  assert.equal(runtime.document.activeElement, textareaNormal)
  assert.equal(scroller.scrollTop, 333)
})

test('#96 心跳静默刷新 brief 保留 earlier 分页、展开状态与阅读位置；显式刷新才重置', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = setup(runtime, { decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: true,
        windowLimited: true,
        latestBurst: [{ role: 'assistant', markdown: '初始说明', index: 1 }],
      }),
    ),
  )
  await api.loadOrchestratorBrief()
  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: true,
        windowLimited: true,
        earlierCursor: '5:abcd1234',
        earlierEntries: [
          { role: 'user', markdown: '更早五', index: 5 },
          { role: 'assistant', markdown: '更早六', index: 6 },
        ],
      }),
    ),
  )
  clickAction(runtime, 'toggle-orchestrator-earlier')
  await flush()
  const brief = detail.orchestratorBrief
  assert.equal(brief.earlierOpen, true)
  assert.equal(brief.earlierCursor, '5:abcd1234')
  assert.equal(brief.hasMoreEarlier, true)
  assert.equal(brief.windowLimited, true)
  const earlierEntriesBefore = JSON.stringify(brief.earlierEntries)
  const bodyBefore = runtime.document.getElementById('orchestrator-brief-body')
  bodyBefore.scrollTop = 140
  const detailScroller = runtime.document.getElementById('detail-scroll')
  detailScroller.scrollTop = 260

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: false,
        windowLimited: false,
        latestBurst: [{ role: 'assistant', markdown: '静默刷新说明', index: 2 }],
        earlierEntries: [{ role: 'user', markdown: '不应重置', index: 1 }],
      }),
    ),
  )
  await api.loadOrchestratorBrief({ silent: true })
  assert.equal(brief.earlierOpen, true)
  assert.equal(brief.earlierCursor, '5:abcd1234')
  assert.equal(brief.hasMoreEarlier, true)
  assert.equal(brief.windowLimited, true)
  assert.equal(JSON.stringify(brief.earlierEntries), earlierEntriesBefore)
  const html = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(html, /静默刷新说明/)
  assert.match(html, /更早五/)
  assert.match(html, /收起更早对话/)
  assert.doesNotMatch(html, /不应重置/)
  assert.equal(runtime.document.getElementById('orchestrator-brief-body').scrollTop, 140)
  assert.equal(runtime.document.getElementById('detail-scroll').scrollTop, 260)

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({
        hasMoreEarlier: false,
        windowLimited: false,
        latestBurst: [{ role: 'assistant', markdown: '显式刷新说明', index: 3 }],
      }),
    ),
  )
  await api.loadOrchestratorBrief()
  assert.equal(brief.earlierOpen, false)
  assert.deepEqual(brief.earlierEntries, [])
  assert.equal(brief.earlierCursor, null)
  assert.equal(brief.hasMoreEarlier, false)
  assert.equal(brief.windowLimited, false)
})

test('#96 sendChatFollowup A→B→A 未编辑旧回调清空新 A 并 1.2s 补拉；途中新编辑仍保留', async () => {
  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    const sendDeferred = runtime.deferred()
    pushFetchRoute(
      runtime,
      (url, init: any) => {
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (url.includes('/api/chat/chat-a/send') && method === 'POST') return sendDeferred.promise
        if (url.includes('/api/chat/chat-a/messages') && method === 'GET') {
          return runtime.jsonResponse({ chatId: 'chat-a', closed: false, entries: [] })
        }
        if (url.includes('/api/chat/chat-b/messages') && method === 'GET') {
          return runtime.jsonResponse({ chatId: 'chat-b', closed: false, entries: [] })
        }
        throw new Error(`unexpected fetch ${method} ${url}`)
      },
      40,
    )
    api.showBotChat('card-brief', 'chat-a', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const oldChat = api.state.chat
    const inputA = runtime.makeInput('followup-input', { value: 'A 发送内容' })
    runtime.elements.set('followup-input', inputA)
    api.handleInput({ target: inputA })
    const nowA = runtime.makeInput('followup-now', { checked: true })
    runtime.elements.set('followup-now', nowA)
    api.handleChange({ target: nowA })
    assert.equal(api.state.chat.followupNow, true)
    const sendPromise = api.sendChatFollowup()
    assert.equal(api.state.chat.sending, true)

    api.showBotChat('card-brief', 'chat-b', '编排主对话', 'bot-orc', { push: false })
    await flush()
    api.showBotChat('card-brief', 'chat-a', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const newChatA = api.state.chat
    assert.notEqual(newChatA, oldChat)
    assert.equal(newChatA.chatId, 'chat-a')
    assert.equal(newChatA.followupText, 'A 发送内容')
    assert.equal(newChatA.followupNow, true)
    const inputA2 = runtime.makeInput('followup-input', { value: 'A 发送内容' })
    runtime.elements.set('followup-input', inputA2)
    const countMessages = (chatId: string) =>
      runtime.fetchCalls.filter((call) => call.url.includes(`/api/chat/${chatId}/messages`)).length
    assert.equal(countMessages('chat-a'), 2)

    sendDeferred.resolve(runtime.jsonResponse({ ok: true, requestId: 'req-a', delivery: 'sent' }))
    await sendPromise
    await flush()
    assert.equal(api.state.chat, newChatA)
    assert.equal(newChatA.followupText, '')
    assert.equal(newChatA.followupNow, false)
    assert.equal(inputA2.value, '')
    assert.equal(api.state.chatDrafts.has('chat-a'), false)
    assert.equal(oldChat.followupText, '')
    assert.equal(oldChat.followupNow, false)
    assert.equal(oldChat.sending, false)
    assert.equal(countMessages('chat-a'), 3)

    const chatScroller = runtime.document.getElementById('chat-scroll')
    chatScroller.scrollTop = 0
    chatScroller.scrollHeight = 480
    runtime.runPendingTimers()
    await flush()
    assert.equal(countMessages('chat-a'), 4)
    assert.equal(chatScroller.scrollTop, 480)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    const sendDeferred = runtime.deferred()
    pushFetchRoute(
      runtime,
      (url, init: any) => {
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (url.includes('/api/chat/chat-a/send') && method === 'POST') return sendDeferred.promise
        if (url.includes('/api/chat/chat-a/messages') && method === 'GET') {
          return runtime.jsonResponse({ chatId: 'chat-a', closed: false, entries: [] })
        }
        if (url.includes('/api/chat/chat-b/messages') && method === 'GET') {
          return runtime.jsonResponse({ chatId: 'chat-b', closed: false, entries: [] })
        }
        throw new Error(`unexpected fetch ${method} ${url}`)
      },
      40,
    )
    api.showBotChat('card-brief', 'chat-a', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const oldChat = api.state.chat
    const inputA = runtime.makeInput('followup-input', { value: 'A 原内容' })
    runtime.elements.set('followup-input', inputA)
    api.handleInput({ target: inputA })
    const nowA = runtime.makeInput('followup-now', { checked: true })
    runtime.elements.set('followup-now', nowA)
    api.handleChange({ target: nowA })
    const sendPromise = api.sendChatFollowup()

    api.showBotChat('card-brief', 'chat-b', '编排主对话', 'bot-orc', { push: false })
    await flush()
    api.showBotChat('card-brief', 'chat-a', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const newChatA = api.state.chat
    assert.notEqual(newChatA, oldChat)
    const inputA2 = runtime.makeInput('followup-input', { value: 'A 原内容' })
    runtime.elements.set('followup-input', inputA2)
    inputA2.value = 'A 新草稿'
    api.handleInput({ target: inputA2 })
    assert.equal(newChatA.followupText, 'A 新草稿')
    assert.equal(newChatA.followupNow, true)
    assert.equal(api.state.chatDrafts.get('chat-a').text, 'A 新草稿')
    const countMessages = () =>
      runtime.fetchCalls.filter((call) => call.url.includes('/api/chat/chat-a/messages')).length
    const messagesBefore = countMessages()
    const chatScroller = runtime.document.getElementById('chat-scroll')
    chatScroller.scrollTop = 66

    sendDeferred.resolve(runtime.jsonResponse({ ok: true, requestId: 'req-a2', delivery: 'sent' }))
    await sendPromise
    await flush()
    assert.equal(newChatA.followupText, 'A 新草稿')
    assert.equal(newChatA.followupNow, true)
    assert.equal(inputA2.value, 'A 新草稿')
    assert.equal(api.state.chatDrafts.get('chat-a').text, 'A 新草稿')
    assert.equal(api.state.chatDrafts.get('chat-a').now, true)
    assert.equal(countMessages(), messagesBefore)

    runtime.runPendingTimers()
    await flush()
    assert.equal(countMessages(), messagesBefore + 1)
    assert.equal(chatScroller.scrollTop, 66)
  }
})

test('#96 态 A 审批拒绝区 closed/disconnected 禁用并早退；候选/重连/拒绝成功失败均清缓存并重拉 approval', async () => {
  const approvalCard = (cardId: string, dispatchId: string, title = '审批任务') => ({
    ...briefCard,
    cardId,
    lane: 'needs_confirm',
    confirmSummary: '',
    participants: [
      {
        chatId: `${cardId}-chat`,
        botName: '下游 Bot',
        status: 'working',
        isDelivered: false,
        directActiveWorkers: [
          { dispatchId, title, state: 'waiting', ownerBotName: '下游 Bot' },
        ],
      },
    ],
  })

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = approvalCard('card-approval-closed', 'ctx-approval-closed')
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()], true) })
    detail.approvals.entries.set('ctx-approval-closed', {
      dispatchId: 'ctx-approval-closed',
      title: '审批任务',
      state: 'waiting',
      approvalId: 'appr-closed',
      loading: false,
      loaded: true,
      error: null,
    })
    api.renderDecisionZone()
    await flush()
    assert.equal(
      runtime.fetchCalls.some((call) => call.url.includes('/api/worker/ctx-approval-closed/approval')),
      false,
    )
    const zone = runtime.document.getElementById('needs-approval-zone').innerHTML
    assert.match(zone, /data-action="deny-approval"[^>]*disabled/)
    clickAction(runtime, 'deny-approval', {
      approvalId: 'appr-closed',
      dispatchId: 'ctx-approval-closed',
      workerTitle: '审批任务',
    })
    assert.equal(api.state.modal, null)
    assert.match(runtime.document.getElementById('toast-root').innerHTML, /该会话已关闭，仅支持查看历史/)
    assert.equal(runtime.fetchCalls.some((call) => call.url.includes('/deny')), false)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = approvalCard('card-approval-offline', 'ctx-approval-offline')
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    detail.approvals.entries.set('ctx-approval-offline', {
      dispatchId: 'ctx-approval-offline',
      title: '审批任务',
      state: 'waiting',
      approvalId: 'appr-offline',
      loading: false,
      loaded: true,
      error: null,
    })
    api.state.disconnected = true
    api.renderDecisionZone()
    await flush()
    assert.equal(
      runtime.fetchCalls.some((call) => call.url.includes('/api/worker/ctx-approval-offline/approval')),
      false,
    )
    const zone = runtime.document.getElementById('needs-approval-zone').innerHTML
    assert.match(zone, /data-action="deny-approval"[^>]*disabled/)
    clickAction(runtime, 'deny-approval', {
      approvalId: 'appr-offline',
      dispatchId: 'ctx-approval-offline',
      workerTitle: '审批任务',
    })
    assert.equal(api.state.modal, null)
    assert.match(runtime.document.getElementById('toast-root').innerHTML, /与电脑 Orca 连接中断，正在重连/)
    assert.equal(runtime.fetchCalls.some((call) => call.url.includes('/deny')), false)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = approvalCard('card-approval-candidate', 'ctx-approval-candidate', '旧审批标题')
    let approvalGets = 0
    pushFetchRoute(runtime, (url, init: any) => {
      const method = String((init && init.method) || 'GET').toUpperCase()
      if (url.includes('/api/worker/ctx-approval-candidate/approval') && method === 'GET') {
        approvalGets += 1
        return runtime.jsonResponse({
          ok: true,
          dispatchId: 'ctx-approval-candidate',
          approvalId: `appr-${approvalGets}`,
        })
      }
      if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
      throw new Error(`unexpected fetch ${method} ${url}`)
    })
    setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    await flush()
    await flush()
    assert.equal(approvalGets, 1)
    let zone = runtime.document.getElementById('needs-approval-zone').innerHTML
    assert.match(zone, /data-approval-id="appr-1"/)
    assert.match(zone, /旧审批标题/)

    card.participants[0].directActiveWorkers[0].title = '新审批标题'
    api.renderDetailMain({ preserveScroll: false })
    await flush()
    await flush()
    assert.equal(approvalGets, 2)
    zone = runtime.document.getElementById('needs-approval-zone').innerHTML
    assert.match(zone, /data-approval-id="appr-2"/)
    assert.match(zone, /新审批标题/)
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = approvalCard('card-approval-reconnect', 'ctx-approval-reconnect')
    let approvalGets = 0
    pushFetchRoute(runtime, (url, init: any) => {
      const method = String((init && init.method) || 'GET').toUpperCase()
      if (url.includes('/api/worker/ctx-approval-reconnect/approval') && method === 'GET') {
        approvalGets += 1
        return runtime.jsonResponse({
          ok: true,
          dispatchId: 'ctx-approval-reconnect',
          approvalId: `appr-${approvalGets}`,
        })
      }
      if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
      throw new Error(`unexpected fetch ${method} ${url}`)
    })
    setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    await flush()
    await flush()
    assert.equal(approvalGets, 1)
    assert.match(
      runtime.document.getElementById('needs-approval-zone').innerHTML,
      /data-approval-id="appr-1"/,
    )

    api.enterDisconnected()
    assert.equal(api.state.disconnected, true)
    api.exitDisconnected()
    await flush()
    await flush()
    assert.equal(api.state.disconnected, false)
    assert.equal(approvalGets, 2)
    assert.match(
      runtime.document.getElementById('needs-approval-zone').innerHTML,
      /data-approval-id="appr-2"/,
    )
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = approvalCard('card-approval-deny-ok', 'ctx-approval-deny-ok')
    let approvalGets = 0
    const denyBodies: any[] = []
    pushFetchRoute(runtime, (url, init: any) => {
      const method = String((init && init.method) || 'GET').toUpperCase()
      if (url.includes('/api/worker/ctx-approval-deny-ok/approval') && method === 'GET') {
        approvalGets += 1
        return runtime.jsonResponse({
          ok: true,
          dispatchId: 'ctx-approval-deny-ok',
          approvalId: `appr-${approvalGets}`,
        })
      }
      if (url.includes('/api/worker/ctx-approval-deny-ok/deny') && method === 'POST') {
        denyBodies.push(init && init.body ? JSON.parse(String(init.body)) : null)
        return runtime.jsonResponse({
          ok: true,
          message: '已拒绝本次权限请求并带原因续跑，Worker 未停止',
        })
      }
      if (url.includes('/api/chat/chat-brief/decision')) {
        return runtime.jsonResponse(decisionData([decisionItem()]))
      }
      if (url.includes('/api/snapshot')) return runtime.jsonResponse({ cards: [card], todos: [] })
      if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
      throw new Error(`unexpected fetch ${method} ${url}`)
    }, 60)
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    await flush()
    await flush()
    assert.equal(approvalGets, 1)
    clickAction(runtime, 'deny-approval', {
      approvalId: 'appr-1',
      dispatchId: 'ctx-approval-deny-ok',
      workerTitle: '审批任务',
    })
    assert.equal(api.state.modal && api.state.modal.variant, 'deny')
    api.state.modal.reason = '仅拒绝本次'
    await api.runConfirm()
    await flush()
    await flush()
    assert.equal(denyBodies.length, 1)
    assert.deepEqual(denyBodies[0], {
      approvalId: 'appr-1',
      dispatchId: 'ctx-approval-deny-ok',
      reason: '仅拒绝本次',
    })
    assert.equal(api.state.modal, null)
    assert.equal(approvalGets, 2)
    const entry = detail.approvals.entries.get('ctx-approval-deny-ok')
    assert.ok(entry)
    assert.equal(entry.approvalId, 'appr-2')
    assert.match(
      runtime.document.getElementById('needs-approval-zone').innerHTML,
      /data-approval-id="appr-2"/,
    )
  }

  {
    const runtime = appRuntime()
    const { api } = runtime
    const card = approvalCard('card-approval-deny-fail', 'ctx-approval-deny-fail')
    let approvalGets = 0
    let denyCalls = 0
    pushFetchRoute(runtime, (url, init: any) => {
      const method = String((init && init.method) || 'GET').toUpperCase()
      if (url.includes('/api/worker/ctx-approval-deny-fail/approval') && method === 'GET') {
        approvalGets += 1
        return runtime.jsonResponse({
          ok: true,
          dispatchId: 'ctx-approval-deny-fail',
          approvalId: `appr-${approvalGets}`,
        })
      }
      if (url.includes('/api/worker/ctx-approval-deny-fail/deny') && method === 'POST') {
        denyCalls += 1
        return runtime.jsonResponse({ error: 'deny_failed', message: '拒绝失败：审批已失效' }, 500)
      }
      if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
      throw new Error(`unexpected fetch ${method} ${url}`)
    })
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    await flush()
    await flush()
    assert.equal(approvalGets, 1)
    clickAction(runtime, 'deny-approval', {
      approvalId: 'appr-1',
      dispatchId: 'ctx-approval-deny-fail',
      workerTitle: '审批任务',
    })
    api.state.modal.reason = '拒绝原因'
    await api.runConfirm()
    await flush()
    await flush()
    assert.equal(denyCalls, 1)
    assert.equal(approvalGets, 2)
    assert.ok(api.state.modal)
    assert.match(api.state.modal.error, /拒绝失败：审批已失效/)
    const entry = detail.approvals.entries.get('ctx-approval-deny-fail')
    assert.ok(entry)
    assert.equal(entry.approvalId, 'appr-2')
    assert.match(
      runtime.document.getElementById('needs-approval-zone').innerHTML,
      /data-approval-id="appr-2"/,
    )
  }
})

test('#96 审批拒绝弹窗提交前 fail-closed：closed/断连/切换 card-chat/approvalId 变更均不发 POST 并刷新缓存', async () => {
  const staleMessage = '会话状态或审批项已变更，请关闭弹窗后重试'
  const makeDenyCard = (cardId: string, dispatchId: string) => ({
    ...briefCard,
    cardId,
    lane: 'needs_confirm',
    confirmSummary: '',
    participants: [
      {
        chatId: `${cardId}-chat`,
        botName: '下游 Bot',
        status: 'working',
        isDelivered: false,
        directActiveWorkers: [
          { dispatchId, title: '审批任务', state: 'waiting', ownerBotName: '下游 Bot' },
        ],
      },
    ],
  })
  const setupDeny = async (cardId: string, dispatchId: string) => {
    const runtime = appRuntime()
    const { api } = runtime
    const card = makeDenyCard(cardId, dispatchId)
    let approvalGets = 0
    pushFetchRoute(
      runtime,
      (url, init: any) => {
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (url.includes(`/api/worker/${dispatchId}/approval`) && method === 'GET') {
          approvalGets += 1
          return runtime.jsonResponse({
            ok: true,
            dispatchId,
            approvalId: `appr-${approvalGets}`,
          })
        }
        if (url.includes('source=orchestrator')) return runtime.jsonResponse(briefPayload())
        if (url.includes('/needs-you-context')) {
          return runtime.jsonResponse({ source: 'downstream', entries: [] })
        }
        if (url.includes('/api/chat/chat-brief/decision')) {
          return runtime.jsonResponse(decisionData([decisionItem()]))
        }
        if (url.includes('/api/snapshot')) return runtime.jsonResponse({ cards: [card], todos: [] })
        throw new Error(`unexpected fetch ${method} ${url}`)
      },
      40,
    )
    const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
    api.renderDetailMain({ preserveScroll: false })
    await flush()
    await flush()
    const openModal = () => {
      clickAction(runtime, 'deny-approval', {
        approvalId: 'appr-1',
        dispatchId,
        workerTitle: '审批任务',
      })
      assert.equal(api.state.modal && api.state.modal.variant, 'deny')
      api.state.modal.reason = '仅拒绝本次'
    }
    const denyPosts = () =>
      runtime.fetchCalls.filter((call) => call.method === 'POST' && call.url.includes('/deny')).length
    return {
      runtime,
      api,
      card,
      detail,
      dispatchId,
      openModal,
      denyPosts,
      approvalGets: () => approvalGets,
    }
  }
  const assertStale = (s: Awaited<ReturnType<typeof setupDeny>>) => {
    assert.equal(s.denyPosts(), 0)
    assert.ok(s.api.state.modal)
    assert.equal(s.api.state.modal.error, staleMessage)
    assert.match(s.runtime.document.getElementById('toast-root').innerHTML, /会话状态或审批项已变更/)
    assert.match(s.runtime.document.getElementById('modal-root').innerHTML, /会话状态或审批项已变更/)
  }

  {
    const s = await setupDeny('card-deny-closed', 'ctx-deny-closed')
    s.openModal()
    s.detail.decision.data.closed = true
    await s.api.runConfirm()
    await flush()
    assertStale(s)
    assert.equal(s.detail.approvals.entries.size, 0)
    assert.equal(s.approvalGets(), 1)
  }

  {
    const s = await setupDeny('card-deny-offline', 'ctx-deny-offline')
    s.openModal()
    s.api.state.disconnected = true
    await s.api.runConfirm()
    await flush()
    assertStale(s)
    assert.equal(s.detail.approvals.entries.size, 0)
    assert.equal(s.approvalGets(), 1)
  }

  {
    const s = await setupDeny('card-deny-card-switch', 'ctx-deny-card-switch')
    s.openModal()
    s.api.state.snapshot.cards.push({
      ...briefCard,
      cardId: 'card-deny-other',
      lane: 'in_progress',
      title: '另一张任务卡',
      confirmSummary: '',
      participants: [],
    })
    s.api.showDetail('card-deny-other', { push: false })
    await flush()
    await flush()
    assert.equal(s.api.state.openCardId, 'card-deny-other')
    await s.api.runConfirm()
    await flush()
    assertStale(s)
  }

  {
    const s = await setupDeny('card-deny-chat-switch', 'ctx-deny-chat-switch')
    s.openModal()
    s.detail.chatId = 'chat-switched'
    await s.api.runConfirm()
    await flush()
    await flush()
    assertStale(s)
    assert.equal(s.approvalGets(), 2)
    const refreshed = s.detail.approvals.entries.get(s.dispatchId)
    assert.ok(refreshed)
    assert.equal(refreshed.approvalId, 'appr-2')
  }

  const approvalMutations: { name: string; mutate: (s: Awaited<ReturnType<typeof setupDeny>>) => void }[] = [
    {
      name: 'approvalId 变更为 appr-2',
      mutate: (s) => {
        const entry = s.detail.approvals.entries.get(s.dispatchId)
        assert.ok(entry)
        entry.approvalId = 'appr-2'
      },
    },
    {
      name: 'approvalId 变更为空',
      mutate: (s) => {
        const entry = s.detail.approvals.entries.get(s.dispatchId)
        assert.ok(entry)
        entry.approvalId = ''
      },
    },
    {
      name: '审批缓存项报错',
      mutate: (s) => {
        const entry = s.detail.approvals.entries.get(s.dispatchId)
        assert.ok(entry)
        entry.error = '读取权限请求失败'
      },
    },
  ]
  for (const [index, variant] of approvalMutations.entries()) {
    const s = await setupDeny(`card-deny-approval-${index}`, `ctx-deny-approval-${index}`)
    s.openModal()
    variant.mutate(s)
    await s.api.runConfirm()
    await flush()
    await flush()
    assertStale(s)
    assert.equal(s.approvalGets(), 2, `${variant.name} refetches approval cache`)
    const refreshed = s.detail.approvals.entries.get(s.dispatchId)
    assert.ok(refreshed)
    assert.equal(refreshed.approvalId, 'appr-2')
  }
})

test('#96 1.2s 补拉回调重查草稿/焦点/阅读位置，避免滚底；安全条件正常 autoScroll', async () => {
  const runRefreshCase = async (
    arrangeBeforeTimer: (ctx: {
      runtime: Runtime
      api: Record<string, any>
      input: any
      scroller: any
    }) => void,
  ) => {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    pushFetchRoute(
      runtime,
      (url, init: any) => {
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (url.includes('/api/chat/chat-refresh/send') && method === 'POST') {
          return runtime.jsonResponse({ ok: true, requestId: 'req-refresh', delivery: 'sent' })
        }
        if (url.includes('/api/chat/chat-refresh/messages') && method === 'GET') {
          return runtime.jsonResponse({ chatId: 'chat-refresh', closed: false, entries: [] })
        }
        throw new Error(`unexpected fetch ${method} ${url}`)
      },
      30,
    )
    api.showBotChat('card-brief', 'chat-refresh', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const input = runtime.makeInput('followup-input', { value: '首条消息' })
    runtime.elements.set('followup-input', input)
    api.handleInput({ target: input })
    await api.sendChatFollowup()
    await flush()
    const countMessages = () =>
      runtime.fetchCalls.filter((call) => call.url.includes('/api/chat/chat-refresh/messages')).length
    assert.equal(countMessages(), 2)
    const scroller = runtime.document.getElementById('chat-scroll')
    scroller.scrollHeight = 1000
    scroller.clientHeight = 400
    arrangeBeforeTimer({ runtime, api, input, scroller })
    runtime.runPendingTimers()
    await flush()
    assert.equal(countMessages(), 3)
    return { runtime, api, input, scroller }
  }

  {
    const ctx = await runRefreshCase(({ runtime, api, input, scroller }) => {
      scroller.scrollTop = 0
      input.value = '途中新草稿'
      runtime.elements.set('followup-input', input)
      api.handleInput({ target: input })
    })
    assert.equal(ctx.scroller.scrollTop, 0)
    assert.equal(ctx.api.state.chatDrafts.get('chat-refresh').text, '途中新草稿')
  }

  {
    const ctx = await runRefreshCase(({ runtime, input, scroller }) => {
      scroller.scrollTop = 50
      input.value = ''
      runtime.elements.set('followup-input', input)
      runtime.document.activeElement = input
    })
    assert.equal(ctx.scroller.scrollTop, 50)
  }

  {
    const ctx = await runRefreshCase(({ runtime, input, scroller }) => {
      scroller.scrollTop = 100
      input.value = ''
      runtime.elements.set('followup-input', input)
      runtime.document.activeElement = null
    })
    assert.equal(ctx.scroller.scrollTop, 100)
  }

  {
    const ctx = await runRefreshCase(({ runtime, input, scroller }) => {
      scroller.scrollTop = 600
      input.value = ''
      runtime.elements.set('followup-input', input)
      runtime.document.activeElement = null
    })
    assert.equal(ctx.scroller.scrollTop, 1000)
  }
})

test('#96 R4 审批拒绝弹窗：同卡 liveCard.orchestratorChatId 变更时 fail-closed 不发 POST /deny', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = {
    ...briefCard,
    cardId: 'card-deny-live-chat',
    lane: 'needs_confirm',
    confirmSummary: '',
    orchestratorChatId: 'chat-brief',
    participants: [
      {
        chatId: 'chat-live',
        botName: '下游 Bot',
        status: 'working',
        isDelivered: false,
        directActiveWorkers: [
          { dispatchId: 'ctx-deny-live', title: '审批任务', state: 'waiting', ownerBotName: '下游 Bot' },
        ],
      },
    ],
  }
  let approvalGets = 0
  pushFetchRoute(runtime, (url, init: any) => {
    const method = String((init && init.method) || 'GET').toUpperCase()
    if (url.includes('/api/worker/ctx-deny-live/approval') && method === 'GET') {
      approvalGets += 1
      return runtime.jsonResponse({ ok: true, dispatchId: 'ctx-deny-live', approvalId: `appr-${approvalGets}` })
    }
    if (url.includes('/needs-you-context')) return runtime.jsonResponse({ source: 'downstream', entries: [] })
    if (method === 'POST' && url.includes('/deny')) return runtime.jsonResponse({ ok: true })
    throw new Error(`unexpected fetch ${method} ${url}`)
  })
  const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
  api.renderDetailMain({ preserveScroll: false })
  await flush()
  await flush()
  assert.equal(approvalGets, 1)
  clickAction(runtime, 'deny-approval', {
    approvalId: 'appr-1',
    dispatchId: 'ctx-deny-live',
    workerTitle: '审批任务',
  })
  assert.equal(api.state.modal && api.state.modal.variant, 'deny')
  api.state.modal.reason = '仅拒绝本次'
  card.orchestratorChatId = 'chat-renamed'
  await api.runConfirm()
  await flush()
  await flush()
  assert.equal(
    runtime.fetchCalls.filter((call) => call.method === 'POST' && call.url.includes('/deny')).length,
    0,
  )
  assert.equal(api.state.modal.error, '会话状态或审批项已变更，请关闭弹窗后重试')
  assert.match(runtime.document.getElementById('toast-root').innerHTML, /会话状态或审批项已变更/)
  assert.equal(approvalGets, 2)
  const entry = detail.approvals.entries.get('ctx-deny-live')
  assert.ok(entry)
  assert.equal(entry.approvalId, 'appr-2')
})

test('#96 R4 chat 审批确认在 closed 时 fail-closed，且空 dispatchId 失配仍刷新 chat 消息', async () => {
  const staleMessage = '会话状态或审批项已变更，请关闭弹窗后重试'
  const setupChatDeny = async () => {
    const runtime = appRuntime()
    const { api } = runtime
    api.state.snapshot = { cards: [briefCard], todos: [] }
    api.state.view = 'board'
    runtime.history.reset('/mobile/')
    let messagesGets = 0
    let denyPosts = 0
    pushFetchRoute(
      runtime,
      (url, init: any) => {
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (url.includes('/api/chat/chat-deny/messages') && method === 'GET') {
          messagesGets += 1
          return runtime.jsonResponse({
            chatId: 'chat-deny',
            closed: false,
            entries: [{ kind: 'approval', approvalId: 'appr-1', pending: true, text: '请求权限' }],
          })
        }
        if (method === 'POST' && url.includes('/deny')) {
          denyPosts += 1
          return runtime.jsonResponse({ ok: true })
        }
        throw new Error(`unexpected fetch ${method} ${url}`)
      },
      30,
    )
    api.showBotChat('card-brief', 'chat-deny', '编排主对话', 'bot-orc', { push: false })
    await flush()
    const openModal = () => {
      clickAction(runtime, 'deny-approval', { approvalId: 'appr-1' })
      assert.equal(api.state.modal && api.state.modal.variant, 'deny')
      assert.equal(api.state.modal.origin.dispatchId, '')
      api.state.modal.reason = '仅拒绝本次'
    }
    return { runtime, api, openModal, messagesGets: () => messagesGets, denyPosts: () => denyPosts }
  }

  for (const variant of ['chat-closed', 'messages-closed', 'empty-dispatch-mismatch'] as const) {
    const s = await setupChatDeny()
    s.openModal()
    if (variant === 'chat-closed') s.api.state.chat.closed = true
    else if (variant === 'messages-closed') s.api.state.chat.messages.data.closed = true
    else s.api.state.chat.messages.data.entries[0].approvalId = 'appr-2'
    await s.api.runConfirm()
    await flush()
    await flush()
    assert.equal(s.denyPosts(), 0, variant)
    assert.equal(s.api.state.modal.error, staleMessage, variant)
    assert.match(s.runtime.document.getElementById('toast-root').innerHTML, /会话状态或审批项已变更/)
    assert.equal(s.messagesGets(), 2, `${variant} refreshes chat messages`)
  }
})

test('#96 R4 1.2s 补拉 GET /messages 异步响应落地前新输入草稿并上滑不强制滚底', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  api.state.snapshot = { cards: [briefCard], todos: [] }
  api.state.view = 'board'
  runtime.history.reset('/mobile/')
  const deferredMessages = runtime.deferred()
  let messagesGets = 0
  pushFetchRoute(
    runtime,
    (url, init: any) => {
      const method = String((init && init.method) || 'GET').toUpperCase()
      if (url.includes('/api/chat/chat-async/send') && method === 'POST') {
        return runtime.jsonResponse({ ok: true, requestId: 'req-async', delivery: 'sent' })
      }
      if (url.includes('/api/chat/chat-async/messages') && method === 'GET') {
        messagesGets += 1
        if (messagesGets === 3) return deferredMessages.promise
        return runtime.jsonResponse({ chatId: 'chat-async', closed: false, entries: [] })
      }
      throw new Error(`unexpected fetch ${method} ${url}`)
    },
    30,
  )
  api.showBotChat('card-brief', 'chat-async', '编排主对话', 'bot-orc', { push: false })
  await flush()
  const input = runtime.makeInput('followup-input', { value: '首条消息' })
  runtime.elements.set('followup-input', input)
  api.handleInput({ target: input })
  await api.sendChatFollowup()
  await flush()
  assert.equal(messagesGets, 2)
  const scroller = runtime.document.getElementById('chat-scroll')
  scroller.scrollHeight = 1000
  scroller.clientHeight = 400
  input.value = ''
  runtime.elements.set('followup-input', input)
  runtime.document.activeElement = null
  scroller.scrollTop = 600
  runtime.runPendingTimers()
  await flush()
  assert.equal(messagesGets, 3)

  input.value = '响应前新草稿'
  runtime.elements.set('followup-input', input)
  api.handleInput({ target: input })
  scroller.scrollTop = 120
  deferredMessages.resolve(
    runtime.jsonResponse({
      chatId: 'chat-async',
      closed: false,
      entries: [{ kind: 'message', role: 'assistant', text: '新消息' }],
    }),
  )
  await flush()
  await flush()
  assert.equal(scroller.scrollTop, 120)
  assert.equal(api.state.chatDrafts.get('chat-async').text, '响应前新草稿')
})

test('#96 提交拍板后首拍轮询延迟 500ms（DECISION_WAIT_FIRST_POLL_MS），后续间隔 2000ms 且 32s 超时窗口不变', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = { ...briefCard, cardId: 'card-poll-timing', lane: 'needs_confirm' }
  const detail = setup(runtime, { card, decision: decisionData([decisionItem()]) })
  let decisionGets = 0
  pushFetchRoute(
    runtime,
    (url, init: any) => {
      const method = String((init && init.method) || 'GET').toUpperCase()
      if (url === '/api/chat/chat-brief/decision' && method === 'POST') {
        return runtime.jsonResponse({ ok: true, sent: 1, sentAt: Date.now(), requestId: 'req-poll' })
      }
      if (url === '/api/chat/chat-brief/decision' && method === 'GET') {
        decisionGets += 1
        return runtime.jsonResponse(decisionData([decisionItem()]))
      }
      throw new Error(`unexpected fetch ${method} ${url}`)
    },
    20,
  )
  assert.deepEqual(detail.decision.selections['item:142:0'], [0])
  await api.submitDecision()
  await flush()
  const dec = detail.decision
  assert.ok(dec.waitingByKey['item:142'])
  assert.equal(dec.waitingByKey['item:142'].timedOut, false)

  const initialTimers = runtime.pendingTimers()
  const firstPoll = initialTimers.find((timer) => timer.id === dec.pollFirstTimer)
  assert.ok(firstPoll, 'first poll timer is armed after submit')
  assert.equal(firstPoll.kind, 'timeout')
  assert.equal(firstPoll.delay, 500)
  const timeoutWindow = initialTimers.find((timer) => timer.id === dec.timeoutTimer)
  assert.ok(timeoutWindow, '32s timeout timer is armed after submit')
  assert.equal(timeoutWindow.kind, 'timeout')
  assert.ok(timeoutWindow.delay > 31000 && timeoutWindow.delay <= 32000)
  const initialInterval = initialTimers.find((timer) => timer.id === dec.pollTimer)
  assert.ok(initialInterval, 'poll interval is armed after submit')
  assert.equal(initialInterval.kind, 'interval')
  assert.equal(initialInterval.delay, 2000)

  const sentAt = dec.waitingByKey['item:142'].sentAt
  runtime.runTimer(firstPoll.id)
  await flush()
  await flush()
  assert.equal(decisionGets, 1)
  assert.equal(dec.pollFirstTimer, null)

  const afterFirstTimers = runtime.pendingTimers()
  assert.equal(afterFirstTimers.some((timer) => timer.id === firstPoll.id), false)
  assert.equal(afterFirstTimers.some((timer) => timer.kind === 'timeout' && timer.delay === 500), false)
  const nextInterval = afterFirstTimers.find((timer) => timer.id === dec.pollTimer)
  assert.ok(nextInterval, 'subsequent poll interval is re-armed after first poll')
  assert.equal(nextInterval.kind, 'interval')
  assert.equal(nextInterval.delay, 2000)
  const timeoutAfter = afterFirstTimers.find((timer) => timer.id === dec.timeoutTimer)
  assert.ok(timeoutAfter, 'timeout window remains armed after first poll')
  assert.equal(timeoutAfter.kind, 'timeout')
  assert.ok(timeoutAfter.delay > 30000 && timeoutAfter.delay <= 32000)
  assert.equal(dec.waitingByKey['item:142'].sentAt, sentAt)
  assert.equal(dec.waitingByKey['item:142'].timedOut, false)
})

test('#96 brief 先 502 错误、随后 decision 返回 closed:true 时总结卡片自动刷新出唯一只读横幅且重试仍可用', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const card = {
    ...briefCard,
    cardId: 'card-error-closed',
    lane: 'in_progress',
    participants: [
      { chatId: 'chat-downstream', botName: '下游 Bot', status: 'working', isDelivered: false },
    ],
  }
  const detail = setup(runtime, { card, decision: decisionData([]) })
  api.renderDetailMain({ preserveScroll: false })
  runtime.fetchHandlers.push(
    runtime.jsonResponse(decisionData([])),
    runtime.jsonResponse({ error: 'agent_read_failed', message: '读取编排会话失败' }, 502),
  )
  await api.loadDetailData()
  let zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(zone, /data-role="orchestrator-brief-error"/)
  assert.match(zone, /读取最新说明失败：读取编排会话失败/)
  assert.equal((zone.match(/data-role="orchestrator-brief-readonly"/g) || []).length, 0)

  runtime.fetchHandlers.push(runtime.jsonResponse(decisionData([], true)))
  await api.loadDecision()
  assert.equal(detail.decision.data.closed, true)
  zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.equal((zone.match(/data-role="orchestrator-brief-readonly"/g) || []).length, 1)
  assert.match(zone, /该会话已关闭，仅支持查看历史/)
  assert.match(zone, /data-role="orchestrator-brief-error"/)
  assert.match(zone, /读取最新说明失败：读取编排会话失败/)
  const retryButton = zone.match(/<button[^>]*data-action="retry-orchestrator-brief"[^>]*>/)
  assert.ok(retryButton, 'retry button stays rendered after the closed-state refresh')
  assert.doesNotMatch(retryButton[0], /\bdisabled\b/)

  runtime.fetchHandlers.push(
    runtime.jsonResponse(
      briefPayload({ closed: true, latestBurst: [{ role: 'assistant', markdown: '关闭后重试恢复的总结', index: 1 }] }),
    ),
  )
  const fetchesBeforeRetry = runtime.fetchCalls.length
  clickAction(runtime, 'retry-orchestrator-brief')
  await flush()
  assert.ok(runtime.fetchCalls.length > fetchesBeforeRetry)
  zone = runtime.document.getElementById('orchestrator-brief-zone').innerHTML
  assert.match(zone, /关闭后重试恢复的总结/)
  assert.match(zone, /data-role="orchestrator-brief-readonly"/)
  assert.equal((zone.match(/data-role="orchestrator-brief-readonly"/g) || []).length, 1)
  assert.doesNotMatch(zone, /data-role="orchestrator-brief-error"/)
})
