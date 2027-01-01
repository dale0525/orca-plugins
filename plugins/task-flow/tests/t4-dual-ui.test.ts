import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import {
  extractApprovalId,
  normalizeAgentReadEntries,
  normalizeApprovalId,
  parseApprovalDenyInput,
} from '../src/mobile-chat.ts'
import {
  createAnswerService,
  parseBatchInput,
  parseSharedAnswerInput,
} from '../src/answer-service.ts'
import {
  mountNeedsYouDrawer,
} from '../src/ui/drawer.ts'
import {
  FOCUSABLE_SELECTOR,
  dedupeActiveWorkers,
  trapFocusTargetElement,
} from '../src/ui/format.ts'

const root = new URL('../', import.meta.url)
const read = (relative: string): string => readFileSync(new URL(relative, root), 'utf8')
const editorSource = (): string => stripTypeScriptTypes(read('src/editor/editor.ts'), { mode: 'strip' })

async function ticks(n = 2): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function sliceBetween(source: string, startNeedle: string, endNeedle: string): string {
  const start = source.indexOf(startNeedle)
  const end = source.indexOf(endNeedle, start + startNeedle.length)
  assert.ok(start >= 0 && end > start, `must locate slice ${startNeedle}`)
  return source.slice(start, end)
}

function deferred<T = unknown>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mobilePureApi(): Record<string, any> {
  const source = read('src/mobile/app.js')
  const start = source.indexOf('pure helpers (unit-test seam)')
  const end = source.indexOf('end pure helpers')
  assert.ok(start >= 0 && end > start, 'mobile pure helper markers must exist')
  const slice = source.slice(source.indexOf('\n', start) + 1, source.lastIndexOf('\n', end))
  return new Function(
    `${slice}\nreturn { workerApprovalIdModel, workerApprovalNeedsFetchModel, choicesConflictNoticeModel }`,
  )()
}

test('T4 approval ids come only from current structured pending records', () => {
  assert.equal(normalizeApprovalId(' apr_1 '), 'apr_1')
  assert.equal(normalizeApprovalId(''), null)
  assert.equal(normalizeApprovalId('bad id with spaces'), null)

  assert.equal(extractApprovalId({ approvalId: 'apr_plain' }), null, 'plain object without pending marker is not an approval')
  assert.equal(extractApprovalId({ kind: 'approval', pending: true, approvalId: 'apr_pending' }), 'apr_pending')
  assert.equal(extractApprovalId({ kind: 'approval', approvalId: 'apr_legacy_open' }), null)
  assert.equal(extractApprovalId({ kind: 'approval', pending: false, approvalId: 'apr_done' }), null)
  assert.equal(extractApprovalId({ kind: 'approval', state: 'answered', approvalId: 'apr_answered' }), null)
  assert.equal(extractApprovalId({ kind: 'question', pending: true, approvalId: 'apr_question' }), null)
  assert.equal(extractApprovalId({ approval: { question: { id: 'apr_question_nested' } } }), null)
  assert.equal(extractApprovalId({ approval: { denied: { id: 'apr_denied_nested' } } }), null)
  assert.equal(extractApprovalId({ pendingApproval: { id: 'apr_id_only' } }), null, 'generic id is never an approval id')
  assert.equal(extractApprovalId({ approval: { id: 'apr_legacy_id' } }), null)
  assert.equal(extractApprovalId({ approval: { state: 'open', denied: true, approvalId: 'apr_denied' } }), null)
  assert.equal(extractApprovalId({ state: 'open', pending: false, approvalId: 'apr_open_not_pending' }), null)
  assert.equal(extractApprovalId({ state: 'open', approvalId: 'apr_state_open' }), 'apr_state_open')
  assert.equal(extractApprovalId(JSON.stringify({ approvalId: 'apr_json' })), null, 'free JSON text is never scanned')
  assert.equal(extractApprovalId({ text: 'approvalId: apr_text' }), null)
  assert.equal(extractApprovalId({ body: { approvalId: 'apr_body' } }), null)
  assert.equal(extractApprovalId({ history: [{ kind: 'approval', pending: true, approvalId: 'apr_old' }] }), null)
  assert.equal(
    extractApprovalId({ result: { observation: { pendingApproval: { state: 'open', approvalId: 'apr_nested' } } } }),
    'apr_nested',
  )
  assert.equal(extractApprovalId({ promptId: 'prompt_not_approval' }), null)

  const entries = normalizeAgentReadEntries([
    { kind: 'approval', text: '允许执行？', pending: true, approvalId: 'apr_chat_1' },
    { kind: 'question', text: '选哪个？', pending: true, approvalId: 'apr_should_not_leak' },
    { kind: 'approval', text: '已处理', pending: false, approvalId: 'apr_done' },
    { kind: 'approval', text: '已处理但无标记', approvalId: 'apr_old' },
  ])
  assert.equal((entries[0] as Record<string, unknown>).approvalId, 'apr_chat_1')
  assert.equal('approvalId' in (entries[1] as Record<string, unknown>), false)
  assert.equal('approvalId' in (entries[2] as Record<string, unknown>), false)
  assert.equal((entries[3] as Record<string, unknown>).pending, undefined)
  assert.equal('approvalId' in (entries[3] as Record<string, unknown>), false)
})

test('T4 deny validation rejects invalid ids and C0/C1 control characters', () => {
  assert.deepEqual(
    parseApprovalDenyInput({ approvalId: ' apr_1 ', reason: '  不要修改配置  ', dispatchId: 'ctx_pm' }),
    { ok: true, value: { approvalId: 'apr_1', reason: '不要修改配置', dispatchId: 'ctx_pm' } },
  )
  assert.equal(parseApprovalDenyInput({ approvalId: 'bad id', reason: '原因' }).ok, false)
  assert.equal(parseApprovalDenyInput({ approvalId: 'apr_1', reason: '   ' }).ok, false)
  for (const bad of ['原因\u0000后续', '原因\u007f后续', '原因\u0085后续', '原因\u009b后续']) {
    const parsed = parseApprovalDenyInput({ approvalId: 'apr_1', reason: bad })
    assert.equal(parsed.ok, false, `must reject control char in ${JSON.stringify(bad)}`)
  }
  assert.equal(parseApprovalDenyInput({ approvalId: 'apr_1', reason: '长'.repeat(1001) }).ok, false)
  assert.equal(parseApprovalDenyInput({ promptId: 'prompt_only', reason: '原因' }).ok, false)
})

test('T4 --now parsing and service forwarding default off and only pass true explicitly', async () => {
  const options: unknown[] = []
  const item = {
    uid: 'item-1',
    number: 7,
    version: 3,
    title: '确认',
    status: 'needs_you',
    chat: { id: 'chat-pm' },
    question: {
      decisions: [{ question: '选哪个', options: [{ label: 'A' }, { label: 'B' }], multi: false }],
    },
  }
  const service = createAnswerService({
    now: () => 1000,
    getCli: () =>
      ({
        agentSend: async (_chatId: string, _text: string, opts?: { now?: boolean }) => {
          options.push(opts)
          return { ok: true, requestId: 'req-1', delivery: 'sent' }
        },
        botItems: async () => [item],
        botItemsFailedBots: () => new Set<string>(),
      }) as never,
    getDecisions: () => [],
    resolveSnapshot: async () => null,
    findMobileChat: () => ({ chatId: 'chat-pm', title: '任务', botId: 'bot-pm', botName: 'PM', closed: false }),
    botIdForChat: () => 'bot-pm',
    sendLocks: new Set<string>(),
    dedupeMs: 30_000,
  })
  const baseSingle = { itemNumber: 7, itemVersion: 3, answers: [{ questionIndex: 0, optionIndexes: [0] }] }
  const plain = parseSharedAnswerInput('chat-pm', baseSingle)
  assert.equal(plain.ok && plain.value.now, false)
  assert.equal(parseSharedAnswerInput('chat-pm', { ...baseSingle, now: 'yes' }).ok, false)
  if (plain.ok) {
    const outcome = await service.submitNeedsYouAnswer(plain.value)
    assert.equal(outcome.ok, true)
  }
  assert.equal(options.at(-1), undefined)
  const withNow = parseSharedAnswerInput('chat-pm', { ...baseSingle, now: true })
  if (withNow.ok) {
    const outcome = await service.submitNeedsYouAnswer(withNow.value)
    assert.equal(outcome.ok, true)
  }
  assert.deepEqual(options.at(-1), { now: true })

  const batchBase = {
    entries: [{ itemNumber: 7, itemVersion: 3, answers: [{ questionIndex: 0, optionIndexes: [0] }] }],
  }
  assert.equal(parseBatchInput('chat-pm', batchBase).ok, true)
  assert.equal((parseBatchInput('chat-pm', batchBase) as { value: { now: boolean } }).value.now, false)
  assert.equal((parseBatchInput('chat-pm', { ...batchBase, now: true }) as { value: { now: boolean } }).value.now, true)
  assert.equal(parseBatchInput('chat-pm', { ...batchBase, now: 1 }).ok, false)
})

