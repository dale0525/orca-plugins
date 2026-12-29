import assert from 'node:assert/strict'
import { test } from 'node:test'
import { request as httpRequest } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import {
  appendOwnerMessageCheckBlock,
  buildOwnerAnswerMessage,
} from '../src/mobile-chat.ts'
import {
  LEGACY_STORAGE_KEY,
  cleanExplanationMarkdown,
  extractFromHeader,
  extractOrchestratorBrief,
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
  agentReadLimited: boolean
  agentReadCalls: { chatId: string; limit: number }[]
  agentReadHook?: (
    chatId: string,
    limit: number,
    callIndex: number,
  ) => { ok: boolean; entries: unknown[]; limited?: boolean; state?: string | null; error?: string }
  agentSends: { chatId: string; text: string }[]
  agentSendOptions: unknown[]
  sendGate: { promise: Promise<void>; hit: () => void } | null
  sendResult: { ok: boolean; requestId?: string | null; delivery?: string | null; error?: string }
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
    agentReadLimited: false,
    agentReadCalls: [],
    agentSends: [],
    agentSendOptions: [],
    sendGate: null,
    sendResult: { ok: true, requestId: 'req', delivery: 'admitted_queued' },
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
      if (target.agentReadHook) {
        const result = target.agentReadHook(chatId, limit, target.agentReadCalls.length)
        return {
          ok: result.ok,
          entries: result.ok ? ctxClone(result.entries) : [],
          limited: result.limited === true,
          state: result.state ?? null,
          ...(result.ok ? {} : { error: result.error ?? 'agent read failed' }),
        }
      }
      return { ok: target.agentReadOk, entries: target.agentReadOk ? ctxClone(target.agentReadEntries) : [], limited: target.agentReadLimited, state: null, ...(target.agentReadOk ? {} : { error: 'agent read failed' }) }
    },
    async agentSend(chatId: string, text: string, options?: { now?: boolean }) {
      if (target.sendGate) {
        const gate = target.sendGate
        target.sendGate = null
        gate.hit()
        await gate.promise
      }
      target.agentSends.push({ chatId, text })
      target.agentSendOptions.push(options)
      return { ...target.sendResult }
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

async function ctxStorageKey(): Promise<string> {
  return LEGACY_STORAGE_KEY
}

function ctxFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createNetServer()
    server.once('error', rejectPort)
    server.listen(0, '0.0.0.0', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        rejectPort(new Error('no port'))
        return
      }
      const port = address.port
      server.close(() => resolvePort(port))
    })
  })
}

type TestHttpResponse = {
  status: number
  text: string
  json: () => unknown
}

function ctxRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<TestHttpResponse> {
  return new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: {
          ...(options.headers ?? {}),
          ...(options.body !== undefined
            ? { 'content-length': String(Buffer.byteLength(options.body)) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolveResponse({
            status: res.statusCode ?? 0,
            text,
            json: () => (text.length > 0 ? JSON.parse(text) : null),
          })
        })
      },
    )
    req.on('error', rejectResponse)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function ctxPostJson(port: number, path: string, body: unknown): Promise<TestHttpResponse> {
  return ctxRequest(port, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function mountContextWorker(
  decisions: StoredDecision[],
  options: { enableMobileWeb?: boolean; prepareState?: (target: CtxState) => void } = {},
): Promise<{
  worker: TestWorker
  target: CtxState
  runtime: () => WorkerRuntime | null
  root: string
  port: number | null
}> {
  const target = ctxState()
  options.prepareState?.(target)
  const root = mkdtempSync(join(tmpdir(), 'task-flow-ctx-'))
  const port = options.enableMobileWeb === true ? await ctxFreePort() : null
  const settings = {
    orchestratorBot: 'Orch',
    enableMobileWeb: options.enableMobileWeb === true,
    ...(port !== null ? { mobileWebPort: port } : {}),
  }
  const host = mockHost({
    settings,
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
        mobileInterfaces: (options.enableMobileWeb === true
          ? { en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }] }
          : {}) as never,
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
  if (port !== null) {
    await ctxWaitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.listening === true && snapshot.mobileWeb.port === port
    }, 'ctx server listening')
  } else {
    await ctxWaitUntil(() => worker.host.callsOf('statusBar.update').length >= 2, 'ctx runtime startup')
  }
  return { worker, target, runtime: () => runtime, root, port }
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

test('#83 needs-you context: multi-decision item is fail-closed per item/top-level with sub-question ids+contexts', async () => {
  const mk = (
    decisionId: string,
    ask: string,
    context: string,
    createdAt: number,
    targetChatId = 'chat-pm',
  ): StoredDecision => ({
    decisionId,
    sessionId: 'chat-root',
    targetChatId,
    targetBot: 'PM',
    ask,
    options: [{ label: 'A' }, { label: 'B' }],
    context,
    status: 'open',
    createdAt,
    updatedAt: createdAt,
  })
  const { worker, target } = await mountContextWorker([
    mk('dec-b', '通知渠道？', '渠道背景 B', 2),
    mk('dec-a', '是否灰度？', '灰度背景 A', 1),
  ])
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-multi',
      number: 5,
      title: '合并发布',
      status: 'needs_you',
      version: 2,
      chat: { id: 'chat-root' },
      question: {
        text: '请确认发布',
        gist: '汇总背景',
        decisions: [
          { question: '是否灰度？', options: [{ label: 'A' }, { label: 'B' }] },
          { question: '通知渠道？', options: [{ label: 'A' }, { label: 'B' }] },
        ],
      },
    })
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '下游原话' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentReadCalls.length = 0

    const context = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
    })) as {
      decisionId?: string
      question: {
        decisions: { question: string; decisionId?: string; context?: string }[]
      }
      items: {
        itemNumber: number
        decisionId?: string
        decisionIds?: string[]
        coreSummary?: string
        sourceChain?: { role: string; chatId?: string }[]
        downstreamChatId?: string
        downstreamBotName?: string
        question?: { decisions: { question: string; decisionId?: string; context?: string }[] }
      }[]
      explanation: {
        coreSummary?: string
        fallbackContext?: string
        sourceChain?: { role: string; chatId?: string }[]
      }
      storedDecisions?: unknown[]
    }
    assert.equal(context.decisionId, undefined, 'no explicit decision targets a merged item: fail closed')
    const item = context.items.find((entry) => entry.itemNumber === 5)!
    assert.equal(item.decisionId, undefined)
    assert.deepEqual(item.decisionIds, ['dec-a', 'dec-b'])
    assert.equal(item.coreSummary, '汇总背景', 'core summary keeps only the distinct gist, never one sub-context')
    assert.equal(item.downstreamChatId, 'chat-pm')
    assert.equal(item.downstreamBotName, 'PM')
    assert.deepEqual(item.sourceChain?.map((hop) => hop.role), ['originator', 'relay'])
    assert.equal(item.question?.decisions[0]?.decisionId, 'dec-a')
    assert.equal(item.question?.decisions[0]?.context, '灰度背景 A')
    assert.equal(item.question?.decisions[1]?.decisionId, 'dec-b')
    assert.equal(item.question?.decisions[1]?.context, '渠道背景 B')
    assert.equal(context.question.decisions[0]?.decisionId, 'dec-a')
    assert.equal(context.question.decisions[0]?.context, '灰度背景 A')
    assert.equal(context.question.decisions[1]?.decisionId, 'dec-b')
    assert.equal(context.question.decisions[1]?.context, '渠道背景 B')
    assert.equal(context.explanation.coreSummary, '汇总背景')
    assert.equal(context.explanation.fallbackContext, undefined)
    assert.deepEqual(context.explanation.sourceChain?.map((hop) => hop.role), ['originator', 'relay'])
    assert.deepEqual(context.storedDecisions, [])

    const downstream = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
      source: 'downstream',
    })) as { explanation: { sourceChatId: string; entries: { markdown: string }[] } }
    assert.equal(downstream.explanation.sourceChatId, 'chat-pm', 'same-source multi decisions still read the downstream words')
    assert.deepEqual(downstream.explanation.entries.map((entry) => entry.markdown), ['下游原话'])
  } finally {
    await worker.deactivate()
  }
})

