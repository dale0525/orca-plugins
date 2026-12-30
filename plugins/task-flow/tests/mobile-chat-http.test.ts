import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mockHost, mountWorker, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { LEGACY_STORAGE_KEY, createWorkerRuntime, parseImageAvatarDataUrl, parseWorkerReadPayload, sanitizeTranscriptText, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
import type { HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import type {
  RawBot,
  RawChat,
  RawItem,
  RawWorktree,
  Snapshot,
  StoredDecision,
} from '../src/protocol.ts'
import { OWNER_ANSWER_MARKER, OWNER_ANSWER_PROTOCOL_MARKER } from '../src/protocol.ts'
import { parseBatchInput } from '../src/answer-service.ts'
import { decidePromptHook, detectOwnerAnswerPrompt } from '../src/prompt-hook.ts'

type ChatState = {
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  worktrees: RawWorktree[]
  workers: unknown[]
  workerDetails: Record<string, unknown>
  inbox?: unknown[]
  /** Simulates `orca orchestration inbox` parse failure: returns [] and flips probeFailures().inbox. */
  inboxFailOnce?: boolean
  inboxProbeFailed?: boolean
  bindings: unknown[]
  handoffs: HandoffInput[]
  agentReadEntries: unknown[]
  agentReadLimited: boolean
  agentReadState: string | null
  agentReadOk: boolean
  agentReadError: string
  agentReadCalls: { chatId: string; limit: number }[]
  botItemsCalls: string[]
  itemsFail: boolean
  agentSends: { chatId: string; text: string }[]
  agentSendOptions: unknown[]
  denyCalls: { dispatchId: string; promptId: string; reason: string }[]
  denyResult: { ok: boolean; error?: string } | null
  sendGate: { promise: Promise<void>; hit: () => void } | null
  sendGateHit: (() => void) | null
  sendResult: { ok: boolean; requestId?: string | null; delivery?: string | null; error?: string }
  botChatsFail?: boolean
  botChatsHook?: (botId: string) => Promise<RawChat[]>
  botListOverride?: unknown
  botItemsForChatHook?: (
    botId: string,
    chatId: string,
  ) => Promise<{ ok: boolean; items: RawItem[]; unknown: boolean }>
}

const NOW = Date.now()

function state(): ChatState {
  return {
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [
        { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      ],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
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
        startedAt: NOW - 5000,
        terminal: 'term-pm',
      },
    ],
    workerDetails: { ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } } },
    handoffs: [],
    agentReadEntries: [],
    agentReadLimited: false,
    agentReadState: null,
    agentReadOk: true,
    agentReadError: 'agent read failed',
    agentReadCalls: [],
    botItemsCalls: [],
    itemsFail: false,
    agentSends: [],
    agentSendOptions: [],
    denyCalls: [],
    denyResult: null,
    sendGate: null,
    sendGateHit: null,
    sendResult: { ok: true, requestId: 'req-send', delivery: 'admitted_queued' },
  }
}

function fakeCli(target: ChatState): OrcaCli {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  return {
    async botList() {
      if (target.botListOverride !== undefined) {
        return clone(target.botListOverride) as unknown as RawBot[]
      }
      return clone(target.bots)
    },
    async repoList() {
      return []
    },
    async botChats(botId: string) {
      if (target.botChatsFail) throw new Error('synthetic chats query failure')
      if (target.botChatsHook) return clone(await target.botChatsHook(botId))
      return clone(target.chatsByBot[botId] ?? [])
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    closeChatsSupported() {
      return true
    },
    async botItems(botId: string) {
      target.botItemsCalls.push(botId)
      if (target.itemsFail) return []
      return clone(target.itemsByBot[botId] ?? [])
    },
    ...(target.botItemsForChatHook
      ? {
          async botItemsForChat(botId: string, chatId: string) {
            return clone(await target.botItemsForChatHook!(botId, chatId))
          },
        }
      : {}),
    async botWork() {
      return []
    },
    async worktreePs() {
      return clone(target.worktrees)
    },
    async orchestrationInbox() {
      if (target.inboxFailOnce) {
        target.inboxFailOnce = false
        target.inboxProbeFailed = true
        return [] as never
      }
      target.inboxProbeFailed = target.inboxProbeFailed === true
      return clone(target.inbox ?? []) as never
    },
    async orchestrationWorkerList() {
      return clone(target.workers) as never
    },
    async orchestrationWorkerShow(dispatchId: string) {
      return clone(target.workerDetails[dispatchId] ?? null) as never
    },
    async agentList() {
      return []
    },
    async agentRead(chatId: string, limit = 50) {
      target.agentReadCalls.push({ chatId, limit })
      return {
        ok: target.agentReadOk,
        entries: target.agentReadOk ? clone(target.agentReadEntries) : [],
        limited: target.agentReadLimited,
        state: target.agentReadState,
        ...(target.agentReadOk ? {} : { error: target.agentReadError }),
      }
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
    async orchestrationDeny(input: { dispatchId: string; promptId: string; reason: string }) {
      target.denyCalls.push({ ...input })
      return target.denyResult ? { ...target.denyResult } : { ok: true }
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path: string) {
      return { path, isRepo: true, branch: 'feat/pm', hasUpstream: true, aheadCount: 0, isDirty: false, changedFiles: [] }
    },
    async readBindings() {
      return clone(target.bindings) as never
    },
    async stopWorker() {
      return true
    },
    async releaseWorker() {
      return { ok: true, state: 'released' as const }
    },
    async sendHandoff(input: HandoffInput) {
      target.handoffs.push(clone(input))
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
      return new Set(target.itemsFail ? target.bots.map((bot) => bot.id) : [])
    },
    probeFailures() {
      return { workerList: false, inbox: target.inboxProbeFailed === true, worktreePs: false }
    },
    lastError() {
      return null
    },
  } as unknown as OrcaCli
}

type HttpResponse = {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
  json: () => unknown
}

function request(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HttpResponse> {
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
            headers: res.headers,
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

function postJson(port: number, path: string, body: unknown): Promise<HttpResponse> {
  return request(port, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function getFreePort(): Promise<number> {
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

function occupyPort(port: number): Promise<() => Promise<void>> {
  return new Promise((resolveOccupy, rejectOccupy) => {
    const server = createNetServer()
    server.once('error', rejectOccupy)
    server.listen(port, '0.0.0.0', () => {
      resolveOccupy(
        () =>
          new Promise<void>((resolveClose) => {
            server.close(() => resolveClose())
            server.closeAllConnections?.()
          }),
      )
    })
  })
}

async function occupyConsecutivePorts(
  count: number,
): Promise<{ start: number; release: () => Promise<void> }> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const start = await getFreePort()
    if (start + count - 1 > 65535) continue
    const releases: (() => Promise<void>)[] = []
    try {
      for (let offset = 0; offset < count; offset++) {
        releases.push(await occupyPort(start + offset))
      }
      return {
        start,
        release: async () => {
          for (const close of releases.reverse()) await close()
        },
      }
    } catch {
      for (const close of releases.reverse()) await close()
    }
  }
  throw new Error(`no ${count} consecutive free ports`)
}

let cachedStorageKey: string | null = null

async function discoverStorageKey(): Promise<string> {
  return LEGACY_STORAGE_KEY
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function mountChatRuntime(options: {
  decisions?: StoredDecision[]
  settings?: Record<string, unknown>
  waitForListening?: boolean
  workerRead?: RuntimeDeps['workerRead']
  workerReadExecFile?: RuntimeDeps['workerReadExecFile']
  avatarDataUrl?: RuntimeDeps['avatarDataUrl']
  prepareState?: (target: ChatState) => void
  now?: () => number
  storageReadFailure?: () => boolean
  storageWaitTimeoutMs?: number
  mobileReadOnlyDeadlineMs?: number
} = {}): Promise<{
  worker: TestWorker
  runtime: () => WorkerRuntime | null
  target: ChatState
  port: number
  root: string
}> {
  const target = state()
  options.prepareState?.(target)
  const port = await getFreePort()
  const root = mkdtempSync(join(tmpdir(), 'task-flow-mobile-chat-'))
  const settings = {
    orchestratorBot: 'Orch',
    enableMobileWeb: true,
    mobileWebPort: port,
    ...(options.settings ?? {}),
  }
  const host = options.decisions
    ? mockHost({
        settings,
        storage: {
          [await discoverStorageKey()]: {
            cards: {},
            watchdog: {},
            todos: [],
            bindings: [],
            decisions: options.decisions,
          },
        },
      })
    : mockHost({ settings })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      const runtimeOrca = options.storageReadFailure
        ? (new Proxy({} as OrcaWorkerApi, {
            get(_target, property) {
              if (property === 'storage') {
                const base = orca.storage
                return {
                  get: async (key: string) => {
                    if (options.storageReadFailure?.()) {
                      throw Object.assign(new Error('synthetic storage read timeout'), {
                        code: 'ETIMEDOUT',
                      })
                    }
                    return await base.get(key)
                  },
                  set: async (key: string, value: unknown) => await base.set(key, value as never),
                  delete: async (key: string) => await base.delete(key),
                  keys: () => base.keys(),
                  onDidChange: (handler: (change: { key: string }) => void) =>
                    base.onDidChange(handler),
                }
              }
              const value = Reflect.get(orca, property)
              return typeof value === 'function' ? value.bind(orca) : value
            },
          }) as OrcaWorkerApi)
        : orca
      runtime = createWorkerRuntime(runtimeOrca, {
        cli: fakeCli(target),
        now: options.now ?? (() => Date.now()),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: root },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {
          en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
        } as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
        ...(options.storageWaitTimeoutMs !== undefined
          ? { storageWaitTimeoutMs: options.storageWaitTimeoutMs }
          : {}),
        ...(options.mobileReadOnlyDeadlineMs !== undefined
          ? { mobileReadOnlyDeadlineMs: options.mobileReadOnlyDeadlineMs }
          : {}),
        ...(options.workerRead ? { workerRead: options.workerRead } : {}),
        ...(options.workerReadExecFile ? { workerReadExecFile: options.workerReadExecFile } : {}),
        ...(options.avatarDataUrl ? { avatarDataUrl: options.avatarDataUrl } : {}),
      } satisfies RuntimeDeps)
    },
    deactivate: () => {
      runtime?.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
  const worker = await mountWorker(module, { host })
  if (options.waitForListening === false) {
    const expectedPort = Number(settings.mobileWebPort)
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.configuredPort === expectedPort
    }, 'chat test runtime startup')
  } else {
    await waitUntil(
      async () => {
        const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
        return snapshot.mobileWeb.listening === true && snapshot.mobileWeb.port === port
      },
      'chat test server listening',
    )
  }
  return { worker, runtime: () => runtime, target, port, root }
}

test('GET chat messages normalizes tools/images and reports closed chats read-only', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    target.agentReadEntries = [
      { kind: 'message', role: 'user', text: '帮我看看' },
      { kind: 'tool', name: 'read', state: 'done' },
      { kind: 'tool', name: 'bash', state: 'running' },
      { kind: 'message', role: 'assistant', text: '正在处理' },
      { kind: 'approval', text: '允许执行？', pending: true },
      { kind: 'question', text: '选哪个？', pending: false },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: '截图' },
          { type: 'image-ref', path: '/tmp/a.png' },
        ],
      },
    ]
    target.agentReadLimited = true
    target.agentReadState = 'working'

    const response = await request(port, '/api/chat/chat-root/messages?limit=10')
    assert.equal(response.status, 200)
    const body = response.json() as {
      chatId: string
      closed: boolean
      chatTitle: string
      botName: string
      state: string | null
      limited: boolean
      entries: unknown[]
    }
    assert.equal(body.chatId, 'chat-root')
    assert.equal(body.closed, false)
    assert.equal(body.chatTitle, '根任务')
    assert.equal(body.botName, 'Orch')
    assert.equal(body.state, 'working')
    assert.equal(body.limited, true)
    assert.deepEqual(body.entries, [
      { kind: 'message', role: 'user', text: '帮我看看' },
      { kind: 'tools', count: 2, tools: [{ name: 'read', state: 'done' }, { name: 'bash', state: 'running' }] },
      { kind: 'message', role: 'assistant', text: '正在处理' },
      { kind: 'approval', text: '允许执行？', pending: true },
      { kind: 'question', text: '选哪个？', pending: false },
      { kind: 'message', role: 'assistant', text: '截图\n[image]' },
    ])
    assert.deepEqual(target.agentReadCalls.at(-1), { chatId: 'chat-root', limit: 10 })

    const unknown = await request(port, '/api/chat/chat-missing/messages')
    assert.equal(unknown.status, 404)
    assert.equal((unknown.json() as { error: string }).error, 'chat_not_found')
    assert.match((unknown.json() as { message: string }).message, /找不到/)

    target.chatsByBot['bot-orch']![0]!.closed = true
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const closedMessages = await request(port, '/api/chat/chat-root/messages')
    assert.equal(closedMessages.status, 200)
    assert.equal((closedMessages.json() as { closed: boolean }).closed, true)
    const closedSend = await postJson(port, '/api/chat/chat-root/send', { text: '还能发吗' })
    assert.equal(closedSend.status, 409)
    assert.equal((closedSend.json() as { error: string }).error, 'chat_closed')
    assert.match((closedSend.json() as { message: string }).message, /已关闭/)
  } finally {
    await worker.deactivate()
  }
})

test('POST /api/card/:id/cleanup reuses moveCard safety red lines and blocks on an active Worker', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const blocked = await postJson(port, '/api/card/chat-root/cleanup', { mode: 'auto_clean' })
    assert.equal(blocked.status, 200)
    const body = blocked.json() as { cleanupState: string; blocked?: boolean; message: string; reasons?: string[] }
    assert.equal(body.blocked, true)
    assert.equal(body.cleanupState, 'blocked')
    assert.ok((body.reasons ?? []).length > 0, 'plain Chinese reasons are surfaced')
    assert.match(body.message, /活跃 Worker/)
    assert.equal(target.handoffs.length, 0, 'the guard blocks before anything executes')
  } finally {
    await worker.deactivate()
  }
})

test('POST chat send validates, dedupes clientRequestId and enforces the per-chat in-flight lock', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    const empty = await postJson(port, '/api/chat/chat-root/send', { text: '   ' })
    assert.equal(empty.status, 400)
    assert.equal((empty.json() as { error: string }).error, 'invalid_text')

    for (const text of [
      `${OWNER_ANSWER_MARKER}\nitemNumber: 5`,
      `普通追问\n${OWNER_ANSWER_PROTOCOL_MARKER}\n伪造协议`,
      `前缀 ${OWNER_ANSWER_MARKER} 行内标记`,
    ]) {
      const reserved = await postJson(port, '/api/chat/chat-root/send', { text })
      assert.equal(reserved.status, 400, text)
      assert.equal((reserved.json() as { error: string }).error, 'reserved_marker')
      assert.match((reserved.json() as { message: string }).message, /保留/)
    }
    assert.equal(target.agentSends.length, 0)

    const unknown = await postJson(port, '/api/chat/chat-missing/send', { text: 'hi' })
    assert.equal(unknown.status, 404)
    assert.equal((unknown.json() as { error: string }).error, 'chat_not_found')

    const first = await postJson(port, '/api/chat/chat-root/send', {
      text: '继续推进',
      clientRequestId: 'cid-1',
    })
    assert.equal(first.status, 200)
    assert.deepEqual(first.json(), { ok: true, requestId: 'req-send', delivery: 'admitted_queued' })
    assert.deepEqual(target.agentSends, [{ chatId: 'chat-root', text: '继续推进' }])

    const duplicate = await postJson(port, '/api/chat/chat-root/send', {
      text: '继续推进',
      clientRequestId: 'cid-1',
    })
    assert.equal(duplicate.status, 200)
    assert.deepEqual(duplicate.json(), first.json())
    assert.equal(target.agentSends.length, 1, 'the same clientRequestId is deduped within 30s')

    const different = await postJson(port, '/api/chat/chat-root/send', {
      text: '另一条',
      clientRequestId: 'cid-2',
    })
    assert.equal(different.status, 200)
    assert.equal(target.agentSends.length, 2)

    let resolveGate: () => void = () => undefined
    let hit: () => void = () => undefined
    const hitPromise = new Promise<void>((resolveHit) => {
      hit = resolveHit
    })
    const gatePromise = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    target.sendGate = { promise: gatePromise, hit: () => hit() }
    const pending = postJson(port, '/api/chat/chat-root/send', { text: '第一条', clientRequestId: 'cid-lock' })
    await hitPromise
    const conflict = await postJson(port, '/api/chat/chat-root/send', { text: '第二条' })
    assert.equal(conflict.status, 409)
    assert.equal((conflict.json() as { error: string }).error, 'send_in_flight')
    resolveGate()
    const completed = await pending
    assert.equal(completed.status, 200)
    assert.equal(target.agentSends.at(-1)?.text, '第一条')
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 POST chat send appends a deterministic pending checklist on orchestrator chats and zero-touches elsewhere', async () => {
  const base = {
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    options: [{ label: 'A' }, { label: 'B' }],
    createdAt: 10,
    updatedAt: 10,
  }
  const decisions: StoredDecision[] = [
    { ...base, decisionId: 'dec-open-root', sessionId: 'chat-root', ask: '选方案 A 还是 B？', status: 'open' },
    { ...base, decisionId: 'dec-open-other', sessionId: 'chat-pm', ask: '另一会话的事', status: 'open' },
    {
      ...base,
      decisionId: 'dec-resolved',
      sessionId: 'chat-root',
      ask: '已解决',
      status: 'resolved',
      answer: 'A',
      resolvedAt: 11,
    },
    {
      ...base,
      decisionId: 'dec-dismissed',
      sessionId: 'chat-root',
      ask: '已作废',
      status: 'dismissed',
      dismissReason: '替代',
      dismissedAt: 12,
    },
  ]
  const { worker, target, port } = await mountChatRuntime({
    decisions,
    prepareState(state) {
      state.itemsByBot['bot-orch']!.push(
        {
          uid: 'item-needs',
          number: 7,
          title: '确认发布窗口',
          status: 'needs_you',
          version: 4,
          chat: { id: 'chat-root' },
        },
        {
          uid: 'item-done',
          number: 8,
          title: '已完成事项',
          status: 'done',
          version: 1,
          chat: { id: 'chat-root' },
        },
      )
    },
  })
  try {
    const sent = await postJson(port, '/api/chat/chat-root/send', { text: '就按 A 方案做' })
    assert.equal(sent.status, 200)
    const outbound = target.agentSends.at(-1)?.text ?? ''
    assert.ok(outbound.startsWith('就按 A 方案做\n\n'))
    assert.ok(outbound.includes('[task-flow:owner-message-check]'))
    assert.ok(outbound.includes('decisionId: dec-open-root'))
    assert.ok(outbound.includes('待确认：选方案 A 还是 B？'))
    assert.ok(outbound.includes('Item #7（v4）｜待确认：确认发布窗口'))
    assert.ok(outbound.includes('仅关闭/推进/作废已被本消息回答或替代的项，多条并存时严禁误关未提及项。'))
    assert.equal(outbound.includes('dec-open-other'), false, 'other session decisions never leak in')
    assert.equal(outbound.includes('dec-resolved'), false, 'resolved decisions are not pending')
    assert.equal(outbound.includes('dec-dismissed'), false, 'dismissed decisions are not pending')
    assert.equal(outbound.includes('Item #8'), false, 'finished items are not pending')

    const direct = await postJson(port, '/api/chat/chat-pm/send', { text: '普通下游消息' })
    assert.equal(direct.status, 200)
    assert.equal(target.agentSends.at(-1)?.text, '普通下游消息', 'non-orchestrator chat is untouched')
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 POST chat send fails open when the needs_you Item query fails', async () => {
  const decisions: StoredDecision[] = [
    {
      decisionId: 'dec-open-root',
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'PM',
      ask: '选方案？',
      options: [{ label: 'A' }],
      status: 'open',
      createdAt: 1,
      updatedAt: 1,
    },
  ]
  const first = await mountChatRuntime({
    decisions,
    prepareState(state) {
      state.itemsByBot['bot-orch']!.push({
        uid: 'item-needs',
        number: 9,
        title: '查询失败的 Item',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
      })
    },
  })
  try {
    first.target.itemsFail = true
    const sent = await postJson(first.port, '/api/chat/chat-root/send', { text: '按 A' })
    assert.equal(sent.status, 200)
    const outbound = first.target.agentSends.at(-1)?.text ?? ''
    assert.ok(outbound.includes('decisionId: dec-open-root'))
    assert.equal(outbound.includes('Item #9'), false)
  } finally {
    await first.worker.deactivate()
  }

  const second = await mountChatRuntime({
    prepareState(state) {
      state.itemsByBot['bot-orch']!.push({
        uid: 'item-needs',
        number: 9,
        title: '查询失败的 Item',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
      })
    },
  })
  try {
    second.target.itemsFail = true
    const sent = await postJson(second.port, '/api/chat/chat-root/send', { text: '纯文本' })
    assert.equal(sent.status, 200)
    assert.equal(second.target.agentSends.at(-1)?.text, '纯文本')
  } finally {
    await second.worker.deactivate()
  }
})

test('decision GET/POST validates versions and options, sends the deterministic owner-answer and polls to leave needs-you', async () => {
  // A real same-chat open decision so the legacy single dual-target submit (Item 5 + dec-5) is a valid
  // one-to-one match (R2: the legacy path now validates the decisionId instead of trusting it).
  const { worker, target, port } = await mountChatRuntime({
    decisions: [openDecision({ decisionId: 'dec-5', ask: '确认发布' })],
  })
  try {
    target.itemsByBot['bot-orch'] = [
      ...target.itemsByBot['bot-orch']!,
      {
        uid: 'item-confirm',
        number: 5,
        title: '确认发布',
        status: 'needs_you',
        version: 2,
        chat: { id: 'chat-root' },
        question: {
          text: '请确认发布策略',
          gist: '发布',
          images: [{}, {}],
          decisions: [
            {
              prompt: '是否切换灰度？',
              replies: [
                { label: '切换', detail: '快速', recommended: true },
                { label: '保持' },
              ],
              multi: false,
            },
            {
              question: '通知渠道',
              options: [{ label: '邮件' }, { label: '短信' }, { label: '站内信' }],
              multi: true,
            },
          ],
        },
      },
      {
        uid: 'item-other-chat',
        number: 9,
        title: '别的会话',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-pm' },
        question: { decisions: [{ question: 'x', options: [{ label: 'y' }] }] },
      },
    ]

    const listed = await request(port, '/api/chat/chat-root/decision')
    assert.equal(listed.status, 200)
    const listBody = listed.json() as {
      chatId: string
      items: {
        number: number
        title: string
        status: string
        version: number
        question: {
          text?: string
          gist?: string
          decisions: { question: string; options: { label: string; detail?: string; recommended?: boolean }[]; multi?: boolean }[]
          imageCount?: number
        } | null
      }[]
      storedDecisions: unknown[]
    }
    assert.equal(listBody.chatId, 'chat-root')
    assert.equal(listBody.items.length, 1)
    assert.equal(listBody.items[0]?.number, 5)
    assert.equal(listBody.items[0]?.version, 2)
    assert.equal(listBody.items[0]?.question?.imageCount, 2)
    assert.equal(listBody.items[0]?.question?.decisions[0]?.question, '是否切换灰度？')
    assert.equal(listBody.items[0]?.question?.decisions[0]?.options[0]?.recommended, true)
    assert.equal(listBody.items[0]?.question?.decisions[1]?.multi, true)
    assert.deepEqual(listBody.storedDecisions, [])

    const validAnswers = [
      { questionIndex: 0, optionIndexes: [0], text: '注意\u0000回滚' },
      { questionIndex: 1, optionIndexes: [0, 2] },
    ]
    const invalidPayloads: unknown[] = [
      { itemNumber: 5, itemVersion: 2, answers: [] },
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [9] }] },
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0, 1] }] },
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 9, optionIndexes: [0] }] },
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [], text: '  ' }] },
    ]
    for (const payload of invalidPayloads) {
      const response = await postJson(port, '/api/chat/chat-root/decision', payload)
      assert.equal(response.status, 400, JSON.stringify(payload))
      assert.equal((response.json() as { error: string }).error, 'invalid_answers')
    }
    assert.equal(target.agentSends.length, 0)

    const staleVersion = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 1,
      answers: validAnswers,
    })
    assert.equal(staleVersion.status, 409)
    assert.equal((staleVersion.json() as { error: string }).error, 'item_changed')
    assert.equal(target.agentSends.length, 0)

    const missing = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 99,
      itemVersion: 2,
      answers: validAnswers,
    })
    assert.equal(missing.status, 404)
    assert.equal((missing.json() as { error: string }).error, 'item_not_found')

    const submitted = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'dec-5',
      answers: validAnswers,
    })
    assert.equal(submitted.status, 200)
    const submittedBody = submitted.json() as {
      ok: boolean
      requestId: string | null
      itemNumber: number
      sentAt: number
    }
    assert.equal(submittedBody.ok, true)
    assert.equal(submittedBody.requestId, 'req-send')
    assert.equal(submittedBody.itemNumber, 5)
    assert.equal(typeof submittedBody.sentAt, 'number')
    assert.equal(target.agentSends.length, 1)
    const sent = target.agentSends[0]!
    assert.equal(sent.chatId, 'chat-root')
    assert.ok(sent.text.startsWith(`${OWNER_ANSWER_MARKER}\n`))
    assert.ok(sent.text.includes(OWNER_ANSWER_PROTOCOL_MARKER))
    assert.ok(sent.text.includes('itemNumber: 5'))
    assert.ok(sent.text.includes('itemVersion: 2'))
    assert.ok(sent.text.includes('decisionId: dec-5'))
    assert.ok(sent.text.includes('taskflow_answer_decision'))
    assert.ok(sent.text.includes('切换'))
    assert.ok(sent.text.includes('邮件、站内信'))
    assert.ok(sent.text.includes('补充说明：注意\\u0000回滚'))
    assert.equal(sent.text.includes('\u0000'), false)

    // Polling sees the item leave needs_you (status is no longer needs_you).
    const confirm = target.itemsByBot['bot-orch']!.find((item) => item.number === 5)!
    confirm.status = 'in_progress'
    const after = await request(port, '/api/chat/chat-root/decision')
    assert.equal(after.status, 200)
    const afterItems = (after.json() as { items: { status: string }[] }).items
    assert.equal(afterItems.some((item) => item.status === 'needs_you'), false)
    // Once the question payload is gone too, the item disappears entirely.
    confirm.question = null
    const cleared = await request(port, '/api/chat/chat-root/decision')
    assert.deepEqual((cleared.json() as { items: unknown[] }).items, [])
  } finally {
    await worker.deactivate()
  }
})

test('decision POST rejects a status change and shares the per-chat in-flight lock with send', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-confirm',
      number: 5,
      title: '确认发布',
      status: 'needs_you',
      version: 2,
      chat: { id: 'chat-root' },
      question: { decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }] },
    })
    target.itemsByBot['bot-orch']!.find((item) => item.number === 5)!.status = 'in_progress'
    const changed = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(changed.status, 409)
    assert.equal((changed.json() as { error: string }).error, 'decision_closed')
    assert.equal(target.agentSends.length, 0)

    target.itemsByBot['bot-orch']!.find((item) => item.number === 5)!.status = 'needs_you'
    let resolveGate: () => void = () => undefined
    let hit: () => void = () => undefined
    const hitPromise = new Promise<void>((resolveHit) => {
      hit = resolveHit
    })
    const gatePromise = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    target.sendGate = { promise: gatePromise, hit: () => hit() }
    const pendingSend = postJson(port, '/api/chat/chat-root/send', { text: '占住锁' })
    await hitPromise
    const blocked = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(blocked.status, 409)
    assert.equal((blocked.json() as { error: string }).error, 'send_in_flight')
    resolveGate()
    assert.equal((await pendingSend).status, 200)
  } finally {
    await worker.deactivate()
  }
})