test('T4 choices conflict checks each side independently, matches ID before name, and is silent without choices', () => {
  const api = mobilePureApi()
  const bots = (orch: any, pm: any, extra: any[] = []) => [
    { id: 'bot-orch', name: '编排 Bot', ...(orch ? { choices: orch } : {}) },
    { id: 'bot-pm', name: '协调 Bot', ...(pm ? { choices: pm } : {}) },
    ...extra,
  ]
  const selfOnly = api.choicesConflictNoticeModel({
    settings: { orchestratorBot: '编排 Bot' },
    bots: bots({ codeWork: 'self' }, { questions: 'needs-you' }),
  })
  assert.match(selfOnly, /编排 Bot 倾向于自己写代码/)
  assert.doesNotMatch(selfOnly, /下游 Bot/)

  const chatOnly = api.choicesConflictNoticeModel({
    settings: { orchestratorBot: '编排 Bot' },
    bots: bots({ codeWork: 'workers' }, { questions: 'chat' }),
  })
  assert.match(chatOnly, /下游 Bot（协调 Bot）会把问题发在对话里/)
  assert.doesNotMatch(chatOnly, /编排 Bot 倾向于自己写代码/)

  const both = api.choicesConflictNoticeModel({
    settings: { orchestratorBot: '编排 Bot' },
    bots: bots({ codeWork: 'self', questions: 'chat' }, { questions: 'chat' }),
  })
  assert.match(both, /编排 Bot 倾向于自己写代码/)
  assert.match(both, /下游 Bot/)

  assert.equal(
    api.choicesConflictNoticeModel({
      settings: { orchestratorBot: '编排 Bot' },
      bots: bots({ codeWork: 'workers', questions: 'needs-you' }, { questions: 'needs-you' }),
    }),
    '',
  )
  assert.equal(
    api.choicesConflictNoticeModel({
      settings: { orchestratorBot: '编排 Bot' },
      bots: [
        { id: 'bot-orch', name: '编排 Bot' },
        { id: 'bot-pm', name: '协调 Bot' },
      ],
    }),
    '',
    'snapshot without choices stays silent',
  )
  // A case-only ID difference is not an ID match; the exact name still wins, and that bot is the
  // orchestrator rather than a downstream chat target.
  const caseOnlyId = api.choicesConflictNoticeModel({
    settings: { orchestratorBot: 'BOT-SHADOW' },
    bots: [
      { id: 'bot-shadow', name: 'Other', choices: { codeWork: 'self' } },
      { id: 'bot-other', name: 'BOT-SHADOW', choices: { codeWork: 'workers', questions: 'needs-you' } },
    ],
  })
  assert.equal(caseOnlyId, '')
  const exactIdFirst = api.choicesConflictNoticeModel({
    settings: { orchestratorBot: 'bot-shadow' },
    bots: [
      { id: 'bot-shadow', name: 'Other', choices: { codeWork: 'self' } },
      { id: 'bot-other', name: 'BOT-SHADOW', choices: { codeWork: 'workers', questions: 'needs-you' } },
    ],
  })
  assert.match(exactIdFirst, /编排 Bot 倾向于自己写代码/)
})

test('T4 mobile worker approval model uses fetched approval state only, gated by waiting/blocked', () => {
  const api = mobilePureApi()
  const waiting = (approval: any) => ({
    data: { status: { state: 'waiting' }, entries: [{ kind: 'approval', pending: true, approvalId: 'apr_transcript' }] },
    approval,
  })
  assert.equal(api.workerApprovalIdModel(waiting({ loaded: true, loading: false, approvalId: 'apr_fetched' })), 'apr_fetched')
  assert.equal(api.workerApprovalIdModel(waiting({ loaded: false, loading: false, approvalId: 'apr_fetched' })), null)
  assert.equal(api.workerApprovalIdModel(waiting({ loaded: true, loading: true, approvalId: 'apr_fetched' })), null)
  assert.equal(
    api.workerApprovalIdModel({
      data: { status: { state: 'working' } },
      approval: { loaded: true, loading: false, approvalId: 'apr_fetched' },
    }),
    null,
  )
  assert.equal(api.workerApprovalIdModel(waiting({ loaded: true, loading: false, approvalId: null })), null)

  assert.equal(api.workerApprovalNeedsFetchModel(waiting({ loaded: false }), false), true)
  assert.equal(api.workerApprovalNeedsFetchModel(waiting({ loaded: true, state: 'waiting' }), false), false)
  assert.equal(api.workerApprovalNeedsFetchModel(waiting({ loaded: true, state: 'blocked' }), false), true)
  assert.equal(api.workerApprovalNeedsFetchModel(waiting({ loaded: true, state: 'waiting' }), true), true)
  assert.equal(
    api.workerApprovalNeedsFetchModel({ data: { status: { state: 'working' } } }, true),
    false,
  )
})