test('#83 needs-you context: cross-source multi decisions omit card-level source fields and equal gists are dropped', async () => {
  const mk = (
    decisionId: string,
    ask: string,
    targetChatId: string,
    createdAt: number,
  ): StoredDecision => ({
    decisionId,
    sessionId: 'chat-root',
    targetChatId,
    targetBot: 'PM',
    ask,
    options: [{ label: 'A' }, { label: 'B' }],
    context: `context-${decisionId}`,
    status: 'open',
    createdAt,
    updatedAt: createdAt,
  })
  const { worker, target } = await mountContextWorker([
    mk('d-x', '问题X', 'chat-pm', 1),
    mk('d-y', '问题Y', 'chat-other', 2),
    mk('d-8a', '问题八A', 'chat-pm', 3),
    mk('d-8b', '问题八B', 'chat-pm', 4),
  ])
  try {
    target.itemsByBot['bot-orch']!.push(
      {
        uid: 'item-cross',
        number: 7,
        title: '跨源合并',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: {
          text: '请确认',
          gist: '跨源背景',
          decisions: [
            { question: '问题X', options: [{ label: 'A' }, { label: 'B' }] },
            { question: '问题Y', options: [{ label: 'A' }, { label: 'B' }] },
          ],
        },
      },
      {
        uid: 'item-same-gist',
        number: 8,
        title: '同源标题',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: {
          text: '请确认',
          gist: '同源标题',
          decisions: [
            { question: '问题八A', options: [{ label: 'A' }, { label: 'B' }] },
            { question: '问题八B', options: [{ label: 'A' }, { label: 'B' }] },
          ],
        },
      },
    )
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '铺垫' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const cross = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 7,
    })) as {
      items: {
        itemNumber: number
        decisionId?: string
        decisionIds?: string[]
        coreSummary?: string
        sourceChain?: unknown
        downstreamChatId?: string
        downstreamBotName?: string
      }[]
      explanation: { sourceChain?: unknown; fallbackContext?: string }
      downstreamChatId?: string
      downstreamBotName?: string
    }
    const crossItem = cross.items.find((entry) => entry.itemNumber === 7)!
    assert.deepEqual(crossItem.decisionIds, ['d-x', 'd-y'])
    assert.equal(crossItem.decisionId, undefined)
    assert.equal(crossItem.coreSummary, '跨源背景')
    assert.equal(crossItem.sourceChain, undefined)
    assert.equal(crossItem.downstreamChatId, undefined)
    assert.equal(crossItem.downstreamBotName, undefined)
    assert.equal(cross.explanation.sourceChain, undefined)
    assert.equal(cross.explanation.fallbackContext, undefined)
    assert.equal(cross.downstreamChatId, undefined)
    assert.equal(cross.downstreamBotName, undefined)
    assert.equal(crossItem.decisionId === 'd-x' || crossItem.decisionId === 'd-y', false)

    const sameGist = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 8,
    })) as {
      items: { itemNumber: number; coreSummary?: string; decisionIds?: string[]; downstreamChatId?: string }[]
    }
    const item8 = sameGist.items.find((entry) => entry.itemNumber === 8)!
    assert.deepEqual(item8.decisionIds, ['d-8a', 'd-8b'])
    assert.equal(item8.coreSummary, undefined, 'a gist equal to the title is not surfaced as summary')
    assert.equal(item8.downstreamChatId, 'chat-pm')
  } finally {
    await worker.deactivate()
  }
})

test('#83 dual itemNumber+decisionId uses the multi-decision assignment while single-resolution still works', async () => {
  const mk = (decisionId: string, ask: string, createdAt: number): StoredDecision => ({
    decisionId,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask,
    options: [{ label: 'A' }, { label: 'B' }],
    status: 'open',
    createdAt,
    updatedAt: createdAt,
  })
  const { worker, target } = await mountContextWorker([
    mk('dec-one', '问题一', 1),
    mk('dec-two', '问题二', 2),
    mk('dec-extra', '问题三', 3),
  ])
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-dual',
      number: 9,
      title: '双题卡',
      status: 'needs_you',
      version: 1,
      chat: { id: 'chat-root' },
      question: {
        text: '请确认',
        decisions: [
          { question: '问题一', options: [{ label: 'A' }, { label: 'B' }] },
          { question: '问题二', options: [{ label: 'A' }, { label: 'B' }] },
        ],
      },
    })
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '铺垫' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const explicit = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 9,
      decisionId: 'dec-two',
    })) as { itemNumber?: number; decisionId?: string; explanation: { fallbackContext?: string } }
    assert.equal(explicit.itemNumber, 9)
    assert.equal(explicit.decisionId, 'dec-two')
    assert.equal(explicit.explanation.fallbackContext, undefined)

    let rejected = false
    try {
      await worker.request('taskflow.getNeedsYouContext', {
        chatId: 'chat-root',
        itemNumber: 9,
        decisionId: 'dec-extra',
      })
    } catch {
      rejected = true
    }
    assert.equal(rejected, true, 'a decision bound to another item is still rejected')
  } finally {
    await worker.deactivate()
  }
})

// --- #85 T1: orchestrator brief extraction (pure) ------------------------------------------
const briefMsg = (role: 'user' | 'assistant', text: string): Record<string, unknown> => ({
  kind: 'message',
  role,
  text,
})
const internalMail = (from: string, body = '内部邮件正文'): Record<string, unknown> => ({
  kind: 'message',
  role: 'user',
  text: `──── From: ${from} ────\nSubject: 例行\n\n${body}`,
})

test('#85 T1 常规态：真实 owner 后连续 2 条 assistant（长报告 + 尾句）正序完整返回 latestBurst', () => {
  const raw = [
    briefMsg('user', '老板提问：进度如何？'),
    briefMsg('assistant', '第一段长报告\n这里是很长的细节内容'),
    briefMsg('assistant', '尾句：请拍板'),
  ]
  const brief = extractOrchestratorBrief(raw, speakerContext)
  assert.deepEqual(
    brief.latestBurst.map((entry) => entry.markdown),
    ['第一段长报告\n这里是很长的细节内容', '尾句：请拍板'],
  )
  assert.equal(brief.waitingForReply, false)
  assert.equal(brief.latestUserMarkdown, undefined)
  assert.equal(brief.hasMoreEarlier, true, 'owner 提问及其更早对话进入 earlierPool')
  assert.equal(brief.emptyReason, undefined)
  assert.equal(brief.windowLimited, false)
})

test('#85 T1 内部 Bot/插件/Worker 来信不截断连续回复、不误置 waitingForReply', () => {
  const raw = [
    briefMsg('user', '老板提问'),
    briefMsg('assistant', '回复A'),
    internalMail('plugin:task-flow', '插件内部催办'),
    internalMail('STRUCTWORKER_abc', 'Worker 来信'),
    briefMsg('assistant', '回复B'),
  ]
  const brief = extractOrchestratorBrief(raw, speakerContext)
  assert.deepEqual(brief.latestBurst.map((entry) => entry.markdown), ['回复A', '回复B'])
  assert.equal(brief.waitingForReply, false, '内部邮件既不切断 burst 也不触发等待态')
})

test('#85 T1 等待回复态：最后一条为真实 owner → waitingForReply、latestUserMarkdown 准确、上一轮 assistant 回退', () => {
  const raw = [
    briefMsg('assistant', '开场白'),
    briefMsg('user', '第一问'),
    briefMsg('assistant', '上一轮有效回复'),
    briefMsg('user', '第二问（最新，未获回复）'),
  ]
  const brief = extractOrchestratorBrief(raw, speakerContext)
  assert.equal(brief.waitingForReply, true)
  assert.equal(brief.latestUserMarkdown, '第二问（最新，未获回复）')
  assert.deepEqual(brief.latestBurst.map((entry) => entry.markdown), ['上一轮有效回复'])
})