test('decision POST accepts stored-only decisions with validation, 404 mismatch and closed 409', async () => {
  const base: StoredDecision = {
    decisionId: 'dec-stored',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '选方案',
    options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      base,
      {
        ...base,
        decisionId: 'dec-multi',
        sessionId: 'chat-pm',
        targetChatId: 'chat-root',
        ask: '多选渠道',
        options: [{ label: '邮件' }, { label: '短信' }],
        multi: true,
        updatedAt: 3,
      },
      {
        ...base,
        decisionId: 'dec-other',
        sessionId: 'chat-pm',
        targetChatId: 'chat-pm',
        updatedAt: 4,
      },
      {
        ...base,
        decisionId: 'dec-resolved',
        status: 'resolved',
        answer: '已选 A',
        updatedAt: 5,
      },
    ],
  })
  try {
    const listed = await request(port, '/api/chat/chat-root/decision')
    assert.equal(listed.status, 200)
    const storedDecisions = (listed.json() as { storedDecisions: { decisionId: string }[] }).storedDecisions
    assert.deepEqual(
      storedDecisions.map((entry) => entry.decisionId).sort(),
      ['dec-multi', 'dec-stored'],
    )

    for (const payload of [
      { decisionId: 'dec-stored', answers: [{ questionIndex: 0, optionIndexes: [0, 1] }] },
      { decisionId: 'dec-stored', answers: [{ questionIndex: 1, optionIndexes: [0] }] },
      { decisionId: 'dec-stored', answers: [{ questionIndex: 0, optionIndexes: [9] }] },
      { decisionId: 'dec-stored', answers: [] },
      { answers: [{ questionIndex: 0, optionIndexes: [0] }] },
    ]) {
      const response = await postJson(port, '/api/chat/chat-root/decision', payload)
      assert.equal(response.status, 400, JSON.stringify(payload))
      assert.equal((response.json() as { error: string }).error, 'invalid_answers')
    }
    assert.equal(target.agentSends.length, 0)

    for (const decisionId of ['dec-missing', 'dec-other', 'dec-resolved']) {
      const missing = await postJson(port, '/api/chat/chat-root/decision', {
        decisionId,
        answers: [{ questionIndex: 0, optionIndexes: [0] }],
      })
      assert.equal(missing.status, 404, decisionId)
      assert.equal((missing.json() as { error: string }).error, 'decision_not_found')
    }
    assert.equal(target.agentSends.length, 0)

    const storedSubmitted = await postJson(port, '/api/chat/chat-root/decision', {
      decisionId: 'dec-stored',
      answers: [{ questionIndex: 0, optionIndexes: [0], text: '选 A' }],
    })
    assert.equal(storedSubmitted.status, 200)
    const storedBody = storedSubmitted.json() as {
      ok: boolean
      requestId: string | null
      itemNumber: number | null
      decisionId: string | null
      sentAt: number
    }
    assert.equal(storedBody.ok, true)
    assert.equal(storedBody.requestId, 'req-send')
    assert.equal(storedBody.itemNumber, null)
    assert.equal(storedBody.decisionId, 'dec-stored')
    assert.equal(typeof storedBody.sentAt, 'number')
    assert.equal(target.agentSends.length, 1)
    const storedSent = target.agentSends[0]!
    assert.equal(storedSent.chatId, 'chat-root')
    assert.ok(storedSent.text.startsWith(`${OWNER_ANSWER_MARKER}\n`))
    assert.ok(storedSent.text.includes('decisionId: dec-stored'))
    assert.ok(storedSent.text.includes('decision=dec-stored'))
    assert.ok(storedSent.text.includes('选方案'))
    assert.ok(storedSent.text.includes(OWNER_ANSWER_PROTOCOL_MARKER))
    assert.match(storedSent.text, /taskflow_answer_decision/)
    assert.equal(storedSent.text.includes('itemNumber:'), false)
    assert.equal(storedSent.text.includes('把该 Item 从 needs-you 改为 in_progress'), false)

    const multiSubmitted = await postJson(port, '/api/chat/chat-root/decision', {
      decisionId: 'dec-multi',
      answers: [{ questionIndex: 0, optionIndexes: [0, 1] }],
    })
    assert.equal(multiSubmitted.status, 200)
    assert.equal(target.agentSends.length, 2)
    assert.ok(target.agentSends[1]!.text.includes('邮件、短信'))
    assert.ok(target.agentSends[1]!.text.includes('（多选）'))

    target.itemsByBot['bot-orch']!.push({
      uid: 'item-closed',
      number: 5,
      title: '已关闭会话的拍板',
      status: 'needs_you',
      version: 1,
      chat: { id: 'chat-root' },
      question: { decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }] },
    })
    target.chatsByBot['bot-orch']![0]!.closed = true
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const closedStored = await postJson(port, '/api/chat/chat-root/decision', {
      decisionId: 'dec-stored',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(closedStored.status, 409)
    assert.equal((closedStored.json() as { error: string }).error, 'chat_closed')
    const closedItem = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 1,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(closedItem.status, 409)
    assert.equal((closedItem.json() as { error: string }).error, 'chat_closed')
    assert.equal(target.agentSends.length, 2)
  } finally {
    await worker.deactivate()
  }
})

test('decision POST validates the addressed item when a chat has multiple needs_you items', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    target.itemsByBot['bot-orch']!.push(
      {
        uid: 'item-a',
        number: 5,
        title: '单选',
        status: 'needs_you',
        version: 2,
        chat: { id: 'chat-root' },
        question: { decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }] },
      },
      {
        uid: 'item-b',
        number: 6,
        title: '多选',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: {
          decisions: [{ question: '通知谁？', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], multi: true }],
        },
      },
    )
    const listed = await request(port, '/api/chat/chat-root/decision')
    const items = (listed.json() as { items: { number: number }[] }).items
    assert.deepEqual(items.map((item) => item.number), [5, 6])

    const wrongSingle = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [0, 1] }],
    })
    assert.equal(wrongSingle.status, 400)
    assert.equal((wrongSingle.json() as { error: string }).error, 'invalid_answers')

    const wrongVersion = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 6,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [0, 2] }],
    })
    assert.equal(wrongVersion.status, 409)
    assert.equal((wrongVersion.json() as { error: string }).error, 'item_changed')

    const submitted = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 6,
      itemVersion: 1,
      answers: [{ questionIndex: 0, optionIndexes: [0, 2] }],
    })
    assert.equal(submitted.status, 200)
    const body = submitted.json() as { itemNumber: number; decisionId?: string | null }
    assert.equal(body.itemNumber, 6)
    assert.equal(body.decisionId ?? null, null)
    const sent = target.agentSends[0]!
    assert.ok(sent.text.includes('itemNumber: 6'))
    assert.ok(sent.text.includes('itemVersion: 1'))
    assert.ok(sent.text.includes('A、C'))
    assert.ok(sent.text.includes('选择：A、C'))
    assert.equal(sent.text.includes('选择：是'), false)
  } finally {
    await worker.deactivate()
  }
})

test('saveSettings awaits mobile reconcile and retries binding after a full port failure', async () => {
  const occupied = await occupyConsecutivePorts(10)
  let released = false
  const { worker } = await mountChatRuntime({
    settings: { enableMobileWeb: false, mobileWebPort: occupied.start },
    waitForListening: false,
  })
  try {
    await worker.request('taskflow.saveSettings', {
      enableMobileWeb: true,
      mobileWebPort: occupied.start,
    })
    let snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.equal(snapshot.mobileWeb.enabled, true)
    assert.equal(snapshot.mobileWeb.listening, false)
    assert.equal(snapshot.mobileWeb.configuredPort, occupied.start)
    assert.match(snapshot.mobileWeb.error ?? '', /端口|占用/)

    await occupied.release()
    released = true
    await worker.request('taskflow.saveSettings', {
      enableMobileWeb: true,
      mobileWebPort: occupied.start,
    })
    snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.equal(snapshot.mobileWeb.enabled, true)
    assert.equal(snapshot.mobileWeb.listening, true)
    assert.equal(snapshot.mobileWeb.port, occupied.start)
    assert.equal(snapshot.mobileWeb.error, undefined)
    const health = await request(occupied.start, '/api/health')
    assert.equal(health.status, 200)
    assert.equal((health.json() as { port: number }).port, occupied.start)
  } finally {
    if (!released) await occupied.release()
    await worker.deactivate()
  }
})

// --- #28: needs-you 上下文服务、双端 CAS 拍板与 Worker transcript ----------------------------

test('#28 getNeedsYouContext 清洗协议噪声、按 source 切换来源、limit 控制 hasMore', async () => {
  const base: StoredDecision = {
    decisionId: 'dec-context',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '选择发布范围',
    options: [{ label: '全部' }, { label: '部分' }],
    context: '兜底摘要：只上线后端',
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  const { worker, target } = await mountChatRuntime({ decisions: [base], waitForListening: false })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentReadEntries = [
      { kind: 'tool', name: 'rg' },
      {
        kind: 'message',
        role: 'assistant',
        text: '──── From: plugin:task-flow ────\nSubject: 任务\n[Payload: {"a":1}]\n这是**干净正文**。',
      },
      { kind: 'message', role: 'assistant', text: '[Agent mail from x] 第二段解释 [Reply: abc]' },
      { kind: 'message', role: 'assistant', text: '更早的一段说明' },
    ]
    const orchestrator = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-context',
      source: 'orchestrator',
      limit: 4,
    })) as {
      question: { text: string; decisions: unknown[] }
      explanation: { source: string; sourceChatId: string; entries: { markdown: string }[]; hasMore: boolean; fallbackContext?: string }
    }
    assert.equal(orchestrator.question.text, '选择发布范围')
    assert.equal(orchestrator.explanation.source, 'orchestrator')
    assert.equal(orchestrator.explanation.sourceChatId, 'chat-root')
    assert.equal(orchestrator.explanation.hasMore, false, 'limit=4 覆盖全部 3 条有效解释')
    assert.equal(orchestrator.explanation.entries.length, 3)
    const joined = orchestrator.explanation.entries.map((entry) => entry.markdown).join('\n')
    assert.match(joined, /干净正文/)
    assert.equal(joined.includes('From:'), false)
    assert.equal(joined.includes('Subject:'), false)
    assert.equal(joined.includes('[Payload'), false)
    assert.equal(joined.includes('[Agent mail'), false)
    assert.equal(joined.includes('[Reply'), false)
    assert.equal(orchestrator.explanation.fallbackContext, '兜底摘要：只上线后端')

    const limited = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-context',
      source: 'orchestrator',
      limit: 2,
    })) as { explanation: { entries: unknown[]; hasMore: boolean } }
    assert.equal(limited.explanation.entries.length, 2)
    assert.equal(limited.explanation.hasMore, true, '增大 limit 可展开更早对话')

    const downstream = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-context',
      source: 'downstream',
      limit: 2,
    })) as { explanation: { source: string; sourceChatId: string } }
    assert.equal(downstream.explanation.source, 'downstream')
    assert.equal(downstream.explanation.sourceChatId, 'chat-pm', '下游来源读取来源 Bot 原话')
    assert.equal(target.agentReadCalls.at(-2)?.chatId, 'chat-root')
    assert.equal(target.agentReadCalls.at(-1)?.chatId, 'chat-pm')
  } finally {
    await worker.deactivate()
  }
})

test('#28 answerNeedsYou 双端共用 CAS：版本冲突 item_changed、已拍板 decision_closed、clientRequestId 幂等', async () => {
  const { worker, target } = await mountChatRuntime({
    waitForListening: false,
    decisions: [
      {
        decisionId: 'dec-resolved',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '已处理的决策',
        options: [{ label: 'A' }],
        status: 'resolved',
        answer: 'A',
        createdAt: NOW,
        updatedAt: NOW,
        resolvedAt: NOW,
      },
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-needs',
      number: 7,
      title: '确认发布',
      status: 'needs_you',
      version: 3,
      chat: { id: 'chat-root' },
      question: { text: '确认？', decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }] },
    })
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const stale = (await worker.request('taskflow.answerNeedsYou', {
      chatId: 'chat-root',
      itemNumber: 7,
      itemVersion: 2,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })) as { ok: boolean; conflict?: string }
    assert.equal(stale.ok, false)
    assert.equal(stale.conflict, 'item_changed')
    assert.equal(target.agentSends.length, 0)

    target.itemsByBot['bot-orch']!.find((item) => item.number === 7)!.status = 'in_progress'
    const closed = (await worker.request('taskflow.answerNeedsYou', {
      chatId: 'chat-root',
      itemNumber: 7,
      itemVersion: 3,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })) as { ok: boolean; conflict?: string }
    assert.equal(closed.ok, false)
    assert.equal(closed.conflict, 'decision_closed')
    assert.equal(target.agentSends.length, 0)

    const resolved = (await worker.request('taskflow.answerNeedsYou', {
      chatId: 'chat-root',
      decisionId: 'dec-resolved',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })) as { ok: boolean; conflict?: string }
    assert.equal(resolved.ok, false)
    assert.equal(resolved.conflict, 'decision_closed')

    target.itemsByBot['bot-orch']!.find((item) => item.number === 7)!.status = 'needs_you'
    const okPayload = {
      chatId: 'chat-root',
      itemNumber: 7,
      itemVersion: 3,
      clientRequestId: 'cid-7',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    }
    const first = (await worker.request('taskflow.answerNeedsYou', okPayload)) as { ok: boolean }
    assert.equal(first.ok, true)
    assert.equal(target.agentSends.length, 1)
    const retried = (await worker.request('taskflow.answerNeedsYou', okPayload)) as { ok: boolean }
    assert.equal(retried.ok, true)
    assert.equal(target.agentSends.length, 1, '同一 clientRequestId 的重试是幂等 no-op')
  } finally {
    await worker.deactivate()
  }
})