test('T4 mobile worker approval fetch has a monotonic seq race guard and refresh clears stale state', async () => {
  const app = stripTypeScriptTypes(read('src/mobile/app.js'), { mode: 'strip' })
  const slice = sliceBetween(
    app,
    'async function loadWorkerApproval(worker) {',
    'async function loadDecision({ silent = false, preserveOnError = false } = {}) {',
  )
  const calls: { url: string; d: ReturnType<typeof deferred<any>> }[] = []
  let nextTranscript: any = {
    dispatchId: 'ctx_wait',
    status: { state: 'waiting', active: true },
    entries: [],
    truncated: false,
  }
  const api = async (url: string) => {
    if (url.includes('/transcript')) return nextTranscript
    if (url.includes('/approval')) {
      const d = deferred<any>()
      calls.push({ url, d })
      return d.promise
    }
    throw new Error(`unexpected ${url}`)
  }
  const state: any = { view: 'worker', worker: null }
  const apiFns = new Function(
    'state',
    'api',
    'renderWorkerView',
    'renderHeader',
    'renderFooter',
    'noteFailure',
    'workerTranscriptPath',
    'workerApprovalNeedsFetchModel',
    `${slice}\nreturn { loadWorkerApproval, loadWorkerTranscript }`,
  )(
    state,
    api,
    () => undefined,
    () => undefined,
    () => undefined,
    () => undefined,
    (dispatchId: string, limit: number) =>
      `/api/worker/${encodeURIComponent(dispatchId)}/transcript?limit=${limit}`,
    (worker: any, force: boolean) => mobilePureApi().workerApprovalNeedsFetchModel(worker, force),
  )
  const worker: any = {
    dispatchId: 'ctx_wait',
    limit: 20,
    data: null,
    loading: false,
    refreshing: false,
    approval: { approvalId: null, loading: false, loaded: false, error: null, state: null, seq: 0 },
    seq: 0,
  }
  state.worker = worker

  // Transcript refresh in waiting triggers exactly one on-demand approval fetch.
  await apiFns.loadWorkerTranscript({ forceApproval: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, '/api/worker/ctx_wait/approval')
  // A second identical transcript refresh does not re-fetch while the approval load is still fresh.
  await apiFns.loadWorkerTranscript()
  assert.equal(calls.length, 1)
  // Explicit refresh (forceApproval) does fetch again.
  await apiFns.loadWorkerTranscript({ forceApproval: true })
  assert.equal(calls.length, 2)
  // Resolve newer request first, then older request: stale response must not overwrite newer value.
  calls[1]!.d.resolve({ ok: true, approvalId: 'apr_new' })
  await ticks()
  calls[0]!.d.resolve({ ok: true, approvalId: 'apr_old' })
  await ticks()
  assert.equal(worker.approval.approvalId, 'apr_new')
  assert.equal(worker.approval.loaded, true)

  // State leaving waiting invalidates in-flight approval responses and clears the id.
  await apiFns.loadWorkerTranscript({ forceApproval: true })
  const staleCall = calls.at(-1)!
  nextTranscript = {
    dispatchId: 'ctx_wait',
    status: { state: 'working', active: true },
    entries: [],
    truncated: false,
  }
  await apiFns.loadWorkerTranscript()
  assert.equal(worker.approval.approvalId, null)
  const seqBefore = worker.approval.seq
  assert.ok(seqBefore > 0)
  staleCall.d.resolve({ ok: true, approvalId: 'apr_late' })
  await ticks()
  assert.equal(worker.approval.approvalId, null, 'late approval response after state change is ignored')
  assert.equal(calls.length, 3)

  // A refresh failure clears the previous approval id so a stale deny button disappears.
  nextTranscript = {
    dispatchId: 'ctx_wait',
    status: { state: 'waiting', active: true },
    entries: [],
    truncated: false,
  }
  worker.data = nextTranscript
  worker.approval = { approvalId: 'apr_stale_button', loading: false, loaded: true, error: null, state: 'waiting', seq: worker.approval.seq }
  const failure = apiFns.loadWorkerApproval(worker)
  assert.equal(worker.approval.approvalId, null, 'refresh start clears stale approval id')
  calls.at(-1)!.d.reject(new Error('approval refresh failed'))
  await failure
  assert.equal(worker.approval.approvalId, null)
  assert.equal(worker.approval.loading, false)
  assert.equal(mobilePureApi().workerApprovalIdModel(worker), null, 'failed refresh renders no deny button')
})

function makeFakeRoot() {
  let html = ''
  const classes = new Set<string>()
  const handlers: Record<string, (event: any) => void> = {}
  let activeElement: any = { dataset: {}, focus() {} }
  const innerFocus = {
    dataset: {} as Record<string, string>,
    scrollTop: 0,
    textContent: '',
    innerHTML: '',
    className: '',
    disabled: false,
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() {
        return false
      },
    },
    setAttribute() {},
    getAttribute() {
      return null
    },
    querySelector() {
      return innerFocus
    },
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
    addEventListener(type: string, handler: (event: any) => void) {
      handlers[type] = handler
    },
    querySelector() {
      return innerFocus
    },
    querySelectorAll() {
      return []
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
  return { root, handlers, getHtml: () => html }
}

function needsContext(chatId: string) {
  return {
    chatId,
    itemNumber: 1,
    itemVersion: 1,
    decisionId: 'dec-1',
    question: {
      text: '默认排序？',
      gist: '',
      decisions: [{ question: '默认排序？', options: [{ label: 'A' }, { label: 'B' }], multi: false }],
      imageCount: 0,
    },
    explanation: { source: 'orchestrator', sourceChatId: chatId, sourceBotName: '编排 Bot', entries: [], hasMore: false },
    items: [
      {
        itemNumber: 1,
        itemVersion: 1,
        decisionId: 'dec-1',
        question: {
          text: '默认排序？',
          decisions: [{ question: '默认排序？', options: [{ label: 'A' }, { label: 'B' }], multi: false }],
          imageCount: 0,
        },
        coreSummary: '摘要',
        sourceChain: [],
        downstreamChatId: undefined,
        downstreamBotName: undefined,
      },
    ],
  }
}

test('T4 needs-you drawer scopes submitNow listener and resets on card switch, close, and success', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const batchCalls: any[] = []
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: any) => {
        if (name === 'taskflow.getNeedsYouContext') return needsContext(input.chatId)
        if (name === 'taskflow.answerNeedsYouBatch') {
          batchCalls.push(input)
          return { ok: true, sent: 1 }
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      onToast() {},
      onSubmitted() {},
    })
    drawer.open({ chatId: 'chat-a', title: 'A', summary: '' })
    await ticks()
    // The checkbox's change listener lives inside the needs-you drawer scope (previously it was
    // bound in the settings drawer and threw / targeted the wrong DOM).
    harness.handlers.change!({
      target: { dataset: { nyNow: '1' }, checked: true } as any,
    })
    const selectOption = (key: string) => {
      harness.handlers.click!({
        target: {
          dataset: { nyOption: key },
          disabled: false,
          closest(selector: string) {
            if (selector === '[data-ny-option]') return this
            if (selector === '[data-card-key]') return { dataset: { cardKey: 'item:1' } }
            return null
          },
        } as any,
      })
    }
    selectOption('item:1|0:0')
    const clickSubmit = () => {
      harness.handlers.click!({
        target: {
          dataset: { ny: 'submit' },
          disabled: false,
          closest(selector: string) {
            return selector === '[data-ny]' ? this : null
          },
        } as any,
      })
    }
    clickSubmit()
    await ticks(4)
    assert.equal(batchCalls.length, 1)
    assert.equal((batchCalls[0] as any).now, true)
    assert.equal((batchCalls[0] as any).chatId, 'chat-a')

    // After a successful submit, reopening/re-submitting must be default-off again.
    drawer.open({ chatId: 'chat-b', title: 'B', summary: '' })
    await ticks()
    assert.doesNotMatch(harness.getHtml(), /data-ny-now="1" checked/)
    selectOption('item:1|0:0')
    clickSubmit()
    await ticks(4)
    assert.equal(batchCalls.length, 2)
    assert.equal((batchCalls[1] as any).now, undefined)

    // Closing also resets the checkbox state before the next card opens.
    harness.handlers.change!({ target: { dataset: { nyNow: '1' }, checked: true } as any })
    drawer.close()
    drawer.open({ chatId: 'chat-c', title: 'C', summary: '' })
    await ticks()
    assert.doesNotMatch(harness.getHtml(), /data-ny-now="1" checked/)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('T4 needs-you drawer approval fetch ignores stale sessions, strips worker prefix, and clears after deny', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const approvalRequests: { dispatchId: string; d: ReturnType<typeof deferred<any>> }[] = []
  const denyInputs: any[] = []
  let snapshot: any = {
    cards: [
      {
        cardId: 'chat-a',
        orchestratorChatId: 'chat-a',
        participants: [
          {
            chatId: 'chat-a',
            botName: 'PM',
            directActiveWorkers: [],
            activeWorkers: [],
          },
        ],
        embeddedNodes: [
          {
            kind: 'worker',
            parentNodeId: 'session:chat-a',
            nodeId: 'worker:ctx_embed',
            status: 'waiting',
            title: '等待 Worker',
          },
          {
            kind: 'worker',
            parentNodeId: 'session:chat-a',
            nodeId: 'worker:ctx_working',
            status: 'working',
            title: '工作 Worker',
          },
        ],
      },
    ],
  }
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: any) => {
        if (name === 'taskflow.getNeedsYouContext') {
          return { ...needsContext(input.chatId), items: [] }
        }
        if (name === 'taskflow.getWorkerApproval') {
          const d = deferred<any>()
          approvalRequests.push({ dispatchId: input.dispatchId, d })
          return d.promise
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      snapshot: () => snapshot,
      onDenyApproval: (input: any) => denyInputs.push(input),
    })
    drawer.open({ chatId: 'chat-a', title: 'A', summary: '' })
    await ticks()
    assert.equal(approvalRequests.length, 1, 'only waiting embedded worker fetches; working does not')
    assert.equal(approvalRequests[0]?.dispatchId, 'ctx_embed', 'worker: prefix is stripped before fetch')

    // Close and reopen: the old response from the previous session must be ignored.
    drawer.close()
    drawer.open({ chatId: 'chat-a', title: 'A', summary: '' })
    await ticks()
    assert.equal(approvalRequests.length, 2)
    approvalRequests[0]!.d.resolve({ ok: true, approvalId: 'apr_stale' })
    await ticks()
    assert.doesNotMatch(harness.getHtml(), /apr_stale/)
    approvalRequests[1]!.d.resolve({ ok: true, approvalId: 'apr_live' })
    await ticks()
    assert.match(harness.getHtml(), /data-ny-deny="ctx_embed"/)
    assert.match(harness.getHtml(), /data-approval-id="apr_live"/)

    // Clicking deny forwards approval info; calling onDenied clears the cached row immediately.
    harness.handlers.click!({
      target: {
        dataset: { nyDeny: 'ctx_embed', approvalId: 'apr_live' },
        closest(selector: string) {
          return selector === '[data-ny-deny]' ? this : null
        },
      } as any,
    })
    assert.equal(denyInputs.length, 1)
    assert.equal(denyInputs[0].approvalId, 'apr_live')
    denyInputs[0].onDenied()
    assert.doesNotMatch(harness.getHtml(), /data-ny-deny="ctx_embed"/)
    assert.doesNotMatch(harness.getHtml(), /apr_live/)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('T4 needs-you drawer merges embedded blocked sibling even with a direct running sibling', async () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevOrca = (globalThis as { orca?: unknown }).orca
  const harness = makeFakeRoot()
  const approvalRequests: { dispatchId: string; d: ReturnType<typeof deferred<any>> }[] = []
  let snapshot: any = {
    cards: [
      {
        cardId: 'chat-a',
        orchestratorChatId: 'chat-a',
        participants: [
          {
            chatId: 'chat-a',
            botName: 'PM',
            directActiveWorkers: [{ dispatchId: 'ctx_run', state: 'working', title: '运行中' }],
            activeWorkers: [],
          },
        ],
        embeddedNodes: [
          {
            kind: 'worker',
            parentNodeId: 'session:chat-a',
            nodeId: 'worker:ctx_blocked',
            status: 'blocked',
            title: '阻塞 Worker',
          },
        ],
      },
    ],
  }
  ;(globalThis as { orca?: unknown }).orca = {
    plugin: {
      request: async (name: string, input: any) => {
        if (name === 'taskflow.getNeedsYouContext') {
          return { ...needsContext(input.chatId), items: [] }
        }
        if (name === 'taskflow.getWorkerApproval') {
          const d = deferred<any>()
          approvalRequests.push({ dispatchId: input.dispatchId, d })
          return d.promise
        }
        return { ok: true }
      },
    },
  }
  try {
    const drawer = mountNeedsYouDrawer(harness.root as HTMLElement, {
      snapshot: () => snapshot,
      onDenyApproval: () => undefined,
    })
    drawer.open({ chatId: 'chat-a', title: 'A', summary: '' })
    await ticks()
    assert.deepEqual(approvalRequests.map((entry) => entry.dispatchId), ['ctx_blocked'])
    approvalRequests[0]!.d.resolve({ ok: true, approvalId: 'apr_blocked' })
    await ticks()
    assert.match(harness.getHtml(), /data-ny-deny="ctx_blocked"/)
  } finally {
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { orca?: unknown }).orca = prevOrca
  }
})