test('#85 T1 极端边界：最后一条真实 owner 之后仅有内部非 owner 邮件、无 assistant → 回退上一轮不空白', () => {
  const raw = [
    briefMsg('assistant', '开场白'),
    briefMsg('user', '第一问'),
    briefMsg('assistant', '上一轮回复'),
    briefMsg('user', '第二问'),
    internalMail('plugin:task-flow', '插件催办'),
  ]
  const brief = extractOrchestratorBrief(raw, speakerContext)
  assert.equal(brief.waitingForReply, true)
  assert.equal(brief.latestUserMarkdown, '第二问')
  assert.deepEqual(brief.latestBurst.map((entry) => entry.markdown), ['上一轮回复'])
})

test('#85 T1 无真实 owner 兜底：窗口内无 owner → 返回末尾连续 assistant', () => {
  const allAssistant = extractOrchestratorBrief(
    [briefMsg('assistant', 'A0'), briefMsg('assistant', 'A1'), briefMsg('assistant', 'A2')],
    speakerContext,
  )
  assert.deepEqual(allAssistant.latestBurst.map((entry) => entry.markdown), ['A0', 'A1', 'A2'])
  assert.equal(allAssistant.waitingForReply, false)
  assert.equal(allAssistant.hasMoreEarlier, false)

  const withLeadingMail = extractOrchestratorBrief(
    [internalMail('plugin:task-flow', '更早的内部邮件'), briefMsg('assistant', 'A0'), briefMsg('assistant', 'A1')],
    speakerContext,
  )
  assert.deepEqual(withLeadingMail.latestBurst.map((entry) => entry.markdown), ['A0', 'A1'])
  assert.equal(withLeadingMail.hasMoreEarlier, true, '末尾连续段之前的内容归入 earlierPool')
})

test('#85 T1 空态：全是 tool/system/NO_REPLY → emptyReason、latestBurst=[]', () => {
  const brief = extractOrchestratorBrief(
    [
      { kind: 'tool', name: 'read' },
      { kind: 'system', role: 'system', text: '系统噪声' },
      briefMsg('assistant', 'NO_REPLY'),
      briefMsg('assistant', '`NO_REPLY`'),
    ],
    speakerContext,
  )
  assert.equal(brief.emptyReason, 'no_readable_messages')
  assert.deepEqual(brief.latestBurst, [])
  assert.equal(brief.waitingForReply, false)

  const paged = extractOrchestratorBrief(
    [{ kind: 'tool', name: 'read' }, briefMsg('assistant', 'NO_REPLY')],
    speakerContext,
    { includeEarlier: true },
  )
  assert.deepEqual(paged.earlierEntries, [])
  assert.equal(paged.hasMoreEarlier, false)
})

test('#85 T1 清洗校验：task-flow/Payload/Agent mail/From/NO_REPLY/reasoning 全被清洗，botName 透传', () => {
  const raw = [
    briefMsg('user', '老板'),
    briefMsg('assistant', '[task-flow:dispatch] 正文第一段'),
    briefMsg('assistant', '[Payload: {"a":1}] 正文第二段'),
    briefMsg('assistant', '[Agent mail] 正文第三段'),
    briefMsg('assistant', '──── From: plugin:task-flow ────\nSubject: 例行\n\n正文第四段'),
    briefMsg('assistant', 'NO_REPLY'),
    {
      kind: 'message',
      role: 'assistant',
      blocks: [
        { type: 'reasoning', text: '这是不应出现的思考过程' },
        { type: 'text', text: '正文第五段' },
      ],
    },
  ]
  const brief = extractOrchestratorBrief(raw, speakerContext, { botName: '编排助手' })
  assert.deepEqual(brief.latestBurst.map((entry) => entry.markdown), [
    '正文第一段',
    '正文第二段',
    '正文第三段',
    '正文第四段',
    '正文第五段',
  ])
  assert.ok(!brief.latestBurst.some((entry) => entry.markdown.includes('思考过程')), 'reasoning block 不进入正文')
  assert.ok(!brief.latestBurst.some((entry) => /task-flow:|Payload:|Agent mail|From:|NO_REPLY/.test(entry.markdown)))
  assert.equal(brief.botName, '编排助手')

  const noName = extractOrchestratorBrief([briefMsg('user', '老板'), briefMsg('assistant', '正文')], speakerContext)
  assert.equal('botName' in noName, false, '缺失 botName 不报错也不臆造')
})

test('#85 T1 「查看更早对话」按需分页：默认不返回 earlierEntries 但 hasMoreEarlier 准确；按 beforeIndex/limit 切片不重不漏', () => {
  const raw: Record<string, unknown>[] = []
  for (let i = 0; i < 6; i += 1) {
    raw.push(briefMsg('user', `问${i}`))
    raw.push(briefMsg('assistant', `答${i}`))
  }
  // last owner at raw index 10, trailing assistant at 11 → regular burst=[答5], earlierPool=0..10.
  const defaultBrief = extractOrchestratorBrief(raw, speakerContext)
  assert.equal('earlierEntries' in defaultBrief, false, '未请求时不返回 earlierEntries')
  assert.equal(defaultBrief.hasMoreEarlier, true)

  const paged = extractOrchestratorBrief(raw, speakerContext, { includeEarlier: true, earlierLimit: 3 })
  assert.deepEqual(paged.earlierEntries?.map((entry) => entry.markdown), ['问4', '答4', '问5'], '取末尾 3 条正序')
  assert.deepEqual(paged.earlierEntries?.map((entry) => entry.index), [8, 9, 10])
  assert.equal(paged.hasMoreEarlier, true)

  const cursor = extractOrchestratorBrief(raw, speakerContext, { earlierBeforeIndex: 6, earlierLimit: 2 })
  assert.deepEqual(cursor.earlierEntries?.map((entry) => entry.markdown), ['问2', '答2'], 'index<6 的末尾 2 条')
  assert.deepEqual(cursor.earlierEntries?.map((entry) => entry.index), [4, 5])
  assert.equal(cursor.hasMoreEarlier, true)

  const edge = extractOrchestratorBrief(raw, speakerContext, { earlierBeforeIndex: 2, earlierLimit: 10 })
  assert.deepEqual(edge.earlierEntries?.map((entry) => entry.index), [0, 1])
  assert.equal(edge.hasMoreEarlier, false, '无更早条目时 hasMoreEarlier=false')
})

test('#85 FIX1 P1-1 未解析邮件头/协议标记的 user 消息不算真实 owner', () => {
  const unresolvedHeader = '──── From: 外部助手 (orca_session_id:missing-bot) ────\nSubject: 例行\n\n内部进展'
  const raw = [
    briefMsg('user', '老板提问'),
    briefMsg('assistant', 'A0'),
    briefMsg('user', unresolvedHeader),
    briefMsg('assistant', 'A1'),
  ]
  const brief = extractOrchestratorBrief(raw, speakerContext)
  assert.equal(brief.waitingForReply, false)
  assert.deepEqual(brief.latestBurst.map((entry) => entry.markdown), ['A0', 'A1'])
  assert.equal(brief.latestUserMarkdown, undefined)

  const plainHeader = extractOrchestratorBrief(
    [
      briefMsg('user', '老板提问'),
      briefMsg('assistant', 'A0'),
      { kind: 'message', role: 'user', text: 'From: 未知机器人\n\n内部正文' },
      briefMsg('assistant', 'A1'),
    ],
    speakerContext,
  )
  assert.equal(plainHeader.waitingForReply, false)
  assert.deepEqual(plainHeader.latestBurst.map((entry) => entry.markdown), ['A0', 'A1'])

  const markerOnly = extractOrchestratorBrief(
    [
      briefMsg('user', '老板提问'),
      briefMsg('assistant', 'A0'),
      { kind: 'message', role: 'user', text: '[Agent mail] 无发件人头的内部来信' },
      briefMsg('assistant', 'A1'),
    ],
    speakerContext,
  )
  assert.equal(markerOnly.waitingForReply, false)
  assert.deepEqual(markerOnly.latestBurst.map((entry) => entry.markdown), ['A0', 'A1'])

  const trailingUnknown = extractOrchestratorBrief(
    [briefMsg('user', '老板提问'), briefMsg('assistant', 'A0'), briefMsg('user', unresolvedHeader)],
    speakerContext,
  )
  assert.equal(trailingUnknown.waitingForReply, false, '末尾未解析邮件头不触发等待态')
  assert.equal(trailingUnknown.latestUserMarkdown, undefined)
  assert.deepEqual(trailingUnknown.latestBurst.map((entry) => entry.markdown), ['A0'])
})

