import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mockHost, mountWorker, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { createWorkerRuntime, parseImageAvatarDataUrl, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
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

type ChatState = {
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  worktrees: RawWorktree[]
  workers: unknown[]
  workerDetails: Record<string, unknown>
  bindings: unknown[]
  handoffs: HandoffInput[]
  agentReadEntries: unknown[]
  agentReadLimited: boolean
  agentReadState: string | null
  agentReadOk: boolean
  agentReadError: string
  agentReadCalls: { chatId: string; limit: number }[]
  agentSends: { chatId: string; text: string }[]
  sendGate: { promise: Promise<void>; hit: () => void } | null
  sendGateHit: (() => void) | null
  sendResult: { ok: boolean; requestId?: string | null; delivery?: string | null; error?: string }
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
    agentSends: [],
    sendGate: null,
    sendGateHit: null,
    sendResult: { ok: true, requestId: 'req-send', delivery: 'admitted_queued' },
  }
}

function fakeCli(target: ChatState): OrcaCli {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  return {
    async botList() {
      return clone(target.bots)
    },
    async repoList() {
      return []
    },
    async botChats(botId) {
      return clone(target.chatsByBot[botId] ?? [])
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    closeChatsSupported() {
      return true
    },
    async botItems(botId) {
      return clone(target.itemsByBot[botId] ?? [])
    },
    async botWork() {
      return []
    },
    async worktreePs() {
      return clone(target.worktrees)
    },
    async orchestrationInbox() {
      return []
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
    async agentRead(chatId, limit = 50) {
      target.agentReadCalls.push({ chatId, limit })
      return {
        ok: target.agentReadOk,
        entries: target.agentReadOk ? clone(target.agentReadEntries) : [],
        limited: target.agentReadLimited,
        state: target.agentReadState,
        ...(target.agentReadOk ? {} : { error: target.agentReadError }),
      }
    },
    async agentSend(chatId, text) {
      if (target.sendGate) {
        const gate = target.sendGate
        target.sendGate = null
        gate.hit()
        await gate.promise
      }
      target.agentSends.push({ chatId, text })
      return { ...target.sendResult }
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path) {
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
    async sendHandoff(input) {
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
      return new Set()
    },
    probeFailures() {
      return { workerList: false, inbox: false, worktreePs: false }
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
  if (cachedStorageKey) return cachedStorageKey
  const target = state()
  const root = mkdtempSync(join(tmpdir(), 'task-flow-mobile-chat-key-'))
  const host = mockHost({ settings: { orchestratorBot: 'Orch' } })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: fakeCli(target),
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
    await waitUntil(() => worker.host.callsOf('statusBar.update').length >= 2, 'key discovery startup')
    await worker.request('taskflow.createTodo', { title: 'seed' })
    const key = Object.keys(worker.host.data().storage)[0]
    if (!key) throw new Error('runtime persisted no storage key')
    cachedStorageKey = key
    return key
  } finally {
    await worker.deactivate()
  }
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
            issueLinks: [],
          },
        },
      })
    : mockHost({ settings })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: fakeCli(target),
        now: () => Date.now(),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: root },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {
          en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
        } as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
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

test('decision GET/POST validates versions and options, sends the deterministic owner-answer and polls to leave needs-you', async () => {
  const { worker, target, port } = await mountChatRuntime()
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
      status: { active: boolean }
      entries: { kind: string; text?: string; label?: string }[]
    }
    assert.equal(body.dispatchId, 'ctx_pm')
    assert.equal(body.ownerChatId, 'chat-pm')
    assert.equal(body.ownerBotName, 'PM')
    assert.equal(body.status.active, true)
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
    ask: '选择范围',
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
            title: 'CLI 形状',
            rows: [{ kind: 'message', role: 'assistant', text: '来自 rows' }],
            nextCursor: 'cursor-2',
            state: 'working',
          },
        }),
      }
    },
  })
  try {
    await defaultPath.worker.request('taskflow.getSnapshot', { refresh: true })
    const response = await request(defaultPath.port, '/api/worker/ctx_pm/transcript?limit=7')
    assert.equal(response.status, 200)
    const body = response.json() as { entries: { text?: string }[]; truncated: boolean }
    assert.equal(body.entries[0]?.text, '来自 rows')
    assert.equal(body.truncated, true, 'nextCursor 存在视为还有更多，置 truncated')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.args.includes('--full'), false, '不得请求 --full 全量输出')
    assert.deepEqual(calls[0]!.args.slice(0, 2), ['orchestration', 'worker-read'])
    assert.ok(calls[0]!.args.includes('--limit'))
  } finally {
    await defaultPath.worker.deactivate()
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