test('T4 desktop choices notice checks each side independently and matches ID before name', () => {
  const source = editorSource()
  const slice = sliceBetween(
    source,
    'function resolveOrchestratorBotForChoices(',
    '/* ---------------------------------------------------------------- on-demand approval deny */',
  )
  const api = new Function(`${slice}\nreturn { resolveOrchestratorBotForChoices, choicesConflictNotice }`)()
  const snap = (orchestratorBot: string, bots: any[]) => ({ settings: { orchestratorBot }, bots })
  assert.match(
    api.choicesConflictNotice(
      snap('编排 Bot', [
        { id: 'bot-orch', name: '编排 Bot', choices: { codeWork: 'self', questions: 'needs-you' } },
        { id: 'bot-pm', name: '协调 Bot', choices: { codeWork: 'workers', questions: 'needs-you' } },
      ]),
    ),
    /编排 Bot 倾向于自己写代码/,
  )
  assert.match(
    api.choicesConflictNotice(
      snap('编排 Bot', [
        { id: 'bot-orch', name: '编排 Bot', choices: { codeWork: 'workers', questions: 'needs-you' } },
        { id: 'bot-pm', name: '协调 Bot', choices: { codeWork: 'workers', questions: 'chat' } },
      ]),
    ),
    /下游 Bot（协调 Bot）会把问题发在对话里/,
  )
  assert.equal(
    api.choicesConflictNotice(
      snap('编排 Bot', [
        { id: 'bot-orch', name: '编排 Bot', choices: { codeWork: 'workers', questions: 'needs-you' } },
        { id: 'bot-pm', name: '协调 Bot', choices: { codeWork: 'workers', questions: 'needs-you' } },
      ]),
    ),
    '',
  )
  assert.equal(
    api.choicesConflictNotice(
      snap('编排 Bot', [
        { id: 'bot-orch', name: '编排 Bot' },
        { id: 'bot-pm', name: '协调 Bot' },
      ]),
    ),
    '',
  )
  // Chat-only conflict still shows even when the orchestrator has no choices object of its own.
  assert.match(
    api.choicesConflictNotice(
      snap('编排 Bot', [
        { id: 'bot-orch', name: '编排 Bot' },
        { id: 'bot-pm', name: '协调 Bot', choices: { codeWork: 'workers', questions: 'chat' } },
      ]),
    ),
    /下游 Bot（协调 Bot）会把问题发在对话里/,
  )
  // Case-only ID difference is not an ID match: exact name wins and is the orchestrator.
  assert.equal(
    api.choicesConflictNotice(
      snap('BOT-SHADOW', [
        { id: 'bot-shadow', name: 'Other', choices: { codeWork: 'self' } },
        { id: 'bot-other', name: 'BOT-SHADOW', choices: { codeWork: 'workers', questions: 'needs-you' } },
      ]),
    ),
    '',
  )
  assert.match(
    api.choicesConflictNotice(
      snap('bot-shadow', [
        { id: 'bot-shadow', name: 'Other', choices: { codeWork: 'self' } },
        { id: 'bot-other', name: 'BOT-SHADOW', choices: { codeWork: 'workers', questions: 'needs-you' } },
      ]),
    ),
    /编排 Bot 倾向于自己写代码/,
  )
})

test('T4 desktop branch worker rows fall back to embedded nodes on empty arrays, strip prefix, and dedupe', () => {
  const source = editorSource()
  const slice = sliceBetween(source, 'function stripWorkerPrefix(', 'function branchDetailHtml(')
  const api = new Function('dedupeActiveWorkers', `${slice}\nreturn { branchWorkerRows, stripWorkerPrefix }`)(
    dedupeActiveWorkers,
  )
  const embedded = (nodeId: string, status = 'waiting', parent = 'session:chat-a') => ({
    kind: 'worker',
    parentNodeId: parent,
    nodeId,
    status,
    title: nodeId,
    focusTarget: { kind: 'worker', chatId: 'chat-a' },
  })
  const card: any = {
    embeddedNodes: [
      embedded('worker:ctx_a', 'waiting'),
      embedded('ctx_a', 'waiting'),
      embedded('worker:ctx_b', 'blocked'),
      embedded('worker:ctx_work', 'working'),
      embedded('worker:ctx_other', 'waiting', 'session:chat-b'),
    ],
  }
  const participant: any = { chatId: 'chat-a', directActiveWorkers: [], activeWorkers: [] }
  const rows = api.branchWorkerRows(card, participant)
  assert.deepEqual(rows.map((row: any) => row.dispatchId), ['ctx_a', 'ctx_b', 'ctx_work'])
  assert.deepEqual(rows.map((row: any) => row.state), ['waiting', 'blocked', 'working'])
  assert.equal(rows[0].focusNodeId, 'worker:ctx_a')

  const directParticipant: any = {
    chatId: 'chat-a',
    directActiveWorkers: [
      { dispatchId: 'worker:ctx_direct', state: 'waiting', title: 'D', elapsedMs: 10, focusTarget: { kind: 'worker' } },
      { dispatchId: 'ctx_direct', state: 'waiting', title: 'D', elapsedMs: 10, focusTarget: { kind: 'worker' } },
    ],
  }
  const directRows = api.branchWorkerRows(card, directParticipant)
  assert.deepEqual(directRows.map((row: any) => row.dispatchId), ['ctx_direct', 'ctx_a', 'ctx_b', 'ctx_work'])

  // A running direct sibling must not suppress an embedded blocked worker, and the blocked state
  // from embeddedNodes upgrades the flattened working projection when both describe the same dispatch.
  const mixedCard: any = {
    embeddedNodes: [
      embedded('worker:ctx_blocked', 'blocked'),
      embedded('worker:ctx_run', 'blocked'),
    ],
  }
  const mixedParticipant: any = {
    chatId: 'chat-a',
    directActiveWorkers: [
      { dispatchId: 'ctx_run', state: 'working', title: 'Run', elapsedMs: 1, focusTarget: { kind: 'worker' } },
    ],
  }
  const mixedRows = api.branchWorkerRows(mixedCard, mixedParticipant)
  assert.deepEqual(mixedRows.map((row: any) => row.dispatchId), ['ctx_run', 'ctx_blocked'])
  assert.deepEqual(mixedRows.map((row: any) => row.state), ['blocked', 'blocked'])
})