test('#85 FIX1 P1-2 无 owner 窗口跨过内部非 owner 邮件保留全部 assistant 回复', () => {
  const brief = extractOrchestratorBrief(
    [
      briefMsg('assistant', '报告A'),
      internalMail('plugin:task-flow', '中间来信'),
      briefMsg('assistant', '补充B'),
      { kind: 'message', role: 'user', text: '[Agent mail] 无映射内部信' },
      briefMsg('assistant', '补充C'),
    ],
    speakerContext,
  )
  assert.deepEqual(brief.latestBurst.map((entry) => entry.markdown), ['报告A', '补充B', '补充C'])
  assert.equal(brief.emptyReason, undefined)
  assert.equal(brief.waitingForReply, false)

  const trailingMail = extractOrchestratorBrief(
    [briefMsg('assistant', '报告A'), internalMail('plugin:task-flow', '尾部催办')],
    speakerContext,
  )
  assert.deepEqual(trailingMail.latestBurst.map((entry) => entry.markdown), ['报告A'])
  assert.equal(trailingMail.emptyReason, undefined)
})

test('#85 FIX1 P2-4 相邻协议块全部剔除且真实引用链接保留', () => {
  assert.equal(cleanExplanationMarkdown('[Agent mail][Payload: {"a":1}] 正文'), '正文')
  assert.equal(cleanExplanationMarkdown('[tool call][Payload: {"b":2}]\n续行'), '续行')
  assert.equal(
    cleanExplanationMarkdown('参考 [tool docs][ref] 与 [说明][1]'),
    '参考 [tool docs][ref] 与 [说明][1]',
  )
})

const windowMessage = (markdown: string, role: 'user' | 'assistant' = 'assistant') =>
  briefMsg(role, markdown)

const oldWindowWithOwner = (): Record<string, unknown>[] => {
  const raw: Record<string, unknown>[] = []
  for (let i = 0; i < 60; i += 1) {
    if (i === 58) raw.push(windowMessage('owner-q', 'user'))
    else raw.push(windowMessage(`m-${i}`))
  }
  return raw
}

test('#85 FIX1 P2-3 窗口漂移与 60→100 扩窗按锚点翻页均零重复', () => {
  const oldWindow = oldWindowWithOwner()
  const first = extractOrchestratorBrief(oldWindow, speakerContext, { includeEarlier: true, earlierLimit: 10 })
  const firstMarks = (first.earlierEntries ?? []).map((entry) => entry.markdown)
  assert.equal(firstMarks[0], 'm-49')
  assert.match(first.earlierCursor ?? '', /^49:[0-9a-f]{8}:[0-9a-f]{8}$/)

  // Append #60 and reread the last 60 entries: every old index drifts by -1.
  const driftedWindow = [
    ...oldWindow.slice(1),
    windowMessage('m-60'),
  ]
  const second = extractOrchestratorBrief(driftedWindow, speakerContext, {
    includeEarlier: true,
    earlierBeforeAnchor: first.earlierCursor,
    earlierLimit: 10,
  })
  const secondMarks = (second.earlierEntries ?? []).map((entry) => entry.markdown)
  assert.equal(secondMarks[secondMarks.length - 1], 'm-48', 'relocated boundary ends strictly before m-49')
  assert.equal(secondMarks.some((mark) => firstMarks.includes(mark)), false, 'zero duplicates across drift')

  // 60 → 100 expansion adds 40 older entries, shifting existing raw indices by +40.
  const expandedWindow: Record<string, unknown>[] = []
  for (let i = 0; i < 40; i += 1) expandedWindow.push(windowMessage(`older-${i}`))
  for (let i = 0; i < 60; i += 1) {
    if (i === 58) expandedWindow.push(windowMessage('owner-q', 'user'))
    else expandedWindow.push(windowMessage(`m-${i}`))
  }
  const expanded = extractOrchestratorBrief(expandedWindow, speakerContext, {
    includeEarlier: true,
    earlierBeforeAnchor: first.earlierCursor,
    earlierLimit: 10,
  })
  const expandedMarks = (expanded.earlierEntries ?? []).map((entry) => entry.markdown)
  assert.equal(expandedMarks[expandedMarks.length - 1], 'm-48')
  assert.equal(expandedMarks.some((mark) => firstMarks.includes(mark)), false, 'zero duplicates after expansion')
  assert.equal(expanded.windowShifted, undefined)

  // An anchor whose message fell out of the window reports windowShifted instead of guessing.
  const oldestPage = extractOrchestratorBrief(oldWindow, speakerContext, {
    includeEarlier: true,
    earlierBeforeIndex: 1,
    earlierLimit: 10,
  })
  assert.match(oldestPage.earlierCursor ?? '', /^0:[0-9a-f]{8}:[0-9a-f]{8}$/)
  const shifted = extractOrchestratorBrief(driftedWindow, speakerContext, {
    includeEarlier: true,
    earlierBeforeAnchor: oldestPage.earlierCursor,
    earlierLimit: 10,
  })
  assert.equal(shifted.windowShifted, true)
  assert.deepEqual(shifted.earlierEntries, [])
})

test('#85 FIX2 P1-1 真实用户链接/检查块/owner-answer 仍是 owner，首部邮件头仍为内部信封', () => {
  const linkText = '请看 [tool docs](https://example.org) 后再确认'
  assert.equal(cleanExplanationMarkdown(linkText), linkText)
  const linkBrief = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', linkText)],
    speakerContext,
  )
  assert.equal(linkBrief.waitingForReply, true)
  assert.equal(linkBrief.latestUserMarkdown, linkText)
  assert.deepEqual(linkBrief.latestBurst.map((entry) => entry.markdown), ['旧回复'])

  const refText = '参考 [Agent mail][mail-ref] 说明\n\n[mail-ref]: https://example.org'
  const refBrief = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', refText)],
    speakerContext,
  )
  assert.equal(refBrief.waitingForReply, true)
  assert.equal(refBrief.latestUserMarkdown, refText)

  const checked = appendOwnerMessageCheckBlock('请确认一下进展', [
    { kind: 'decision', decisionId: 'dec-check', ask: '是否继续' },
  ])
  assert.ok(checked.includes('[task-flow:owner-message-check]'))
  const checkedBrief = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', checked)],
    speakerContext,
  )
  assert.equal(checkedBrief.waitingForReply, true)
  assert.equal(checkedBrief.latestUserMarkdown, '请确认一下进展')
  const checkedBoundary = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', checked), briefMsg('assistant', '新回复')],
    speakerContext,
  )
  assert.equal(checkedBoundary.waitingForReply, false)
  assert.deepEqual(checkedBoundary.latestBurst.map((entry) => entry.markdown), ['新回复'])

  const ownerAnswer = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    itemNumber: 5,
    itemVersion: 2,
    itemTitle: '确认发布',
    questions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
    answers: [{ questionIndex: 0, optionIndexes: [0], text: '同意继续' }],
  })
  assert.ok(ownerAnswer.includes('[task-flow:owner-answer]'))
  const answerBrief = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', ownerAnswer)],
    speakerContext,
  )
  assert.equal(answerBrief.waitingForReply, true)
  assert.match(answerBrief.latestUserMarkdown ?? '', /同意继续/)
  assert.ok(!(answerBrief.latestUserMarkdown ?? '').includes('task-flow:owner-answer'))
  const answerBoundary = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', ownerAnswer), briefMsg('assistant', '收到拍板')],
    speakerContext,
  )
  assert.equal(answerBoundary.waitingForReply, false)
  assert.deepEqual(answerBoundary.latestBurst.map((entry) => entry.markdown), ['收到拍板'])

  const headerRaw = '──── From: 其他助手 (orca_session_id:missing-bot) ────\n内部消息'
  const headerBrief = extractOrchestratorBrief(
    [
      briefMsg('user', '老板提问'),
      briefMsg('assistant', '报告A'),
      briefMsg('user', headerRaw),
      briefMsg('assistant', '报告B'),
    ],
    speakerContext,
  )
  assert.equal(headerBrief.waitingForReply, false)
  assert.equal(headerBrief.latestUserMarkdown, undefined)
  assert.deepEqual(headerBrief.latestBurst.map((entry) => entry.markdown), ['报告A', '报告B'])
})

