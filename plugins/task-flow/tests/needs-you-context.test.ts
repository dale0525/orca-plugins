import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractFromHeader,
  isNoReplyMarkdown,
  needsYouExplanationEntries,
  parseExplanationSpeaker,
  type NeedsYouSpeakerContext,
} from '../src/runtime.ts'

const speakerContext: NeedsYouSpeakerContext = {
  botIdForChat: (chatId) => {
    if (chatId === 'chat-root') return 'bot-orch'
    if (chatId === 'chat-pm') return 'bot-pm'
    return null
  },
  botNameForId: (botId) => {
    if (botId === 'bot-orch') return '编排助手'
    if (botId === 'bot-pm') return '产品经理'
    return undefined
  },
  sourceChatId: 'chat-root',
  sourceBotName: '编排助手',
  knownBots: [
    { id: 'bot-orch', name: '编排助手' },
    { id: 'bot-pm', name: '产品经理' },
  ],
}

test('extractFromHeader 解析 From 头可读标签', () => {
  assert.equal(extractFromHeader('──── From: plugin:task-flow ────\nSubject: 任务\n\n正文'), 'plugin:task-flow')
  assert.equal(extractFromHeader('From: 产品经理 (handoff)\n\n正文'), '产品经理')
  assert.equal(extractFromHeader('普通正文\n没有任何头部'), null)
  assert.equal(extractFromHeader(''), null)
})

test('parseExplanationSpeaker assistant 恒为来源会话 Bot', () => {
  const resolved = parseExplanationSpeaker('随便什么正文', 'assistant', speakerContext)
  assert.deepEqual(resolved, { speakerKind: 'bot', speakerName: '编排助手', speakerBotId: 'bot-orch' })

  // 来源 Bot 解析不到时回退 sourceBotName，且不臆造 speakerBotId。
  const fallbackCtx: NeedsYouSpeakerContext = {
    ...speakerContext,
    botIdForChat: () => null,
    sourceBotName: '来源兜底名',
  }
  const fallback = parseExplanationSpeaker('', 'assistant', fallbackCtx)
  assert.deepEqual(fallback, { speakerKind: 'bot', speakerName: '来源兜底名' })
  assert.equal('speakerBotId' in fallback, false)
})

test('parseExplanationSpeaker user 无 From 头恒为 owner/你', () => {
  assert.deepEqual(parseExplanationSpeaker('普通用户发言', 'user', speakerContext), {
    speakerKind: 'owner',
    speakerName: '你',
  })
})