test('#28 Worker transcript 端点脱敏截断并附所属 Bot 与 ownerChatId', async () => {
  const { worker, port } = await mountChatRuntime({
    prepareState(t) {
      t.workerDetails.ctx_pm = {
        worker: {
          effects: [{ kind: 'terminal', sessionId: 'chat-pm' }],
          startOptions: { launch: { effective: { agent: 'pi', model: 'provider/model', effort: 'high' } } },
        },
      }
    },
    workerRead: async () => ({
      ok: true,
      title: '示例进展',
      truncated: false,
      state: 'working',
      entries: [
        { kind: 'message', role: 'assistant', text: '[task-flow:owner-answer] 正在读取模块' },
        { kind: 'tool', label: 'rg activeWorkerCount' },
      ],
    }),
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(port, '/api/worker/ctx_pm/transcript?limit=10')
    assert.equal(response.status, 200)
    const body = response.json() as {
      dispatchId: string
      ownerBotName?: string
      ownerChatId?: string
      status: { active: boolean; model?: string }
      entries: { kind: string; text?: string; label?: string }[]
    }
    assert.equal(body.dispatchId, 'ctx_pm')
    assert.equal(body.ownerChatId, 'chat-pm')
    assert.equal(body.ownerBotName, 'PM')
    assert.equal(body.status.active, true)
    assert.equal(body.status.model, 'provider/model', 'nested 1.4.326 launch model reaches transcript status')
    assert.equal(JSON.stringify(body.entries).includes('[task-flow'), false, '协议标记已脱敏')
    assert.ok(body.entries.some((entry) => entry.kind === 'tool'))
  } finally {
    await worker.deactivate()
  }
})

// --- #28 rework: needs-you-context 校验/锚点/清洗/上限，共享 CAS 幂等，transcript 安全与头像 ---

test('#28 rework needs-you-context 校验会话可见性、参数与 agentRead 失败态', async () => {
  const { worker, target, port } = await mountChatRuntime({
    prepareState(t) {
      t.chatsByBot['bot-pm']!.push({
        id: 'chat-hidden',
        title: '不可见历史会话',
        lastActivityAt: NOW - 9000,
        home: false,
        closed: false,
      })
    },
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const ghost = await request(port, '/api/chat/chat-ghost/needs-you-context')
    assert.equal(ghost.status, 404)
    assert.equal((ghost.json() as { error: string }).error, 'chat_not_found')

    const hidden = await request(port, '/api/chat/chat-hidden/needs-you-context')
    assert.equal(hidden.status, 404, 'board 不可见的 chat 不得被读取')
    assert.equal((hidden.json() as { error: string }).error, 'chat_not_found')

    const badSource = await request(port, '/api/chat/chat-root/needs-you-context?source=evil')
    assert.equal(badSource.status, 400)
    assert.equal((badSource.json() as { error: string }).error, 'invalid_source')

    const badItem = await request(port, '/api/chat/chat-root/needs-you-context?itemNumber=abc')
    assert.equal(badItem.status, 400)
    assert.equal((badItem.json() as { error: string }).error, 'invalid_item')

    const missingDecision = await request(port, '/api/chat/chat-root/needs-you-context?decisionId=dec-missing')
    assert.equal(missingDecision.status, 404)
    assert.equal((missingDecision.json() as { error: string }).error, 'decision_not_found')

    target.agentReadOk = false
    target.agentReadError = 'state db locked'
    const readFailed = await request(port, '/api/chat/chat-root/needs-you-context')
    assert.equal(readFailed.status, 502)
    const failedBody = readFailed.json() as { error: string; message: string }
    assert.equal(failedBody.error, 'agent_read_failed')
    assert.match(failedBody.message, /读取会话消息失败/)
    assert.match(failedBody.message, /state db locked/)
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework needs-you-context 锚点过滤、system 丢弃、嵌套多行 Payload 与多 Item', async () => {
  const anchor = Date.now() - 2000
  const decision: StoredDecision = {
    decisionId: 'dec-anchor',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    // Ask matches item 11's title so the dual request (itemNumber: 11 + decisionId) is a real one-to-one
    // pair; the R3 strict dual check otherwise rejects a mismatched pair before any agentRead.
    ask: '待拍板一',
    options: [{ label: '全部' }, { label: '部分' }],
    context: '兜底摘要',
    status: 'open',
    createdAt: anchor - 100_000,
    updatedAt: anchor - 100_000,
  }
  const { worker, target } = await mountChatRuntime({ decisions: [decision], waitForListening: false })
  try {
    target.itemsByBot['bot-orch']!.push(
      {
        uid: 'item-needs-1',
        number: 11,
        title: '待拍板一',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: { text: '问题一', decisions: [{ question: '一？', options: [{ label: 'A' }, { label: 'B' }] }] },
      },
      {
        uid: 'item-needs-2',
        number: 12,
        title: '待拍板二',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: { text: '问题二', decisions: [{ question: '二？', options: [{ label: 'C' }, { label: 'D' }] }] },
      },
    )
    for (const anchorItem of target.itemsByBot['bot-orch']!.slice(-2)) {
      ;(anchorItem as unknown as { createdAt: number }).createdAt = anchor + 2000
    }
    target.agentReadEntries = [
      { kind: 'tool', name: 'rg' },
      { kind: 'message', role: 'system', timestamp: new Date(anchor - 500).toISOString(), text: 'SYSTEM_NOISE' },
      {
        kind: 'message',
        role: 'assistant',
        timestamp: new Date(anchor + 1000).toISOString(),
        text: [
          '解释前言',
          '[Payload: {',
          '  "a": [1, 2, {"b": "x]y"}],',
          '  "nested": ["z"]',
          '}]',
          'Subject: 保留标题正文',
          'From: 保留发件人正文',
        ].join('\n'),
      },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const context = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-anchor',
      itemNumber: 11,
      source: 'downstream',
      limit: 5,
    })) as {
      decisionId?: string
      question: { text: string }
      items: { itemNumber: number; ask: string }[]
      explanation: { source: string; sourceChatId: string; entries: { markdown: string }[]; hasMore: boolean; fallbackContext?: string }
    }
    assert.equal(context.decisionId, 'dec-anchor')
    assert.equal(context.question.text, '问题一')
    assert.deepEqual(context.items.map((entry) => entry.itemNumber), [11, 12], '单卡多条待拍板逐条返回')
    assert.equal(context.explanation.source, 'downstream')
    assert.equal(context.explanation.sourceChatId, 'chat-pm')
    assert.equal(context.explanation.entries.length, 1)
    const markdown = context.explanation.entries[0]!.markdown
    assert.match(markdown, /解释前言/)
    assert.match(markdown, /Subject: 保留标题正文/, '正常 Markdown 的 Subject: 行不被误删')
    assert.match(markdown, /From: 保留发件人正文/, '正常 Markdown 的 From: 行不被误删')
    assert.equal(markdown.includes('}]'), false, '嵌套 JSON Payload 整块剥离，无残渣')
    assert.equal(markdown.includes('SYSTEM_NOISE'), false, 'system role 被丢弃')
    assert.equal(context.explanation.fallbackContext, '兜底摘要')

    // limit 递增：2 可展开更早；到真实可读上限 100 时 hasMore=false。
    target.agentReadEntries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'message',
      role: 'assistant',
      timestamp: new Date(anchor - (60 - index) * 1000).toISOString(),
      text: `历史解释 ${index}`,
    }))
    const small = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-anchor',
      limit: 2,
    })) as { explanation: { entries: unknown[]; hasMore: boolean } }
    assert.equal(small.explanation.entries.length, 2)
    assert.equal(small.explanation.hasMore, true)
    const atCap = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-anchor',
      limit: 100,
    })) as { explanation: { entries: unknown[]; hasMore: boolean } }
    assert.equal(atCap.explanation.entries.length, 60)
    assert.equal(atCap.explanation.hasMore, false, '达到上限后 hasMore 必须为 false')
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework 手机 answerChatDecision 共享 CAS：幂等、并发重试、严格校验与冲突码', async () => {
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      {
        decisionId: 'dec-closed',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '已关闭决策',
        options: [{ label: 'A' }],
        status: 'resolved',
        answer: 'A',
        createdAt: NOW,
        updatedAt: NOW,
        resolvedAt: NOW,
      },
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-shared',
      number: 8,
      title: '共享拍板',
      status: 'needs_you',
      version: 4,
      chat: { id: 'chat-root' },
      question: { text: '确认？', decisions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }] },
    })
    await worker.request('taskflow.getSnapshot', { refresh: true })

    for (const invalid of [
      { itemNumber: '8', itemVersion: 4, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      { itemNumber: 8, itemVersion: '4', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      { itemNumber: 8, itemVersion: 4, answers: [{ questionIndex: 0, optionIndexes: ['0'] }] },
      { itemNumber: 8, itemVersion: 4, answers: [{ questionIndex: 0, optionIndexes: [0, 0] }] },
      { itemNumber: 8, itemVersion: 4, answers: [{ questionIndex: 0, optionIndexes: [0], text: '字'.repeat(2001) }] },
    ]) {
      const response = await postJson(port, '/api/chat/chat-root/decision', invalid)
      assert.equal(response.status, 400, JSON.stringify(invalid))
      assert.equal((response.json() as { error: string }).error, 'invalid_answers')
    }

    const stale = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 8,
      itemVersion: 3,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(stale.status, 409)
    assert.equal((stale.json() as { error: string }).error, 'item_changed')

    target.itemsByBot['bot-orch']!.find((item) => item.number === 8)!.status = 'in_progress'
    const closedItem = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 8,
      itemVersion: 4,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(closedItem.status, 409)
    assert.equal((closedItem.json() as { error: string }).error, 'decision_closed')

    const closedDecision = await postJson(port, '/api/chat/chat-root/decision', {
      decisionId: 'dec-closed',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(closedDecision.status, 409)
    assert.equal((closedDecision.json() as { error: string }).error, 'decision_closed')

    const missingDecision = await postJson(port, '/api/chat/chat-root/decision', {
      decisionId: 'dec-missing',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(missingDecision.status, 404)
    assert.equal((missingDecision.json() as { error: string }).error, 'decision_not_found')

    target.itemsByBot['bot-orch']!.find((item) => item.number === 8)!.status = 'needs_you'
    const payload = {
      itemNumber: 8,
      itemVersion: 4,
      clientRequestId: 'cid-shared',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    }
    const first = await postJson(port, '/api/chat/chat-root/decision', payload)
    assert.equal(first.status, 200)
    assert.equal(target.agentSends.length, 1)
    const retry = await postJson(port, '/api/chat/chat-root/decision', payload)
    assert.equal(retry.status, 200)
    assert.equal(target.agentSends.length, 1, '同一 clientRequestId + 相同载荷只发送一次')
    const differentPayload = await postJson(port, '/api/chat/chat-root/decision', {
      ...payload,
      answers: [{ questionIndex: 0, optionIndexes: [1] }],
    })
    assert.equal(differentPayload.status, 200)
    assert.equal(target.agentSends.length, 2, '同一 clientRequestId 不同载荷不得被误吞')

    // 并发同 clientRequestId 重试：加入同一个 in-flight promise，只真正发送一次。
    let releaseGate: () => void = () => undefined
    let hitGate: () => void = () => undefined
    const hitPromise = new Promise<void>((resolveHit) => {
      hitGate = resolveHit
    })
    const gatePromise = new Promise<void>((resolveGate) => {
      releaseGate = resolveGate
    })
    target.sendGate = { promise: gatePromise, hit: () => hitGate() }
    const concurrentPayload = {
      itemNumber: 8,
      itemVersion: 4,
      clientRequestId: 'cid-concurrent',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    }
    const pendingFirst = postJson(port, '/api/chat/chat-root/decision', concurrentPayload)
    await hitPromise
    const retrySame = postJson(port, '/api/chat/chat-root/decision', concurrentPayload)
    releaseGate()
    const [firstConcurrent, secondConcurrent] = await Promise.all([pendingFirst, retrySame])
    assert.equal(firstConcurrent.status, 200)
    assert.equal(secondConcurrent.status, 200)
    assert.equal(target.agentSends.length, 3, '并发重试只新增一次发送')
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework 真实头像字节端点：200 首次、?v 不单独 304、ETag/weak/* 304、非法 botId 拦截', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'task-flow-avatar-'))
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
    'base64',
  )
  writeFileSync(join(fixture, 'avatar.png'), png)
  const { worker, port } = await mountChatRuntime({
    prepareState(target) {
      const home = target.worktrees.find((entry) => entry.botHome === true && entry.bot === 'Orch')
      assert.ok(home)
      home.path = fixture
    },
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const first = await request(port, '/api/avatar/bot-orch')
    assert.equal(first.status, 200)
    assert.equal(first.headers['content-type'], 'image/png')
    const etag = String(first.headers.etag)
    assert.match(etag, /^"[0-9a-f]{8}"$/)
    assert.equal(first.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.equal(first.text, png.toString('utf8'))

    const fingerprint = etag.replace(/"/g, '')
    const withQueryOnly = await request(port, `/api/avatar/bot-orch?v=${fingerprint}`)
    assert.equal(withQueryOnly.status, 200, '仅 ?v= 缓存参数不得触发空 304')
    assert.equal(withQueryOnly.text, png.toString('utf8'))

    const exact = await request(port, '/api/avatar/bot-orch', { headers: { 'if-none-match': etag } })
    assert.equal(exact.status, 304)
    assert.equal(exact.text, '')
    const weak = await request(port, '/api/avatar/bot-orch', { headers: { 'if-none-match': `W/${etag}` } })
    assert.equal(weak.status, 304)
    const wildcard = await request(port, '/api/avatar/bot-orch', { headers: { 'if-none-match': '*' } })
    assert.equal(wildcard.status, 304)
    const stale = await request(port, '/api/avatar/bot-orch', { headers: { 'if-none-match': '"deadbeef"' } })
    assert.equal(stale.status, 200)

    const illegal = await request(port, '/api/avatar/bad..id')
    assert.equal(illegal.status, 400)
    assert.equal((illegal.json() as { error: string }).error, 'invalid_bot_id')
    const unknown = await request(port, '/api/avatar/bot-ghost')
    assert.equal(unknown.status, 404)
    assert.equal((unknown.json() as { error: string }).error, 'bot_not_found')
    const traversal = await request(port, '/api/avatar/..%2fsecret')
    assert.equal(traversal.status, 404)
  } finally {
    await worker.deactivate()
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('#28 rework worker transcript 未知 dispatch 404、凭据/路径/命令行脱敏与 title 截断', async () => {
  let reads = 0
  const { worker, port } = await mountChatRuntime({
    workerRead: async () => {
      reads += 1
      return {
        ok: true,
        title: `TOP_SECRET_TITLE sk-abcdefghijklmnop /Users/alice/private/project.ts ${'T'.repeat(300)}`,
        state: 'working',
        entries: [
          {
            kind: 'message',
            role: 'assistant',
            text: [
              'token=ENV_LIKE_SECRET',
              'OPENAI_API_KEY=abc123',
              'db_token=DB_TOKEN_SECRET',
              'db_' + 'pass' + 'word=DB_PASS_SECRET',
              'api_key=API_KEY_SECRET',
              '-----BEGIN ' + 'RSA PRIVATE KEY-----',
              'FAKEKEYDATA',
              '-----END ' + 'RSA PRIVATE KEY-----',
              '访问 /Users/alice/private/project.ts',
              '打开 file:///Users/alice/private/secret.txt',
              '下载 https://example.com/Users/alice/private/archive.zip',
              '$ npm install left-pad',
              'Authorization: Bearer abcdefghijklmnop',
              '> Markdown 引用必须保留',
              `长文本 ${'x'.repeat(5000)}`,
            ].join('\n'),
          },
          { kind: 'tool', label: 'git status --short' },
        ],
      }
    },
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const unknown = await request(port, '/api/worker/not-on-board/transcript')
    assert.equal(unknown.status, 404)
    assert.equal((unknown.json() as { error: string }).error, 'worker_not_found')
    assert.equal(reads, 0, '未知 dispatch 不得触发 worker-read 子进程')

    const response = await request(port, '/api/worker/ctx_pm/transcript?limit=10')
    assert.equal(response.status, 200)
    const body = response.json() as {
      title?: string
      entries: { kind: string; text?: string; label?: string }[]
      truncated: boolean
    }
    assert.ok((body.title ?? '').length <= 200, 'title 被截断')
    assert.equal((body.title ?? '').includes('sk-'), false, 'title 凭据脱敏')
    assert.equal((body.title ?? '').includes('/Users/'), false, 'title 绝对路径脱敏')
    const text = body.entries.find((entry) => entry.kind === 'message')?.text ?? ''
    assert.ok(text.length <= 4000, '单条截断到 4000')
    assert.equal(text.includes('/Users/'), false)
    assert.equal(text.includes('ENV_LIKE_SECRET'), false)
    assert.equal(text.includes('abcdefghijklmnop'), false)
    assert.equal(text.includes('DB_TOKEN_SECRET'), false, 'snake_case db_token 脱敏')
    assert.equal(text.includes('DB_PASS_SECRET'), false, 'snake_case db_pass 脱敏')
    assert.equal(text.includes('API_KEY_SECRET'), false, 'snake_case api_key 脱敏')
    assert.equal(text.includes('PRIVATE KEY'), false, 'PEM 私钥块整块脱敏')
    assert.equal(text.includes('/Users/'), false, '普通/URL/file 内嵌绝对路径全部脱敏')
    assert.equal(text.includes('example.com/Users'), false)
    assert.match(text, /Markdown 引用必须保留/, '> 普通引用不得被命令脱敏误伤')
    assert.match(text, /凭据已脱敏|环境变量已脱敏/)
    assert.match(text, /本地路径|命令已脱敏/)
    assert.equal(body.entries.find((entry) => entry.kind === 'tool')?.label, '[命令已脱敏]')
    assert.equal(body.truncated, true, '单条超长截断必须标记 truncated')
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework worker transcript 总长 24000 截断、worker-read 失败中文降级、默认 CLI 参数无 --full', async () => {
  const entries = Array.from({ length: 8 }, (_, index) => ({
    kind: 'message',
    role: 'assistant',
    text: `entry-${index} ` + 'a'.repeat(5000),
  }))
  const { worker, port } = await mountChatRuntime({
    workerRead: async () => ({ ok: true, state: 'working', entries }),
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(port, '/api/worker/ctx_pm/transcript?limit=10')
    assert.equal(response.status, 200)
    const body = response.json() as { entries: { text?: string }[]; truncated: boolean }
    assert.equal(body.entries.length, 6, '总长在 24000 处停止')
    assert.equal(body.entries.reduce((sum, entry) => sum + (entry.text?.length ?? 0), 0), 24000)
    assert.equal(body.truncated, true)
  } finally {
    await worker.deactivate()
  }

  const failing = await mountChatRuntime({
    workerRead: async () => ({ ok: false, error: 'Dispatch was not found.' }),
  })
  try {
    await failing.worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(failing.port, '/api/worker/ctx_pm/transcript')
    assert.equal(response.status, 502)
    const body = response.json() as { error: string; message: string }
    assert.equal(body.error, 'worker_read_failed')
    assert.match(body.message, /读取 Worker 进展失败/)
    assert.match(body.message, /Dispatch was not found/)
  } finally {
    await failing.worker.deactivate()
  }

  const calls: { file: string; args: string[] }[] = []
  const defaultPath = await mountChatRuntime({
    workerReadExecFile: async (file, args) => {
      calls.push({ file, args })
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            dispatchId: 'ctx_pm',
            source: 'transcript',
            title: 'CLI 真实形状',
            transcript: {
              messages: [
                {
                  id: 'msg-1',
                  timestamp: new Date(NOW - 20_000).toISOString(),
                  role: 'assistant',
                  blocks: [
                    { type: 'text', text: '来自 transcript 的进展' },
                    { type: 'reasoning', text: 'RAW_REASONING_MUST_DISAPPEAR' },
                    { type: 'thinking', text: 'RAW_THINKING_MUST_DISAPPEAR' },
                    { type: 'tool-call', name: 'rg', input: { pattern: 'activeWorkerCount', path: '/Users/alice/private/app.ts' } },
                    { type: 'tool-result', output: 'ok result', isError: false },
                    { type: 'unknown-future-block', payload: { any: true } },
                    { type: 'text', text: '' },
                  ],
                },
                {
                  id: 'msg-2',
                  timestamp: new Date(NOW - 10_000).toISOString(),
                  role: 'reasoning',
                  blocks: [{ type: 'text', text: 'ENTIRE_REASONING_MESSAGE_MUST_DISAPPEAR' }],
                },
              ],
              nextCursor: 'cursor-2',
              limited: true,
              returnedMessageCount: 1,
            },
            status: { worker: 'ready', terminal: 'running', liveness: 'live' },
          },
        }),
      }
    },
  })
  try {
    await defaultPath.worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(defaultPath.port, '/api/worker/ctx_pm/transcript?limit=7')
    assert.equal(response.status, 200)
    const body = response.json() as {
      title?: string
      status: { state: string }
      entries: { kind: string; role?: string; text?: string; label?: string; timestamp?: string; isError?: boolean }[]
      truncated: boolean
    }
    assert.equal(body.title, 'CLI 真实形状')
    assert.equal(body.status.state, 'working', 'status.worker ready 经 normalizeWorkerState 映射为 working')
    assert.equal(body.truncated, true, 'transcript.limited / nextCursor 视为还有更多')
    const message = body.entries.find((entry) => entry.kind === 'message')
    assert.equal(message?.text, '来自 transcript 的进展')
    assert.equal(message?.timestamp, new Date(NOW - 20_000).toISOString(), 'timestamp 保留原值供前端格式化')
    const tools = body.entries.filter((entry) => entry.kind === 'tool')
    assert.equal(tools.length, 2, 'tool-call 与 tool-result 各产出一条，未知/空块安全忽略')
    assert.match(tools[0]?.label ?? '', /^rg · /)
    assert.match(tools[0]?.label ?? '', /activeWorkerCount/)
    assert.equal(tools[0]?.label?.includes('/Users/'), false, 'tool-call 入参路径脱敏')
    assert.equal(tools[1]?.label, 'ok result')
    assert.equal(tools[1]?.isError, undefined)
    assert.equal(JSON.stringify(body.entries).includes('RAW_REASONING'), false, 'reasoning/thinking 块被过滤')
    assert.equal(JSON.stringify(body.entries).includes('ENTIRE_REASONING'), false, 'role=reasoning 整条消息被过滤')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.args.includes('--full'), false, '不得请求 --full 全量输出')
    assert.deepEqual(calls[0]!.args.slice(0, 2), ['orchestration', 'worker-read'])
    assert.ok(calls[0]!.args.includes('--limit'))
  } finally {
    await defaultPath.worker.deactivate()
  }
})

test('#41 worker transcript 兼容旧 rows/entries/lines 与 terminal.tail，块级脱敏并映射 state', async () => {
  // Pure parser: legacy rows/entries/lines remain accepted.
  const fromRows = parseWorkerReadPayload({
    title: '旧 rows',
    rows: [{ kind: 'message', role: 'assistant', text: '来自 rows' }],
    nextCursor: 'cursor-old',
  })
  assert.equal(fromRows.ok, true)
  assert.equal((fromRows.entries?.[0] as { text?: string }).text, '来自 rows')
  assert.equal(fromRows.truncated, true)
  assert.equal(fromRows.nextCursor, 'cursor-old')
  const fromLines = parseWorkerReadPayload({ lines: ['line-one', 'line-two'] })
  assert.deepEqual(
    (fromLines.entries as { text?: string }[]).map((entry) => entry.text),
    ['line-one', 'line-two'],
  )
  const fromEntries = parseWorkerReadPayload({ entries: [{ kind: 'tool', label: 'git status --short' }] })
  assert.equal((fromEntries.entries?.[0] as { label?: string }).label, '[命令已脱敏]')

  // Endpoint path: terminal.tail lines become sanitized messages, state.worker waiting maps to waiting.
  const tail = await mountChatRuntime({
    workerReadExecFile: async () => ({
      code: 0,
      stderr: '',
      stdout: JSON.stringify({
        ok: true,
        result: {
          terminal: {
            tail: [
              'line one progress',
              'OPENAI_API_KEY=TAIL_ENV_SECRET',
              '读取 /Users/alice/private/config.json',
            ],
          },
          status: { worker: 'waiting', terminal: 'running', liveness: 'live' },
        },
      }),
    }),
  })
  try {
    await tail.worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(tail.port, '/api/worker/ctx_pm/transcript?limit=10')
    assert.equal(response.status, 200)
    const body = response.json() as {
      status: { state: string; active: boolean }
      entries: { kind: string; text?: string }[]
    }
    assert.equal(body.status.state, 'waiting')
    assert.equal(body.status.active, true)
    assert.equal(body.entries[0]?.text, 'line one progress')
    const joined = body.entries.map((entry) => entry.text ?? '').join('\n')
    assert.equal(joined.includes('TAIL_ENV_SECRET'), false)
    assert.equal(joined.includes('/Users/'), false)
    assert.match(joined, /凭据已脱敏|环境变量已脱敏/)
    assert.match(joined, /本地路径/)
  } finally {
    await tail.worker.deactivate()
  }
})

test('#41 worker transcript 旧 cursor 不得当 nextCursor，也不得据此标记 truncated', () => {
  const legacy = parseWorkerReadPayload({
    cursor: 'c1',
    rows: [{ kind: 'message', role: 'assistant', text: '旧 rows' }],
  })
  assert.equal(legacy.ok, true)
  assert.equal(legacy.cursor, 'c1', '旧 cursor 保留在 cursor 元数据')
  assert.equal(legacy.nextCursor, null, '旧 cursor 不是下一页游标')
  assert.equal(legacy.truncated, false, '旧 cursor 不得触发 truncated')

  const withNext = parseWorkerReadPayload({
    cursor: 'c1',
    next_cursor: 'n2',
    rows: [{ kind: 'message', role: 'assistant', text: '旧 rows' }],
  })
  assert.equal(withNext.nextCursor, 'n2')
  assert.equal(withNext.truncated, true)

  const transcriptNext = parseWorkerReadPayload({
    transcript: { messages: [], next_cursor: 'tn3' },
    cursor: 'legacy-c',
  })
  assert.equal(transcriptNext.nextCursor, 'tn3')
  assert.equal(transcriptNext.truncated, true)
})

test('#41 worker transcript 解析后无可展示 entries 才回退，空 blocks 用 message.text', () => {
  const onlyReasoningWithTail = parseWorkerReadPayload({
    transcript: {
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          blocks: [
            { type: 'reasoning', text: 'ONLY_REASONING' },
            { type: 'thinking', text: 'ONLY_THINKING' },
            { type: 'unknown', payload: 'ONLY_UNKNOWN' },
          ],
        },
        { id: 'm2', role: 'reasoning', blocks: [{ type: 'text', text: 'WHOLE_REASONING' }] },
      ],
    },
    terminal: { tail: ['fallback line from terminal'] },
    rows: [{ kind: 'message', role: 'assistant', text: 'legacy should not win' }],
  })
  assert.deepEqual(
    (onlyReasoningWithTail.entries as { text?: string }[]).map((entry) => entry.text),
    ['fallback line from terminal'],
    'messages 全被过滤后应回退 terminal.tail',
  )
  const onlyReasoningWithLegacy = parseWorkerReadPayload({
    transcript: { messages: [{ role: 'assistant', blocks: [{ type: 'reasoning', text: 'HIDDEN' }] }] },
    entries: [{ kind: 'message', role: 'assistant', text: 'legacy fallback' }],
  })
  assert.equal((onlyReasoningWithLegacy.entries?.[0] as { text?: string }).text, 'legacy fallback')

  const emptyBlocksText = parseWorkerReadPayload({
    transcript: {
      messages: [{ id: 'm3', role: 'assistant', blocks: [], text: 'message text fallback' }],
    },
  })
  assert.equal((emptyBlocksText.entries?.[0] as { text?: string }).text, 'message text fallback')

  const unknownBlocksText = parseWorkerReadPayload({
    transcript: {
      messages: [
        {
          id: 'm4',
          role: 'assistant',
          blocks: [
            { type: 'reasoning', text: 'HIDDEN_BLOCK' },
            { type: 'unknown', payload: 'HIDDEN_UNKNOWN' },
          ],
          text: 'message text after empty blocks',
        },
      ],
    },
  })
  assert.equal(
    (unknownBlocksText.entries?.[0] as { text?: string }).text,
    'message text after empty blocks',
    'blocks 非空但解析无产出时用 message.text 兜底',
  )
})

test('#41 worker transcript 块级脱敏：引号/转义 command、--api-key、token 数字、嵌套结构与 ERROR/STATUS 不过度脱敏', () => {
  const flag = sanitizeTranscriptText("run tool --api-key 'sk-single-quote-secret' --verbose")
  assert.equal(flag.text.includes('sk-single-quote-secret'), false, '单引号 --api-key 值已脱敏')
  assert.match(flag.text, /--api-key \[凭据已脱敏\]/)

  const singleQuoteJson = sanitizeTranscriptText(JSON.stringify({ command: "bash -c \"echo 'hi'\"" }))
  assert.equal(singleQuoteJson.text.includes("echo 'hi'"), false)
  assert.equal(singleQuoteJson.text.includes('bash -c'), false)
  assert.match(singleQuoteJson.text, /命令已脱敏/)

  const commandArray = sanitizeTranscriptText(JSON.stringify({ command: ['bash', '-c', "echo 'hi'"] }))
  assert.equal(commandArray.text.includes('bash'), false, 'JSON command 数组整值脱敏')
  assert.equal(commandArray.text.includes("echo 'hi'"), false)
  assert.match(commandArray.text, /命令已脱敏/)

  const numericToken = sanitizeTranscriptText('{"token":123456,"nested":[{"apiKey":"nested-secret"}]}')
  assert.equal(numericToken.text.includes('123456'), false, '数字 token 也脱敏')
  assert.equal(numericToken.text.includes('nested-secret'), false, '嵌套数组对象内的敏感键脱敏')
  assert.match(numericToken.text, /凭据已脱敏/)

  const notOverRedacted = sanitizeTranscriptText(
    '{"ERROR":"boom","STATUS":"failed","message":"ok","path":"/Users/alice/private/app.ts"}',
  )
  assert.match(notOverRedacted.text, /"ERROR":"boom"/, 'ERROR 大写键不得整值误脱敏')
  assert.match(notOverRedacted.text, /"STATUS":"failed"/, 'STATUS 大写键不得整值误脱敏')
  assert.equal(notOverRedacted.text.includes('/Users/'), false)
  assert.match(notOverRedacted.text, /本地路径/)

  const bare = sanitizeTranscriptText('open /Users/alice/private/app.ts with BARE_TOKEN_1234567890abcdefghij')
  assert.equal(bare.text.includes('/Users/'), false)
  assert.equal(bare.text.includes('BARE_TOKEN_1234567890abcdefghij'), false, '裸长 token 已脱敏')
  assert.match(bare.text, /凭据已脱敏/)
})

test('#41 worker transcript 非 JSON/代码围栏片段：command/token 数组与含 ] 字符串完整脱敏', () => {
  const snippet = [
    '```json',
    '{"command":["bash","-c","echo SUPER_SECRET"]}',
    '{"token":["first","second]part","THIRD_SECRET"]}',
    '{"command":["echo ] inside","AFTER_SECRET"]}',
    '```',
  ].join('\n')
  const res = sanitizeTranscriptText(snippet)
  assert.equal(res.text.includes('SUPER_SECRET'), false, 'command 数组不得只脱敏首段')
  assert.equal(res.text.includes('THIRD_SECRET'), false, 'token 数组整值脱敏')
  assert.equal(res.text.includes('AFTER_SECRET'), false, '含 ] 字符串不得提前结束数组脱敏')
  assert.equal(res.text.includes('second]part'), false)
  assert.match(res.text, /命令已脱敏/)
  assert.match(res.text, /凭据已脱敏/)

  const incomplete = sanitizeTranscriptText('payload = {"command":["bash","-c","echo LEAKED_TAIL"')
  assert.equal(incomplete.text.includes('LEAKED_TAIL'), false, '未闭合 command 数组也 fail-safe 脱敏')
  assert.match(incomplete.text, /命令已脱敏/)

  const pretty = sanitizeTranscriptText('```\n{\n  "command": [\n    "bash",\n    "echo PRETTY_SECRET"\n  ]\n}\n```')
  assert.equal(pretty.text.includes('PRETTY_SECRET'), false, '多行 JSON 片段也完整脱敏')
})

test('#41 worker transcript 结构化 JSON 环境变量键正反与 URL userinfo 凭据脱敏', () => {
  const envJson = sanitizeTranscriptText(
    JSON.stringify({
      DATABASE_URL: 'postgres://user:DBURLVAL@db.example.com/app',
      PGPASSWORD: 'PGVAL',
      REDIS_URL: 'redis://:REDISVAL@cache:6379/0',
      MONGO_URI: 'mongodb://mongo:MONGOVAL@db:27017/x',
      ERROR: 'boom',
      STATUS: 'failed',
      MESSAGE: 'ok message',
      OUTPUT: 'visible output',
      PATH: '/usr/bin/node',
      env: { CUSTOM_VAR: 'CUSTOM_ENV_SECRET', lower_var: 'LOWER_ENV_SECRET' },
      environment: { ANOTHER: 'ENV_PARENT_SECRET' },
      variables: { THIRD: 'VARS_PARENT_SECRET' },
      nested: [{ CUSTOM_THING: 'NESTED_ENV_SECRET' }],
    }),
  )
  for (const secret of [
    'DBURLVAL',
    'PGVAL',
    'REDISVAL',
    'MONGOVAL',
    'CUSTOM_ENV_SECRET',
    'LOWER_ENV_SECRET',
    'ENV_PARENT_SECRET',
    'VARS_PARENT_SECRET',
    'NESTED_ENV_SECRET',
  ]) {
    assert.equal(envJson.text.includes(secret), false, `${secret} 不应明文残留`)
  }
  assert.match(envJson.text, /"ERROR":"boom"/, 'ERROR 保留')
  assert.match(envJson.text, /"STATUS":"failed"/, 'STATUS 保留')
  assert.match(envJson.text, /"MESSAGE":"ok message"/, 'MESSAGE 保留')
  assert.match(envJson.text, /"OUTPUT":"visible output"/, 'OUTPUT 保留')
  assert.match(envJson.text, /"PATH":"\[本地路径\]"/, 'PATH 键保留（值仍按本地路径脱敏，不是环境变量）')
  assert.equal(envJson.text.includes('"PATH":"[环境变量已脱敏]"'), false, 'PATH 键不得按环境变量脱敏')
  assert.match(envJson.text, /环境变量已脱敏/)

  const url = sanitizeTranscriptText(
    'connect postgres://alice:{{PASSWORD_hh7kk2aa}}@db.example.com:5432/app',
  )
  assert.equal(url.text.includes('{{PASSWORD_hh7kk2aa}}'), false, 'URL userinfo 密码脱敏')
  assert.equal(url.text.includes('alice:'), false, 'URL userinfo 用户名密码整体脱敏')
  assert.match(url.text, /凭据已脱敏/)
  assert.match(url.text, /db\.example\.com/)

  const lowerUrlJson = sanitizeTranscriptText(
    JSON.stringify({ url: 'https://bob:{{PASSWORD_hh7kk2aa}}@example.com/x' }),
  )
  assert.equal(lowerUrlJson.text.includes('{{PASSWORD_hh7kk2aa}}'), false, '小写 url 键的 userinfo 也脱敏')
})

test('#41 worker transcript JSON 数组 flag/value 拆分脱敏且保留普通参数', () => {
  const structured = sanitizeTranscriptText(
    JSON.stringify({
      args: ['--api-key', 'SUPER_SECRET_VALUE'],
      arguments: ['--token', 'ARG_TOKEN_SECRET', '--verbose'],
      flags: ['--client-secret', 'CLIENT_SECRET_VALUE'],
      top: ['tool', '--api-key', 'TOP_SECRET'],
    }),
  )
  for (const secret of ['SUPER_SECRET_VALUE', 'ARG_TOKEN_SECRET', 'CLIENT_SECRET_VALUE', 'TOP_SECRET']) {
    assert.equal(structured.text.includes(secret), false, `${secret} 不应明文残留`)
  }
  assert.match(structured.text, /--api-key/)
  assert.match(structured.text, /--token/)
  assert.match(structured.text, /--verbose/, '普通参数保持结构')
  assert.match(structured.text, /凭据已脱敏/)

  const topArray = sanitizeTranscriptText('["tool","--api-key","TOP_SECRET"]')
  assert.equal(topArray.text.includes('TOP_SECRET'), false)
  assert.match(topArray.text, /凭据已脱敏/)

  const plain = sanitizeTranscriptText('fence ["tool","--api-key","PLAIN_TOP_SECRET"] end')
  assert.equal(plain.text.includes('PLAIN_TOP_SECRET'), false, 'plain 兜底处理引号逗号分隔 flag+value')
  assert.match(plain.text, /凭据已脱敏/)

  const plainComma = sanitizeTranscriptText('run "--token", "QUOTED_FLAG_SECRET" now')
  assert.equal(plainComma.text.includes('QUOTED_FLAG_SECRET'), false)
  assert.match(plainComma.text, /凭据已脱敏/)
})

test('#41 worker transcript 裸长 token 排除 git SHA/UUID 过度脱敏', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567'
  const uuid = '123e4567-e89b-12d3-a456-426614174000'
  const bare = 'BARE_TOKEN_1234567890abcdefghij'
  const result = sanitizeTranscriptText(`commit ${sha} uuid ${uuid} token ${bare}`)
  assert.equal(result.text.includes(sha), true, '40 位纯 hex git SHA 保留')
  assert.equal(result.text.includes(uuid), true, 'UUID 保留')
  assert.equal(result.text.includes(bare), false, '裸长 token 仍脱敏')
  assert.match(result.text, /凭据已脱敏/)
})

test('#41 worker transcript 非 JSON/代码围栏/截断片段环境变量键与无引号敏感值脱敏', () => {
  const fenced = sanitizeTranscriptText(
    '```json\n{"PGPASSWORD":"FENCED_PG_SECRET","DATABASE_URL":"postgres://u:DBVAL123@host/db","ERROR":"boom"}\n```',
  )
  assert.equal(fenced.text.includes('FENCED_PG_SECRET'), false)
  assert.equal(fenced.text.includes('DBVAL123'), false)
  assert.match(fenced.text, /环境变量已脱敏/)
  assert.match(fenced.text, /"ERROR":"boom"/)

  const prose = sanitizeTranscriptText('prefix {"REDIS_URL":"redis://:REDISVAL123@cache:6379/0"} suffix')
  assert.equal(prose.text.includes('REDISVAL123'), false)
  assert.match(prose.text, /环境变量已脱敏/)
  assert.match(prose.text, /prefix .* suffix/)

  const truncated = sanitizeTranscriptText('log {"MONGO_URI":"mongodb://mongo:MONGOVAL123@db/x"')
  assert.equal(truncated.text.includes('MONGOVAL123'), false)
  assert.match(truncated.text, /环境变量已脱敏/)

  const unquotedEnv = sanitizeTranscriptText('PGPASSWORD: UNQUOTED_PG_SECRET')
  assert.equal(unquotedEnv.text.includes('UNQUOTED_PG_SECRET'), false)
  assert.match(unquotedEnv.text, /凭据已脱敏|环境变量已脱敏/)
  const unquotedCred = sanitizeTranscriptText('pgpassword: lower_cred_secret')
  assert.equal(unquotedCred.text.includes('lower_cred_secret'), false)
  assert.match(unquotedCred.text, /凭据已脱敏/)

  const spaced = sanitizeTranscriptText('token: hunter 2')
  assert.equal(spaced.text.includes('hunter'), false, '无引号敏感值吸收到行边界，不留尾部片段')
  assert.equal(spaced.text.includes('2'), false)
  assert.match(spaced.text, /凭据已脱敏/)
  const spacedQuoted = sanitizeTranscriptText('token: "hunter 2"')
  assert.equal(spacedQuoted.text.includes('hunter'), false, '敏感键带引号值可含空格')
  assert.equal(spacedQuoted.text.includes('2'), false)
  assert.match(spacedQuoted.text, /凭据已脱敏/)
  const spacedEnv = sanitizeTranscriptText('PGPASSWORD: hunter 2')
  assert.equal(spacedEnv.text.includes('hunter'), false)
  assert.match(spacedEnv.text, /凭据已脱敏|环境变量已脱敏/)
})

test('#41 worker transcript 小写复合凭据键敏感词干全覆盖', () => {
  const keys = [
    'passphrase',
    'passcode',
    'dbpassword',
    'pgpassword',
    'mysecret',
    'accesstoken',
    'refreshtoken',
    'authtoken',
    'mytoken',
    'clientsecret',
    'privatekey',
    'secretkey',
    'credentials',
    'authorization',
  ]
  const payload = Object.fromEntries(keys.map((key, index) => [key, `COMPOUND_SECRET_${index}`]))
  payload.ERROR = 'boom'
  payload.STATUS = 'failed'
  const res = sanitizeTranscriptText(JSON.stringify(payload))
  for (let index = 0; index < keys.length; index += 1) {
    assert.equal(res.text.includes(`COMPOUND_SECRET_${index}`), false, `${keys[index]} 敏感值已脱敏`)
  }
  assert.match(res.text, /"ERROR":"boom"/)
  assert.match(res.text, /"STATUS":"failed"/)
  assert.match(res.text, /凭据已脱敏/)
})

test('#41 worker transcript URL 空用户名与普通 userinfo 凭据脱敏', () => {
  const u1 = 'URLV1'
  const u2 = 'URLV2'
  const u3 = 'URLV3'
  const u4 = 'URLV4'
  const u5 = 'URLV5'
  const cases = [
    [`redis://:${u1}@host:6379/0`, u1],
    [`https://:${u2}@host/path`, u2],
    [`postgres://user:${u3}@host/db`, u3],
    ['https://user:p@ss@host/path', 'p@ss@host'],
    [
      JSON.stringify({ url: `redis://:${u4}@host`, connection: `https://:${u5}@host/x` }),
      u4,
    ],
  ]
  for (const [raw, secret] of cases) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 不应泄露`)
    assert.match(res.text, /凭据已脱敏/)
  }
  const lastAt = sanitizeTranscriptText('https://user:p@ss@host/path')
  assert.equal(lastAt.text.includes('p@ss@host'), false, 'userinfo 密码含未编码 @ 不残留 ss@host')
  assert.equal(lastAt.text.includes('ss@host'), false)
  assert.match(lastAt.text, /凭据已脱敏/)
  assert.match(lastAt.text, /@host\/path/)

  const both = sanitizeTranscriptText(
    JSON.stringify({ url: `redis://:${u4}@host`, connection: `https://:${u5}@host/x` }),
  )
  assert.equal(both.text.includes(u4), false)
  assert.equal(both.text.includes(u5), false)
})

test('#41 worker transcript 数组与 plain flag 密码类词干脱敏', () => {
  const passwordFlag = '--' + 'pass' + 'word'
  const flags = [
    '--pgpassword',
    '--dbpassword',
    '--passphrase',
    passwordFlag,
    '--api-key',
    '--client-secret',
    '--authorization',
  ]
  const args = flags.flatMap((flag, index) => [flag, `FLAG_STEM_SECRET_${index}`])
  const structured = sanitizeTranscriptText(JSON.stringify({ args, extra: ['--verbose', '--ok'] }))
  for (let index = 0; index < flags.length; index += 1) {
    assert.equal(structured.text.includes(`FLAG_STEM_SECRET_${index}`), false, `${flags[index]} 后继值已脱敏`)
  }
  for (const flag of flags) assert.equal(structured.text.includes(flag), true, `${flag} 结构保留`)
  assert.equal(structured.text.includes('--verbose'), true)
  assert.match(structured.text, /凭据已脱敏/)

  const plain = sanitizeTranscriptText('run --pgpassword PLAIN_FLAG_SECRET --verbose')
  assert.equal(plain.text.includes('PLAIN_FLAG_SECRET'), false)
  assert.match(plain.text, /凭据已脱敏/)
  const plainQuoted = sanitizeTranscriptText('run "--dbpassword","QUOTED_DB_SECRET" now')
  assert.equal(plainQuoted.text.includes('QUOTED_DB_SECRET'), false)
  assert.match(plainQuoted.text, /凭据已脱敏/)
})

test('#41 worker transcript 结构化 name/key/flag/header + value 对象组合严格脱敏', () => {
  const cases: [string, string, string][] = [
    [JSON.stringify({ headers: [{ name: 'x-api-key', value: 'HEADER_PAIR_SECRET' }] }), 'HEADER_PAIR_SECRET', 'x-api-key'],
    [JSON.stringify({ args: { name: '--api-key', value: 'ARGS_PAIR_SECRET' } }), 'ARGS_PAIR_SECRET', '--api-key'],
    [JSON.stringify({ params: [{ key: 'api_key', value: 'PARAMS_PAIR_SECRET' }] }), 'PARAMS_PAIR_SECRET', 'api_key'],
    [JSON.stringify({ query: [{ key: 'token', value: 'QUERY_PAIR_SECRET' }] }), 'QUERY_PAIR_SECRET', 'token'],
    [JSON.stringify({ flags: [{ flag: '--pgpassword', value: 'FLAGS_PAIR_SECRET' }] }), 'FLAGS_PAIR_SECRET', '--pgpassword'],
    [JSON.stringify({ header: { name: 'Authorization', value: 'HEADER_OBJ_SECRET' } }), 'HEADER_OBJ_SECRET', 'Authorization'],
  ]
  for (const [raw, secret, name] of cases) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 不得泄漏`)
    assert.equal(res.text.includes(name), true, `${name} 名称保留`)
    assert.match(res.text, /凭据已脱敏|环境变量已脱敏|命令已脱敏/)
  }

  const benign = sanitizeTranscriptText(JSON.stringify({ name: 'color', value: 'red' }))
  assert.equal(benign.text.includes('"name":"color"'), true)
  assert.equal(benign.text.includes('"value":"red"'), true)
  const benignPage = sanitizeTranscriptText(JSON.stringify({ name: 'page', value: '2' }))
  assert.equal(benignPage.text.includes('"name":"page"'), true)
  assert.equal(benignPage.text.includes('"value":"2"'), true)

  const flat = sanitizeTranscriptText(JSON.stringify({ args: ['--api-key', 'FLAT_SECRET'] }))
  assert.equal(flat.text.includes('FLAT_SECRET'), false)
  assert.equal(flat.text.includes('--api-key'), true)
  assert.match(flat.text, /凭据已脱敏/)

  const toolInput = sanitizeTranscriptText(
    JSON.stringify({ headers: [{ name: 'x-api-key', value: 'TOOL_INPUT_SECRET' }] }),
  )
  assert.equal(toolInput.text.includes('TOOL_INPUT_SECRET'), false)
  assert.match(toolInput.text, /凭据已脱敏/)
  const toolOutput = sanitizeTranscriptText(
    JSON.stringify({ args: { name: '--token', value: 'TOOL_OUTPUT_SECRET' } }),
  )
  assert.equal(toolOutput.text.includes('TOOL_OUTPUT_SECRET'), false)
  assert.match(toolOutput.text, /凭据已脱敏/)
})

test('#41 worker transcript plain/fenced/prefix/escaped 片段复用结构化 pair 脱敏', () => {
  const fenced = '```json\n' + JSON.stringify({ headers: [{ name: 'x-api-key', value: 'FENCED_PAIR_SECRET' }] }) + '\n```'
  const prefixed = 'payload = ' + JSON.stringify({ headers: [{ name: 'x-api-key', value: 'PREFIX_PAIR_SECRET' }] })
  const escapedPair =
    'payload = ' +
    JSON.stringify(JSON.stringify({ headers: [{ name: 'x-api-key', value: 'ESC_PAIR_SECRET' }] }))
  const escapedQuery =
    'payload = ' +
    JSON.stringify(JSON.stringify({ query: [['token', 'ESC_QUERY_SECRET']] }))
  const cases: [string, string][] = [
    [fenced, 'FENCED_PAIR_SECRET'],
    [prefixed, 'PREFIX_PAIR_SECRET'],
    [escapedPair, 'ESC_PAIR_SECRET'],
    [escapedQuery, 'ESC_QUERY_SECRET'],
    [JSON.stringify({ query: [['token', 'ARRAY_PAIR_SECRET']] }), 'ARRAY_PAIR_SECRET'],
    [JSON.stringify({ headers: [['x-api-key', 'ARRAY_HEADER_SECRET']] }), 'ARRAY_HEADER_SECRET'],
    [JSON.stringify({ headers: [{ name: 'x-api-key', content: 'CONTENT_SECRET' }] }), 'CONTENT_SECRET'],
    [JSON.stringify({ headers: [{ name: 'x-api-key', default: 'DEFAULT_SECRET' }] }), 'DEFAULT_SECRET'],
  ]
  for (const [raw, secret] of cases) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 不得泄漏`)
    assert.match(res.text, /凭据已脱敏|命令已脱敏|环境变量已脱敏/)
  }

  const benign = sanitizeTranscriptText(JSON.stringify({ name: 'color', value: 'red' }))
  assert.equal(benign.text.includes('"name":"color"'), true)
  assert.equal(benign.text.includes('"value":"red"'), true)
  const flat = sanitizeTranscriptText(JSON.stringify({ args: ['--api-key', 'FLAT_KEEP_SECRET'] }))
  assert.equal(flat.text.includes('FLAT_KEEP_SECRET'), false)
  assert.match(flat.text, /凭据已脱敏/)

  const toolInput = 'input = ' + JSON.stringify(JSON.stringify({ headers: [{ name: 'x-api-key', value: 'TOOL_ESC_INPUT_SECRET' }] }))
  const toolOutput = 'output = ' + JSON.stringify(JSON.stringify({ args: { name: '--token', value: 'TOOL_ESC_OUTPUT_SECRET' } }))
  for (const [raw, secret] of [
    [toolInput, 'TOOL_ESC_INPUT_SECRET'],
    [toolOutput, 'TOOL_ESC_OUTPUT_SECRET'],
  ] as [string, string][]) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false)
    assert.match(res.text, /凭据已脱敏/)
  }
})

test('#41 worker transcript 数组 pair 大写敏感/env key 与占位符不跳过、良性大写不误伤', () => {
  const placeholderKey = '{{' + 'PASSWORD' + '_KEY' + '}}'
  const direct: [string, string][] = [
    [JSON.stringify({ args: ['API_KEY', 'UPPER_API_SECRET'] }), 'UPPER_API_SECRET'],
    [JSON.stringify(['PGPASSWORD', 'UPPER_PG_SECRET']), 'UPPER_PG_SECRET'],
    [JSON.stringify(['TOKEN', 'UPPER_TOKEN_SECRET']), 'UPPER_TOKEN_SECRET'],
    [JSON.stringify(['X-API-KEY', 'UPPER_X_SECRET']), 'UPPER_X_SECRET'],
    [JSON.stringify({ args: [placeholderKey, 'UPPER_PLACEHOLDER_SECRET'] }), 'UPPER_PLACEHOLDER_SECRET'],
    [JSON.stringify({ args: [['API_KEY', 'NESTED_UPPER_SECRET']] }), 'NESTED_UPPER_SECRET'],
    [JSON.stringify({ args: ['api_key', 'LOWER_API_SECRET'] }), 'LOWER_API_SECRET'],
    [JSON.stringify({ args: ['token', 'LOWER_TOKEN_SECRET'] }), 'LOWER_TOKEN_SECRET'],
  ]
  for (const [raw, secret] of direct) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 不得泄漏`)
    assert.match(res.text, /凭据已脱敏|环境变量已脱敏|命令已脱敏/)
  }

  const fenced = '```json\n' + JSON.stringify({ args: ['API_KEY', 'FENCED_UPPER_SECRET'] }) + '\n```'
  const prefixed = 'payload = ' + JSON.stringify({ args: ['TOKEN', 'PREFIX_UPPER_SECRET'] })
  const escaped = 'payload = ' + JSON.stringify(JSON.stringify({ args: ['X-API-KEY', 'ESC_UPPER_SECRET'] }))
  const toolInput = 'input = ' + JSON.stringify(JSON.stringify({ args: ['PGPASSWORD', 'TOOL_UPPER_INPUT_SECRET'] }))
  const toolOutput = 'output = ' + JSON.stringify(JSON.stringify({ args: ['DATABASE_URL', 'TOOL_UPPER_OUTPUT_SECRET'] }))
  for (const [raw, secret] of [
    [fenced, 'FENCED_UPPER_SECRET'],
    [prefixed, 'PREFIX_UPPER_SECRET'],
    [escaped, 'ESC_UPPER_SECRET'],
    [toolInput, 'TOOL_UPPER_INPUT_SECRET'],
    [toolOutput, 'TOOL_UPPER_OUTPUT_SECRET'],
  ] as [string, string][]) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false)
    assert.match(res.text, /凭据已脱敏|环境变量已脱敏/)
  }

  const benignUpper = sanitizeTranscriptText(JSON.stringify({ args: ['INFO', 'VALUE'] }))
  assert.equal(benignUpper.text.includes('INFO'), true)
  assert.equal(benignUpper.text.includes('VALUE'), true)
  const benignFoo = sanitizeTranscriptText(JSON.stringify({ args: ['FOO', 'BAR'] }))
  assert.equal(benignFoo.text.includes('FOO'), true)
  assert.equal(benignFoo.text.includes('BAR'), true)
  const benignName = sanitizeTranscriptText(JSON.stringify({ name: 'key', value: 'Enter' }))
  assert.equal(benignName.text.includes('"name":"key"'), true)
  assert.equal(benignName.text.includes('"value":"Enter"'), true)
})

test('#41 worker transcript pass/auth 复合键与无分隔符大写 env/key 全路径脱敏', () => {
  const plain: [string, string][] = [
    ['dbpass=PLAIN_DBPASS_SECRET', 'PLAIN_DBPASS_SECRET'],
    ['pgpass: PLAIN_PGPASS_SECRET', 'PLAIN_PGPASS_SECRET'],
    ['--dbpass FLAG_DBPASS_SECRET', 'FLAG_DBPASS_SECRET'],
    ['--pgpass FLAG_PGPASS_SECRET', 'FLAG_PGPASS_SECRET'],
    ['myauth=PLAIN_MYAUTH_SECRET', 'PLAIN_MYAUTH_SECRET'],
    ['--myauth FLAG_MYAUTH_SECRET', 'FLAG_MYAUTH_SECRET'],
    ['DBPASS=UPPER_DBPASS_SECRET', 'UPPER_DBPASS_SECRET'],
    ['PGPASS=UPPER_PGPASS_SECRET', 'UPPER_PGPASS_SECRET'],
    ['DATABASEURL=UPPER_DATABASEURL_SECRET', 'UPPER_DATABASEURL_SECRET'],
    ['REDISURL=UPPER_REDISURL_SECRET', 'UPPER_REDISURL_SECRET'],
    ['OPENAIKEY=UPPER_OPENAIKEY_SECRET', 'UPPER_OPENAIKEY_SECRET'],
  ]
  for (const [raw, secret] of plain) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 不得泄漏`)
    assert.match(res.text, /凭据已脱敏|环境变量已脱敏/)
  }

  const structured = sanitizeTranscriptText(
    JSON.stringify({
      dbpass: 'OBJ_DBPASS_SECRET',
      pgpass: 'OBJ_PGPASS_SECRET',
      myauth: 'OBJ_MYAUTH_SECRET',
      objectPair: { name: 'dbpass', value: 'PAIR_DBPASS_SECRET' },
      flagPair: { name: '--pgpass', content: 'PAIR_PGPASS_SECRET' },
      authPair: { name: 'myauth', default: 'PAIR_MYAUTH_SECRET' },
      arrayPair: { args: [['DBPASS', 'ARR_DBPASS_SECRET']] },
      upperPairs: {
        args: [
          ['PGPASS', 'ARR_PGPASS_SECRET'],
          ['DATABASEURL', 'ARR_DATABASEURL_SECRET'],
          ['REDISURL', 'ARR_REDISURL_SECRET'],
          ['OPENAIKEY', 'ARR_OPENAIKEY_SECRET'],
        ],
      },
    }),
  )
  for (const secret of [
    'OBJ_DBPASS_SECRET',
    'OBJ_PGPASS_SECRET',
    'OBJ_MYAUTH_SECRET',
    'PAIR_DBPASS_SECRET',
    'PAIR_PGPASS_SECRET',
    'PAIR_MYAUTH_SECRET',
    'ARR_DBPASS_SECRET',
    'ARR_PGPASS_SECRET',
    'ARR_DATABASEURL_SECRET',
    'ARR_REDISURL_SECRET',
    'ARR_OPENAIKEY_SECRET',
  ]) {
    assert.equal(structured.text.includes(secret), false, `${secret} 不得泄漏`)
  }

  const fenced = '```json\n' + JSON.stringify({ args: [['DBPASS', 'FENCED_DBPASS_SECRET']] }) + '\n```'
  const prefixed = 'payload = ' + JSON.stringify({ args: [['DATABASEURL', 'PREFIX_DATABASEURL_SECRET']] })
  const escaped = 'payload = ' + JSON.stringify(JSON.stringify({ args: [['REDISURL', 'ESC_REDISURL_SECRET']] }))
  const toolInput = 'input = ' + JSON.stringify(JSON.stringify({ args: [['OPENAIKEY', 'TOOL_OPENAIKEY_INPUT_SECRET']] }))
  const toolOutput = 'output = ' + JSON.stringify(JSON.stringify({ args: [['PGPASS', 'TOOL_PGPASS_OUTPUT_SECRET']] }))
  for (const [raw, secret] of [
    [fenced, 'FENCED_DBPASS_SECRET'],
    [prefixed, 'PREFIX_DATABASEURL_SECRET'],
    [escaped, 'ESC_REDISURL_SECRET'],
    [toolInput, 'TOOL_OPENAIKEY_INPUT_SECRET'],
    [toolOutput, 'TOOL_PGPASS_OUTPUT_SECRET'],
  ] as [string, string][]) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false)
    assert.match(res.text, /凭据已脱敏|环境变量已脱敏/)
  }

  const benign = sanitizeTranscriptText(
    JSON.stringify({
      compass: 'north',
      bypass: 'route',
      passenger: 'alice',
      author: 'bob',
      authoring: 'docs',
      CONTENT_TYPE: 'application/json',
      FOO_BAR: 'baz',
    }),
  )
  for (const keep of ['"compass":"north"', '"bypass":"route"', '"passenger":"alice"', '"author":"bob"', '"authoring":"docs"', '"CONTENT_TYPE":"application/json"', '"FOO_BAR":"baz"']) {
    assert.equal(benign.text.includes(keep), true, `${keep} 不应误脱敏`)
  }
  const benignPairs = sanitizeTranscriptText(
    JSON.stringify({ args: [['COMPASS', 'north'], ['AUTHOR', 'bob'], ['CONTENT_TYPE', 'application/json'], ['FOO_BAR', 'baz']] }),
  )
  for (const keep of ['COMPASS', 'AUTHOR', 'CONTENT_TYPE', 'FOO_BAR', 'north', 'bob', 'application/json', 'baz']) {
    assert.equal(benignPairs.text.includes(keep), true, `${keep} 不应误脱敏`)
  }
  const benignName = sanitizeTranscriptText(JSON.stringify({ name: 'key', value: 'Enter' }))
  assert.equal(benignName.text.includes('"name":"key"'), true)
  assert.equal(benignName.text.includes('"value":"Enter"'), true)
})

test('#41 worker transcript 转义 JSON 字符串敏感键与 env 容器非字符串原始值脱敏', () => {
  const escapedCred = sanitizeTranscriptText('payload = "{\\"token\\":\\"ESCAPED_CRED_SECRET\\"}"')
  assert.equal(escapedCred.text.includes('ESCAPED_CRED_SECRET'), false)
  assert.match(escapedCred.text, /凭据已脱敏/)
  const escapedEnv = sanitizeTranscriptText('payload = "{\\"PGPASSWORD\\":\\"ESCAPED_ENV_SECRET\\"}"')
  assert.equal(escapedEnv.text.includes('ESCAPED_ENV_SECRET'), false)
  assert.match(escapedEnv.text, /凭据已脱敏|环境变量已脱敏/)

  const container = sanitizeTranscriptText(
    JSON.stringify({ env: ['ENV_STRING_SECRET', 12345, true, null, { CUSTOM: 'ENV_NESTED_SECRET' }] }),
  )
  assert.equal(container.text.includes('ENV_STRING_SECRET'), false)
  assert.equal(container.text.includes('12345'), false, 'env 容器数字也脱敏')
  assert.equal(container.text.includes('ENV_NESTED_SECRET'), false)
  assert.match(container.text, /\[环境变量已脱敏\]/)
})

test('#41 worker transcript 大写输出字段 allowlist 不被误当环境变量', () => {
  const res = sanitizeTranscriptText(
    JSON.stringify({
      STDOUT: 'out',
      STDERR: 'err',
      EXIT_CODE: 0,
      FAILED: false,
      PASSED: 1,
      SKIPPED: 0,
      BRANCH: 'main',
      COMMIT: 'abc123',
      AUTHOR: 'me',
      WARNINGS: [],
      DURATION: 12,
      DURATION_MS: 12,
      CREATED_AT: 'now',
      UPDATED_AT: 'now',
      FILE_PATH: 'src/app.ts',
      IS_ERROR: false,
      ERROR: 'boom',
      STATUS: 'failed',
      MESSAGE: 'ok',
      OUTPUT: 'visible',
    }),
  )
  for (const key of [
    'STDOUT',
    'STDERR',
    'EXIT_CODE',
    'FAILED',
    'PASSED',
    'SKIPPED',
    'BRANCH',
    'COMMIT',
    'AUTHOR',
    'WARNINGS',
    'DURATION',
    'DURATION_MS',
    'CREATED_AT',
    'UPDATED_AT',
    'FILE_PATH',
    'IS_ERROR',
    'ERROR',
    'STATUS',
    'MESSAGE',
    'OUTPUT',
  ]) {
    assert.equal(res.text.includes(`"${key}":"[环境变量已脱敏]"`), false, `${key} 不得按环境变量脱敏`)
    assert.equal(res.text.includes(`"${key}":`), true, `${key} 键保留`)
  }
})

test('#41 worker transcript plain 同行多赋值/URL query 凭据不被非敏感项吞掉', () => {
  const cases: [string, string[], string[]][] = [
    ['status=ok token=QUERY_SECRET', ['QUERY_SECRET'], ['status=ok', 'token=']],
    ['a=1 token=SECOND_SECRET', ['SECOND_SECRET'], ['a=1', 'token=']],
    ['a=1 api_key=API_QUERY_SECRET', ['API_QUERY_SECRET'], ['a=1', 'api_key=']],
    ['https://example.com/?token=URL_QUERY_SECRET', ['URL_QUERY_SECRET'], ['https://example.com/', 'token=']],
    ['https://api.example.com/v1?api_key={{PASSWORD_yorq2cvb}}', ['{{PASSWORD_yorq2cvb}}'], ['api.example.com', 'api_key=']],
    ['a=1&URL_EMPTY_REDIS=hunter2', ['hunter2'], ['a=1&', 'URL_EMPTY_REDIS=']],
    ['user=alice URL_EMPTY_HTTPS=hunter2', ['hunter2'], ['user=alice', 'URL_EMPTY_HTTPS=']],
  ]
  for (const [raw, secrets, keep] of cases) {
    const res = sanitizeTranscriptText(raw)
    for (const secret of secrets) assert.equal(res.text.includes(secret), false, `${secret} 不得泄露`)
    for (const part of keep) assert.equal(res.text.includes(part), true, `${part} 不应被吞掉`)
    assert.match(res.text, /凭据已脱敏|环境变量已脱敏/)
  }
  const eqFlag = sanitizeTranscriptText('run --api-key=EQ_FLAG_SECRET --verbose')
  assert.equal(eqFlag.text.includes('EQ_FLAG_SECRET'), false)
  assert.equal(eqFlag.text.includes('--verbose'), true, '= 形式 flag 不吞后续 --verbose')
  assert.equal(eqFlag.text.includes(']]'), false, '不得产生多余 ]')
  assert.match(eqFlag.text, /--api-key=\[凭据已脱敏\]/)
})

test('#41 worker transcript 任意位置转义 JSON 敏感键脱敏', () => {
  const cases = [
    'log={\\"command\\":[\\"bash\\",\\"-c\\",\\"echo ESCAPED_CMD_SECRET\\"]}',
    'log={\\"PGPASSWORD\\":\\"ESCAPED_ENV_SECRET\\"}',
    'body={\\"token\\":\\"UNQUOTED_ESCAPED_SECRET\\"}',
    'payload = "prefix {\\"token\\":\\"PREFIX_SECRET\\"}"',
    'payload = "\\"token\\":\\"QUOTED_PAYLOAD_SECRET\\""',
    '{\\"token\\":\\"ONLY_OBJECT_SECRET\\"}',
  ]
  const secrets = [
    'ESCAPED_CMD_SECRET',
    'ESCAPED_ENV_SECRET',
    'UNQUOTED_ESCAPED_SECRET',
    'PREFIX_SECRET',
    'QUOTED_PAYLOAD_SECRET',
    'ONLY_OBJECT_SECRET',
  ]
  for (let index = 0; index < cases.length; index += 1) {
    const res = sanitizeTranscriptText(cases[index]!)
    assert.equal(res.text.includes(secrets[index]!), false, `${secrets[index]} 不应泄露`)
    assert.match(res.text, /命令已脱敏|凭据已脱敏|环境变量已脱敏/)
  }
})

test('#41 worker transcript 双层转义 JSON 敏感键脱敏且不产生乱码', () => {
  const raw = String.raw`\\\"token\\\":\\\"DOUBLE_ESCAPED_SECRET\\\"`
  const res = sanitizeTranscriptText(raw)
  assert.equal(res.text.includes('DOUBLE_ESCAPED_SECRET'), false, '双层转义敏感值不得泄露')
  assert.match(res.text, /凭据已脱敏/)
  assert.equal(res.text.includes(']]'), false)
  assert.equal(res.text.includes(String.raw`\\\"token\\\"`), true, '保留双层转义键风格')
})

test('#41 worker transcript 敏感键未引号值吸收空格/等号尾部且不在 prose 误配 flag', () => {
  const spaced = sanitizeTranscriptText('token: abc def')
  assert.equal(spaced.text.includes('abc'), false)
  assert.equal(spaced.text.includes('def'), false)
  assert.match(spaced.text, /token: \[凭据已脱敏\]$/)
  const equals = sanitizeTranscriptText('token: abc=def')
  assert.equal(equals.text.includes('abc'), false)
  assert.equal(equals.text.includes('=def'), false)
  assert.match(equals.text, /token: \[凭据已脱敏\]$/)

  const prose = sanitizeTranscriptText('He said "--api-key" is required')
  assert.equal(prose.text, 'He said "--api-key" is required', '普通 prose 不自动把后词当 flag 值')
  const missing = sanitizeTranscriptText('run --api-key -v')
  assert.equal(missing.text, 'run --api-key -v', '下一个 flag 不得被当作值')
})

test('#41 worker transcript env 容器键收窄、分类顺序与 environment 字符串保留', () => {
  const cases: [string, string][] = [
    [JSON.stringify({ CUSTOM_ENV: 'CUSTOM_ENV_SECRET' }), 'CUSTOM_ENV_SECRET'],
    [JSON.stringify({ NODE_ENV: 'production' }), 'production'],
    [JSON.stringify({ env: 'ENV_STRING_SECRET' }), 'ENV_STRING_SECRET'],
    [JSON.stringify({ ENV_TOKEN: 'ENV_TOKEN_SECRET' }), 'ENV_TOKEN_SECRET'],
    [JSON.stringify({ MY_ENV_SECRET: 'MY_ENV_SECRET_VALUE' }), 'MY_ENV_SECRET_VALUE'],
    [JSON.stringify({ env_token: 'LOWER_ENV_TOKEN_SECRET' }), 'LOWER_ENV_TOKEN_SECRET'],
    ['ENV_TOKEN: PLAIN_ENV_TOKEN_VALUE', 'PLAIN_ENV_TOKEN_VALUE'],
    ['MY_ENV_SECRET: PLAIN_MY_ENV_SECRET', 'PLAIN_MY_ENV_SECRET'],
    ['env_token=PLAIN_ENV_TOKEN_EQ', 'PLAIN_ENV_TOKEN_EQ'],
    ['env: "PLAIN_ENV_COLON"', 'PLAIN_ENV_COLON'],
    ['```json\n{"CUSTOM_ENV":"FENCED_CUSTOM_ENV_SECRET","environment":"production"}\n```', 'FENCED_CUSTOM_ENV_SECRET'],
  ]
  for (const [raw, secret] of cases) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 必须脱敏`)
    assert.match(res.text, /环境变量已脱敏|凭据已脱敏/)
  }
  const fenced = sanitizeTranscriptText('```json\n{"CUSTOM_ENV":"FENCED_CUSTOM_ENV_SECRET","environment":"production"}\n```')
  assert.match(fenced.text, /"environment":"production"/)

  const preserved = sanitizeTranscriptText(
    JSON.stringify({ environment: 'production', ERROR: 'boom', STATUS: 'failed' }),
  )
  assert.equal(preserved.text.includes('"environment":"production"'), true)
  assert.equal(preserved.text.includes('"ERROR":"boom"'), true)
  assert.equal(preserved.text.includes('"STATUS":"failed"'), true)

  const containers = sanitizeTranscriptText(
    JSON.stringify({ env: { FOO: 'ENV_OBJ_SECRET' }, environment: { BAR: 'ENV_NESTED_SECRET' } }),
  )
  assert.equal(containers.text.includes('ENV_OBJ_SECRET'), false)
  assert.equal(containers.text.includes('ENV_NESTED_SECRET'), false)
})

test('#41 worker transcript plain flag 引号/无引号值不吞后续参数', () => {
  const quoted = sanitizeTranscriptText("run '--api-key' 'FLAG_Q_SECRET' --verbose")
  assert.equal(quoted.text.includes('FLAG_Q_SECRET'), false)
  assert.equal(quoted.text.includes('--verbose'), true)
  assert.match(quoted.text, /--api-key/)
  assert.equal(quoted.text.includes(']]'), false)
  const unquoted = sanitizeTranscriptText('run --pgpassword PLAIN_FLAG_SECRET --verbose')
  assert.equal(unquoted.text.includes('PLAIN_FLAG_SECRET'), false)
  assert.equal(unquoted.text.includes('--verbose'), true)
  assert.match(unquoted.text, /凭据已脱敏/)
  assert.equal(unquoted.text.includes(']]'), false)
})

test('#41 worker transcript 敏感 flag 任意命令/包装器/&& 无条件脱敏且保留 prose 豁免', () => {
  const commands: [string, string][] = [
    ['mytool --api-key CUSTOM_CMD_SECRET', 'CUSTOM_CMD_SECRET'],
    ['pip install --api-key PIP_SECRET', 'PIP_SECRET'],
    ['pytest --api-key PYTEST_SECRET', 'PYTEST_SECRET'],
    ['java -jar app.jar --api-key JAVA_SECRET', 'JAVA_SECRET'],
    ['ruby script.rb --api-key RUBY_SECRET', 'RUBY_SECRET'],
  ]
  for (const [raw, secret] of commands) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 必须脱敏`)
    assert.match(res.text, /凭据已脱敏/)
  }
  const wrappers = ['sudo', 'timeout 5', 'xargs', 'env', 'nohup', 'nice', 'watch', 'command']
  for (let index = 0; index < wrappers.length; index += 1) {
    const secret = `WRAPPER_${index}_SECRET`
    const res = sanitizeTranscriptText(`${wrappers[index]} --api-key ${secret}`)
    assert.equal(res.text.includes(secret), false, `${wrappers[index]} 包装器后的 secret 必须脱敏`)
    assert.match(res.text, /凭据已脱敏/)
  }
  const chained: [string, string][] = [
    ['foo && --api-key CHAIN_AND_SECRET', 'CHAIN_AND_SECRET'],
    ['foo & --api-key CHAIN_AMP_SECRET', 'CHAIN_AMP_SECRET'],
    ['foo &--api-key CHAIN_AMP2_SECRET', 'CHAIN_AMP2_SECRET'],
  ]
  for (const [raw, secret] of chained) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 必须脱敏`)
    assert.match(res.text, /凭据已脱敏/)
  }
  const quoted = sanitizeTranscriptText('mytool "--api-key" QUOTED_CMD_SECRET --verbose')
  assert.equal(quoted.text.includes('QUOTED_CMD_SECRET'), false)
  assert.equal(quoted.text.includes('--verbose'), true)
  assert.match(quoted.text, /凭据已脱敏/)
  const verbose = sanitizeTranscriptText('mytool --api-key VERBOSE_FLAG_SECRET --verbose')
  assert.equal(verbose.text.includes('VERBOSE_FLAG_SECRET'), false)
  assert.equal(verbose.text.includes('--verbose'), true)

  const prose = sanitizeTranscriptText('He said "--api-key" is required')
  assert.equal(prose.text, 'He said "--api-key" is required')
  const proseSecret = sanitizeTranscriptText('He said "--api-key" SECRET_IN_PROSE')
  assert.equal(proseSecret.text.includes('SECRET_IN_PROSE'), false, 'prose 中看似密钥的 token 仍须脱敏')
  assert.match(proseSecret.text, /凭据已脱敏/)
  const stopword = sanitizeTranscriptText('mytool --api-key is required')
  assert.equal(stopword.text, 'mytool --api-key is required')
  const quotedStopword = sanitizeTranscriptText('mytool "--api-key" is required')
  assert.equal(quotedStopword.text, 'mytool "--api-key" is required')
  const dash = sanitizeTranscriptText('run --api-key -v')
  assert.equal(dash.text, 'run --api-key -v')
})

test('#41 worker transcript tokens 白名单仅数字/数字数组生效', () => {
  const numericJson = sanitizeTranscriptText(JSON.stringify({ tokens: 100 }))
  assert.equal(numericJson.text.includes('"tokens":100'), true)
  const numericArray = sanitizeTranscriptText(JSON.stringify({ tokens: [100, 200] }))
  assert.equal(numericArray.text.includes('"tokens":[100,200]'), true)
  const numericPlain = sanitizeTranscriptText('tokens=100')
  assert.equal(numericPlain.text.includes('tokens=100'), true)
  const numericPlainArray = sanitizeTranscriptText('tokens=[100,200]')
  assert.equal(numericPlainArray.text.includes('tokens=[100,200]'), true)

  const cases: [string, string][] = [
    [JSON.stringify({ tokens: 'TOKEN_STR_SECRET' }), 'TOKEN_STR_SECRET'],
    [JSON.stringify({ tokens: ['TOKEN_ARR_SECRET'] }), 'TOKEN_ARR_SECRET'],
    [JSON.stringify({ tokens: { access: 'TOKEN_OBJ_SECRET' } }), 'TOKEN_OBJ_SECRET'],
    ['tokens=TOKEN_EQ_SECRET', 'TOKEN_EQ_SECRET'],
    ['tokens: TOKEN_COLON_SECRET', 'TOKEN_COLON_SECRET'],
    ['tokens=["TOKEN_PLAIN_ARR_SECRET"]', 'TOKEN_PLAIN_ARR_SECRET'],
  ]
  for (const [raw, secret] of cases) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 必须脱敏`)
    assert.match(res.text, /凭据已脱敏/)
    assert.equal(res.text.includes('tokens'), true, 'tokens 键名保留')
  }
})

test('#41 worker transcript env 容器别名与含 _env 小写键脱敏', () => {
  const cases: [string, string][] = [
    [JSON.stringify({ environmentVariables: { FOO: 'ALIAS_ENV_SECRET' } }), 'ALIAS_ENV_SECRET'],
    [JSON.stringify({ environment_variables: { FOO: 'ALIAS_SNAKE_SECRET' } }), 'ALIAS_SNAKE_SECRET'],
    [JSON.stringify({ environmentVars: { FOO: 'ALIAS_VARS_SECRET' } }), 'ALIAS_VARS_SECRET'],
    ['environmentVariables: {FOO: "ALIAS_PLAIN_SECRET"}', 'ALIAS_PLAIN_SECRET'],
    [JSON.stringify({ custom_env: 'CUSTOM_ENV_SECRET' }), 'CUSTOM_ENV_SECRET'],
    [JSON.stringify({ app_env: 'APP_ENV_SECRET' }), 'APP_ENV_SECRET'],
    ['custom_env=CUSTOM_ENV_EQ_SECRET', 'CUSTOM_ENV_EQ_SECRET'],
    ['app_env: "APP_ENV_COLON_SECRET"', 'APP_ENV_COLON_SECRET'],
  ]
  for (const [raw, secret] of cases) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes(secret), false, `${secret} 必须脱敏`)
    assert.match(res.text, /环境变量已脱敏|凭据已脱敏/)
  }
  const keepJson = sanitizeTranscriptText(JSON.stringify({ environment: 'production' }))
  assert.equal(keepJson.text.includes('"environment":"production"'), true)
  const keepPlain = sanitizeTranscriptText('environment: "production"')
  assert.equal(keepPlain.text.includes('environment: "production"'), true)
})

test('#41 worker transcript absorbSensitive 在明显 key=value/flag 边界停止', () => {
  const status = sanitizeTranscriptText('token=SECRET status=ok')
  assert.equal(status.text.includes('SECRET'), false)
  assert.equal(status.text.includes('status=ok'), true)
  assert.match(status.text, /凭据已脱敏/)

  const flag = sanitizeTranscriptText('token: abc --verbose')
  assert.equal(flag.text.includes('abc'), false)
  assert.equal(flag.text.includes('--verbose'), true)
  assert.match(flag.text, /凭据已脱敏/)

  const mixed = sanitizeTranscriptText('token: abc def status=ok --verbose')
  assert.equal(mixed.text.includes('abc'), false)
  assert.equal(mixed.text.includes('def'), false)
  assert.equal(mixed.text.includes('status=ok'), true)
  assert.equal(mixed.text.includes('--verbose'), true)

  const spacedSecret = sanitizeTranscriptText('token: abc def')
  assert.equal(spacedSecret.text.includes('abc'), false)
  assert.equal(spacedSecret.text.includes('def'), false)
  assert.match(spacedSecret.text, /凭据已脱敏/)
})

test('#41 worker transcript stopword 只按完整 token 豁免，前缀停用词不得漏密钥', () => {
  const secretTokens = [
    'my_secret',
    'my-secret',
    'my123',
    'is_secret',
    'no_secret',
    'in_prod',
    'the_key',
    'all_access',
    'can_do',
    'a_secret',
    'a123456',
    'is_very_secret',
  ]
  for (const token of secretTokens) {
    const res = sanitizeTranscriptText(`mytool --api-key ${token}`)
    assert.equal(res.text.includes(token), false, `${token} 必须整体脱敏`)
    assert.match(res.text, /凭据已脱敏/)
  }
  const quoted = sanitizeTranscriptText('mytool "--api-key" my_secret')
  assert.equal(quoted.text.includes('my_secret'), false)
  assert.match(quoted.text, /凭据已脱敏/)
  const afterVerbose = sanitizeTranscriptText('run --verbose --name foo --token AFTER_VERBOSE_SECRET')
  assert.equal(afterVerbose.text.includes('AFTER_VERBOSE_SECRET'), false)
  assert.match(afterVerbose.text, /凭据已脱敏/)

  for (const word of ['my', 'is', 'no', 'all']) {
    const res = sanitizeTranscriptText(`mytool --api-key ${word}`)
    assert.equal(res.text, `mytool --api-key ${word}`, `精确停用词 ${word} 才豁免`)
  }
})

test('#41 worker transcript prose 豁免收紧不误吞 option、say 的 secret 必脱敏', () => {
  const prose = sanitizeTranscriptText('the --api-key option is required')
  assert.equal(prose.text, 'the --api-key option is required', 'prose 中 option 不应被当作值脱敏')
  const said = sanitizeTranscriptText('He said "--api-key" is required')
  assert.equal(said.text, 'He said "--api-key" is required')
  const say = sanitizeTranscriptText('say "--api-key" SECRET')
  assert.equal(say.text.includes('SECRET'), false, 'say 后的 secret 不得漏')
  assert.match(say.text, /凭据已脱敏/)
})

test('#41 worker transcript env 内嵌数字 tokens 必须先按环境变量脱敏', () => {
  for (const raw of [
    JSON.stringify({ env: { tokens: 12345 } }),
    JSON.stringify({ environment: { tokens: 12345 } }),
    JSON.stringify({ env: { tokens: [100, 200] } }),
  ]) {
    const res = sanitizeTranscriptText(raw)
    assert.equal(res.text.includes('12345'), false)
    assert.equal(res.text.includes('[100,200]'), false)
    assert.match(res.text, /环境变量已脱敏/)
  }
  const topLevel = sanitizeTranscriptText(JSON.stringify({ tokens: 12345 }))
  assert.equal(topLevel.text.includes('"tokens":12345'), true)
})

test('#41 worker transcript 敏感值含 = & , ; URL/冒号 时不残留后缀明文', () => {
  const cases: [string, string[]][] = [
    ['mytool --api-key SECRET=foo', ['SECRET', '=foo']],
    ['mytool --api-key SECRET&foo=bar', ['SECRET', 'foo=bar']],
    ['mytool --api-key SECRET,foo=bar', ['SECRET', 'foo=bar']],
    ['mytool --api-key SECRET;foo=bar', ['SECRET', 'foo=bar']],
    ['token: abc def:ghi', ['abc', 'def:ghi']],
    ['token: abc https://x/y', ['abc', 'https://x/y']],
    ['token: SECRET foo=bar', ['SECRET', 'foo=bar']],
  ]
  for (const [raw, residuals] of cases) {
    const res = sanitizeTranscriptText(raw)
    for (const residual of residuals) {
      assert.equal(res.text.includes(residual), false, `${residual} 不得残留`)
    }
    assert.match(res.text, /凭据已脱敏/)
  }
  const verbose = sanitizeTranscriptText('mytool --api-key SECRET=foo --verbose')
  assert.equal(verbose.text.includes('SECRET=foo'), false)
  assert.equal(verbose.text.includes('--verbose'), true)
})

test('#41 worker transcript environmentName/environment_id/environmentId 配置字段保留', () => {
  const payload = {
    environmentName: 'production',
    environment_id: 'prod-1',
    environmentId: 'prod-2',
    environment: 'production',
  }
  const res = sanitizeTranscriptText(JSON.stringify(payload))
  for (const keep of [
    '"environmentName":"production"',
    '"environment_id":"prod-1"',
    '"environmentId":"prod-2"',
    '"environment":"production"',
  ]) {
    assert.equal(res.text.includes(keep), true, `${keep} 配置字段不应过度脱敏`)
  }
  const plain = sanitizeTranscriptText('environmentName=production environment_id=prod-1 environmentId=prod-2')
  assert.equal(plain.text.includes('environmentName=production'), true)
  assert.equal(plain.text.includes('environment_id=prod-1'), true)
  assert.equal(plain.text.includes('environmentId=prod-2'), true)
})

test('#41 worker transcript 过度脱敏收窄：token 指标/secretary/environment 字符串', () => {
  const payload = {
    tokenCount: 3,
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    tokenizer: 'cl100k',
    secretary: 'alice',
    environment: 'production',
    token: 'REAL_TOKEN',
  }
  const res = sanitizeTranscriptText(JSON.stringify(payload))
  for (const keep of [
    '"tokenCount":3',
    '"promptTokens":10',
    '"completionTokens":5',
    '"totalTokens":15',
    '"tokenizer":"cl100k"',
    '"secretary":"alice"',
    '"environment":"production"',
  ]) {
    assert.equal(res.text.includes(keep), true, `${keep} 不应被误脱敏`)
  }
  assert.equal(res.text.includes('REAL_TOKEN'), false)
  assert.match(res.text, /凭据已脱敏/)

  const plain = sanitizeTranscriptText('tokenCount=3 token=PLAIN_REAL_TOKEN')
  assert.equal(plain.text.includes('tokenCount=3'), true)
  assert.equal(plain.text.includes('PLAIN_REAL_TOKEN'), false)

  const tokensPlain = sanitizeTranscriptText('tokens=100 token=REAL_TOKEN')
  assert.equal(tokensPlain.text.includes('tokens=100'), true, 'tokens 纯复数指标保留')
  assert.equal(tokensPlain.text.includes('REAL_TOKEN'), false)
  const tokensJson = sanitizeTranscriptText(JSON.stringify({ tokens: 100, token: 'JSON_REAL_TOKEN' }))
  assert.equal(tokensJson.text.includes('"tokens":100'), true)
  assert.equal(tokensJson.text.includes('JSON_REAL_TOKEN'), false)
})

test('#41 worker transcript 块级脱敏覆盖 JSON 内嵌 command/路径/Token/KEY= 与 tool-result isError 截断', async () => {
  const longResult = 'FAIL ' + 'z'.repeat(2000)
  const { worker, port } = await mountChatRuntime({
    workerReadExecFile: async () => ({
      code: 0,
      stderr: '',
      stdout: JSON.stringify({
        ok: true,
        result: {
          transcript: {
            messages: [
              {
                id: 'msg-tool',
                timestamp: 1_700_000_000_000,
                role: 'assistant',
                blocks: [
                  {
                    type: 'tool-call',
                    name: 'bash',
                    input: JSON.stringify({
                      command: "rm -rf /Users/alice/private/repo && echo 'hi'",
                      token: 'sk-inline-token-secret-123456',
                      OPENAI_API_KEY: 'KEY_INPUT_SECRET',
                      cwd: '/Users/alice/private/repo',
                    }),
                  },
                  {
                    type: 'tool-result',
                    output: JSON.stringify({
                      ERROR: 'boom',
                      STATUS: 'failed',
                      output: longResult,
                      path: '/Users/alice/private/repo/out.log',
                      db_token: 'DB_RESULT_SECRET',
                    }),
                    isError: true,
                  },
                  { type: 'text', text: 'x'.repeat(5000) },
                ],
              },
            ],
            limited: false,
            nextCursor: null,
          },
          status: { worker: 'working' },
        },
      }),
    }),
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(port, '/api/worker/ctx_pm/transcript?limit=10')
    assert.equal(response.status, 200)
    const body = response.json() as {
      entries: { kind: string; text?: string; label?: string; timestamp?: string; isError?: boolean }[]
      truncated: boolean
    }
    const toolCall = body.entries.find((entry) => entry.kind === 'tool' && !entry.isError)!
    const toolResult = body.entries.find((entry) => entry.kind === 'tool' && entry.isError)!
    const message = body.entries.find((entry) => entry.kind === 'message')!
    assert.ok(toolCall && toolResult && message)
    assert.equal(toolCall.timestamp, '1700000000000', 'epoch ms timestamp 保留为可解析字符串')
    assert.equal(toolCall.label?.includes('sk-inline-token-secret'), false)
    assert.equal(toolCall.label?.includes('KEY_INPUT_SECRET'), false)
    assert.equal(toolCall.label?.includes('/Users/'), false)
    assert.equal(toolCall.label?.includes('rm -rf'), false, 'JSON 内嵌 command 已脱敏')
    assert.match(toolCall.label ?? '', /命令已脱敏/)
    assert.equal(toolResult.isError, true, 'tool-result 的 isError 透传到手机端')
    assert.equal(toolResult.label?.includes('DB_RESULT_SECRET'), false)
    assert.equal(toolResult.label?.includes('/Users/'), false)
    assert.equal(toolResult.label?.includes('[环境变量已脱敏]'), false, '普通 tool-result JSON 不应被环境变量规则整段替换')
    assert.match(toolResult.label ?? '', /"ERROR":"boom"/, 'ERROR 大写键值保留')
    assert.match(toolResult.label ?? '', /"STATUS":"failed"/, 'STATUS 大写键值保留')
    assert.ok((toolResult.label?.length ?? 0) <= 600, 'tool-result 简洁截断，避免大段输出刷屏')
    assert.ok((message.text?.length ?? 0) <= 4000, '单条消息上限 4000')
    assert.equal(body.truncated, true, '块级截断/超长标记 truncated')
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework worker transcript 高频请求触发 429 限流', async () => {
  const { worker, port } = await mountChatRuntime({
    workerRead: async () => ({ ok: true, state: 'working', entries: [] }),
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    let limited: HttpResponse | null = null
    for (let index = 0; index < 21; index += 1) {
      const response = await request(port, '/api/worker/ctx_pm/transcript?limit=1')
      if (response.status === 429) {
        limited = response
        break
      }
      assert.equal(response.status, 200)
    }
    assert.ok(limited, '第 21 次请求应被限流')
    const body = limited.json() as { error: string; message: string }
    assert.equal(body.error, 'transcript_rate_limited')
    assert.match(body.message, /请求过于频繁/)
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework-3 无时间戳解释：orchestrator/downstream 都返回最新 assistant，question 位置锚点优先，hasMore 如实', async () => {
  const decision: StoredDecision = {
    decisionId: 'dec-no-time',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '选择范围',
    options: [{ label: '全部' }, { label: '部分' }],
    context: '兜底',
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
  }
  const { worker, target } = await mountChatRuntime({ decisions: [decision], waitForListening: false })
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-no-time',
      number: 21,
      title: '无关标题',
      status: 'needs_you',
      version: 1,
      chat: { id: 'chat-root' },
      question: { text: '其它问题', decisions: [{ question: '其它？', options: [{ label: 'X' }] }] },
    })
    target.agentReadEntries = [
      { kind: 'message', role: 'assistant', text: 'ORCH_OLD' },
      { kind: 'message', role: 'assistant', text: 'ORCH_LATEST' },
      { kind: 'question', text: '选择范围' },
      { kind: 'message', role: 'assistant', text: 'AFTER_QUESTION' },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const orchestrator = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-no-time',
      source: 'orchestrator',
      limit: 1,
    })) as { question: { text: string }; explanation: { entries: { markdown: string }[]; hasMore: boolean } }
    assert.equal(orchestrator.question.text, '选择范围', 'decisionId 不得借用无关 item 问题')
    assert.deepEqual(orchestrator.explanation.entries.map((entry) => entry.markdown), ['ORCH_LATEST'], 'question 锚点优先取之前的最近解释')
    assert.equal(orchestrator.explanation.hasMore, true, '锚点前仍有更早解释可展开')

    const downstream = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-no-time',
      source: 'downstream',
      limit: 10,
    })) as { explanation: { sourceChatId: string; entries: { markdown: string }[]; hasMore: boolean } }
    assert.equal(downstream.explanation.sourceChatId, 'chat-pm')
    assert.deepEqual(downstream.explanation.entries.map((entry) => entry.markdown), ['ORCH_OLD', 'ORCH_LATEST'])
    assert.equal(downstream.explanation.hasMore, false)

    const itemOnly = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 21,
      source: 'orchestrator',
      limit: 10,
    })) as { question: { text: string }; explanation: { entries: { markdown: string }[] } }
    assert.equal(itemOnly.question.text, '其它问题')
    assert.ok(itemOnly.explanation.entries.length > 0, 'item-only 且无时间戳仍返回最新解释')
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework-3 无时间戳时 limit 可展开更早解释，100 上限后 hasMore=false', async () => {
  const { worker, target } = await mountChatRuntime({ decisions: [], waitForListening: false })
  try {
    target.agentReadEntries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'message',
      role: 'assistant',
      text: `历史解释 ${index}`,
    }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const small = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      source: 'orchestrator',
      limit: 2,
    })) as { explanation: { entries: { markdown: string }[]; hasMore: boolean } }
    assert.deepEqual(small.explanation.entries.map((entry) => entry.markdown), ['历史解释 58', '历史解释 59'])
    assert.equal(small.explanation.hasMore, true)
    const atCap = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      source: 'orchestrator',
      limit: 100,
    })) as { explanation: { entries: unknown[]; hasMore: boolean } }
    assert.equal(atCap.explanation.entries.length, 60)
    assert.equal(atCap.explanation.hasMore, false)
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework-2 transcript 完成态 worker 仍可读、未知 dispatch 不耗限流额度、entries 按 limit 截断', async () => {
  let reads = 0
  const { worker, target, port } = await mountChatRuntime({
    prepareState(state) {
      state.workers.push(
        {
          dispatchId: 'ctx_keep',
          state: 'working',
          liveness: 'live',
          agent: 'pi',
          workspace: 'wt-pm::/repo/.worktrees/pm',
          terminal: 'term-keep',
        },
        {
          dispatchId: 'ctx_orphan',
          state: 'succeeded',
          liveness: 'exited',
          agent: 'pi',
          workspace: 'wt-orphan::/repo/.worktrees/orphan',
        },
        {
          dispatchId: 'ctx_intruder',
          state: 'succeeded',
          liveness: 'exited',
          agent: 'pi',
          workspace: 'wt-intruder::/repo/.worktrees/intruder',
        },
      )
      state.workerDetails.ctx_keep = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }
      state.chatsByBot['bot-pm']!.push(
        {
          id: 'chat-pm-orphan',
          title: '已完成但仍在 board 的 chat',
          lastActivityAt: NOW - 5000,
          home: false,
          closed: true,
        },
        {
          id: 'chat-intruder',
          title: '其他 board 且无 detail 的 chat',
          lastActivityAt: NOW - 8000,
          home: false,
          closed: true,
        },
      )
      state.bindings.push({
        sessionId: 'chat-root',
        targetChatId: 'chat-pm-orphan',
        targetAddress: 'wt-orphan::/repo/.worktrees/orphan',
        status: 'active',
      })
      state.itemsByBot['bot-pm']!.push({
        uid: 'item-keep',
        number: 9,
        title: '保持可见',
        status: 'in_progress',
        chat: { id: 'chat-pm' },
        links: [{ kind: 'dispatch', ref: 'ctx_keep' }],
      })
    },
    workerRead: async () => {
      reads += 1
      return {
        ok: true,
        state: 'done',
        entries: [
          { kind: 'message', role: 'assistant', text: '一' },
          { kind: 'message', role: 'assistant', text: '二' },
          { kind: 'message', role: 'assistant', text: '三' },
        ],
      }
    },
  })
  try {
    const completedWorker = target.workers[0] as { state: string; liveness: string }
    completedWorker.state = 'succeeded'
    completedWorker.liveness = 'exited'
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const completed = await request(port, '/api/worker/ctx_pm/transcript?limit=10')
    assert.equal(completed.status, 200, '同 board 可见 worktree 的完成态 worker 仍可读')
    assert.equal(reads, 1)
    const ownerNotParticipant = await request(port, '/api/worker/ctx_orphan/transcript?limit=10')
    assert.equal(ownerNotParticipant.status, 200, 'owner chat 不在 participants 但仍属当前 board 时可读')
    const orphanBody = ownerNotParticipant.json() as { ownerChatId?: string; ownerBotName?: string }
    assert.equal(orphanBody.ownerChatId, 'chat-pm-orphan', '无 detail 时 ownerChatId 仍可解析')
    assert.equal(orphanBody.ownerBotName, 'PM', '无 detail 时 ownerBotName 仍可解析')
    assert.equal(reads, 2)
    const intruder = await request(port, '/api/worker/ctx_intruder/transcript?limit=10')
    assert.equal(intruder.status, 404, 'active binding 存在时，无 detail 的其他 board worker 必须 fail closed')
    assert.equal(reads, 2, 'fail-closed 请求不触发 worker-read')

    for (let index = 0; index < 30; index += 1) {
      const unknown = await request(port, `/api/worker/not-on-board-${index}/transcript`)
      assert.equal(unknown.status, 404)
    }
    assert.equal(reads, 2, '未知 dispatch 不触发 worker-read')

    const limited = await request(port, '/api/worker/ctx_pm/transcript?limit=2')
    const body = limited.json() as { entries: unknown[]; truncated: boolean }
    assert.equal(limited.status, 200, '未知 dispatch 不得耗尽正常限流额度')
    assert.equal(body.entries.length, 2, '返回条目按 limit 截断')
    assert.equal(body.truncated, true)
  } finally {
    await worker.deactivate()
  }
})

test('#28 rework-2 avatar data URL 校验：非图片 MIME 与非法 base64 均拒绝', () => {
  assert.ok(parseImageAvatarDataUrl('data:image/png;base64,aGVsbG8='))
  assert.equal(parseImageAvatarDataUrl('data:text/plain;base64,aGVsbG8='), null, '非 image/* MIME 拒绝')
  assert.equal(parseImageAvatarDataUrl('data:image/png;base64,not base64!'), null, '非法 base64 拒绝')
  assert.equal(parseImageAvatarDataUrl('not-a-data-url'), null)
})

test('#28 rework-3 端点级头像校验：非图片 data URL 请求 /api/avatar/:botId 返回 404', async () => {
  const { worker, port } = await mountChatRuntime({
    avatarDataUrl: (botId) => (botId === 'bot-orch' ? 'data:text/plain;base64,aGVsbG8=' : null),
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(port, '/api/avatar/bot-orch')
    assert.equal(response.status, 404)
    assert.equal((response.json() as { error: string }).error, 'avatar_not_found')
  } finally {
    await worker.deactivate()
  }
})

test('#28 final item-only 不借用同 chat 无关 open decision 的 decisionId/context/question', async () => {
  const { worker, target } = await mountChatRuntime({
    waitForListening: false,
    decisions: [
      {
        decisionId: 'dec-unrelated',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '无关范围',
        options: [{ label: 'A' }],
        context: '不应出现的无关摘要',
        status: 'open',
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-target-only',
      number: 41,
      title: '目标项',
      status: 'needs_you',
      version: 1,
      chat: { id: 'chat-root' },
      question: { text: '目标问题', decisions: [{ question: '目标问题？', options: [{ label: 'Y' }] }] },
    })
    target.agentReadEntries = [{ kind: 'message', role: 'assistant', text: '目标解释' }]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const response = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 41,
      source: 'orchestrator',
    })) as {
      decisionId?: string
      question: { text: string }
      explanation: { entries: { markdown: string }[]; fallbackContext?: string }
    }
    assert.equal(response.decisionId, undefined, 'item-only 不带无关 decisionId')
    assert.equal(response.explanation.fallbackContext, undefined, 'item-only 不带无关 context')
    assert.equal(response.question.text, '目标问题', '使用目标 item 自己的 question')
    assert.deepEqual(response.explanation.entries.map((entry) => entry.markdown), ['目标解释'])
  } finally {
    await worker.deactivate()
  }
})

test('#28 final question 锚点严格匹配 item，错 item 同文不命中，锚点前为空不回退到之后消息', async () => {
  const { worker, target } = await mountChatRuntime({ decisions: [], waitForListening: false })
  try {
    target.itemsByBot['bot-orch']!.push(
      {
        uid: 'item-anchor-strict',
        number: 51,
        title: '目标范围',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: { text: '范围', decisions: [{ question: '范围？', options: [{ label: 'A' }] }] },
      },
      {
        uid: 'item-anchor-empty',
        number: 61,
        title: '空锚',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: { text: '空锚问题', decisions: [{ question: '空锚？', options: [{ label: 'B' }] }] },
      },
    )
    target.agentReadEntries = [
      { kind: 'message', role: 'assistant', text: '目标之前的解释' },
      { kind: 'question', itemNumber: 99, text: '范围' },
      { kind: 'question', itemNumber: 51, text: '范围' },
      { kind: 'message', role: 'assistant', text: 'ANCHOR_AFTER_MUST_NOT_APPEAR' },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const strict = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 51,
      source: 'orchestrator',
      limit: 10,
    })) as { explanation: { entries: { markdown: string }[] } }
    assert.deepEqual(strict.explanation.entries.map((entry) => entry.markdown), ['目标之前的解释'], '错 item 的 question 行不得锚定或串文本')
    assert.equal(strict.explanation.entries.some((entry) => entry.markdown.includes('ANCHOR_AFTER')), false)

    target.agentReadEntries = [
      { kind: 'question', itemNumber: 61, text: '空锚问题' },
      { kind: 'message', role: 'assistant', text: 'EMPTY_ANCHOR_AFTER' },
    ]
    const empty = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 61,
      source: 'orchestrator',
      limit: 10,
    })) as { explanation: { entries: unknown[]; fallbackContext?: string } }
    assert.deepEqual(empty.explanation.entries, [], '锚点前为空时不得回退到锚点之后')
    assert.match(empty.explanation.fallbackContext ?? '', /可读解释为空/)

    target.agentReadEntries = [
      { kind: 'message', role: 'assistant', text: 'AMBIGUOUS_BEFORE' },
      { kind: 'question', text: '范围' },
      { kind: 'message', role: 'assistant', text: 'AMBIGUOUS_MIDDLE' },
      { kind: 'question', text: '范围' },
      { kind: 'message', role: 'assistant', text: 'AMBIGUOUS_AFTER' },
    ]
    const ambiguous = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 51,
      source: 'orchestrator',
      limit: 10,
    })) as { explanation: { entries: unknown[]; fallbackContext?: string } }
    assert.deepEqual(ambiguous.explanation.entries, [], '文本-only 同名 question 歧义时不得越过锚点')
    assert.match(ambiguous.explanation.fallbackContext ?? '', /同名提问存在歧义/)
  } finally {
    await worker.deactivate()
  }
})

test('#28 final-2 question 锚点按解析后的 targetItem/targetDecision 校验显式 ID', async () => {
  const { worker, target } = await mountChatRuntime({
    waitForListening: false,
    decisions: [
      {
        decisionId: 'dec-range',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '范围',
        options: [{ label: 'A' }],
        status: 'open',
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-range-target',
      number: 51,
      title: '范围',
      status: 'needs_you',
      version: 1,
      chat: { id: 'chat-root' },
      question: { text: '范围', decisions: [{ question: '范围？', options: [{ label: 'A' }] }] },
    })
    target.agentReadEntries = [
      { kind: 'message', role: 'assistant', text: 'BEFORE' },
      { kind: 'question', itemNumber: 99, text: '范围' },
      { kind: 'message', role: 'assistant', text: 'AFTER_WRONG_ITEM' },
      { kind: 'question', decisionId: 'dec-other', text: '范围' },
      { kind: 'message', role: 'assistant', text: 'AFTER_WRONG_DECISION' },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const byDecision = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-range',
      source: 'orchestrator',
      limit: 10,
    })) as { explanation: { entries: { markdown: string }[] } }
    assert.equal(
      byDecision.explanation.entries.some((entry) => entry.markdown === 'AFTER_WRONG_DECISION'),
      true,
      '错 item 的 question 行不得成为锚点',
    )
    const byItem = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 51,
      source: 'orchestrator',
      limit: 10,
    })) as { explanation: { entries: { markdown: string }[] } }
    assert.equal(
      byItem.explanation.entries.some((entry) => entry.markdown === 'AFTER_WRONG_DECISION'),
      true,
      '错 decisionId 的 question 行不得成为锚点',
    )
  } finally {
    await worker.deactivate()
  }
})


test('#28 final-2 同 bot 其他 board/worktree 与 released binding 的完成态 worker 必须 404', async () => {
  let reads = 0
  const { worker, target, port } = await mountChatRuntime({
    prepareState(state) {
      state.workers.push(
        {
          dispatchId: 'ctx_other',
          state: 'succeeded',
          liveness: 'exited',
          agent: 'pi',
          workspace: 'wt-other::/repo/.worktrees/other',
        },
        {
          dispatchId: 'ctx_stale',
          state: 'succeeded',
          liveness: 'exited',
          agent: 'pi',
          workspace: 'wt-stale::/repo/.worktrees/stale',
        },
      )
      state.chatsByBot['bot-pm']!.push(
        { id: 'chat-other', title: '同一 bot 其他 board', lastActivityAt: NOW - 6000, home: false, closed: true },
        { id: 'chat-stale', title: '旧 binding chat', lastActivityAt: NOW - 7000, home: false, closed: true },
      )
      state.bindings.push({ sessionId: 'chat-root', targetChatId: 'chat-stale', status: 'released' })
    },
    workerRead: async () => {
      reads += 1
      return { ok: true, state: 'done', entries: [{ kind: 'message', role: 'assistant', text: '不应读取' }] }
    },
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const otherBoard = await request(port, '/api/worker/ctx_other/transcript?limit=10')
    assert.equal(otherBoard.status, 404, '同 bot 其他 board/worktree 必须 404')
    const staleBinding = await request(port, '/api/worker/ctx_stale/transcript?limit=10')
    assert.equal(staleBinding.status, 404, 'released/旧 binding 不得放行')
    assert.equal(reads, 0, '负向请求不触发 worker-read')
  } finally {
    await worker.deactivate()
  }
})

test('#28 final-3 目标 item/decision 未解析时显式 ID 行被拒绝并明确走 latest 降级', async () => {
  const { worker, target } = await mountChatRuntime({
    waitForListening: false,
    decisions: [
      {
        decisionId: 'dec-unmatched',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '别的范围',
        options: [{ label: 'A' }],
        status: 'open',
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push({
      uid: 'item-unmatched-question',
      number: 61,
      title: '目标问题',
      status: 'needs_you',
      version: 1,
      chat: { id: 'chat-root' },
      question: { text: '目标问题', decisions: [{ question: '目标问题？', options: [{ label: 'A' }] }] },
    })
    target.agentReadEntries = [
      { kind: 'message', role: 'assistant', text: 'BEFORE_TARGET' },
      { kind: 'question', itemNumber: 51, text: '别的范围' },
      { kind: 'question', decisionId: 'dec-other', text: '目标问题' },
      { kind: 'message', role: 'assistant', text: 'LATEST_FALLBACK' },
    ]
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const byDecision = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      decisionId: 'dec-unmatched',
      source: 'orchestrator',
      limit: 1,
    })) as { explanation: { entries: { markdown: string }[] } }
    assert.deepEqual(byDecision.explanation.entries.map((entry) => entry.markdown), ['LATEST_FALLBACK'])
    const byItem = (await worker.request('taskflow.getNeedsYouContext', {
      chatId: 'chat-root',
      itemNumber: 61,
      source: 'orchestrator',
      limit: 1,
    })) as { explanation: { entries: { markdown: string }[] } }
    assert.deepEqual(byItem.explanation.entries.map((entry) => entry.markdown), ['LATEST_FALLBACK'])
  } finally {
    await worker.deactivate()
  }
})

// --- #62 v0.14.0: batch single-wakeup submit, one-shot context extras and `closed` ---

function openDecision(over: Partial<StoredDecision> & { decisionId: string }): StoredDecision {
  return {
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '通知渠道',
    options: [{ label: '邮件' }, { label: '短信' }],
    multi: true,
    status: 'open',
    createdAt: 1,
    updatedAt: 2,
    ...over,
  }
}

function needsYouItem(over: Partial<RawItem> & { uid: string; number: number }): RawItem {
  return {
    title: '确认发布',
    status: 'needs_you',
    version: 1,
    chat: { id: 'chat-root' },
    question: {
      text: '确认发布',
      gist: '发布',
      decisions: [{ question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }], multi: true }],
    },
    ...over,
  }
}

test('#62 GET /decision returns closed and attaches matched decision extras without duplication', async () => {
  const decision = openDecision({ decisionId: 'dec-match', ask: '确认发布', context: '只上线后端' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-match', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const listed = await request(port, '/api/chat/chat-root/decision')
    assert.equal(listed.status, 200)
    const body = listed.json() as {
      closed: boolean
      items: {
        number: number
        decisionId?: string
        coreSummary?: string
        status?: string
        sourceChain?: { role: string; chatId?: string }[]
        downstreamChatId?: string
        downstreamBotName?: string
        question?: { decisions: { question: string }[] }
      }[]
      storedDecisions: { decisionId: string }[]
    }
    assert.equal(body.closed, false)
    const item = body.items.find((entry) => entry.number === 5)!
    assert.equal(item.decisionId, 'dec-match')
    assert.equal(item.coreSummary, '只上线后端')
    assert.equal(item.status, 'needs_you')
    assert.equal(item.downstreamChatId, 'chat-pm')
    assert.equal(item.downstreamBotName, 'PM')
    assert.equal(item.question?.decisions[0]?.question, '是否灰度？')
    assert.deepEqual(body.storedDecisions, [], 'a matched decision rides on the item, not duplicated')

    target.chatsByBot['bot-orch']![0]!.closed = true
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const closed = await request(port, '/api/chat/chat-root/decision')
    assert.equal((closed.json() as { closed: boolean }).closed, true)
    const closedContext = await request(port, '/api/chat/chat-root/needs-you-context')
    assert.equal(closedContext.status, 200)
    assert.equal((closedContext.json() as { closed: boolean }).closed, true)
  } finally {
    await worker.deactivate()
  }
})

test('#62 batch submit sends ONE batched owner-answer with a single botItems read', async () => {
  const decision = openDecision({ decisionId: 'dec-b' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-b', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.botItemsCalls.length = 0
    target.agentSends.length = 0

    const response = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { decisionId: 'dec-b', answers: [{ questionIndex: 0, optionIndexes: [0, 1] }] },
      ],
    })
    assert.equal(response.status, 200)
    const body = response.json() as { ok: boolean; sent: number; requestId?: string | null }
    assert.equal(body.ok, true)
    assert.equal(body.sent, 2)
    assert.equal(target.agentSends.length, 1, 'the whole batch is one message')
    assert.equal(target.botItemsCalls.length, 1, 'only one botItems read for the whole batch')
    const text = target.agentSends[0]!.text
    assert.ok(text.startsWith(`${OWNER_ANSWER_MARKER}\nbatchCount: 2\nmode: batch\n`))
    assert.ok(text.includes('[1/2]') && text.includes('[2/2]'))
    assert.ok(text.includes('itemNumber: 5'))
    assert.ok(text.includes('decisionId: dec-b'))
    assert.ok(text.includes('切换') && text.includes('邮件、短信'))
    assert.ok(text.includes(OWNER_ANSWER_PROTOCOL_MARKER))
  } finally {
    await worker.deactivate()
  }
})

test('#62 a single conflicting entry rejects the WHOLE batch with 409 and zero sends', async () => {
  const open = openDecision({ decisionId: 'dec-open', createdAt: NOW, updatedAt: NOW })
  const resolved = openDecision({
    decisionId: 'dec-resolved',
    status: 'resolved',
    answer: '已选',
    createdAt: NOW,
    updatedAt: NOW,
    resolvedAt: NOW,
  })
  const { worker, target, port } = await mountChatRuntime({ decisions: [open, resolved] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-c', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const stale = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 1, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { decisionId: 'dec-open', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    })
    assert.equal(stale.status, 409)
    const staleBody = stale.json() as { error: string; conflict?: string; conflicts: { index: number; code: string; currentVersion?: number }[] }
    assert.equal(staleBody.error, 'batch_conflict')
    assert.equal(staleBody.conflict, 'batch_conflict')
    assert.equal(staleBody.conflicts.length, 1)
    assert.equal(staleBody.conflicts[0]?.index, 0)
    assert.equal(staleBody.conflicts[0]?.code, 'item_changed')
    assert.equal(staleBody.conflicts[0]?.currentVersion, 2)
    assert.equal(target.agentSends.length, 0, 'no message leaks when any entry conflicts')

    const closedDecision = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [{ decisionId: 'dec-resolved', answers: [{ questionIndex: 0, optionIndexes: [0] }] }],
    })
    assert.equal(closedDecision.status, 409)
    const closedBody = closedDecision.json() as { conflicts: { code: string }[] }
    assert.equal(closedBody.conflicts[0]?.code, 'decision_closed')
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#62 batch is idempotent on clientRequestId with canonical-equivalent payloads', async () => {
  const decision = openDecision({ decisionId: 'dec-b' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({
        uid: 'item-i',
        number: 5,
        version: 2,
        question: {
          text: '哪些？',
          decisions: [{ question: '哪些？', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], multi: true }],
        },
      }),
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const first = { clientRequestId: 'cid-batch', entries: [
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0, 2] }] },
      { decisionId: 'dec-b', answers: [{ questionIndex: 0, optionIndexes: [0, 1] }] },
    ] }
    assert.equal((await postJson(port, '/api/chat/chat-root/decision', first)).status, 200)
    assert.equal(target.agentSends.length, 1)

    // Same semantic payload: entries reordered and option indexes reordered must dedupe (still one send).
    const canonicalDup = { clientRequestId: 'cid-batch', entries: [
      { decisionId: 'dec-b', answers: [{ questionIndex: 0, optionIndexes: [1, 0] }] },
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [2, 0] }] },
    ] }
    assert.equal((await postJson(port, '/api/chat/chat-root/decision', canonicalDup)).status, 200)
    assert.equal(target.agentSends.length, 1, 'canonical-equivalent retry is a no-op')

    // Different answers under the same clientRequestId must NOT be swallowed.
    const different = { clientRequestId: 'cid-batch', entries: [
      { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [1] }] },
      { decisionId: 'dec-b', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
    ] }
    assert.equal((await postJson(port, '/api/chat/chat-root/decision', different)).status, 200)
    assert.equal(target.agentSends.length, 2)
  } finally {
    await worker.deactivate()
  }
})

test('#62 batch rejects duplicate targets, repeated questionIndex, empty answers and overlong text with 400', async () => {
  const decision = openDecision({ decisionId: 'dec-b' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-v', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const invalidPayloads: unknown[] = [
      { entries: [] },
      {
        entries: [
          { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
          { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        ],
      },
      {
        entries: [
          { decisionId: 'dec-b', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
          { decisionId: 'dec-b', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        ],
      },
      {
        entries: [
          {
            itemNumber: 5,
            itemVersion: 2,
            answers: [
              { questionIndex: 0, optionIndexes: [0] },
              { questionIndex: 0, optionIndexes: [1] },
            ],
          },
        ],
      },
      { entries: [{ itemNumber: 5, itemVersion: 2, answers: [] }] },
      {
        entries: [
          { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [], text: '字'.repeat(2001) }] },
        ],
      },
    ]
    for (const payload of invalidPayloads) {
      const response = await postJson(port, '/api/chat/chat-root/decision', payload)
      assert.equal(response.status, 400, JSON.stringify(payload))
      assert.equal((response.json() as { error: string }).error, 'invalid_entries')
    }
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#62 batch shares the per-chat in-flight lock with send (409 send_in_flight)', async () => {
  const decision = openDecision({ decisionId: 'dec-b' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-l', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })

    let resolveGate: () => void = () => undefined
    let hit: () => void = () => undefined
    const hitPromise = new Promise<void>((resolveHit) => {
      hit = resolveHit
    })
    const gatePromise = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    target.sendGate = { promise: gatePromise, hit: () => hit() }
    const pendingSend = postJson(port, '/api/chat/chat-root/send', { text: '占住锁' })
    await hitPromise
    const blocked = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [{ itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] }],
    })
    assert.equal(blocked.status, 409)
    assert.equal((blocked.json() as { error: string }).error, 'send_in_flight')
    resolveGate()
    assert.equal((await pendingSend).status, 200)
  } finally {
    await worker.deactivate()
  }
})

test('#62 legacy single decision payload still works and yields the single-target message', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-single', number: 6, version: 1 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0
    const response = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 6,
      itemVersion: 1,
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(response.status, 200)
    const body = response.json() as { ok: boolean; requestId: string | null; itemNumber: number }
    assert.equal(body.ok, true)
    assert.equal(body.itemNumber, 6)
    assert.equal(target.agentSends.length, 1)
    const text = target.agentSends[0]!.text
    assert.equal(text.includes('batchCount:'), false)
    assert.ok(text.startsWith(`${OWNER_ANSWER_MARKER}\nitemNumber: 6\nitemVersion: 1\n`))
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 dual-target batch entry passes with both targets and MCP closure hint in the message', async () => {
  const decision = openDecision({ decisionId: 'dec-dual', ask: '确认发布' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-dual', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const response = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 2, decisionId: 'dec-dual', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    })
    assert.equal(response.status, 200)
    assert.equal(target.agentSends.length, 1)
    const text = target.agentSends[0]!.text
    // One-entry batch keeps the legacy single-target format but carries both targets.
    assert.equal(text.includes('batchCount:'), false)
    assert.ok(text.startsWith(`${OWNER_ANSWER_MARKER}\nitemNumber: 5\nitemVersion: 2\ndecisionId: dec-dual\n`))
    assert.ok(text.includes('taskflow_answer_decision'), 'the message tells the bot to close decisionId')
    assert.ok(text.includes('把该 Item 从 needs-you 改为 in_progress'))
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 a resolved or mismatched decisionId alongside itemNumber is blocked with zero sends', async () => {
  const match = openDecision({ decisionId: 'dec-match', ask: '确认发布' })
  const resolved = openDecision({ decisionId: 'dec-resolved', ask: '确认发布', status: 'resolved', answer: '已选', resolvedAt: NOW })
  const other = openDecision({ decisionId: 'dec-other', ask: '完全不同的提问' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [match, resolved, other] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-x', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const stale = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 2, decisionId: 'dec-resolved', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    })
    assert.equal(stale.status, 409)
    const staleBody = stale.json() as { error: string; conflicts: { index: number; code: string; decisionId?: string }[] }
    assert.equal(staleBody.error, 'batch_conflict')
    assert.equal(staleBody.conflicts[0]?.code, 'decision_closed')
    assert.equal(staleBody.conflicts[0]?.decisionId, 'dec-resolved')
    assert.equal(target.agentSends.length, 0)

    const mismatched = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 2, decisionId: 'dec-other', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    })
    assert.equal(mismatched.status, 409)
    const mismatchBody = mismatched.json() as { conflicts: { code: string; decisionId?: string }[] }
    assert.equal(mismatchBody.conflicts[0]?.code, 'invalid_entry')
    assert.equal(mismatchBody.conflicts[0]?.decisionId, 'dec-other')
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 a batch collects EVERY conflicting entry in one response with zero sends', async () => {
  const open = openDecision({ decisionId: 'dec-open', createdAt: NOW, updatedAt: NOW })
  const resolved = openDecision({ decisionId: 'dec-resolved', status: 'resolved', answer: '已选', createdAt: NOW, updatedAt: NOW, resolvedAt: NOW })
  const { worker, target, port } = await mountChatRuntime({ decisions: [open, resolved] })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({ uid: 'item-5', number: 5, version: 2 }),
      needsYouItem({ uid: 'item-7', number: 7, version: 2, title: '目标' }),
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const response = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 1, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { itemNumber: 7, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { decisionId: 'dec-resolved', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    })
    assert.equal(response.status, 409)
    const body = response.json() as { conflicts: { index: number; code: string }[] }
    assert.equal(body.conflicts.length, 2, 'every conflict is surfaced, not just the first')
    assert.deepEqual(body.conflicts.map((conflict) => conflict.index), [0, 2])
    assert.deepEqual(body.conflicts.map((conflict) => conflict.code), ['item_changed', 'decision_closed'])
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 batch keeps validating standalone decisions after an item cannot be resolved (no early return)', async () => {
  const open = openDecision({ decisionId: 'dec-open', createdAt: NOW, updatedAt: NOW })
  const resolved = openDecision({ decisionId: 'dec-resolved', status: 'resolved', answer: '已选', createdAt: NOW, updatedAt: NOW, resolvedAt: NOW })
  const { worker, target, port } = await mountChatRuntime({ decisions: [open, resolved] })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0

    const response = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] },
        { decisionId: 'dec-resolved', answers: [{ questionIndex: 0, optionIndexes: [0] }] },
      ],
    })
    assert.equal(response.status, 409)
    const body = response.json() as { conflicts: { index: number; code: string }[] }
    assert.deepEqual(body.conflicts.map((conflict) => conflict.index), [0, 1])
    assert.deepEqual(body.conflicts.map((conflict) => conflict.code), ['not_found', 'decision_closed'])
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 desktop and mobile share one-to-one matching without swallowing or reusing a decision', async () => {
  const decA = openDecision({ decisionId: 'dec-a', ask: '确认发布', context: 'a' })
  const decB = openDecision({ decisionId: 'dec-b', ask: '确认发布', context: 'b' })
  const decC = openDecision({ decisionId: 'dec-c', ask: '确认发布', context: 'c' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decA, decB, decC] })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({ uid: 'item-5', number: 5, version: 2 }),
      needsYouItem({ uid: 'item-6', number: 6, version: 1 }),
      // History (done) and formless needs-you items must never consume a decision.
      needsYouItem({ uid: 'item-7', number: 7, version: 1, status: 'done' }),
      { uid: 'item-8', number: 8, title: '无表单', status: 'needs_you', version: 1, chat: { id: 'chat-root' } },
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const mobile = await request(port, '/api/chat/chat-root/decision')
    assert.equal(mobile.status, 200)
    const mobileBody = mobile.json() as {
      items: { number: number; decisionId?: string }[]
      storedDecisions: { decisionId: string }[]
    }
    const mobileById = new Map(mobileBody.items.map((item) => [item.number, item.decisionId]))
    assert.equal(mobileById.get(5), 'dec-a')
    assert.equal(mobileById.get(6), 'dec-b')
    assert.equal(mobileById.get(7), undefined, 'a history item never consumes a decision')
    assert.equal(mobileById.get(8), undefined, 'a formless item never consumes a decision')
    assert.deepEqual(mobileBody.storedDecisions.map((decision) => decision.decisionId), ['dec-c'], 'the third decision is not swallowed')

    const desktop = await request(port, '/api/chat/chat-root/needs-you-context')
    assert.equal(desktop.status, 200)
    const desktopBody = desktop.json() as {
      items: { itemNumber: number; decisionId?: string }[]
      storedDecisions: { decisionId: string }[]
    }
    const desktopById = new Map(desktopBody.items.map((item) => [item.itemNumber, item.decisionId]))
    assert.equal(desktopById.get(5), 'dec-a')
    assert.equal(desktopById.get(6), 'dec-b')
    assert.equal(desktopById.get(7), undefined)
    assert.equal(desktopById.get(8), undefined)
    assert.deepEqual(desktopBody.storedDecisions.map((decision) => decision.decisionId), ['dec-c'])
    // No decision id is ever reused across items.
    const usedIds = [mobileById.get(5), mobileById.get(6)].filter((id): id is string => Boolean(id))
    assert.equal(new Set(usedIds).size, usedIds.length)
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 batch idempotency dedupes within 30s but allows a resend after the TTL expires', async () => {
  const decision = openDecision({ decisionId: 'dec-ttl', ask: '通知渠道' })
  let clock = NOW
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision], now: () => clock })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-ttl', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0
    const payload = {
      clientRequestId: 'cid-ttl',
      entries: [{ itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] }],
    }

    assert.equal((await postJson(port, '/api/chat/chat-root/decision', payload)).status, 200)
    assert.equal(target.agentSends.length, 1)

    clock = NOW + 10_000
    assert.equal((await postJson(port, '/api/chat/chat-root/decision', payload)).status, 200)
    assert.equal(target.agentSends.length, 1, 'a retry within the 30s window is deduped')

    clock = NOW + 31_000
    assert.equal((await postJson(port, '/api/chat/chat-root/decision', payload)).status, 200)
    assert.equal(target.agentSends.length, 2, 'after the TTL the same request may resend')
  } finally {
    await worker.deactivate()
  }
})

test('#62 R1 a failed send is not cached, so a retry is actually re-sent', async () => {
  const decision = openDecision({ decisionId: 'dec-fail', ask: '通知渠道' })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decision] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-fail', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0
    const payload = {
      clientRequestId: 'cid-fail',
      entries: [{ itemNumber: 5, itemVersion: 2, answers: [{ questionIndex: 0, optionIndexes: [0] }] }],
    }

    target.sendResult = { ok: false, error: 'boom' }
    const failed = await postJson(port, '/api/chat/chat-root/decision', payload)
    assert.equal(failed.status, 502)
    assert.equal((failed.json() as { error: string }).error, 'send_failed')

    target.sendResult = { ok: true, requestId: 'req-retry' }
    const retried = await postJson(port, '/api/chat/chat-root/decision', payload)
    assert.equal(retried.status, 200)
    assert.equal(target.agentSends.length, 2, 'the retry is not swallowed by the idempotency cache')
  } finally {
    await worker.deactivate()
  }
})

// --- #62 R2: one-to-one assignment must gate dual-target batch, legacy single, and desktop lookup ---

test('#62 R2 same-ask cross: batch rejects cross-wired / formless dual entries, accepts correct pairs, desktop resolves by assignment', async () => {
  const decA = openDecision({ decisionId: 'dec-a', ask: '确认发布', context: 'a', updatedAt: 30 })
  const decB = openDecision({ decisionId: 'dec-b', ask: '确认发布', context: 'b', updatedAt: 20 })
  const decC = openDecision({ decisionId: 'dec-c', ask: '确认发布', context: 'c', updatedAt: 10 })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decA, decB, decC] })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({ uid: 'item-5', number: 5, version: 2 }),
      needsYouItem({ uid: 'item-6', number: 6, version: 1 }),
      // Same-ish title but NO form: must never participate in matching nor absorb a decision.
      { uid: 'item-7', number: 7, title: '确认发布', status: 'needs_you', version: 1, chat: { id: 'chat-root' } },
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const listed = (await request(port, '/api/chat/chat-root/decision')).json() as {
      items: { number: number; decisionId?: string }[]
      storedDecisions: { decisionId: string }[]
    }
    const byNumber = new Map(listed.items.map((item) => [item.number, item.decisionId]))
    assert.equal(byNumber.get(5), 'dec-a')
    assert.equal(byNumber.get(6), 'dec-b')
    assert.equal(byNumber.get(7), undefined, 'a formless same-title item never claims a decision')
    assert.deepEqual(listed.storedDecisions.map((decision) => decision.decisionId), ['dec-c'])

    const itemAnswers = [{ questionIndex: 0, optionIndexes: [0] }]
    const freeAnswers = [{ questionIndex: 0, optionIndexes: [], text: '自由文字' }]
    target.agentSends.length = 0

    // Item 6 + A: A is assigned to Item 5, so this is cross-wiring → rejected, no send.
    const cross = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [{ itemNumber: 6, itemVersion: 1, decisionId: 'dec-a', answers: itemAnswers }],
    })
    assert.equal(cross.status, 409)
    assert.equal((cross.json() as { conflicts: { code: string }[] }).conflicts[0]?.code, 'invalid_entry')
    assert.equal(target.agentSends.length, 0)

    // Formless Item 7 + independent C: Item 7 is not in the assignment → rejected, no send.
    const formless = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [{ itemNumber: 7, itemVersion: 1, decisionId: 'dec-c', answers: freeAnswers }],
    })
    assert.equal(formless.status, 409)
    assert.equal((formless.json() as { conflicts: { code: string }[] }).conflicts[0]?.code, 'invalid_entry')
    assert.equal(target.agentSends.length, 0)

    // The correct pairs (5+A, 6+B) pass in ONE message.
    const ok = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        { itemNumber: 5, itemVersion: 2, decisionId: 'dec-a', answers: itemAnswers },
        { itemNumber: 6, itemVersion: 1, decisionId: 'dec-b', answers: itemAnswers },
      ],
    })
    assert.equal(ok.status, 200)
    assert.equal((ok.json() as { sent: number }).sent, 2)
    assert.equal(target.agentSends.length, 1)
    const text = target.agentSends[0]!.text
    assert.ok(text.includes('itemNumber: 5') && text.includes('itemNumber: 6'))
    assert.ok(text.includes('decisionId: dec-a') && text.includes('decisionId: dec-b'))

    // Desktop: decisionId=B resolves to Item 6 (never Item 5); independent C uses its own fields.
    const bDetail = (await request(port, '/api/chat/chat-root/needs-you-context?decisionId=dec-b')).json() as {
      itemNumber?: number
      decisionId?: string
      question: { decisions: { question: string; options: { label: string }[] }[] }
    }
    assert.equal(bDetail.itemNumber, 6)
    assert.equal(bDetail.decisionId, 'dec-b')
    assert.equal(bDetail.question.decisions[0]?.question, '是否灰度？')

    const cDetail = (await request(port, '/api/chat/chat-root/needs-you-context?decisionId=dec-c')).json() as {
      itemNumber?: number
      decisionId?: string
      question: { decisions: { question: string; options: { label: string }[] }[] }
    }
    assert.equal(cDetail.itemNumber, undefined, 'an independent decision resolves to no item')
    assert.equal(cDetail.decisionId, 'dec-c')
    assert.deepEqual(
      cDetail.question.decisions[0]?.options.map((option) => option.label),
      ['邮件', '短信'],
      'C uses its own options, never Item 5 form',
    )
  } finally {
    await worker.deactivate()
  }
})

test('#62 R2 legacy single: cross-session decisionId is rejected with zero sends; a valid Item+decision passes', async () => {
  const decA = openDecision({ decisionId: 'dec-a', ask: '确认发布' })
  const decCross = openDecision({
    decisionId: 'dec-cross',
    ask: '确认发布',
    sessionId: 'chat-pm',
    targetChatId: 'chat-pm',
  })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decA, decCross] })
  try {
    target.itemsByBot['bot-orch']!.push(needsYouItem({ uid: 'item-5', number: 5, version: 2 }))
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0
    const itemAnswers = [{ questionIndex: 0, optionIndexes: [0] }]

    const cross = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'dec-cross',
      answers: itemAnswers,
    })
    assert.equal(cross.status, 404)
    assert.equal((cross.json() as { error: string }).error, 'decision_not_found')
    assert.equal(target.agentSends.length, 0, 'a cross-session decision never sends')

    const valid = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'dec-a',
      answers: itemAnswers,
    })
    assert.equal(valid.status, 200)
    assert.equal(target.agentSends.length, 1)
    const text = target.agentSends[0]!.text
    assert.ok(text.includes('itemNumber: 5'))
    assert.ok(text.includes('decisionId: dec-a'))
    assert.ok(text.includes('taskflow_answer_decision'), 'the valid dual message tells the bot to close the decision')
  } finally {
    await worker.deactivate()
  }
})

// NOTE: a genuinely bot-less *visible* chat cannot be constructed in this harness — any chat reachable
// through the snapshot tree/session/card indexes is owned by a bot in `chatsByBot`, so `mobileBotIdForChat`
// always resolves it. The item-unresolvable path (item conflict collected while standalone decision
// conflicts are still validated) is covered by the '#62 R1 batch keeps validating standalone decisions'
// test; the early-return branch itself was removed from `submitNeedsYouBatchAnswer`.

test('#62 R3 legacy single rejects a closed decisionId and a cross-wired dual target, both zero sends', async () => {
  const decA = openDecision({ decisionId: 'dec-a', ask: '确认发布' })
  const decResolved = openDecision({ decisionId: 'dec-resolved', ask: '确认发布', status: 'resolved', answer: '已选', resolvedAt: NOW })
  const { worker, target, port } = await mountChatRuntime({ decisions: [decA, decResolved] })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({ uid: 'item-5', number: 5, version: 2 }),
      needsYouItem({ uid: 'item-6', number: 6, version: 1 }),
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.agentSends.length = 0
    const itemAnswers = [{ questionIndex: 0, optionIndexes: [0] }]

    // A closed (resolved) decisionId paired with an Item must be rejected.
    const closed = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionId: 'dec-resolved',
      answers: itemAnswers,
    })
    assert.equal(closed.status, 409)
    assert.equal((closed.json() as { error: string }).error, 'decision_closed')
    assert.equal(target.agentSends.length, 0)

    // Cross-wired dual target (6 + A, but A is bound to Item 5) must be rejected.
    const cross = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 6,
      itemVersion: 1,
      decisionId: 'dec-a',
      answers: itemAnswers,
    })
    assert.equal(cross.status, 409)
    assert.equal((cross.json() as { error: string }).error, 'decision_mismatch')
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('R3 P1-3 cold-start /send resolves ownership read-only and returns 503 for orchestrated sessions while storage is unavailable', async () => {
  let failRead = true
  const { worker, target, port } = await mountChatRuntime({
    storageReadFailure: () => failRead,
    storageWaitTimeoutMs: 60,
  })
  try {
    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.ok(
      snapshot.warnings.some((warning) => warning.includes('本地存储')),
      'cold-start snapshot carries the storage warning instead of hanging',
    )

    const root = await postJson(port, '/api/chat/chat-root/send', { text: '等存储恢复再发' })
    assert.equal(root.status, 503)
    assert.equal((root.json() as { error: string }).error, 'storage_unavailable')
    assert.equal(target.agentSends.length, 0, 'orchestrated send never bypasses storage')

    const pm = await postJson(port, '/api/chat/chat-pm/send', { text: '普通下游消息' })
    assert.equal(pm.status, 200)
    assert.equal(target.agentSends.at(-1)?.chatId, 'chat-pm')
    assert.equal(target.agentSends.at(-1)?.text, '普通下游消息', 'confirmed plain chat sends without waiting')

    const missing = await postJson(port, '/api/chat/chat-missing/send', { text: '在吗' })
    assert.equal(missing.status, 404)
    assert.equal((missing.json() as { error: string }).error, 'chat_not_found')

    target.botChatsFail = true
    const failedQuery = await postJson(port, '/api/chat/chat-missing/send', { text: '查询失败也不能误报404' })
    assert.equal(failedQuery.status, 503)
    assert.equal((failedQuery.json() as { error: string }).error, 'storage_unavailable')
    const failedOrchestrator = await postJson(port, '/api/chat/chat-root/send', { text: '查询失败' })
    assert.equal(failedOrchestrator.status, 503)
    assert.equal((failedOrchestrator.json() as { error: string }).error, 'storage_unavailable')
    target.botChatsFail = false

    target.chatsByBot['bot-orch']![0]!.closed = true
    const closed = await postJson(port, '/api/chat/chat-root/send', { text: '已关闭' })
    assert.equal(closed.status, 409)
    assert.equal((closed.json() as { error: string }).error, 'chat_closed')
    target.chatsByBot['bot-orch']![0]!.closed = false

    failRead = false
    await waitUntil(async () => {
      const current = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
      return current.warnings.every((warning) => !warning.includes('本地存储'))
    }, 'storage recovers')
    const recovered = await postJson(port, '/api/chat/chat-root/send', { text: '恢复后发送' })
    assert.equal(recovered.status, 200)
    assert.equal(target.agentSends.at(-1)?.chatId, 'chat-root')
  } finally {
    await worker.deactivate()
  }
})

test('R4 D dispose during a hung cold-start ownership query never sends after release', async () => {
  const { worker, target, port } = await mountChatRuntime({
    storageReadFailure: () => true,
    storageWaitTimeoutMs: 60,
    mobileReadOnlyDeadlineMs: 5000,
  })
  let hit!: () => void
  const hitPromise = new Promise<void>((resolve) => {
    hit = resolve
  })
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  target.botChatsHook = async (botId) => {
    if (botId === 'bot-pm') {
      hit()
      await gate
    }
    return target.chatsByBot[botId] ?? []
  }
  let pending: Promise<HttpResponse> | null = null
  try {
    pending = postJson(port, '/api/chat/chat-pm/send', { text: '退出后不能发送' })
    await hitPromise
    await worker.deactivate()
    release()
    let response: HttpResponse | null = null
    try {
      response = await pending
    } catch {
      response = null
    }
    if (response) {
      assert.equal(response.status, 503)
      const body = response.json() as { error: string }
      assert.ok(['disposed', 'storage_unavailable'].includes(body.error))
    }
    assert.equal(target.agentSends.length, 0, 'disposed runtime never calls agentSend after release')
  } finally {
    release()
    if (pending) await pending.catch(() => undefined)
    await worker.deactivate().catch(() => undefined)
  }
})

test('R4 D total cold-start lookup deadline rejects with 503 and never sends after delayed probes finish', async () => {
  const { worker, target, port } = await mountChatRuntime({
    storageReadFailure: () => true,
    storageWaitTimeoutMs: 60,
    mobileReadOnlyDeadlineMs: 60,
  })
  try {
    target.botChatsHook = async (botId) => {
      await delay(45)
      return target.chatsByBot[botId] ?? []
    }
    const startedAt = Date.now()
    const response = await postJson(port, '/api/chat/chat-pm/send', { text: '超时后不能发送' })
    const elapsed = Date.now() - startedAt
    assert.equal(response.status, 503)
    assert.equal((response.json() as { error: string }).error, 'storage_unavailable')
    assert.ok(elapsed < 1000, `deadline rejects promptly (took ${elapsed}ms)`)
    await delay(120)
    assert.equal(target.agentSends.length, 0, 'expired lookup never calls agentSend after queries finish')
  } finally {
    await worker.deactivate()
  }
})

test('R4 E malformed bot lists and >16 bot catalogues fail retryable 503 during cold start', async () => {
  const { worker, target, port } = await mountChatRuntime({
    storageReadFailure: () => true,
    storageWaitTimeoutMs: 60,
    mobileReadOnlyDeadlineMs: 500,
  })
  try {
    for (const malformed of [{}, { bots: [null] }, { bots: [{ id: 'orch' }] }]) {
      target.botListOverride = malformed
      const response = await postJson(port, '/api/chat/chat-pm/send', { text: '畸形清单' })
      assert.equal(response.status, 503, `malformed ${JSON.stringify(malformed)} is retryable 503`)
      assert.equal((response.json() as { error: string }).error, 'storage_unavailable')
    }
    assert.equal(target.agentSends.length, 0)

    const manyBots: RawBot[] = Array.from({ length: 17 }, (_, index) => ({
      id: `bot-${index + 1}`,
      name: `Bot ${index + 1}`,
    }))
    const chatsByBot: Record<string, RawChat[]> = {}
    for (const bot of manyBots) chatsByBot[bot.id] = []
    chatsByBot['bot-17'] = [
      { id: 'chat-17', title: '第 17 个 Bot 的会话', lastActivityAt: NOW, home: false, closed: false },
    ]
    target.bots = manyBots
    target.chatsByBot = chatsByBot
    target.botListOverride = undefined
    const response = await postJson(port, '/api/chat/chat-17/send', { text: '目标在第 17 个 Bot' })
    assert.equal(response.status, 503, 'uncovered candidate beyond probe cap returns retryable 503')
    assert.equal((response.json() as { error: string }).error, 'storage_unavailable')
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('R5 ready storage slow failing Item query still fails open and sends with open decisions', async () => {
  const decisions: StoredDecision[] = [
    {
      decisionId: 'dec-open-root',
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'PM',
      ask: '选方案 A 还是 B？',
      options: [{ label: 'A' }, { label: 'B' }],
      status: 'open',
      createdAt: 10,
      updatedAt: 10,
    },
  ]
  let itemHookCalls = 0
  const { worker, target, port } = await mountChatRuntime({
    decisions,
    mobileReadOnlyDeadlineMs: 60,
    prepareState(state) {
      state.botItemsForChatHook = async () => {
        itemHookCalls += 1
        await delay(120)
        return { ok: false, items: [], unknown: true }
      }
    },
  })
  try {
    const startedAt = Date.now()
    const response = await postJson(port, '/api/chat/chat-root/send', { text: '就按 A 方案做' })
    assert.equal(response.status, 200)
    assert.equal(itemHookCalls, 1, 'slow failing Item query actually ran')
    assert.ok(Date.now() - startedAt >= 110, 'Item query exceeded the cold-start deadline')
    assert.equal(target.agentSends.length, 1, 'agentSend called exactly once')
    const outbound = target.agentSends[0]?.text ?? ''
    assert.ok(outbound.startsWith('就按 A 方案做\n\n'), 'original message is preserved')
    assert.ok(outbound.includes('[task-flow:owner-message-check]'))
    assert.ok(outbound.includes('decisionId: dec-open-root'))
    assert.ok(outbound.includes('待确认：选方案 A 还是 B？'))
  } finally {
    await worker.deactivate()
  }
})


// --- #76 T4: mobile approval info + explicit deny + send --now --------------------------------

test('T4 mobile approval lookup is on-demand, redacts, and never persists approvalId in snapshot', async () => {
  let currentApproval = { id: 'apr_preview_1', pending: true }
  const { worker, target, port } = await mountChatRuntime({
    workerRead: async () => ({
      ok: true,
      state: 'waiting',
      entries: [
        {
          kind: 'approval',
          text: '运行命令',
          pending: currentApproval.pending,
          approvalId: currentApproval.id,
        },
      ],
    }),
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const approval = await request(port, '/api/worker/ctx_pm/approval')
    assert.equal(approval.status, 200)
    assert.deepEqual(approval.json(), { ok: true, dispatchId: 'ctx_pm', approvalId: 'apr_preview_1' })
    const desktop = (await worker.request('taskflow.getWorkerApproval', { dispatchId: 'ctx_pm' })) as {
      ok: boolean
      approvalId: string | null
    }
    assert.deepEqual(desktop, { ok: true, dispatchId: 'ctx_pm', approvalId: 'apr_preview_1' })
    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.equal(JSON.stringify(snapshot).includes('approvalId'), false)
    assert.equal(JSON.stringify(snapshot).includes('apr_preview_1'), false)

    const unknown = await request(port, '/api/worker/not-on-board/approval')
    assert.equal(unknown.status, 404)

    const emptyReason = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_preview_1',
      reason: '   ',
    })
    assert.equal(emptyReason.status, 400)
    assert.equal((emptyReason.json() as { error: string }).error, 'invalid_approval_deny')
    assert.equal(target.denyCalls.length, 0)

    const ok = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_preview_1',
      reason: '  不要修改本机配置  ',
    })
    assert.equal(ok.status, 200)
    const okBody = ok.json() as { ok: boolean; message: string }
    assert.equal(okBody.ok, true)
    assert.match(okBody.message, /已拒绝本次权限请求/)
    assert.deepEqual(target.denyCalls, [
      { dispatchId: 'ctx_pm', promptId: 'apr_preview_1', reason: '不要修改本机配置' },
    ])

    // A different / already-settled approval id must be rejected before the CLI is invoked.
    const stale = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_preview_2',
      reason: '不要执行',
    })
    assert.equal(stale.status, 409)
    const staleBody = stale.json() as { error: string; message: string }
    assert.equal(staleBody.error, 'approval_not_open')
    assert.match(staleBody.message, /已失效|不属于该 Worker/)
    assert.equal(target.denyCalls.length, 1, 'stale approval never reaches the CLI')

    currentApproval = { id: 'apr_preview_3', pending: true }
    target.denyResult = { ok: false, error: 'synthetic deny failure' }
    const failed = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_preview_3',
      reason: '不要执行',
    })
    assert.equal(failed.status, 502)
    const failedBody = failed.json() as { error: string; message: string }
    assert.equal(failedBody.error, 'deny_failed')
    assert.match(failedBody.message, /拒绝权限请求失败/)
    assert.equal(target.denyCalls.length, 2, 'only the verified pending approval reached the CLI')
  } finally {
    await worker.deactivate()
  }
})

test('T4 approval extraction trusts only current structured pending records and deny verifies exact owner/state', async () => {
  let clock = 1_000
  let entries: unknown[] = []
  const { worker, target, port } = await mountChatRuntime({
    now: () => clock,
    workerRead: async () => ({ ok: true, state: 'waiting', entries }),
  })
  const escalation = (approvalId: string, state: string, dispatchId: string) => ({
    id: `msg-${approvalId}-${state}`,
    type: 'escalation',
    payload: JSON.stringify({
      approval: { approvalId, state, worker: { dispatchId } },
    }),
  })
  const fetchApproval = async (dispatchId = 'ctx_pm') => {
    clock += 6_000
    return request(port, `/api/worker/${encodeURIComponent(dispatchId)}/approval`)
  }
  try {
    entries = [
      { kind: 'message', role: 'assistant', text: 'approvalId: apr_free_text', approvalId: 'apr_free_text' },
      { kind: 'message', role: 'assistant', text: JSON.stringify({ approvalId: 'apr_json_body' }) },
      { kind: 'question', text: '选哪个？', pending: true, approvalId: 'apr_question' },
      { kind: 'approval', text: '已处理历史', pending: false, approvalId: 'apr_history' },
      { kind: 'approval', text: '无 pending 标记的历史', approvalId: 'apr_history_2' },
      { kind: 'tool', label: 'run', approvalId: 'apr_tool' },
      { kind: 'approval', text: '正文里的 JSON', pending: true, body: JSON.stringify({ approvalId: 'apr_body_only' }) },
      { kind: 'message', role: 'assistant', text: '嵌套 question.id', approval: { question: { id: 'apr_nested_question' } } },
      { kind: 'message', role: 'assistant', text: '嵌套 denied.id', denied: { id: 'apr_nested_denied' } },
      { kind: 'message', role: 'assistant', text: '无状态裸 approvalId', approvalId: 'apr_stateless_bare' },
      { kind: 'approval', text: 'open + pending:false', state: 'open', pending: false, approvalId: 'apr_open_pending_false' },
    ]
    let approval = await fetchApproval()
    assert.deepEqual(approval.json(), { ok: true, dispatchId: 'ctx_pm', approvalId: null })

    // Current structured pending approval from worker-read.
    entries = [{ kind: 'approval', text: '当前权限请求', pending: true, approvalId: 'apr_current' }]
    approval = await fetchApproval()
    assert.deepEqual(approval.json(), { ok: true, dispatchId: 'ctx_pm', approvalId: 'apr_current' })

    // Wrong approval id / wrong dispatch are rejected without invoking the deny CLI.
    const wrongId = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_other',
      reason: '不要执行',
    })
    assert.equal(wrongId.status, 409)
    assert.equal((wrongId.json() as { error: string }).error, 'approval_not_open')
    const wrongWorker = await postJson(port, '/api/worker/ctx_unknown/deny', {
      approvalId: 'apr_current',
      reason: '不要执行',
    })
    assert.equal(wrongWorker.status, 404)
    assert.equal(target.denyCalls.length, 0)

    // Worker-show observation: answered history is ignored, current open agentWait is accepted.
    const refreshDetails = async () => {
      clock += 70_000
      await worker.request('taskflow.getSnapshot', { refresh: true })
    }
    entries = []
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm' },
      observation: { agentWait: { state: 'answered', approvalId: 'apr_answered' } },
    }
    await refreshDetails()
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, null)
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm' },
      observation: { agentWait: { state: 'open', approvalId: 'apr_agent_wait' } },
    }
    await refreshDetails()
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, 'apr_agent_wait')
    // agentWait explicitly naming another dispatch, or open + pending:false, or stateless/nested ids is rejected.
    for (const agentWait of [
      { state: 'open', approvalId: 'apr_other_dispatch', dispatch: 'ctx_other' },
      { state: 'open', pending: false, approvalId: 'apr_agent_not_pending' },
      { approvalId: 'apr_agent_bare' },
      { state: 'open', question: { id: 'apr_agent_nested_question' } },
      { state: 'open', denied: { id: 'apr_agent_nested_denied' } },
    ]) {
      target.workerDetails.ctx_pm = {
        worker: { dispatchId: 'ctx_pm', state: 'working' },
        observation: { agentWait },
      }
      await refreshDetails()
      approval = await fetchApproval()
      assert.equal((approval.json() as { approvalId: string | null }).approvalId, null)
    }
    target.workerDetails.ctx_pm = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }
    await refreshDetails()

    // Escalation inbox: exact dispatch id and state matter (never substring / resolved).
    entries = []
    target.inbox = [escalation('apr_suffix', 'open', 'ctx_pm_suffix')]
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, null)
    const suffixDeny = await postJson(port, '/api/approval/deny', {
      approvalId: 'apr_suffix',
      reason: '不要执行',
    })
    assert.equal(suffixDeny.status, 404)
    assert.equal(target.denyCalls.length, 0)

    target.inbox = [escalation('apr_closed', 'answered', 'ctx_pm')]
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, null)
    target.inbox = [
      escalation('apr_inbox_open', 'open', 'ctx_pm'),
      escalation('apr_inbox_open', 'answered', 'ctx_pm'),
    ]
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, null)
    target.inbox = [escalation('apr_inbox_open', 'open', 'ctx_pm')]
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, 'apr_inbox_open')
    target.inbox = [
      {
        id: 'msg-open-not-pending',
        type: 'escalation',
        payload: JSON.stringify({
          approval: {
            approvalId: 'apr_escalation_not_pending',
            state: 'open',
            pending: false,
            worker: { dispatchId: 'ctx_pm' },
          },
        }),
      },
    ]
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, null)

    // TTL: after the 5s cache expires, a newer current approval replaces the old one.
    target.inbox = []
    entries = [{ kind: 'approval', text: '新请求', pending: true, approvalId: 'apr_new' }]
    approval = await fetchApproval()
    assert.equal((approval.json() as { approvalId: string | null }).approvalId, 'apr_new')
    const oldDeny = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_inbox_open',
      reason: '不要执行',
    })
    assert.equal(oldDeny.status, 409)
    assert.equal(target.denyCalls.length, 0)
    const oldNoDispatch = await postJson(port, '/api/approval/deny', {
      approvalId: 'apr_inbox_open',
      reason: '不要执行',
    })
    assert.equal(oldNoDispatch.status, 404, 'new approval id deletes old reverse-index entry')
    assert.equal(target.denyCalls.length, 0)

    // No-dispatch deny resolves exact owner; a second deny is invalidated immediately.
    const denied = await postJson(port, '/api/approval/deny', {
      approvalId: 'apr_new',
      reason: '只拒绝本次',
    })
    assert.equal(denied.status, 200)
    assert.equal(target.denyCalls.length, 1)
    assert.deepEqual(target.denyCalls[0], {
      dispatchId: 'ctx_pm',
      promptId: 'apr_new',
      reason: '只拒绝本次',
    })
    const repeat = await postJson(port, '/api/approval/deny', {
      approvalId: 'apr_new',
      reason: '只拒绝本次',
    })
    assert.equal(repeat.status, 409)
    assert.equal(target.denyCalls.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('T4 deny verification never falls back to cached worker details when fresh worker-show is null or throws', async () => {
  const { worker, target, port } = await mountChatRuntime({
    prepareState(state) {
      state.workerDetails.ctx_pm = {
        worker: { dispatchId: 'ctx_pm', state: 'waiting' },
        observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_cached' } },
      }
      state.inbox = [
        {
          id: 'msg-unread-protection',
          type: 'escalation',
          read: 0,
          to_handle: 'orca_session_id:chat-root',
          payload: '{}',
        },
      ]
      state.agentReadEntries = [{ kind: 'message', role: 'assistant', text: 'unread marker' }]
    },
    workerRead: async () => ({ ok: true, state: 'waiting', entries: [] }),
  })
  try {
    // Prime the polling cache/lastWorkerDetails with the open approval.
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const primed = await request(port, '/api/worker/ctx_pm/approval')
    assert.equal((primed.json() as { approvalId: string | null }).approvalId, 'apr_cached')

    // worker-show returns null: deny must NOT reuse lastWorkerDetails/lastInbox and never call the CLI.
    target.workerDetails.ctx_pm = null
    const missing = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_cached',
      reason: '不要执行',
    })
    assert.equal(missing.status, 409)
    assert.equal((missing.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // worker-show throws: same fail-closed behavior.
    Object.defineProperty(target.workerDetails, 'ctx_pm', {
      configurable: true,
      get() {
        throw new Error('synthetic worker-show failure')
      },
    })
    const threw = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_cached',
      reason: '不要执行',
    })
    assert.equal(threw.status, 409)
    assert.equal((threw.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // The shared polling inbox was not overwritten by the failed deny checks.
    assert.equal(target.inbox?.length, 1)
    assert.equal((target.inbox?.[0] as { id?: string })?.id, 'msg-unread-protection')
  } finally {
    await worker.deactivate()
  }
})

test('T4 deny verification preserves raw worker-read ownership/closure evidence and fails closed on inbox probe failure', async () => {
  let readPayload: unknown = { dispatchId: 'ctx_pm', state: 'waiting', entries: [] }
  let readCalls = 0
  const { worker, target, port } = await mountChatRuntime({
    workerReadExecFile: async () => {
      readCalls += 1
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ ok: true, result: readPayload }),
      }
    },
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true },
    }

    // ① Raw worker-read entry explicitly owned by another dispatch must reject before the CLI.
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      entries: [
        {
          kind: 'approval',
          text: 'foreign entry owner',
          pending: true,
          approvalId: 'apr_foreign_entry',
          worker: { dispatchId: 'ctx_other' },
        },
      ],
    }
    const foreignEntry = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_foreign_entry',
      reason: '不要执行',
    })
    assert.equal(foreignEntry.status, 409)
    assert.equal((foreignEntry.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // Raw root dispatchId mismatch is equally rejected even when the entry has no owner of its own.
    readPayload = {
      dispatchId: 'ctx_other',
      state: 'waiting',
      entries: [{ kind: 'approval', pending: true, approvalId: 'apr_foreign_root' }],
    }
    const foreignRoot = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_foreign_root',
      reason: '不要执行',
    })
    assert.equal(foreignRoot.status, 409)
    assert.equal((foreignRoot.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ② worker-show still shows an old open request while raw worker-read marks the same id closed
    // (pending:false). Closed evidence must win and the deny CLI must never run.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_closed_now' } },
    }
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      entries: [
        { kind: 'approval', text: '已处理', pending: false, approvalId: 'apr_closed_now' },
      ],
    }
    const closedRace = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_closed_now',
      reason: '不要执行',
    })
    assert.equal(closedRace.status, 409)
    assert.equal((closedRace.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ②a Root-level closed evidence without repeated dispatchId still vetoes the show-open id.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_root_closed_no_owner' } },
    }
    readPayload = {
      state: 'waiting',
      pending: false,
      approvalId: 'apr_root_closed_no_owner',
    }
    const rootClosedNoOwner = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_root_closed_no_owner',
      reason: '不要执行',
    })
    assert.equal(rootClosedNoOwner.status, 409)
    assert.equal((rootClosedNoOwner.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ②b The 21st entry of the approvals array is still traversed and its closed evidence vetoes.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_approvals_21_closed' } },
    }
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      approvals: [
        ...Array.from({ length: 20 }, (_, index) => ({
          state: 'answered',
          approvalId: `apr_unrelated_${index}`,
        })),
        { state: 'answered', approvalId: 'apr_approvals_21_closed' },
      ],
    }
    const approvalsArrayClosed = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_approvals_21_closed',
      reason: '不要执行',
    })
    assert.equal(approvalsArrayClosed.status, 409)
    assert.equal((approvalsArrayClosed.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ②c Structured approval blocks inside transcript.messages are projected into evidence and veto.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_transcript_block_closed' } },
    }
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      transcript: {
        messages: [
          {
            role: 'assistant',
            blocks: [
              {
                type: 'approval',
                text: '已处理历史审批',
                pending: false,
                approvalId: 'apr_transcript_block_closed',
              },
            ],
          },
        ],
      },
    }
    const transcriptBlockClosed = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_transcript_block_closed',
      reason: '不要执行',
    })
    assert.equal(transcriptBlockClosed.status, 409)
    assert.equal((transcriptBlockClosed.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ②d transcript.dispatchId is inherited by ownerless messages/blocks; foreign ownership rejects.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_transcript_foreign' } },
    }
    readPayload = {
      state: 'waiting',
      transcript: {
        dispatchId: 'ctx_other',
        messages: [
          {
            role: 'assistant',
            blocks: [{ type: 'approval', pending: true, approvalId: 'apr_transcript_foreign' }],
          },
        ],
      },
    }
    const transcriptForeign = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_transcript_foreign',
      reason: '不要执行',
    })
    assert.equal(transcriptForeign.status, 409)
    assert.equal((transcriptForeign.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ②e Deeply nested same-id closed evidence inside approval containers still vetoes.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_deep_closed' } },
    }
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      approvals: [
        {
          approval: {
            approval: { state: 'answered', approvalId: 'apr_deep_closed' },
          },
        },
      ],
    }
    const deepClosed = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_deep_closed',
      reason: '不要执行',
    })
    assert.equal(deepClosed.status, 409)
    assert.equal((deepClosed.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)

    // ②f Truncated worker-read with a next cursor is incomplete evidence and must fail closed.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_truncated' } },
    }
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      entries: [{ kind: 'approval', pending: true, approvalId: 'apr_truncated' }],
      truncated: true,
      nextCursor: 'cursor_page_2',
    }
    const truncatedRead = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_truncated',
      reason: '不要执行',
    })
    assert.equal(truncatedRead.status, 409)
    assert.equal((truncatedRead.json() as { error: string }).error, 'approval_not_open')
    assert.equal(
      (truncatedRead.json() as { message: string }).message,
      '审批证据不完整或已截断，请前往 Orca 窗口处理',
    )
    assert.equal(target.denyCalls.length, 0)

    // ③ An inbox probe failure (empty array + probeFailures().inbox) must fail closed before worker-read.
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_inbox_fail' } },
    }
    readPayload = {
      dispatchId: 'ctx_pm',
      state: 'waiting',
      entries: [{ kind: 'approval', pending: true, approvalId: 'apr_inbox_fail' }],
    }
    target.inboxProbeFailed = true
    const readsBefore = readCalls
    const inboxFailed = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_inbox_fail',
      reason: '不要执行',
    })
    assert.equal(inboxFailed.status, 409)
    assert.equal((inboxFailed.json() as { error: string }).error, 'approval_not_open')
    assert.match((inboxFailed.json() as { message: string }).message, /已失效|不属于该 Worker/)
    assert.equal(target.denyCalls.length, 0)
    assert.equal(readCalls, readsBefore, 'stops before worker-read when the inbox probe already failed')

    // Same fail-closed result when the inbox probe flips failure during this verification call.
    target.inboxProbeFailed = false
    target.inboxFailOnce = true
    const inboxFailedOnCall = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_inbox_fail',
      reason: '不要执行',
    })
    assert.equal(inboxFailedOnCall.status, 409)
    assert.equal((inboxFailedOnCall.json() as { error: string }).error, 'approval_not_open')
    assert.equal(target.denyCalls.length, 0)
    assert.equal(readCalls, readsBefore, 'stops before worker-read when the inbox probe fails during verification')
  } finally {
    await worker.deactivate()
  }
})

test('T4 concurrent HTTP denies hold the in-flight lock across slow verification', async () => {
  let readCalls = 0
  let gate: Promise<void> | null = null
  const { worker, target, port } = await mountChatRuntime({
    workerReadExecFile: async () => {
      readCalls += 1
      if (gate) await gate
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            dispatchId: 'ctx_pm',
            state: 'waiting',
            entries: [{ kind: 'approval', pending: true, approvalId: 'apr_race' }],
          },
        }),
      }
    },
  })
  try {
    await worker.request('taskflow.getSnapshot', { refresh: true })
    target.workerDetails.ctx_pm = {
      worker: { dispatchId: 'ctx_pm', state: 'waiting' },
      observation: { exactWorker: true, agentWait: { state: 'open', approvalId: 'apr_race' } },
    }
    let releaseGate!: () => void
    gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const first = postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_race',
      reason: '只拒绝本次',
    })
    await waitUntil(() => readCalls > 0, 'slow deny verification starts')
    const second = await postJson(port, '/api/worker/ctx_pm/deny', {
      approvalId: 'apr_race',
      reason: '只拒绝本次',
    })
    assert.equal(second.status, 409)
    assert.equal((second.json() as { error: string }).error, 'deny_in_flight')
    assert.equal(target.denyCalls.length, 0, 'the racing request never reaches the CLI')
    releaseGate()
    const firstResponse = await first
    assert.equal(firstResponse.status, 200)
    assert.equal(target.denyCalls.length, 1, 'CLI is invoked exactly once across both concurrent requests')
    assert.deepEqual(target.denyCalls[0], {
      dispatchId: 'ctx_pm',
      promptId: 'apr_race',
      reason: '只拒绝本次',
    })
  } finally {
    gate = null
    await worker.deactivate()
  }
})

test('T4 mobile send --now is strict and only forwarded when explicitly true', async () => {
  const { worker, target, port } = await mountChatRuntime()
  try {
    const bad = await postJson(port, '/api/chat/chat-root/send', {
      text: '立即插队',
      now: 'yes',
    })
    assert.equal(bad.status, 400)
    assert.equal((bad.json() as { error: string }).error, 'invalid_now')
    assert.equal(target.agentSends.length, 0)

    const plain = await postJson(port, '/api/chat/chat-root/send', { text: '普通发送' })
    assert.equal(plain.status, 200)
    assert.equal(target.agentSendOptions.at(-1), undefined)

    const immediate = await postJson(port, '/api/chat/chat-root/send', { text: '立即发送', now: true })
    assert.equal(immediate.status, 200)
    assert.deepEqual(target.agentSendOptions.at(-1), { now: true })

    const falseNow = await postJson(port, '/api/chat/chat-root/send', { text: '默认排队', now: false })
    assert.equal(falseNow.status, 200)
    assert.equal(target.agentSendOptions.at(-1), undefined)
  } finally {
    await worker.deactivate()
  }
})

test('#83 /api/chat/:chatId/decision returns multi-decision items with fail-closed decisionId and per-question context', async () => {
  const base = {
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    status: 'open' as const,
    createdAt: 1,
    updatedAt: 1,
  }
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      {
        ...base,
        decisionId: 'dec-a',
        ask: '是否灰度？',
        options: [{ label: '切换' }, { label: '保持（推荐）' }],
        context: '灰度背景 A',
      },
      {
        ...base,
        decisionId: 'dec-b',
        ask: '通知渠道？',
        options: [{ label: '邮件' }, { label: '短信' }],
        context: '渠道背景 B',
        createdAt: 2,
        updatedAt: 2,
      },
      {
        ...base,
        decisionId: 'dec-x',
        ask: '跨源一',
        options: [{ label: '甲' }, { label: '乙' }],
        context: '跨源背景 X',
        createdAt: 3,
        updatedAt: 3,
      },
      {
        ...base,
        decisionId: 'dec-y',
        targetChatId: 'chat-other',
        ask: '跨源二',
        options: [{ label: '丙' }, { label: '丁' }],
        context: '跨源背景 Y',
        createdAt: 4,
        updatedAt: 4,
      },
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push(
      {
        uid: 'multi-same',
        number: 5,
        title: '合并卡',
        status: 'needs_you',
        version: 2,
        chat: { id: 'chat-root' },
        question: {
          text: '请确认发布',
          gist: '汇总背景',
          decisions: [
            { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] },
            { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
          ],
        },
      },
      {
        uid: 'multi-cross',
        number: 6,
        title: '跨源卡',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: {
          text: '请分别确认',
          gist: '跨源概览',
          decisions: [
            { question: '跨源一', options: [{ label: '甲' }, { label: '乙' }] },
            { question: '跨源二', options: [{ label: '丙' }, { label: '丁' }] },
          ],
        },
      },
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const listed = await request(port, '/api/chat/chat-root/decision')
    assert.equal(listed.status, 200)
    const body = listed.json() as {
      items: {
        number: number
        decisionId?: string
        decisionIds?: string[]
        coreSummary?: string
        sourceChain?: { role: string; chatId?: string }[]
        downstreamChatId?: string
        downstreamBotName?: string
        question?: { decisions: { decisionId?: string; context?: string }[] }
      }[]
      storedDecisions: unknown[]
    }
    const same = body.items.find((item) => item.number === 5)!
    assert.equal(same.decisionId, undefined)
    assert.deepEqual(same.decisionIds, ['dec-a', 'dec-b'])
    assert.equal(same.coreSummary, '汇总背景')
    assert.equal(same.downstreamChatId, 'chat-pm')
    assert.equal(same.downstreamBotName, 'PM')
    assert.deepEqual(same.sourceChain?.map((hop) => hop.role), ['originator', 'relay'])
    assert.equal(same.question?.decisions[0]?.decisionId, 'dec-a')
    assert.equal(same.question?.decisions[0]?.context, '灰度背景 A')
    assert.equal(same.question?.decisions[1]?.decisionId, 'dec-b')
    assert.equal(same.question?.decisions[1]?.context, '渠道背景 B')

    const cross = body.items.find((item) => item.number === 6)!
    assert.equal(cross.decisionId, undefined)
    assert.deepEqual(cross.decisionIds, ['dec-x', 'dec-y'])
    assert.equal(cross.coreSummary, '跨源概览')
    assert.equal(cross.sourceChain, undefined)
    assert.equal(cross.downstreamChatId, undefined)
    assert.equal(cross.downstreamBotName, undefined)
    assert.equal(cross.question?.decisions[0]?.decisionId, 'dec-x')
    assert.equal(cross.question?.decisions[1]?.decisionId, 'dec-y')
    assert.deepEqual(body.storedDecisions, [])

    const submit = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['dec-a', 'dec-b'],
      answers: [
        { questionIndex: 0, optionIndexes: [0] },
        { questionIndex: 1, optionIndexes: [1] },
      ],
    })
    assert.equal(submit.status, 200)
    const submitted = submit.json() as { ok: boolean; decisionId?: string | null; decisionIds?: string[] }
    assert.equal(submitted.ok, true)
    assert.equal(submitted.decisionId ?? null, null)
    assert.deepEqual(submitted.decisionIds, ['dec-a', 'dec-b'])
    const sent = target.agentSends[0]!.text
    assert.match(sent, /decisionIds: dec-a,dec-b/)
    assert.ok(sent.includes('- Q1：是否灰度？ [dec-a]'))
    assert.ok(sent.includes('- Q2：通知渠道？ [dec-b]'))
    const payload = JSON.parse(/```json\n(.+)\n```/.exec(sent)![1]!) as {
      decisionIds: string[]
      answers: { questionIndex: number; decisionId?: string }[]
    }
    assert.deepEqual(payload.decisionIds, ['dec-a', 'dec-b'])
    assert.equal(payload.answers[0]?.decisionId, 'dec-a')
    assert.equal(payload.answers[1]?.decisionId, 'dec-b')
  } finally {
    await worker.deactivate()
  }
})

test('#83 single + 2+1 mixed batch submission closes the loop through parseBatchInput, mobile-chat and prompt-hook', async () => {
  const now = Date.now()
  const make = (
    decisionId: string,
    ask: string,
    options: { label: string }[],
    over: Partial<StoredDecision> = {},
  ): StoredDecision => ({
    decisionId,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask,
    options,
    status: 'open',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  })
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      make('dec-single', '单题？', [{ label: '是' }, { label: '否' }], { createdAt: 1, updatedAt: 1 }),
      make('dec-a', '是否灰度？', [{ label: '切换' }, { label: '保持' }], { createdAt: 2, updatedAt: 2 }),
      make('dec-b', '通知渠道？', [{ label: '邮件' }, { label: '短信' }], { createdAt: 3, updatedAt: 3 }),
      make('dec-closed', '已关闭', [{ label: 'X' }], {
        status: 'resolved',
        answer: 'X',
        createdAt: 4,
        updatedAt: now,
        resolvedAt: now,
      }),
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push(
      {
        uid: 'single-item',
        number: 4,
        title: '单题卡',
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-root' },
        question: {
          text: '请确认',
          decisions: [{ question: '单题？', options: [{ label: '是' }, { label: '否' }] }],
        },
      },
      {
        uid: 'multi-item',
        number: 5,
        title: '合并卡',
        status: 'needs_you',
        version: 2,
        chat: { id: 'chat-root' },
        question: {
          text: '请逐题确认',
          decisions: [
            { question: '是否灰度？', options: [{ label: '切换' }, { label: '保持' }] },
            { question: '通知渠道？', options: [{ label: '邮件' }, { label: '短信' }] },
          ],
        },
      },
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const payload = {
      clientRequestId: 'batch-83',
      entries: [
        {
          itemNumber: 4,
          itemVersion: 1,
          decisionId: 'dec-single',
          answers: [{ questionIndex: 0, optionIndexes: [0] }],
        },
        {
          itemNumber: 5,
          itemVersion: 2,
          decisionIds: ['dec-a', 'dec-b', 'dec-closed'],
          answers: [
            { questionIndex: 0, optionIndexes: [1] },
            { questionIndex: 1, optionIndexes: [0] },
          ],
        },
      ],
    }
    const parsed = parseBatchInput('chat-root', payload)
    assert.equal(parsed.ok, true)
    if (parsed.ok) {
      assert.deepEqual(parsed.value.entries[1]?.decisionIds, ['dec-a', 'dec-b', 'dec-closed'])
    }

    const response = await postJson(port, '/api/chat/chat-root/decision', payload)
    assert.equal(response.status, 200)
    const body = response.json() as { ok: boolean; sent: number; requestId?: string | null }
    assert.equal(body.ok, true)
    assert.equal(body.sent, 2)
    assert.equal(target.agentSends.length, 1)
    const sent = target.agentSends[0]!.text
    assert.ok(sent.startsWith(`${OWNER_ANSWER_MARKER}\nbatchCount: 2\nmode: batch\n`))
    assert.ok(sent.includes('[1/2]\nitemNumber: 4\nitemVersion: 1\ndecisionId: dec-single\n'))
    assert.ok(sent.includes('[2/2]\nitemNumber: 5\nitemVersion: 2\ndecisionIds: dec-a,dec-b\n'))
    assert.ok(sent.includes('- Q1：是否灰度？ [dec-a]'))
    assert.ok(sent.includes('- Q2：通知渠道？ [dec-b]'))
    assert.ok(sent.includes('已提前关闭（无需重复结算）：dec-closed'))
    const rendered = JSON.parse(/```json\n(.+)\n```/.exec(sent)![1]!) as {
      mode: string
      batchCount: number
      entries: {
        decisionId?: string
        decisionIds?: string[]
        skippedClosedDecisionIds?: string[]
        answers: { questionIndex: number; decisionId?: string }[]
      }[]
    }
    assert.equal(rendered.mode, 'batch')
    assert.equal(rendered.batchCount, 2)
    assert.equal(rendered.entries[0]?.decisionId, 'dec-single')
    assert.equal(rendered.entries[0]?.decisionIds, undefined)
    assert.deepEqual(rendered.entries[1]?.decisionIds, ['dec-a', 'dec-b'])
    assert.deepEqual(rendered.entries[1]?.skippedClosedDecisionIds, ['dec-closed'])
    assert.deepEqual(rendered.entries[1]?.answers.map((answer) => answer.decisionId), ['dec-a', 'dec-b'])

    const promptWithoutProtocol = sent.split(OWNER_ANSWER_PROTOCOL_MARKER)[0]!.trimEnd()
    assert.equal(detectOwnerAnswerPrompt(promptWithoutProtocol), 'batch')
    const hook = decidePromptHook(
      { agent: 'pi', terminalId: 'term-test', prompt: promptWithoutProtocol, inputKind: 'driving' },
      { enabled: true, orchestratorBot: 'Orch', orchestratorChatIds: ['chat-root'], chainChatIds: ['chat-pm'] },
    )
    assert.equal(hook.action, 'inject')
    if (hook.action === 'inject') {
      assert.equal(hook.kind, 'owner-answer')
      assert.ok(hook.prompt.includes(OWNER_ANSWER_PROTOCOL_MARKER))
      assert.match(hook.prompt, /skippedClosedDecisionIds/)
    }
  } finally {
    await worker.deactivate()
  }
})

test('R1 multi-decision HTTP validation rejects forged per-answer decisionId, missing subset and incomplete sub-question answers', async () => {
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      openDecision({ decisionId: 'dec-a', ask: '题A', options: [{ label: 'A1' }, { label: 'A2' }], multi: false }),
      openDecision({ decisionId: 'dec-b', ask: '题B', options: [{ label: 'B1' }, { label: 'B2' }], multi: false }),
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({
        uid: 'multi-r1',
        number: 5,
        title: '两题卡',
        version: 2,
        chat: { id: 'chat-root' },
        question: {
          text: '请逐题确认',
          decisions: [
            { question: '题A', options: [{ label: 'A1' }, { label: 'A2' }] },
            { question: '题B', options: [{ label: 'B1' }, { label: 'B2' }] },
          ],
        },
      }),
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })

    const forged = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['dec-a', 'dec-b'],
      answers: [
        { questionIndex: 0, optionIndexes: [0], decisionId: 'forged' },
        { questionIndex: 1, optionIndexes: [0], decisionId: 'dec-b' },
      ],
    })
    assert.equal(forged.status, 400)
    assert.equal((forged.json() as { error: string }).error, 'invalid_answers')

    const wrongSlot = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['dec-a', 'dec-b'],
      answers: [
        { questionIndex: 0, optionIndexes: [0], decisionId: 'dec-b' },
        { questionIndex: 1, optionIndexes: [0], decisionId: 'dec-a' },
      ],
    })
    assert.equal(wrongSlot.status, 409)
    assert.equal((wrongSlot.json() as { error: string }).error, 'decision_mismatch')

    const missingSubset = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['dec-a'],
      answers: [
        { questionIndex: 0, optionIndexes: [0] },
        { questionIndex: 1, optionIndexes: [0] },
      ],
    })
    assert.equal(missingSubset.status, 409)
    assert.equal((missingSubset.json() as { error: string }).error, 'decision_mismatch')

    const incomplete = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['dec-a', 'dec-b'],
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(incomplete.status, 400)
    const incompleteBody = incomplete.json() as { error: string; message?: string }
    assert.equal(incompleteBody.error, 'invalid_answers')
    assert.match(incompleteBody.message ?? '', /请先完成全部待拍板子题再提交/)

    const batchMissing = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        {
          itemNumber: 5,
          itemVersion: 2,
          decisionIds: ['dec-a'],
          answers: [
            { questionIndex: 0, optionIndexes: [0] },
            { questionIndex: 1, optionIndexes: [0] },
          ],
        },
      ],
    })
    assert.equal(batchMissing.status, 409)
    const batchMissingBody = batchMissing.json() as {
      error: string
      conflicts?: { code?: string; message?: string }[]
    }
    assert.equal(batchMissingBody.error, 'batch_conflict')
    assert.equal(batchMissingBody.conflicts?.[0]?.code, 'invalid_entry')

    const batchIncomplete = await postJson(port, '/api/chat/chat-root/decision', {
      entries: [
        {
          itemNumber: 5,
          itemVersion: 2,
          decisionIds: ['dec-a', 'dec-b'],
          answers: [{ questionIndex: 0, optionIndexes: [0] }],
        },
      ],
    })
    assert.equal(batchIncomplete.status, 409)
    const batchIncompleteBody = batchIncomplete.json() as {
      error: string
      conflicts?: { code?: string; message?: string }[]
    }
    assert.equal(batchIncompleteBody.error, 'batch_conflict')
    assert.equal(batchIncompleteBody.conflicts?.[0]?.code, 'invalid_entry')
    assert.match(batchIncompleteBody.conflicts?.[0]?.message ?? '', /请先完成全部待拍板子题再提交/)
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('R2 #83 HTTP pure item-only submit against 3 bound open decisions rejects without decision ids', async () => {
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      openDecision({ decisionId: 'dec-a', ask: '题A', options: [{ label: 'A1' }, { label: 'A2' }], multi: false, createdAt: 1 }),
      openDecision({ decisionId: 'dec-b', ask: '题B', options: [{ label: 'B1' }, { label: 'B2' }], multi: false, createdAt: 2 }),
      openDecision({ decisionId: 'dec-c', ask: '题C', options: [{ label: 'C1' }, { label: 'C2' }], multi: false, createdAt: 3 }),
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({
        uid: 'multi-three-http',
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
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const payload = {
      itemNumber: 5,
      itemVersion: 2,
      answers: [
        { questionIndex: 0, optionIndexes: [0] },
        { questionIndex: 1, optionIndexes: [0] },
        { questionIndex: 2, optionIndexes: [0] },
      ],
    }
    const single = await postJson(port, '/api/chat/chat-root/decision', payload)
    assert.equal(single.status, 409)
    const singleBody = single.json() as { error: string; message?: string }
    assert.equal(singleBody.error, 'decision_mismatch')
    assert.equal(singleBody.message, '该待确认项绑定多条决策，请刷新后重新提交')

    const batch = await postJson(port, '/api/chat/chat-root/decision', { entries: [payload] })
    assert.equal(batch.status, 409)
    const batchBody = batch.json() as {
      error: string
      conflicts?: { code?: string; message?: string }[]
    }
    assert.equal(batchBody.error, 'batch_conflict')
    assert.equal(batchBody.conflicts?.[0]?.code, 'invalid_entry')
    assert.equal(batchBody.conflicts?.[0]?.message, '该待确认项绑定多条决策，请刷新后重新提交')
    assert.equal(target.agentSends.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('R2 #83 HTTP same-prompt swap/early-close rejection, single-slot coverage and Pass 2 acceptance', async () => {
  const identicalOptions = [{ label: '合并' }, { label: '先观察' }]
  const now = Date.now()
  const { worker, target, port } = await mountChatRuntime({
    decisions: [
      openDecision({ decisionId: 'd-swap-0', ask: '相同子题？', options: identicalOptions, multi: false, createdAt: 1 }),
      openDecision({ decisionId: 'd-swap-1', ask: '相同子题？', options: identicalOptions, multi: false, createdAt: 2 }),
      openDecision({
        decisionId: 'd-closed',
        ask: '相同子题？',
        options: identicalOptions,
        multi: false,
        status: 'resolved',
        answer: '合并',
        createdAt: 3,
        updatedAt: now,
        resolvedAt: now,
      }),
      openDecision({ decisionId: 'd-open', ask: '相同子题？', options: identicalOptions, multi: false, createdAt: 4 }),
      openDecision({ decisionId: 'd-pass2', ask: '部署策略？', options: [{ label: '蓝绿' }, { label: '滚动' }], multi: false, createdAt: 5 }),
      openDecision({ decisionId: 'd-closed-2', ask: '题A？', options: [{ label: 'A1' }, { label: 'A2' }], multi: false, status: 'resolved', answer: 'A1', createdAt: 6, updatedAt: now, resolvedAt: now }),
      openDecision({ decisionId: 'd-open-2', ask: '题B？', options: [{ label: 'B1' }, { label: 'B2' }], multi: false, createdAt: 7 }),
    ],
  })
  try {
    target.itemsByBot['bot-orch']!.push(
      needsYouItem({
        uid: 'identical-swap',
        number: 5,
        version: 2,
        title: '相同子题卡',
        question: {
          text: '请逐题确认',
          decisions: [
            { question: '相同子题？', options: identicalOptions },
            { question: '相同子题？', options: identicalOptions },
          ],
        },
      }),
      needsYouItem({
        uid: 'identical-early',
        number: 6,
        version: 2,
        title: '早关相同子题卡',
        question: {
          text: '请逐题确认',
          decisions: [
            { question: '相同子题？', options: identicalOptions },
            { question: '相同子题？', options: identicalOptions },
          ],
        },
      }),
      needsYouItem({
        uid: 'pass2',
        number: 7,
        version: 2,
        title: 'Pass2 卡',
        question: {
          text: '请确认',
          decisions: [{ question: '部署策略？', options: [{ label: '立即' }, { label: '暂缓' }] }],
        },
      }),
      needsYouItem({
        uid: 'one-open-slot',
        number: 8,
        version: 2,
        title: '单槽位卡',
        question: {
          text: '请逐题确认',
          decisions: [
            { question: '题A？', options: [{ label: 'A1' }, { label: 'A2' }] },
            { question: '题B？', options: [{ label: 'B1' }, { label: 'B2' }] },
          ],
        },
      }),
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })

    // P1-3 A: forged swapped per-answer ids on identical prompt/options.
    const swapPayload = {
      itemNumber: 5,
      itemVersion: 2,
      decisionIds: ['d-swap-0', 'd-swap-1'],
      answers: [
        { questionIndex: 0, optionIndexes: [0], decisionId: 'd-swap-1' },
        { questionIndex: 1, optionIndexes: [1], decisionId: 'd-swap-0' },
      ],
    }
    const swapped = await postJson(port, '/api/chat/chat-root/decision', swapPayload)
    assert.equal(swapped.status, 409)
    assert.equal((swapped.json() as { error: string }).error, 'decision_mismatch')
    const swappedBatch = await postJson(port, '/api/chat/chat-root/decision', { entries: [swapPayload] })
    assert.equal(swappedBatch.status, 409)
    const swappedBatchBody = swappedBatch.json() as { error: string; conflicts?: { code?: string }[] }
    assert.equal(swappedBatchBody.error, 'batch_conflict')
    assert.equal(swappedBatchBody.conflicts?.[0]?.code, 'invalid_entry')

    // P1-3 B: identical prompt with early-closed decision and no per-answer decisionId must fail closed.
    const earlyPayload = {
      itemNumber: 6,
      itemVersion: 2,
      decisionIds: ['d-closed', 'd-open'],
      answers: [{ questionIndex: 1, optionIndexes: [0] }],
    }
    const early = await postJson(port, '/api/chat/chat-root/decision', earlyPayload)
    assert.equal(early.status, 409)
    const earlyBody = early.json() as { error: string; message?: string }
    assert.equal(earlyBody.error, 'decision_mismatch')
    assert.match(earlyBody.message ?? '', /刷新后按最新题目逐题作答/)
    const earlyBatch = await postJson(port, '/api/chat/chat-root/decision', { entries: [earlyPayload] })
    assert.equal(earlyBatch.status, 409)
    const earlyBatchBody = earlyBatch.json() as {
      error: string
      conflicts?: { code?: string; message?: string }[]
    }
    assert.equal(earlyBatchBody.error, 'batch_conflict')
    assert.equal(earlyBatchBody.conflicts?.[0]?.code, 'invalid_entry')
    assert.match(earlyBatchBody.conflicts?.[0]?.message ?? '', /刷新后按最新题目逐题作答/)

    // P1-2: only the closed slot answered while one open bound slot remains.
    const oneSlotPayload = {
      itemNumber: 8,
      itemVersion: 2,
      decisionIds: ['d-closed-2', 'd-open-2'],
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    }
    const oneSlot = await postJson(port, '/api/chat/chat-root/decision', oneSlotPayload)
    assert.equal(oneSlot.status, 400)
    const oneSlotBody = oneSlot.json() as { error: string; message?: string }
    assert.equal(oneSlotBody.error, 'invalid_answers')
    assert.match(oneSlotBody.message ?? '', /请先完成全部待拍板子题再提交/)
    const oneSlotSingleId = await postJson(port, '/api/chat/chat-root/decision', {
      itemNumber: 8,
      itemVersion: 2,
      decisionId: 'd-open-2',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    })
    assert.equal(oneSlotSingleId.status, 400)
    assert.equal((oneSlotSingleId.json() as { error: string }).error, 'invalid_answers')
    const oneSlotBatch = await postJson(port, '/api/chat/chat-root/decision', { entries: [oneSlotPayload] })
    assert.equal(oneSlotBatch.status, 409)
    const oneSlotBatchBody = oneSlotBatch.json() as { error: string; conflicts?: { code?: string }[] }
    assert.equal(oneSlotBatchBody.error, 'batch_conflict')
    assert.equal(oneSlotBatchBody.conflicts?.[0]?.code, 'invalid_entry')
    assert.equal(target.agentSends.length, 0)

    // P1-4: Pass 2 bound decision (same prompt, different option labels) accepts UI per-answer decisionId.
    const pass2Payload = {
      itemNumber: 7,
      itemVersion: 2,
      decisionIds: ['d-pass2'],
      answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'd-pass2' }],
    }
    const pass2 = await postJson(port, '/api/chat/chat-root/decision', pass2Payload)
    assert.equal(pass2.status, 200)
    assert.equal(target.agentSends.length, 1)
    const pass2Text = target.agentSends[0]!.text
    assert.match(pass2Text, /decisionId: d-pass2/)
    assert.equal(pass2Text.includes('Q1：部署策略？ [d-pass2]'), false)
    const pass2PayloadJson = JSON.parse(/```json\n(.+)\n```/.exec(pass2Text)![1]!) as {
      decisionId: string
      answers: { questionIndex: number; optionIndexes: number[]; decisionId?: string }[]
    }
    assert.equal(pass2PayloadJson.decisionId, 'd-pass2')
    assert.deepEqual(pass2PayloadJson.answers, [{ questionIndex: 0, optionIndexes: [0] }])

    const pass2Batch = await postJson(port, '/api/chat/chat-root/decision', { entries: [pass2Payload] })
    assert.equal(pass2Batch.status, 200)
    assert.equal(target.agentSends.length, 2)
  } finally {
    await worker.deactivate()
  }
})