test('#85 FIX2 P2-3 重复短消息保留全部 10 条且漂移翻页严格接续，歧义上下文返回 windowShifted', () => {
  const raw: Record<string, unknown>[] = []
  for (let i = 0; i < 60; i += 1) {
    if (i === 58) raw.push(windowMessage('owner-q', 'user'))
    else if (i === 49 || i === 51) raw.push(windowMessage('收到'))
    else raw.push(windowMessage(`m-${i}`))
  }
  const first = extractOrchestratorBrief(raw, speakerContext, { includeEarlier: true, earlierLimit: 10 })
  const firstMarks = (first.earlierEntries ?? []).map((entry) => entry.markdown)
  assert.equal(firstMarks.length, 10, 'same-page duplicate short messages are both preserved')
  assert.equal(firstMarks.filter((mark) => mark === '收到').length, 2)
  assert.equal(firstMarks[0], '收到')
  assert.match(first.earlierCursor ?? '', /^49:[0-9a-f]{8}:[0-9a-f]{8}$/)

  const drifted = [...raw.slice(2), windowMessage('m-60'), windowMessage('m-61')]
  const second = extractOrchestratorBrief(drifted, speakerContext, {
    includeEarlier: true,
    earlierBeforeAnchor: first.earlierCursor,
    earlierLimit: 10,
  })
  assert.equal(second.windowShifted, undefined)
  const secondMarks = (second.earlierEntries ?? []).map((entry) => entry.markdown)
  assert.deepEqual(
    secondMarks,
    Array.from({ length: 10 }, (_, offset) => `m-${39 + offset}`),
  )
  assert.equal(secondMarks[secondMarks.length - 1], 'm-48')
  assert.equal(secondMarks.some((mark) => firstMarks.includes(mark)), false, 'zero duplicate / zero gap')

  const repeated: Record<string, unknown>[] = []
  for (let i = 0; i < 20; i += 1) repeated.push(windowMessage('收到'))
  repeated.push(windowMessage('老板问', 'user'))
  repeated.push(windowMessage('最新回复'))
  const repeatedPage = extractOrchestratorBrief(repeated, speakerContext, {
    includeEarlier: true,
    earlierLimit: 5,
  })
  assert.match(repeatedPage.earlierCursor ?? '', /^16:[0-9a-f]{8}:[0-9a-f]{8}$/)
  const ambiguous = extractOrchestratorBrief(repeated, speakerContext, {
    includeEarlier: true,
    earlierBeforeAnchor: repeatedPage.earlierCursor,
    earlierLimit: 5,
  })
  assert.equal(ambiguous.windowShifted, true, 'ambiguous repeated context must never guess')
  assert.deepEqual(ambiguous.earlierEntries, [])
})

test('#85 FIX2 P2-4 合法引用定义的两个标签都命中协议关键字时完整保留', () => {
  const markdown = '[tool docs][tool]\n\n[tool]: https://example.org'
  assert.equal(cleanExplanationMarkdown(markdown), markdown)
  assert.equal(cleanExplanationMarkdown('[Agent mail][Payload: {"a":1}]\n正文'), '正文')
})


test('#85 FIX3 P1-1 Payload 内含 Markdown 链接仍算内部信封，合法引用 [Agent mail][Reply] 仍是 owner', () => {
  const payloadLink = '[Payload: {"text":"查看 [文档](https://example.org)"}]\n内部正文'
  const brief = extractOrchestratorBrief(
    [
      briefMsg('user', '问题'),
      briefMsg('assistant', '汇报'),
      briefMsg('user', payloadLink),
      briefMsg('assistant', '补充'),
    ],
    speakerContext,
  )
  assert.equal(brief.waitingForReply, false)
  assert.equal(brief.latestUserMarkdown, undefined)
  assert.deepEqual(
    brief.latestBurst.map((entry) => entry.markdown),
    ['汇报', '补充'],
  )

  const noSupplement = extractOrchestratorBrief(
    [briefMsg('user', '问题'), briefMsg('assistant', '汇报'), briefMsg('user', payloadLink)],
    speakerContext,
  )
  assert.equal(noSupplement.waitingForReply, false, '内部 Payload 不能被当成最新用户消息')
  assert.equal(noSupplement.latestUserMarkdown, undefined)
  assert.deepEqual(noSupplement.latestBurst.map((entry) => entry.markdown), ['汇报'])

  const refText = '[Agent mail][Reply]\n\n[Reply]: https://example.org'
  const refBrief = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', refText)],
    speakerContext,
  )
  assert.equal(refBrief.waitingForReply, true, '合法 Markdown 引用仍是真实 owner 边界')
  assert.equal(refBrief.latestUserMarkdown, refText)
  assert.deepEqual(refBrief.latestBurst.map((entry) => entry.markdown), ['旧回复'])
})

test('#85 FIX3 P2-1 owner-message-check 同名链接与行内提及完整保留，真实清单尾部仍剥离', () => {
  const linkOnly = '[task-flow:owner-message-check](https://example.org) 是什么？'
  assert.equal(cleanExplanationMarkdown(linkOnly), linkOnly)
  const prose = '正文\n\n[task-flow:owner-message-check](https://example.org) 链接说明\n后续段落'
  assert.equal(cleanExplanationMarkdown(prose), prose)
  const inlineMention = '请参考 [task-flow:owner-message-check] 的说明\n后续段落'
  assert.equal(cleanExplanationMarkdown(inlineMention), inlineMention)

  const appended = appendOwnerMessageCheckBlock('请确认进展', [
    { kind: 'decision', decisionId: 'dec-r3', ask: '是否继续' },
    { kind: 'item', itemNumber: 5, title: '发布确认', version: 2 },
  ])
  assert.equal(cleanExplanationMarkdown(appended), '请确认进展')
})

test('#85 FIX3 P2-2 cleanExplanationMarkdown 超长左方括号串保持线性耗时', () => {
  const input = '['.repeat(80000)
  const started = Date.now()
  const cleaned = cleanExplanationMarkdown(input)
  const elapsed = Date.now() - started
  assert.equal(cleaned, input)
  assert.ok(elapsed < 150, `expected <150ms, got ${elapsed}ms`)
})