test('parseExplanationSpeaker user 有 From 头按插件/Worker/Run/会话/已知 Bot 分类', () => {
  const plugin = parseExplanationSpeaker('──── From: plugin:task-flow ────\n正文', 'user', speakerContext)
  assert.deepEqual(plugin, { speakerKind: 'plugin', speakerName: 'task-flow' })

  const worker = parseExplanationSpeaker('──── From: STRUCTWORKER_abc ────\n正文', 'user', speakerContext)
  assert.deepEqual(worker, { speakerKind: 'worker', speakerName: 'STRUCTWORKER_abc' })

  const run = parseExplanationSpeaker('──── From: RUN:build-1 ────\n正文', 'user', speakerContext)
  assert.deepEqual(run, { speakerKind: 'run', speakerName: 'RUN:build-1' })

  const resolvedSession = parseExplanationSpeaker(
    '──── From: orca_session_id:chat-pm ────\n正文',
    'user',
    speakerContext,
  )
  assert.deepEqual(resolvedSession, { speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm' })

  const unknownSession = parseExplanationSpeaker(
    '──── From: orca_session_id:ghost-chat-9 ────\n正文',
    'user',
    speakerContext,
  )
  assert.equal(unknownSession.speakerKind, 'unknown')
  // 原始会话句柄绝不当作 speakerName
  assert.equal('speakerName' in unknownSession, false)
  assert.equal('speakerBotId' in unknownSession, false)

  // 真实 Orca 规范头：唯一可解析的 orca_session_id 落在括号内，仍能解析出下游 Bot 及其展示名。
  const realOrcaHeader = parseExplanationSpeaker(
    '──── From: ORCA_SESSION_ID:ABCD-123 (orca_session_id:chat-pm) (handoff) ────\n正文',
    'user',
    speakerContext,
  )
  assert.deepEqual(realOrcaHeader, { speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm' })

  // 同样格式但括号内无法解析时，退为 unknown 且绝不把 ORCA_SESSION_ID 句柄当作名字。
  const unresolvedRealHeader = parseExplanationSpeaker(
    '──── From: ORCA_SESSION_ID:ZZZ-999 (orca_session_id:ghost-chat-9) (handoff) ────\n正文',
    'user',
    speakerContext,
  )
  assert.equal(unresolvedRealHeader.speakerKind, 'unknown')
  assert.equal('speakerName' in unresolvedRealHeader, false)
  assert.equal('speakerBotId' in unresolvedRealHeader, false)

  const knownBot = parseExplanationSpeaker('──── From: 产品经理 ────\n正文', 'user', speakerContext)
  assert.deepEqual(knownBot, { speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm' })

  const stranger = parseExplanationSpeaker('──── From: 陌生人 ────\n正文', 'user', speakerContext)
  assert.equal(stranger.speakerKind, 'unknown')
  assert.equal(stranger.speakerName, '陌生人')
  assert.equal('speakerBotId' in stranger, false)
})

test('isNoReplyMarkdown 过滤 NO_REPLY 及 Markdown 包裹变体、纯空白', () => {
  for (const value of ['NO_REPLY', '`NO_REPLY`', '*NO_REPLY*', '_NO_REPLY_', 'NO_REPLY.', 'NO_REPLY。', 'no_reply', 'NO_REPLY!', '  `NO_REPLY`  ']) {
    assert.equal(isNoReplyMarkdown(value), true, `${value} 应判定为 NO_REPLY`)
  }
  for (const value of ['', '   ', '\n\t']) {
    assert.equal(isNoReplyMarkdown(value), true, '纯空白应判定为 NO_REPLY')
  }
  for (const value of ['正常说明文字', 'NO_REPLY 后面还有正文', '这是 NO_REPLY 解释', 'NO_REPLYx']) {
    assert.equal(isNoReplyMarkdown(value), false, `${value} 不应被误杀`)
  }
})

test('needsYouExplanationEntries 保留 user、丢弃 system/tool/question 与 NO_REPLY，顺序与标记正确', () => {
  const raw = [
    { kind: 'message', role: 'assistant', text: '第一段说明' },
    { kind: 'message', role: 'user', text: '用户的追问' },
    { kind: 'message', role: 'system', text: 'SYSTEM_NOISE' },
    { kind: 'message', role: 'tool', text: 'TOOL_NOISE' },
    { kind: 'question', text: '问题一' },
    { kind: 'message', role: 'assistant', text: 'NO_REPLY' },
    { kind: 'message', role: 'assistant', text: '最新核心说明', timestamp: '2024-01-01T00:00:00.000Z' },
  ]
  const { entries, hasMore } = needsYouExplanationEntries(raw, 10, { speakerContext })
  assert.equal(hasMore, false)
  assert.deepEqual(entries.map((entry) => entry.markdown), ['第一段说明', '用户的追问', '最新核心说明'])
  assert.deepEqual(entries.map((entry) => entry.role), ['assistant', 'user', 'assistant'])
  assert.deepEqual(entries.map((entry) => entry.index), [0, 1, 2])
  assert.deepEqual(entries.map((entry) => entry.isLatest), [false, false, true])
  assert.deepEqual(entries.map((entry) => entry.isCore), [false, false, true])
  // user 发言识别为 owner/你，assistant 识别为来源 Bot。
  assert.equal(entries[1]!.speakerKind, 'owner')
  assert.equal(entries[1]!.speakerName, '你')
  assert.equal(entries[0]!.speakerKind, 'bot')
  assert.equal(entries[0]!.speakerName, '编排助手')
  // timestamp 原样透传，缺失不补。
  assert.equal(entries[2]!.timestamp, '2024-01-01T00:00:00.000Z')
  assert.equal('timestamp' in entries[0]!, false)
})

test('needsYouExplanationEntries 无 assistant 时 isCore 全为 false', () => {
  const raw = [
    { kind: 'message', role: 'user', text: '只有用户一' },
    { kind: 'message', role: 'user', text: '只有用户二' },
  ]
  const { entries } = needsYouExplanationEntries(raw, 10, { speakerContext })
  assert.deepEqual(entries.map((entry) => entry.role), ['user', 'user'])
  assert.deepEqual(entries.map((entry) => entry.isCore), [false, false])
  assert.deepEqual(entries.map((entry) => entry.isLatest), [false, true])
})

test('needsYouExplanationEntries 保持向后兼容：无 speakerContext 时旧调用不破', () => {
  const raw = [
    { kind: 'message', role: 'assistant', text: '旧调用解释' },
    { kind: 'message', role: 'user', text: '旧调用用户' },
  ]
  const { entries } = needsYouExplanationEntries(raw, 10)
  assert.deepEqual(entries.map((entry) => entry.markdown), ['旧调用解释', '旧调用用户'])
  assert.equal(entries[0]!.speakerKind, 'bot')
  assert.equal('speakerBotId' in entries[0]!, false)
})

// --- #62 v0.14.0: items[] one-shot full question + source extras + closed, still one agentRead ---
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountWorker, mockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { createWorkerRuntime, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
import type { HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import type { RawBot, RawChat, RawItem, RawWorktree, Snapshot, StoredDecision } from '../src/protocol.ts'

const CTX_NOW = Date.now()

type CtxState = {
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  worktrees: RawWorktree[]
  workers: unknown[]
  workerDetails: Record<string, unknown>
  bindings: unknown[]
  handoffs: HandoffInput[]
  agentReadEntries: unknown[]
  agentReadOk: boolean
  agentReadCalls: { chatId: string; limit: number }[]
}

function ctxState(): CtxState {
  return {
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: CTX_NOW - 1000, home: false, closed: false }],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: CTX_NOW - 2000, home: false, closed: false }],
    },
    itemsByBot: {
      'bot-orch': [
        {
          uid: 'item-root',
          number: 1,
          title: '根 Item',
          status: 'in_progress',
          chat: { id: 'chat-root' },
          links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
        },
      ],
      'bot-pm': [{ uid: 'item-pm', number: 2, title: '执行 Item', status: 'in_progress', chat: { id: 'chat-pm' } }],
    },
    worktrees: [
      {
        worktreeId: 'wt-pm',
        path: '/repo/.worktrees/pm',
        repo: 'repo',
        branch: 'feat/pm',
        agents: [{ orcaSessionId: 'chat-pm' }],
      },
      { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
    ],
    bindings: [],
    workers: [
      {
        dispatchId: 'ctx_pm',
        state: 'working',
        liveness: 'live',
        agent: 'pi',
        workspace: 'wt-pm::/repo/.worktrees/pm',
        startedAt: CTX_NOW - 5000,
        terminal: 'term-pm',
      },
    ],
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    handoffs: [],
    agentReadEntries: [],
    agentReadOk: true,
    agentReadCalls: [],
  }
}

const ctxClone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function ctxFakeCli(target: CtxState): OrcaCli {
  return {
    async botList() {
      return ctxClone(target.bots)
    },
    async repoList() {
      return []
    },
    async botChats(botId: string) {
      return ctxClone(target.chatsByBot[botId] ?? [])
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    closeChatsSupported() {
      return true
    },
    async botItems(botId: string) {
      return ctxClone(target.itemsByBot[botId] ?? [])
    },
    async botWork() {
      return []
    },
    async worktreePs() {
      return ctxClone(target.worktrees)
    },
    async orchestrationInbox() {
      return []
    },
    async orchestrationWorkerList() {
      return ctxClone(target.workers) as never
    },
    async orchestrationWorkerShow(dispatchId: string) {
      return ctxClone(target.workerDetails[dispatchId] ?? null) as never
    },
    async agentList() {
      return []
    },
    async agentRead(chatId: string, limit = 50) {
      target.agentReadCalls.push({ chatId, limit })
      return { ok: target.agentReadOk, entries: target.agentReadOk ? ctxClone(target.agentReadEntries) : [], limited: false, state: null, ...(target.agentReadOk ? {} : { error: 'agent read failed' }) }
    },
    async agentSend() {
      return { ok: true, requestId: 'req', delivery: 'admitted_queued' }
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path: string) {
      return { path, isRepo: true, branch: 'feat/pm', hasUpstream: true, aheadCount: 0, isDirty: false, changedFiles: [] }
    },
    async readBindings() {
      return ctxClone(target.bindings) as never
    },
    async stopWorker() {
      return true
    },
    async releaseWorker() {
      return { ok: true, state: 'released' as const }
    },
    async sendHandoff(input: HandoffInput) {
      target.handoffs.push(ctxClone(input))
      return { ok: true, message: '' }
    },
    async openChat() {
      return true
    },
    async switchTerminal() {
      return true
    },
    async openEditor() {
      return true
    },
    botItemsFailedBots() {
      return new Set<string>()
    },
    probeFailures() {
      return { workerList: false, inbox: false, worktreePs: false }
    },
    lastError() {
      return null
    },
  } as unknown as OrcaCli
}

const ctxDelay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function ctxWaitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await ctxDelay(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

let cachedCtxKey: string | null = null

async function ctxStorageKey(): Promise<string> {
  if (cachedCtxKey) return cachedCtxKey
  const target = ctxState()
  const root = mkdtempSync(join(tmpdir(), 'task-flow-ctx-key-'))
  const host = mockHost({ settings: { orchestratorBot: 'Orch' } })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: ctxFakeCli(target),
        now: () => Date.now(),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: root },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {} as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
      } satisfies RuntimeDeps)
    },
    deactivate: () => {
      runtime?.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
  const worker = await mountWorker(module, { host })
  try {
    await ctxWaitUntil(() => worker.host.callsOf('statusBar.update').length >= 2, 'ctx key discovery')
    await worker.request('taskflow.createTodo', { title: 'seed' })
    const key = Object.keys(worker.host.data().storage)[0]
    if (!key) throw new Error('runtime persisted no storage key')
    cachedCtxKey = key
    return key
  } finally {
    await worker.deactivate()
  }
}

async function mountContextWorker(decisions: StoredDecision[]): Promise<{
  worker: TestWorker
  target: CtxState
  runtime: () => WorkerRuntime | null
  root: string
}> {
  const target = ctxState()
  const root = mkdtempSync(join(tmpdir(), 'task-flow-ctx-'))
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', enableMobileWeb: false },
    storage: {
      [await ctxStorageKey()]: { cards: {}, watchdog: {}, todos: [], bindings: [], decisions },
    },
  })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: ctxFakeCli(target),
        now: () => Date.now(),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: root },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {} as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
      } satisfies RuntimeDeps)
    },
    deactivate: () => {
      runtime?.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
  const worker = await mountWorker(module, { host })
  await ctxWaitUntil(() => worker.host.callsOf('statusBar.update').length >= 2, 'ctx runtime startup')
  return { worker, target, runtime: () => runtime, root }
}