test('T4 desktop branch row count uses deduplicated merged worker length', () => {
  const source = editorSource()
  const slice = sliceBetween(source, 'function branchRowHtml(', 'function orchidCardHtml(')
  const mergedRows = [
    { dispatchId: 'ctx_run', state: 'blocked', title: 'Run' },
    { dispatchId: 'ctx_blocked', state: 'blocked', title: 'Blocked' },
  ]
  const branchRowHtml = new Function(
    'CAP_DESKTOP',
    'expandedBranches',
    'flowStatusMeta',
    'escapeHtml',
    'avatarHtml',
    'icon',
    'branchDetailHtml',
    'branchWorkerRows',
    `${slice}\nreturn branchRowHtml`,
  )(
    3,
    new Set<string>(),
    () => ({ tone: 'working', label: '推进中', breathe: false }),
    (value: unknown) => String(value ?? ''),
    () => '',
    () => '',
    () => '',
    () => mergedRows,
  )
  const html = branchRowHtml(
    { cardId: 'card', participants: [], embeddedNodes: [] } as any,
    {
      chatId: 'chat-a',
      botName: 'PM',
      status: 'working',
      activityText: '',
      // stale narrow count that must no longer win over the merged deduped rows
      directActiveWorkerCount: 1,
      depth: 1,
      isActiveFocus: false,
    } as any,
  )
  assert.match(html, /title="2 个活跃 Worker"/)
  assert.match(html, /2 个 Worker/)
  assert.doesNotMatch(html, /1 个 Worker/)
})