test('#85 FIX3 P2-3 独立决策与批量拍板清洗后无 decision=/title: 头部残留且答案正文完整', () => {
  const single = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    decisionId: 'dec-a',
    questions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
    answers: [{ questionIndex: 0, optionIndexes: [0], text: '同意继续' }],
  })
  const singleMarkdown = cleanExplanationMarkdown(single)
  assert.ok(singleMarkdown.length > 0)
  assert.ok(!/^decision=/m.test(singleMarkdown), 'single decision= header must be stripped')
  assert.doesNotMatch(singleMarkdown, /^(?:decisionId|chatId|itemTitle|title)\s*:/m)
  assert.match(singleMarkdown, /同意继续/)

  const batch = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        itemTitle: '条目一',
        questions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
        answers: [{ questionIndex: 0, optionIndexes: [0], text: '第一项同意' }],
      },
      {
        decisionId: 'dec-b',
        itemTitle: '条目二',
        questions: [{ question: '发布？', options: [{ label: '是' }, { label: '否' }] }],
        answers: [
          {
            questionIndex: 0,
            optionIndexes: [],
            text: '第二项自由文本\ntitle: 保留在正文 decision=保留',
          },
        ],
      },
    ],
  })
  const batchMarkdown = cleanExplanationMarkdown(batch)
  assert.ok(!/^decision=/m.test(batchMarkdown), 'batch decision= header must be stripped')
  assert.ok(!/^title\s*:/m.test(batchMarkdown), 'batch title header must be stripped')
  assert.ok(!/^itemTitle\s*:/m.test(batchMarkdown))
  assert.match(batchMarkdown, /第一项同意/)
  assert.match(batchMarkdown, /第二项自由文本/)
  assert.match(batchMarkdown, /title: 保留在正文 decision=保留/)
})


test('#85 R4 P1-1 Payload 内含未转义内层方括号定义样文本仍判内部信封', () => {
  const payload = '[Payload: {"text":"[文档]: https://example.org"}]\n内部正文'
  const base = [
    briefMsg('user', '问题'),
    briefMsg('assistant', '汇报'),
    briefMsg('user', payload),
  ]
  const withoutSupplement = extractOrchestratorBrief(base, speakerContext)
  assert.equal(withoutSupplement.waitingForReply, false)
  assert.deepEqual(
    withoutSupplement.latestBurst.map((entry) => entry.markdown),
    ['汇报'],
  )
  assert.ok(
    !(withoutSupplement.latestUserMarkdown ?? '').includes('Payload'),
    'latestUserMarkdown 不能包含内部 Payload',
  )

  const withSupplement = extractOrchestratorBrief(
    [...base, briefMsg('assistant', '补充')],
    speakerContext,
  )
  assert.equal(withSupplement.waitingForReply, false)
  assert.deepEqual(
    withSupplement.latestBurst.map((entry) => entry.markdown),
    ['汇报', '补充'],
  )
  assert.ok(
    !(withSupplement.latestUserMarkdown ?? '').includes('Payload'),
    'latestUserMarkdown 不能包含内部 Payload',
  )
})

test('#85 R4 P2-1 空清单与裸 owner-message-check 标记完整保留不丢用户边界', () => {
  const bare = '[task-flow:owner-message-check]'
  const twoLines =
    '本会话仍有以下未决事项，请对照本次 owner 消息逐项核对：\n' +
    '仅关闭/推进/作废已被本消息回答或替代的项，多条并存时严禁误关未提及项。'
  for (const input of [`正文\n\n${bare}`, bare, `正文\n\n${bare}\n${twoLines}`]) {
    assert.equal(cleanExplanationMarkdown(input), input)
  }
  const brief = extractOrchestratorBrief(
    [briefMsg('assistant', '旧回复'), briefMsg('user', bare)],
    speakerContext,
  )
  assert.equal(brief.waitingForReply, true, '裸 owner-message-check 仍是真实用户边界')
  assert.equal(brief.latestUserMarkdown, bare)

  const appended = appendOwnerMessageCheckBlock('请确认', [
    { kind: 'decision', decisionId: 'dec-r4', ask: '是否继续' },
  ])
  assert.equal(cleanExplanationMarkdown(appended), '请确认')
})

test('#85 R4 P2-2 单行与多行引用定义候选均保持线性耗时', () => {
  const singleInput = '['.repeat(80000)
  let started = Date.now()
  const singleOut = cleanExplanationMarkdown(singleInput)
  const singleElapsed = Date.now() - started
  assert.equal(singleOut, singleInput)
  assert.ok(singleElapsed < 150, `single expected <150ms, got ${singleElapsed}ms`)

  const multiRaw = '[x]\n'.repeat(20000)
  started = Date.now()
  const multiOut = cleanExplanationMarkdown(multiRaw)
  const multiElapsed = Date.now() - started
  assert.equal(multiRaw.length, 80000)
  // cleanExplanationMarkdown trims the trailing newline; every line itself must stay intact.
  assert.equal(multiOut, multiRaw.slice(0, -1))
  assert.ok(multiElapsed < 150, `multi expected <150ms, got ${multiElapsed}ms`)
})


// --- #85 T1: service integration --------------------------------------------------------
type BriefResult = {
  chatId: string
  closed?: boolean
  orchestratorBrief?: {
    botName?: string
    latestBurst: { markdown: string; index?: number }[]
    waitingForReply: boolean
    latestUserMarkdown?: string
    hasMoreEarlier: boolean
    earlierEntries?: { markdown: string; index?: number }[]
    earlierCursor?: string
    windowShifted?: boolean
    windowLimited: boolean
    closed: boolean
    emptyReason?: string
    loadError?: string
  }
  explanation: { sourceChatId: string; entries: { markdown: string }[] }
}

test('#85 T1 扩页策略：首读 60 limited 占满工具行 → 自动扩读一次至 100，windowLimited 透传', async () => {
  const { worker, target } = await mountContextWorker([])
  try {
    target.agentReadHook = (_chatId, limit) => {
      if (limit >= 100) {
        return {
          ok: true,
          limited: true,
          entries: [briefMsg('user', '老板'), briefMsg('assistant', '回复1'), briefMsg('assistant', '回复2')],
        }
      }
      return { ok: true, limited: true, entries: [{ kind: 'tool', name: 'read' }, briefMsg('assistant', 'NO_REPLY')] }
    }
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentReadCalls.length = 0
    const result = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      includeOrchestratorBrief: true,
    })) as BriefResult
    assert.deepEqual(target.agentReadCalls.map((call) => call.limit), [60, 100], '首读 60 再扩读到 100，无多余双读')
    assert.deepEqual(result.orchestratorBrief?.latestBurst.map((entry) => entry.markdown), ['回复1', '回复2'])
    assert.equal(result.orchestratorBrief?.windowLimited, true, 'windowLimited 如实透传 final read.limited')
  } finally {
    await worker.deactivate()
  }
})

test('#85 T1 场景 B（无开放 needs-you Item / 决策）仍返回 orchestratorBrief、closed、chatId', async () => {
  const { worker, target } = await mountContextWorker([])
  try {
    target.agentReadEntries = [briefMsg('user', '老板'), briefMsg('assistant', '回复')]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const result = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      includeOrchestratorBrief: true,
    })) as BriefResult
    assert.equal(result.chatId, 'chat-root')
    assert.equal(result.closed, false)
    assert.ok(result.orchestratorBrief, '无拍板项时仍正常返回 orchestratorBrief')
    assert.deepEqual(result.orchestratorBrief?.latestBurst.map((entry) => entry.markdown), ['回复'])
    assert.equal(result.orchestratorBrief?.closed, false)
    assert.equal(result.orchestratorBrief?.botName, 'Orch', '动态 botName 由 rootChatId 的 bot 解析')
  } finally {
    await worker.deactivate()
  }
})