test('#62 getNeedsYouContext items[] carries full question + source extras + closed without extra agentRead', async () => {
  const decision: StoredDecision = {
    decisionId: 'dec-ctx',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '确认发布',
    options: [{ label: '是' }, { label: '否' }],
    context: '只上线后端',
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  const { worker, target } = await mountContextWorker([decision])
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-needs',
      number: 5,
      title: '确认发布',
      status: 'needs_you',
      version: 2,
      chat: { id: 'chat-root' },
      question: {
        text: '确认发布',
        gist: '发布',
        decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
      },
    })
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '铺垫说明' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentReadCalls.length = 0

    const context = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
    })) as {
      closed: boolean
      items: {
        itemNumber: number
        status?: string
        decisionId?: string
        coreSummary?: string
        sourceChain?: { role: string; botName?: string; chatId?: string }[]
        downstreamChatId?: string
        downstreamBotName?: string
        question?: { text?: string; gist?: string; imageCount?: number; decisions: { question: string }[] }
      }[]
    }
    assert.equal(context.closed, false)
    const item = context.items.find((entry) => entry.itemNumber === 5)!
    assert.equal(item.status, 'needs_you')
    assert.equal(item.decisionId, 'dec-ctx')
    assert.equal(item.coreSummary, '只上线后端')
    assert.equal(item.downstreamChatId, 'chat-pm')
    assert.equal(item.downstreamBotName, 'PM')
    assert.deepEqual(item.sourceChain?.map((hop) => hop.role), ['originator', 'relay'])
    assert.equal(item.sourceChain?.[0]?.chatId, 'chat-pm')
    assert.equal(item.sourceChain?.[1]?.chatId, 'chat-root')
    assert.equal(item.question?.text, '确认发布')
    assert.equal(item.question?.gist, '发布')
    assert.equal(item.question?.decisions[0]?.question, '继续？')
    // The whole card is built from the in-memory item snapshot: exactly one agentRead for the explanation.
    assert.equal(target.agentReadCalls.length, 1)

    // A closed chat is reported as read-only via the same `closed` flag.
    target.chatsByBot['bot-orch']![0]!.closed = true
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const closedContext = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
    })) as { closed: boolean }
    assert.equal(closedContext.closed, true)
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 desktop one-to-one matching keeps independent open decisions and adds no extra agentRead', async () => {
  const mkDecision = (decisionId: string, context: string): StoredDecision => ({
    decisionId,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '确认发布',
    options: [{ label: '是' }, { label: '否' }],
    context,
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  })
  const { worker, target } = await mountContextWorker([
    mkDecision('dec-a', 'a'),
    mkDecision('dec-b', 'b'),
    mkDecision('dec-c', 'c'),
  ])
  try {
    const needs = (uid: string, number: number, version: number, over: Partial<RawItem> = {}): RawItem => ({
      uid,
      number,
      title: '确认发布',
      status: 'needs_you',
      version,
      chat: { id: 'chat-root' },
      question: {
        text: '确认发布',
        gist: '发布',
        decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
      },
      ...over,
    })
    target.itemsByBot['bot-orch']!.push(
      needs('item-5', 5, 2),
      needs('item-6', 6, 1),
      needs('item-7', 7, 1, { status: 'done' }),
      { uid: 'item-8', number: 8, title: '无表单', status: 'needs_you', version: 1, chat: { id: 'chat-root' } },
    )
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '铺垫' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentReadCalls.length = 0

    const context = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
    })) as {
      items: { itemNumber: number; decisionId?: string }[]
      storedDecisions?: { decisionId: string }[]
    }
    const byNumber = new Map(context.items.map((item) => [item.itemNumber, item.decisionId]))
    assert.equal(byNumber.get(5), 'dec-a')
    assert.equal(byNumber.get(6), 'dec-b')
    assert.equal(byNumber.get(7), undefined, 'a done item never claims a decision')
    assert.equal(byNumber.get(8), undefined, 'a formless item never claims a decision')
    assert.deepEqual(
      (context.storedDecisions ?? []).map((decision) => decision.decisionId),
      ['dec-c'],
      'the unmatched open decision is surfaced standalone, never swallowed',
    )
    // The extras are derived from the in-memory snapshot; only the explanation itself reads once.
    assert.equal(target.agentReadCalls.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('#62 R3 dual itemNumber+decisionId is validated against the one-to-one assignment before any agentRead', async () => {
  const mkDecision = (decisionId: string, context: string, version: number): StoredDecision => ({
    decisionId,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '确认发布',
    options: [{ label: '是' }, { label: '否' }],
    context,
    status: 'open',
    createdAt: 1,
    updatedAt: version,
  })
  const needs = (uid: string, number: number, version: number): RawItem => ({
    uid,
    number,
    title: '确认发布',
    status: 'needs_you',
    version,
    chat: { id: 'chat-root' },
    question: {
      text: '确认发布',
      gist: '发布',
      decisions: [{ question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] }],
    },
  })
  const { worker, target } = await mountContextWorker([mkDecision('dec-a', 'a', 30), mkDecision('dec-b', 'b', 20)])
  try {
    // Same-ask siblings: assignment binds item 5 -> A and item 6 -> B.
    target.itemsByBot['bot-orch']!.push(needs('item-5', 5, 2), needs('item-6', 6, 1))
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '铺垫' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentReadCalls.length = 0

    // 5 + B is a stale/mismatched pair: reject before reading any downstream words, never mix forms.
    let rejected = false
    try {
      await worker.request('taskflow.getNeedsYouContext', {
        chatId: 'chat-root',
        itemNumber: 5,
        decisionId: 'dec-b',
      })
    } catch {
      rejected = true
    }
    assert.equal(rejected, true, '5+B must be rejected')
    assert.equal(target.agentReadCalls.length, 0, 'rejection happens before any agentRead')

    // The legal pair 5 + A still works and reads exactly once.
    const ok = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
      decisionId: 'dec-a',
    })) as { itemNumber?: number; decisionId?: string; question: { text: string } }
    assert.equal(ok.itemNumber, 5)
    assert.equal(ok.decisionId, 'dec-a')
    assert.equal(ok.question.text, '确认发布')
    assert.equal(target.agentReadCalls.length, 1)
  } finally {
    await worker.deactivate()
  }
})