test('T4 desktop deny confirm modal key action prioritizes Escape and traps Tab, with focus wrap', () => {
  const source = editorSource()
  const keySlice = sliceBetween(source, 'function denyModalKeyAction(', 'function renderDenyModal(')
  const trapSlice = sliceBetween(source, 'function trapFocus(', "document.addEventListener('click'")
  const api = new Function(
    'document',
    'trapFocusTargetElement',
    'FOCUSABLE_SELECTOR',
    `${keySlice}\n${trapSlice}\nreturn { denyModalKeyAction, trapFocus }`,
  )(
    { activeElement: null },
    trapFocusTargetElement,
    FOCUSABLE_SELECTOR,
  )
  assert.equal(api.denyModalKeyAction('Escape', false), 'close')
  assert.equal(api.denyModalKeyAction('Escape', true), 'block-escape')
  assert.equal(api.denyModalKeyAction('Tab', false), 'trap')
  assert.equal(api.denyModalKeyAction('a', false), 'consume')

  const first = { focus() { documentRef.activeElement = first }, offsetParent: {}, getAttribute: () => null } as any
  const last = { focus() { documentRef.activeElement = last }, offsetParent: {}, getAttribute: () => null } as any
  const documentRef: any = { activeElement: last }
  const container: any = { querySelectorAll: () => [first, last], contains: (node: unknown) => node === first || node === last, getAttribute: () => null }
  const api2 = new Function(
    'document',
    'trapFocusTargetElement',
    'FOCUSABLE_SELECTOR',
    `${trapSlice}\nreturn trapFocus`,
  )(
    documentRef,
    trapFocusTargetElement,
    FOCUSABLE_SELECTOR,
  )
  let prevented = false
  api2(container, { key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(documentRef.activeElement, first, 'Tab on last wraps to first')
  documentRef.activeElement = first
  prevented = false
  api2(container, { key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(documentRef.activeElement, last, 'Shift+Tab on first wraps to last')
})

test('T4 deny modal busy Tab stays in dialog and success close returns focus to a replacement row', async () => {
  const source = editorSource()
  const slice = sliceBetween(source, 'function renderDenyModal(', "denyModalRoot.addEventListener('input'")
  let html = ''
  const focused: string[] = []
  const replacement: any = { focus() { focused.push('replacement') }, isConnected: true }
  const documentRef: any = {
    activeElement: null,
    querySelector(selector: string) {
      return selector.includes('ctx_focus') ? replacement : null
    },
  }
  const root: any = {
    get innerHTML() { return html },
    set innerHTML(value: string) { html = value },
    querySelector() { return null },
    querySelectorAll() { return [] },
    contains() { return false },
  }
  const api = new Function(
    'denyModalRoot',
    'document',
    'orca',
    'showToast',
    'load',
    'workerApprovals',
    'workerApprovalInFlight',
    't4Escape',
    `let denyModal = null
${slice}
return {
  openDenyModal,
  submitDenyModal,
  getModal: () => denyModal,
  renderDenyModal,
}`,
  )(
    root,
    documentRef,
    { plugin: { request: async () => ({ ok: true, message: '已拒绝本次权限请求并带原因续跑，Worker 未停止' }) } },
    () => undefined,
    async () => undefined,
    new Map(),
    new Map(),
    (value: unknown) => String(value),
  )
  const trigger: any = { isConnected: false, focus() { focused.push('trigger') } }
  api.openDenyModal({ dispatchId: 'ctx_focus', approvalId: 'apr_focus', title: 'T', trigger })
  const modal = api.getModal()
  modal.reason = '只拒绝本次'
  await api.submitDenyModal()
  assert.equal(api.getModal(), null)
  assert.deepEqual(focused, ['replacement'], 'replacement row receives focus when trigger was removed')
  assert.match(html, /tabindex="-1"|^$/)
  assert.match(source, /aria-labelledby="tf-deny-title" tabindex="-1"/)

  const trapSlice = sliceBetween(source, 'function trapFocus(', "document.addEventListener('click'")
  const trapFocus = new Function(
    'document',
    'trapFocusTargetElement',
    'FOCUSABLE_SELECTOR',
    `${trapSlice}\nreturn trapFocus`,
  )(documentRef, trapFocusTargetElement, FOCUSABLE_SELECTOR)
  // Busy deny modal has genuinely zero enabled focusable controls: Tab stays on the dialog shell.
  const dialog: any = {
    matches(selector: string) { return selector === '.tf-deny-dialog' },
    focus() { documentRef.activeElement = dialog },
    querySelectorAll() { return [] },
    contains(node: unknown) { return node === dialog },
    getAttribute() { return '-1' },
  }
  let prevented = false
  trapFocus(dialog, { key: 'Tab', shiftKey: false, preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(documentRef.activeElement, dialog)

  // Normal middle-of-list Tab in the deny dialog must fall through to the browser default instead of
  // being misclassified as「all controls disabled」and yanked back to the container.
  const enabledControls = [0, 1, 2].map(() => ({
    offsetParent: {},
    disabled: false,
    getAttribute: () => null,
    focus() {},
  })) as any[]
  const enabledDialog: any = {
    matches(selector: string) { return selector === '.tf-deny-dialog' },
    querySelectorAll() { return enabledControls },
    contains(node: unknown) { return enabledControls.includes(node) },
    getAttribute() { return null },
    focus() { documentRef.activeElement = enabledDialog },
  }
  documentRef.activeElement = enabledControls[1]
  let preventedMiddle = false
  trapFocus(enabledDialog, {
    key: 'Tab',
    shiftKey: false,
    preventDefault() { preventedMiddle = true },
  })
  assert.equal(preventedMiddle, false, 'middle Tab is not intercepted')
  assert.equal(documentRef.activeElement, enabledControls[1], 'middle Tab keeps normal browser focus move')

  // Todo / decision drawers are never treated as a deny dialog: an empty trap returns null and lets
  // the browser handle Tab instead of swallowing it.
  const otherDrawer: any = {
    matches() { return false },
    querySelectorAll() { return [] },
    contains() { return false },
    getAttribute() { return null },
    focus() { documentRef.activeElement = otherDrawer },
  }
  let preventedOther = false
  trapFocus(otherDrawer, {
    key: 'Tab',
    shiftKey: false,
    preventDefault() { preventedOther = true },
  })
  assert.equal(preventedOther, false, 'non-deny drawer Tab is never intercepted')
})

test('T4 renderFilters preserves a restored repo filter until a snapshot exists and then converges', () => {
  const source = editorSource()
  const slice = sliceBetween(source, 'function renderFilters(', 'function renderTopbar(')
  const repoFilter = { innerHTML: '', value: 'all' }
  const api = new Function(
    'repoFilter',
    'escapeHtml',
    `${slice}
    let snapshot = null
    let repoFilterValue = 'all'
    let lastRepoSignature = ''
    return {
      renderFilters,
      setSnapshot(value) { snapshot = value },
      setFilter(value) { repoFilterValue = value; repoFilter.value = value },
      getFilter() { return repoFilterValue },
    }`,
  )(repoFilter, (value: unknown) => String(value))
  // A restored filter lands before the first snapshot: renderFilters must not reset it to all from an
  // empty repo list (a row/list is already available to restore).
  api.setFilter('repo-a')
  api.setSnapshot(null)
  api.renderFilters()
  assert.equal(api.getFilter(), 'repo-a')
  assert.equal(repoFilter.value, 'repo-a')

  // Once a real snapshot exists, the restored repo survives; a missing repo converges to all.
  api.setSnapshot({ cards: [{ projects: ['repo-a'] }] })
  api.renderFilters()
  assert.equal(api.getFilter(), 'repo-a')
  assert.match(repoFilter.innerHTML, /repo-a/)
  api.setSnapshot({ cards: [{ projects: ['repo-b'] }] })
  api.renderFilters()
  assert.equal(api.getFilter(), 'all')
  assert.equal(repoFilter.value, 'all')
})

function makeViewStateHarness(initialDoc: any = {}) {
  const source = editorSource()
  const slice = sliceBetween(source, 'const VIEW_STATE_MAX_CHARS = 16384', 'function t4Escape(')
  const doc = initialDoc
  const input = { value: '' }
  const select = { value: 'all' }
  const toggle = { checked: true }
  const laneBodies: Record<string, any> = {}
  const columns = {
    querySelector(selector: string) {
      const match = /data-lane-body="([^"]+)"/.exec(selector)
      return match ? laneBodies[match[1]!] ?? null : null
    },
    querySelectorAll() {
      return Object.values(laneBodies)
    },
  }
  const orca = { document: doc }
  let renderCalls = 0
  let paginateCalls = 0
  let harnessRef: any = null
  const api = new Function(
    'orca',
    'LANES',
    'searchInput',
    'repoFilter',
    'collapseToggle',
    'columns',
    'render',
    'matches',
    'paginateDoneCards',
    'renderBoardColumns',
    'DONE_PAGE_SIZE',
    'dedupeActiveWorkers',
    `${slice}
    let query = ''
    let repoFilterValue = 'all'
    let collapseOld = true
    let localSelectedChatId = null
    let snapshot = null
    let draggingCardId = null
    let columnsMode = 'board'
    let doneVisibleLimit = DONE_PAGE_SIZE
    return {
      parseViewStateValue,
      serializeViewStatePayload,
      readViewStateOnLoad,
      saveViewState,
      applyRestoredViewState,
      applyRestoredScrollTops,
      captureColumnScrollTops,
      setSnapshot(value) { snapshot = value },
      setColumnsMode(value) { columnsMode = value },
      setDragging(value) { draggingCardId = value },
      setUserQuery(value) { query = value; searchInput.value = value; viewStateTouched.query = true; saveViewState(true) },
      state() { return { query, repoFilterValue, collapseOld, scrollTop: viewStateScrollTops, selectedChatId: currentSelectedChatId(), lastSavedViewStateJson, doneVisibleLimit, restorePending: viewStateRestorePending } },
    }`,
  )(
    orca,
    ['unassigned', 'in_progress', 'needs_confirm', 'blocked', 'done'],
    input,
    select,
    toggle,
    columns,
    () => { renderCalls += 1 },
    () => true,
    (cards: unknown[], limit: number) => {
      paginateCalls += 1
      return { visible: cards.slice(0, limit), hasMore: cards.length > limit, total: cards.length, loaded: Math.min(limit, cards.length) }
    },
    () => {
      harnessRef?.api.applyRestoredScrollTops()
    },
    10,
    dedupeActiveWorkers,
  )
  const harness = {
    api,
    doc,
    input,
    select,
    toggle,
    laneBodies,
    columns,
    get renderCalls() { return renderCalls },
    get paginateCalls() { return paginateCalls },
  }
  harnessRef = harness
  return harness
}

test('T4 viewState detection catches getter throws, caps payloads, and saves immediately', () => {
  const throwingWrites: unknown[] = []
  const throwing = makeViewStateHarness({
    getViewState() {
      throw new Error('host getter exploded')
    },
    setViewState(value: unknown) {
      throwingWrites.push(value)
    },
  })
  assert.doesNotThrow(() => throwing.api.readViewStateOnLoad())
  // After a failed read we must not overwrite the host with default state automatically.
  throwing.api.applyRestoredViewState({ query: 'restored' })
  throwing.api.saveViewState()
  assert.equal(throwingWrites.length, 0)
  // An explicit user edit is allowed to save.
  throwing.api.setUserQuery('mine')
  assert.equal(throwingWrites.length, 1)

  const oldHost = makeViewStateHarness({})
  assert.doesNotThrow(() => oldHost.api.readViewStateOnLoad())
  assert.doesNotThrow(() => oldHost.api.saveViewState())

  const cap = makeViewStateHarness({})
  cap.toggle.checked = true
  cap.api.applyRestoredViewState({
    query: 'x'.repeat(20_000),
    scrollTop: { in_progress: 120, done: 40 },
    selectedChatId: 'chat-1',
  })
  // applyRestoredViewState doesn't change query when already set? fresh harness query empty; it does set.
  const json = cap.api.serializeViewStatePayload()
  assert.ok(json.length <= 16_384)
  const parsed = JSON.parse(json)
  assert.equal(parsed.version, 1)
  assert.equal(parsed.query.length, 2000)
  assert.deepEqual(parsed.scrollTop, { in_progress: 120, done: 40 })
  assert.equal(typeof parsed.collapseOld, 'boolean')
})

test('T4 viewState async restore defers defaults, preserves user input, rerenders, and ignores late writes', async () => {
  const restore = deferred<any>()
  const writes: any[] = []
  const harness = makeViewStateHarness({
    getViewState: () => restore.promise,
    setViewState: (value: any) => {
      writes.push(value)
    },
  })
  harness.api.readViewStateOnLoad()
  // load()/adoptSnapshot may call save while restore is still pending: it must not write defaults.
  harness.api.saveViewState()
  assert.equal(writes.length, 0)

  // User interacts before the async restore resolves.
  harness.input.value = 'mine'
  harness.api.setUserQuery('mine')
  assert.equal(writes.length, 0, 'user edit while restore pending is deferred, not written early')

  restore.resolve({
    version: 1,
    query: 'restored',
    repoFilterValue: 'repo-a',
    collapseOld: false,
    scrollTop: { in_progress: 96 },
    selectedChatId: 'chat-restored',
  })
  await ticks(3)
  const state = harness.api.state()
  assert.equal(state.query, 'mine', 'restore must not clobber newer user input')
  assert.equal(state.collapseOld, false)
  assert.equal(harness.select.value, 'repo-a')
  assert.deepEqual(state.scrollTop, { in_progress: 96 })
  assert.equal(state.selectedChatId, 'chat-restored')
  assert.ok(harness.renderCalls >= 1, 'async restore triggers a repaint')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].query, 'mine')
  assert.equal(writes[0].collapseOld, false)

  // A rejecting getter is caught silently and does not trigger an unhandled rejection.
  const rejecting = makeViewStateHarness({
    getViewState: () => Promise.reject(new Error('async getter failed')),
  })
  assert.doesNotThrow(() => rejecting.api.readViewStateOnLoad())
  await ticks(3)
  assert.equal(rejecting.api.state().restorePending, false)
})

test('T4 viewState sync write throw is caught and async write rejection rolls back lastSaved for retry', async () => {
  const syncThrowing = makeViewStateHarness({
    getViewState: () => ({ version: 1 }),
    setViewState: () => {
      throw new Error('sync write failed')
    },
  })
  assert.doesNotThrow(() => syncThrowing.api.readViewStateOnLoad())
  assert.doesNotThrow(() => syncThrowing.api.setUserQuery('abc'))
  syncThrowing.api.setUserQuery('abcd')
  // Both sync attempts ran because failed write did not poison lastSaved.

  let rejectNext = true
  const asyncWrites: any[] = []
  const asyncHarness = makeViewStateHarness({
    getViewState: () => ({ version: 1 }),
    setViewState: (value: any) => {
      asyncWrites.push(value)
      if (rejectNext) {
        rejectNext = false
        return Promise.reject(new Error('async write failed'))
      }
      return Promise.resolve()
    },
  })
  asyncHarness.api.readViewStateOnLoad()
  asyncHarness.api.setUserQuery('a')
  await ticks(2)
  assert.equal(asyncWrites.length, 1)
  // The rejected write rolled back lastSaved, so the same payload is attempted again.
  asyncHarness.api.setUserQuery('a')
  await ticks(2)
  assert.equal(asyncWrites.length, 2)
  // Once accepted, an identical payload is not rewritten.
  asyncHarness.api.setUserQuery('a')
  await ticks(2)
  assert.equal(asyncWrites.length, 2)
})

test('T4 viewState restores multi-page done scroll instead of clamping at first page', async () => {
  const harness = makeViewStateHarness({ getViewState: () => ({ version: 1 }), setViewState() {} })
  harness.api.readViewStateOnLoad()
  const cards = Array.from({ length: 35 }, (_, index) => ({ cardId: `done-${index}`, lane: 'done' }))
  harness.api.setSnapshot({ cards })
  let doneTop = 0
  const doneBody: any = {
    clientHeight: 100,
    get scrollHeight() {
      return Math.min(35, harness.api.state().doneVisibleLimit) * 20
    },
    get scrollTop() {
      return doneTop
    },
    set scrollTop(value: number) {
      const maxScroll = Math.max(0, Number(this.scrollHeight) - Number(this.clientHeight))
      doneTop = Math.max(0, Math.min(Number(value) || 0, maxScroll))
    },
  }
  harness.laneBodies.done = doneBody
  harness.api.applyRestoredViewState({ scrollTop: { done: 600 } })
  harness.api.applyRestoredScrollTops()
  // The first page clamps the browser scrollTop; pages keep loading and the offset is re-applied.
  assert.equal(doneBody.scrollTop, 100)
  await ticks(10)
  assert.equal(doneBody.scrollTop, 600)
  assert.ok(harness.api.state().doneVisibleLimit >= 35, 'loads enough done pages to cover saved offset')
  assert.ok(harness.paginateCalls >= 4)
  // Re-applying after page loads keeps the restored offset.
  doneTop = 0
  harness.api.applyRestoredScrollTops()
  assert.equal(doneBody.scrollTop, 600)
})

function makeApprovalCacheHarness(): {
  api: Record<string, any>
  requests: { dispatchId: string; d: ReturnType<typeof deferred<any>> }[]
  setRows(rows: any[]): void
  expandedBranches: Set<string>
  redraws(): number
  clock: { now: number }
} {
  const source = editorSource()
  const cacheBlock = sliceBetween(
    source,
    'const WORKER_APPROVAL_CACHE_LIMIT = 200',
    'function denyModalKeyAction(',
  )
  const requestSlice = sliceBetween(
    source,
    'function workerApprovalCacheEntry(',
    'function handleOverlayLockChange(',
  )
  const branchDetailSlice = sliceBetween(
    source,
    'function branchDetailHtml(',
    'function branchRowHtml(',
  )
  let clock = 1_000
  let rows: any[] = []
  let redrawCount = 0
  let branchDetailHtmlRef: ((card: any, participant: any) => string) | null = null
  const requests: { dispatchId: string; d: ReturnType<typeof deferred<any>> }[] = []
  const expandedBranches = new Set<string>()
  const renderContext = {
    card: {} as any,
    participant: { chatId: 'chat-a', activityText: '', botName: '' } as any,
  }
  const renderBoardColumns = () => {
    redrawCount += 1
    // Exercise the real display callback path (branchDetailHtml) so completion repaints can never
    // hide a fetch-on-render loop.
    branchDetailHtmlRef?.(renderContext.card, renderContext.participant)
  }
  const api = new Function(
    'Date',
    'orca',
    'stripWorkerPrefix',
    'branchWorkerRows',
    'snapshot',
    'columnsMode',
    'renderBoardColumns',
    'expandedBranches',
    'participantNode',
    'workerRowHtml',
    'icon',
    'escapeHtml',
    `${cacheBlock}\n${requestSlice}\n${branchDetailSlice}
    return { workerApprovals, workerApprovalInFlight, workerApprovalCacheEntry, pruneWorkerApprovalCache, requestWorkerApprovals, currentWorkerState, branchDetailHtml }`,
  )(
    { now: () => clock } as unknown as Date,
    {
      plugin: {
        request: (name: string, input: any) => {
          if (name !== 'taskflow.getWorkerApproval') return Promise.resolve({ ok: true })
          const d = deferred<any>()
          requests.push({ dispatchId: input.dispatchId, d })
          return d.promise
        },
      },
    },
    (value: string) => value.replace(/^worker:/, ''),
    () => rows,
    null,
    'board',
    renderBoardColumns,
    expandedBranches,
    () => null,
    () => '<div class="tf-branch__worker"></div>',
    () => '',
    (value: unknown) => String(value ?? ''),
  )
  branchDetailHtmlRef = api.branchDetailHtml
  const clockRef = {
    get now() {
      return clock
    },
    set now(value: number) {
      clock = value
    },
  }
  return {
    api,
    requests,
    setRows(next: any[]) {
      rows = next
    },
    expandedBranches,
    redraws: () => redrawCount,
    clock: clockRef as { now: number },
  }
}

test('T4 editor approval cache uses in-flight tracking and natural TTL/cap eviction of completed results', async () => {
  const harness = makeApprovalCacheHarness()
  const { api, requests } = harness
  const worker = { dispatchId: 'ctx_a', state: 'waiting', title: 'A' }
  harness.setRows([worker])
  api.requestWorkerApprovals({} as any, {} as any)
  assert.equal(requests.length, 1)
  assert.equal(api.workerApprovalCacheEntry(worker)?.loading, true, 'in-flight entry prevents duplicate fetch')
  assert.equal(api.workerApprovals.has('ctx_a'), false, 'in-flight request is not a settled result')
  assert.equal(api.workerApprovalInFlight.has('ctx_a'), true)
  api.requestWorkerApprovals({} as any, {} as any)
  assert.equal(requests.length, 1)
  requests[0]!.d.resolve({ ok: true, approvalId: 'apr_1' })
  await ticks(2)
  assert.equal(api.workerApprovalCacheEntry(worker)?.approvalId, 'apr_1')
  assert.equal(api.workerApprovalInFlight.has('ctx_a'), false)
  // TTL expiry removes the cached entry.
  harness.clock.now += 10_001
  assert.equal(api.workerApprovalCacheEntry(worker), null)
  assert.equal(api.workerApprovals.has('ctx_a'), false)
  // Fresh fetch then state change: cache entry replaced, and prune on snapshot clears stale state.
  harness.setRows([worker])
  api.requestWorkerApprovals({} as any, {} as any)
  assert.equal(requests.length, 2)
  requests[1]!.d.resolve({ ok: true, approvalId: 'apr_2' })
  await ticks(2)
  assert.equal(api.workerApprovalCacheEntry(worker)?.approvalId, 'apr_2')
  api.pruneWorkerApprovalCache({
    cards: [
      {
        participants: [{ directActiveWorkers: [{ dispatchId: 'ctx_a', state: 'working' }], activeWorkers: [] }],
        embeddedNodes: [],
      },
    ],
  })
  assert.equal(api.workerApprovals.has('ctx_a'), false)

  // Later return to waiting triggers one fresh fetch; completing 205 requests naturally evicts only
  // settled results at the 200-entry cap.
  harness.setRows([worker])
  api.requestWorkerApprovals({} as any, {} as any)
  assert.equal(requests.length, 3)
  requests[2]!.d.resolve({ ok: true, approvalId: 'apr_3' })
  await ticks(2)
  for (let index = 0; index < 205; index += 1) {
    harness.setRows([{ dispatchId: `ctx_${index}`, state: 'waiting', title: `W${index}` }])
    api.requestWorkerApprovals({} as any, {} as any)
  }
  assert.equal(requests.length, 208)
  const burst = requests.slice(3)
  for (const [index, request] of burst.entries()) {
    request.d.resolve({ ok: true, approvalId: `apr_burst_${index}` })
  }
  await ticks(8)
  assert.equal(api.workerApprovalInFlight.size, 0)
  assert.equal(api.workerApprovals.size, 200, 'completed results are capped at 200')
  assert.equal(api.workerApprovals.has('ctx_0'), false, 'oldest completed result naturally evicted')
  assert.equal(api.workerApprovals.has('ctx_204'), true, 'newest completed result retained')
  const editor = read('src/editor/editor.ts')
  assert.match(editor, /workerApprovals\.delete\(modal\.dispatchId\)/)
})

test('T4 201 concurrent waiting approvals do not restart evicted in-flight requests on repaint', async () => {
  const harness = makeApprovalCacheHarness()
  const { api, requests } = harness
  const workers = Array.from({ length: 201 }, (_, index) => ({
    dispatchId: `ctx_${index}`,
    state: 'waiting',
    title: `W${index}`,
  }))
  harness.setRows(workers)
  harness.expandedBranches.add('chat-a')
  api.requestWorkerApprovals({} as any, { chatId: 'chat-a' } as any)
  assert.equal(requests.length, 201)
  assert.equal(api.workerApprovals.size, 0)
  assert.equal(api.workerApprovalInFlight.size, 201)
  // Repaint / repeated request calls while all 201 requests are still in flight: the separate
  // in-flight map is never evicted by the 200-entry result cap, so no new requests start.
  for (let repaint = 0; repaint < 4; repaint += 1) {
    api.requestWorkerApprovals({} as any, { chatId: 'chat-a' } as any)
  }
  assert.equal(requests.length, 201)
  for (const request of requests) request.d.resolve({ ok: true, approvalId: null })
  await ticks(12)
  // Every completion repainted through the real branchDetailHtml display callback; settling 201
  // results against the 200-entry cap must converge without spawning any replacement fetch.
  assert.ok(harness.redraws() >= 201, 'completion callback repainted display for settled rows')
  assert.equal(requests.length, 201, 'no re-fetch after completion caused by 200-cap eviction')
  assert.equal(api.workerApprovalInFlight.size, 0)
  assert.equal(api.workerApprovals.size, 200)
})

test('T4 editor clear-filters saves viewState immediately and preview mocks match protocol projections', () => {
  const editor = read('src/editor/editor.ts')
  const clearStart = editor.indexOf("if (action === 'clear-filters')")
  const clearEnd = editor.indexOf("if (action === 'retry')", clearStart)
  assert.ok(clearStart >= 0 && clearEnd > clearStart)
  assert.match(editor.slice(clearStart, clearEnd), /saveViewState\(true\)/)

  const desktop = read('../../sources/task-flow/preview/mock.js')
  const mobile = read('../../sources/task-flow/preview/mobile-mock.js')
  const server = read('../../sources/task-flow/preview/server.mjs')
  assert.equal(mobile.includes("kind: 'approval'"), false, 'worker transcript mock has only message/tool entries')
  assert.equal(desktop.includes('copy.lastTurn') || mobile.includes('copy.lastTurn'), false)
  assert.equal(desktop.includes('{ ...entry, lastTurn:'), false)
  assert.equal(mobile.includes('worktrees: [\n              {'), false)
  assert.match(desktop, /choices-self-only/)
  assert.match(desktop, /choices-chat-only/)
  assert.match(mobile, /choices-self-only/)
  assert.match(mobile, /choices-chat-only/)
  assert.match(server, /scenario=choices-self-only/)
  assert.match(server, /scenario=choices-chat-only/)
  for (const keyword of ['viewstate-restore', 'viewstate-missing', 'approval-yes', 'approval-no', 'last-turn', 'worktree']) {
    assert.ok(desktop.includes(keyword), `desktop mock should include ${keyword}`)
  }
  for (const keyword of ['approval-yes', 'approval-no', 'last-turn', 'worktree']) {
    assert.ok(mobile.includes(keyword), `mobile mock should include ${keyword}`)
  }
  assert.equal(desktop.includes('worktreeId'), false, 'preview worktree uses protocol.ts fields only')
  assert.equal(desktop.includes('最后一回合已结算') || mobile.includes('最后一回合已结算'), false)
  // last-turn projection clears derived active-worker fields/nodes on delivered cards.
  for (const [label, mock] of [['desktop', desktop], ['mobile', mobile]] as const) {
    const lastTurnStart = mock.indexOf("scenario === 'last-turn'")
    assert.ok(lastTurnStart >= 0, `${label} mock has last-turn scenario`)
    const lastTurnBlock = mock.slice(lastTurnStart, lastTurnStart + 2600)
    assert.match(lastTurnBlock, /activeWorkerCount: 0/, `${label} last-turn clears activeWorkerCount`)
    assert.match(lastTurnBlock, /workers: \[\]/, `${label} last-turn clears active workers`)
    assert.match(lastTurnBlock, /embeddedNodes\s*[:=]/, `${label} last-turn settles embedded nodes`)
  }
  const runtime = read('src/runtime.ts')
  const approvalReadBlock = runtime.slice(
    runtime.indexOf('const readFreshApprovalSources'),
    runtime.indexOf('const getWorkerApprovalService'),
  )
  assert.equal(approvalReadBlock.includes('lastInbox ='), false, 'approval lookups never overwrite shared lastInbox')
  assert.equal(approvalReadBlock.includes('lastWorkerDetails['), false, 'approval lookups never overwrite shared lastWorkerDetails')
})

test('T4 deny UI wording, touch targets, and the never-allow redline are enforced', () => {
  const files = [
    'src/editor/editor.ts',
    'src/ui/drawer.ts',
    'src/mobile/app.js',
    'src/runtime.ts',
    'src/web-server.ts',
    'src/mobile-chat.ts',
  ]
  const combined = files.map(read).join('\n')
  assert.match(combined, /仅本次拒绝并带原因续跑，不会停止 Worker/)
  assert.match(combined, /不等待当前回合结束，立刻插入发送/)
  assert.match(read('src/editor/editor.ts'), /拒绝并说明原因/)
  assert.match(read('src/ui/drawer.ts'), /拒绝并说明原因/)
  assert.match(read('src/mobile/app.js'), /拒绝并说明原因/)
  assert.equal(/data-action="(?:allow|approve)/i.test(combined), false)
  assert.equal(/taskflow\.(?:allow|approve)[A-Za-z]*/i.test(combined), false)
  assert.equal(/同意权限/.test(combined), false)
  assert.equal(/\/api\/[^'"]*(?:allow|approve)/i.test(combined), false)
  const css = read('src/mobile/app.css')
  assert.match(css, /\.followup-now\s*\{[\s\S]*min-height: 44px/)
  assert.match(css, /\.chat-approval-deny,\s*\.worker-deny\s*\{[\s\S]*min-height: 44px/)
  const editor = read('src/editor/editor.ts')
  assert.match(editor, /\.tf-ny-now \{[\s\S]*min-height:44px/)
})