test('#85 T1 source=downstream 与 kind:question 锚点零回归', async () => {
  const decision: StoredDecision = {
    decisionId: 'dec-ctx',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '确认发布',
    options: [{ label: '是' }, { label: '否' }],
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
      version: 1,
      chat: { id: 'chat-root' },
      question: { text: '确认发布', decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }] },
    })
    target.agentReadEntries = [
      briefMsg('assistant', '提问前的解释'),
      { kind: 'question', text: '确认发布' },
      briefMsg('assistant', '提问之后的消息'),
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const anchored = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
    })) as BriefResult
    assert.deepEqual(anchored.explanation.entries.map((entry) => entry.markdown), ['提问前的解释'], 'question 锚点仍只取提问之前')
    assert.equal('orchestratorBrief' in anchored, false, '未请求时不返回 orchestratorBrief')

    const downstream = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
      source: 'downstream',
      includeOrchestratorBrief: true,
    })) as BriefResult
    assert.equal(downstream.explanation.sourceChatId, 'chat-pm', 'downstream 来源不变')
    assert.equal('orchestratorBrief' in downstream, false, 'downstream 不产生编排简报')
  } finally {
    await worker.deactivate()
  }
})

test('#85 T1 web-server 透传 4 个 query 参数并校验非法值', async () => {
  const { worker, target, port } = await mountContextWorker([], { enableMobileWeb: true })
  try {
    assert.ok(port)
    target.agentReadEntries = [
      briefMsg('user', '老板'),
      briefMsg('assistant', '回复A'),
      briefMsg('user', '老板二'),
      briefMsg('assistant', '回复B'),
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const ok = await ctxRequest(port!, '/api/chat/chat-root/needs-you-context?includeOrchestratorBrief=1')
    assert.equal(ok.status, 200)
    const okBody = ok.json() as BriefResult
    assert.ok(okBody.orchestratorBrief, 'includeOrchestratorBrief=1 透传生效')
    assert.deepEqual(okBody.orchestratorBrief?.latestBurst.map((entry) => entry.markdown), ['回复B'])

    const paged = await ctxRequest(
      port!,
      '/api/chat/chat-root/needs-you-context?includeOrchestratorBrief=1&includeEarlier=true&earlierLimit=2',
    )
    assert.equal(paged.status, 200)
    const pagedBody = paged.json() as BriefResult
    assert.deepEqual(pagedBody.orchestratorBrief?.earlierEntries?.map((entry) => entry.markdown), ['回复A', '老板二'])
    assert.equal(pagedBody.orchestratorBrief?.earlierEntries?.length, 2)

    for (const bad of ['abc', '-1', '1.5']) {
      const res = await ctxRequest(
        port!,
        `/api/chat/chat-root/needs-you-context?earlierBeforeIndex=${encodeURIComponent(bad)}`,
      )
      assert.equal(res.status, 400, `earlierBeforeIndex=${bad} 应 400`)
      assert.equal((res.json() as { error: string }).error, 'invalid_before_index')
    }
    for (const bad of ['0', 'abc', '1.5']) {
      const res = await ctxRequest(
        port!,
        `/api/chat/chat-root/needs-you-context?earlierLimit=${encodeURIComponent(bad)}`,
      )
      assert.equal(res.status, 400, `earlierLimit=${bad} 应 400`)
      assert.equal((res.json() as { error: string }).error, 'invalid_limit')
    }
  } finally {
    await worker.deactivate()
  }
})

const rpcError = async (promise: Promise<unknown>): Promise<Record<string, unknown> | null> => {
  try {
    await promise
    return null
  } catch (failure) {
    return failure as Record<string, unknown>
  }
}

test('#85 T1 桌面 sendChatMessage：2000 码点放行、2001 拦截、幂等、在途锁、closed、now', async () => {
  const { worker, target } = await mountContextWorker([])
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })

    // 恰好 2000 码点（UTF-16 length=4000）放行。
    const allowed = (await worker.request('taskflow.sendChatMessage', {
      chatId: 'chat-root',
      text: '😀'.repeat(2000),
    })) as { ok: boolean; requestId?: string | null }
    assert.equal(allowed.ok, true)
    assert.equal(target.agentSends.length, 1)

    // 2001 码点拦截 400 invalid_text。
    const tooLong = await rpcError(
      worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: '😀'.repeat(2001) }),
    )
    assert.ok(tooLong)
    assert.equal(tooLong!.code, 'invalid_text')
    assert.equal(tooLong!.status, 400)
    assert.equal(target.agentSends.length, 1, '超限不发送')

    // clientRequestId 30s 幂等：相同 id 第二次命中缓存不再发送。
    target.agentSends.length = 0
    const first = (await worker.request('taskflow.sendChatMessage', {
      chatId: 'chat-root',
      text: '继续推进',
      clientRequestId: 'cid-send',
    })) as { ok: boolean; requestId?: string | null }
    const second = (await worker.request('taskflow.sendChatMessage', {
      chatId: 'chat-root',
      text: '继续推进',
      clientRequestId: 'cid-send',
    })) as { ok: boolean; requestId?: string | null }
    assert.deepEqual(second, first)
    assert.equal(target.agentSends.length, 1, '同 clientRequestId 30s 内幂等')

    // now 非 boolean → 400 invalid_now。
    const badNow = await rpcError(
      worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: '插队', now: 'yes' }),
    )
    assert.ok(badNow)
    assert.equal(badNow!.code, 'invalid_now')
    assert.equal(badNow!.status, 400)

    // now: true 透传给 agentSend。
    target.agentSendOptions.length = 0
    await worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: '立即', now: true })
    assert.deepEqual(target.agentSendOptions.at(-1), { now: true })

    // mobileSendLocks 在途 → 409 send_in_flight。
    let resolveGate: () => void = () => undefined
    let hit: () => void = () => undefined
    const hitPromise = new Promise<void>((resolveHit) => {
      hit = resolveHit
    })
    const gatePromise = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    target.sendGate = { promise: gatePromise, hit: () => hit() }
    const pending = worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: '第一条' })
    await hitPromise
    const conflict = await rpcError(
      worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: '第二条' }),
    )
    assert.ok(conflict)
    assert.equal(conflict!.code, 'send_in_flight')
    assert.equal(conflict!.status, 409)
    resolveGate()
    await pending

    // closed 会话 → 409 chat_closed。
    target.chatsByBot['bot-orch']![0]!.closed = true
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const closed = await rpcError(
      worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: '还能发吗' }),
    )
    assert.ok(closed)
    assert.equal(closed!.code, 'chat_closed')
    assert.equal(closed!.status, 409)
  } finally {
    await worker.deactivate()
  }
})

test('#85 T1 手机 sendChatMessage 仍允许 2001–8000 UTF-16 字符，桌面不收窄手机端', async () => {
  const { worker, target, port } = await mountContextWorker([], { enableMobileWeb: true })
  try {
    assert.ok(port)
    await worker.request('taskflow.getSnapshot', { refresh: true })

    // 3000 个 ASCII 字符（UTF-16=3000）手机端放行。
    const long = await ctxPostJson(port!, '/api/chat/chat-root/send', { text: 'a'.repeat(3000) })
    assert.equal(long.status, 200, '手机端允许 3000 UTF-16 字符')

    // 2001 个 emoji（UTF-16=4002，码点=2001）：桌面端拦截，但手机端仍放行，证明未收窄。
    const emoji = '😀'.repeat(2001)
    const mobileEmoji = await ctxPostJson(port!, '/api/chat/chat-root/send', { text: emoji })
    assert.equal(mobileEmoji.status, 200, '手机端仍允许 >2000 码点（未收窄到桌面 2000）')

    // 桌面端对同一串 emoji 明确拦截。
    const desktopReject = await rpcError(
      worker.request('taskflow.sendChatMessage', { chatId: 'chat-root', text: emoji }),
    )
    assert.ok(desktopReject)
    assert.equal(desktopReject!.code, 'invalid_text')
    assert.ok(target.agentSends.length >= 2)
  } finally {
    await worker.deactivate()
  }
})

test('#85 FIX1 P1-4 场景 A agentRead 失败返回 200 loadError 并保留可答表单；场景 B 仍 502', async () => {
  const decision: StoredDecision = {
    decisionId: 'dec-ctx-fix1',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '确认发布',
    options: [{ label: '是' }, { label: '否' }],
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  const { worker, target } = await mountContextWorker([decision])
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-fix1',
      number: 5,
      title: '确认发布',
      status: 'needs_you',
      version: 2,
      chat: { id: 'chat-root' },
      question: {
        text: '确认发布',
        decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
      },
    })
    target.agentReadHook = () => ({ ok: false, error: 'boom', entries: [] })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const result = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 5,
      includeOrchestratorBrief: true,
    })) as BriefResult & {
      items?: { itemNumber?: number; question?: { decisions?: unknown[] } }[]
      question?: { decisions?: unknown[] }
    }
    assert.ok(result.orchestratorBrief, '场景 A 失败仍返回 orchestratorBrief')
    assert.match(result.orchestratorBrief!.loadError ?? '', /boom/)
    assert.deepEqual(result.orchestratorBrief!.latestBurst, [])
    assert.deepEqual(result.explanation.entries, [])
    assert.equal(result.items?.length, 1, '可答表单项仍完整返回')
    assert.equal(result.items?.[0]?.itemNumber, 5)
    assert.equal(result.question?.decisions?.length, 1)
  } finally {
    await worker.deactivate()
  }

  const sceneB = await mountContextWorker([])
  try {
    sceneB.target.agentReadHook = () => ({ ok: false, error: 'boom', entries: [] })
    await sceneB.worker.request('taskflow.getSnapshot', { refresh: true })
    const failed = await rpcError(
      sceneB.worker.request('taskflow.getNeedsYouContext', {
        chatId: 'chat-root',
        includeOrchestratorBrief: true,
      }),
    )
    assert.ok(failed, '场景 B 仍拒绝')
    assert.equal(failed!.code, 'agent_read_failed')
    assert.equal(failed!.status, 502)
  } finally {
    await sceneB.worker.deactivate()
  }
})

test('#85 FIX2 P1-4 仅独立开放 storedDecision 时首读/扩读失败均 200+loadError，done 历史问题仍 502', async () => {
  const decision: StoredDecision = {
    decisionId: 'dec-fix2-solo',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '独立决策确认发布',
    options: [{ label: '是' }, { label: '否' }],
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  // ① 仅独立开放 storedDecision、无 Item：首读失败仍 200 + loadError，保留决策。
  const firstFail = await mountContextWorker([decision])
  try {
    firstFail.target.agentReadHook = () => ({ ok: false, error: 'boom-solo-first', entries: [] })
    await firstFail.worker.request('taskflow.getSnapshot', { refresh: true })
    const result = (await firstFail.worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      includeOrchestratorBrief: true,
      includeEarlier: true,
      earlierBeforeAnchor: '0:deadbeef',
      earlierLimit: 5,
    })) as BriefResult & { storedDecisions?: { decisionId?: string; status?: string }[]; items?: unknown[] }
    assert.match(result.orchestratorBrief?.loadError ?? '', /boom-solo-first/)
    assert.equal(result.orchestratorBrief?.windowShifted, undefined)
    assert.equal(result.orchestratorBrief?.earlierEntries, undefined)
    assert.equal(result.items, undefined)
    assert.deepEqual(result.storedDecisions?.map((entry) => entry.decisionId), ['dec-fix2-solo'])
    assert.equal(result.storedDecisions?.[0]?.status, 'open')
  } finally {
    await firstFail.worker.deactivate()
  }

  // ② 同样仅独立开放决策：60 条 limited 后扩读 100 失败仍 200 + loadError。
  const widenFail = await mountContextWorker([decision])
  try {
    widenFail.target.agentReadHook = (_chatId, limit) => {
      if (limit >= 100) return { ok: false, error: 'boom-solo-widen', entries: [] }
      return { ok: true, limited: true, entries: [{ kind: 'tool', name: 'read' }] }
    }
    await widenFail.worker.request('taskflow.getSnapshot', { refresh: true })
    const result = (await widenFail.worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      includeOrchestratorBrief: true,
    })) as BriefResult & { storedDecisions?: { decisionId?: string; status?: string }[] }
    assert.deepEqual(widenFail.target.agentReadCalls.map((call) => call.limit), [60, 100])
    assert.match(result.orchestratorBrief?.loadError ?? '', /boom-solo-widen/)
    assert.deepEqual(result.storedDecisions?.map((entry) => entry.decisionId), ['dec-fix2-solo'])
  } finally {
    await widenFail.worker.deactivate()
  }

  // ③ 仅 done + 历史 question、无开放决策：桌面过滤后是场景 B，首读失败仍 502。
  const sceneB = await mountContextWorker([])
  try {
    sceneB.target.itemsByBot['bot-orch']!.push({
      uid: 'item-done-fix2',
      number: 7,
      title: '历史确认',
      status: 'done',
      version: 1,
      chat: { id: 'chat-root' },
      question: {
        text: '历史确认',
        decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
      },
    })
    sceneB.target.agentReadHook = () => ({ ok: false, error: 'boom-done-history', entries: [] })
    await sceneB.worker.request('taskflow.getSnapshot', { refresh: true })
    const failed = await rpcError(
      sceneB.worker.request('taskflow.getNeedsYouContext', {
        chatId: 'chat-root',
        includeOrchestratorBrief: true,
      }),
    )
    assert.ok(failed, 'done 历史 question 不算开放可答表单')
    assert.equal(failed!.code, 'agent_read_failed')
    assert.equal(failed!.status, 502)
  } finally {
    await sceneB.worker.deactivate()
  }
})

test('#85 FIX1 P2-3 web-server 透传 earlierBeforeAnchor 并校验非法锚点', async () => {
  const { worker, target, port } = await mountContextWorker([], { enableMobileWeb: true })
  try {
    assert.ok(port)
    target.agentReadEntries = oldWindowWithOwner()
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const first = await ctxRequest(
      port!,
      '/api/chat/chat-root/needs-you-context?includeOrchestratorBrief=1&includeEarlier=true&earlierLimit=10',
    )
    assert.equal(first.status, 200)
    const firstBody = first.json() as BriefResult
    const anchor = firstBody.orchestratorBrief?.earlierCursor
    assert.match(anchor ?? '', /^49:[0-9a-f]{8}:[0-9a-f]{8}$/)
    const next = await ctxRequest(
      port!,
      `/api/chat/chat-root/needs-you-context?includeOrchestratorBrief=1&includeEarlier=true&earlierLimit=10&earlierBeforeAnchor=${encodeURIComponent(anchor!)}`,
    )
    assert.equal(next.status, 200)
    const nextBody = next.json() as BriefResult
    assert.deepEqual(
      nextBody.orchestratorBrief?.earlierEntries?.map((entry) => entry.markdown),
      ['m-39', 'm-40', 'm-41', 'm-42', 'm-43', 'm-44', 'm-45', 'm-46', 'm-47', 'm-48'],
    )
    const bad = await ctxRequest(
      port!,
      '/api/chat/chat-root/needs-you-context?includeEarlier=true&earlierBeforeAnchor=bad',
    )
    assert.equal(bad.status, 400)
    assert.equal((bad.json() as { error: string }).error, 'invalid_before_anchor')
    const badRpc = await rpcError(
      worker.request('taskflow.getNeedsYouContext', {
        chatId: 'chat-root',
        includeEarlier: true,
        earlierBeforeAnchor: 'bad',
      }),
    )
    assert.equal(badRpc?.code, 'invalid_before_anchor')
    assert.equal(badRpc?.status, 400)
  } finally {
    await worker.deactivate()
  }
})
