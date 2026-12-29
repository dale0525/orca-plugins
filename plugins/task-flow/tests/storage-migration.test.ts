import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { mockHost, mountWorker, type MockHost, type TestWorker } from 'orca/testing'
import workerActivate, { deactivate as workerDeactivate } from '../src/worker.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import type { OrcaCli } from '../src/orca-cli.ts'
import type { Snapshot, StoredBinding, StoredDecision } from '../src/protocol.ts'
import {
  LEGACY_STORAGE_KEY,
  MAX_CLOSED_STORED_DECISIONS,
  MAX_STORED_BINDINGS,
  MAX_STORED_BINDINGS_BYTES,
  SOFT_STORED_BINDINGS_BYTES,
  MAX_STORED_DECISIONS_BYTES,
  STORAGE_SHARD_KEYS,
  createWorkerRuntime,
  sanitizeBindings,
  sanitizeDecisions,
  sanitizeSnapshotForLan,
  trimBindings,
  trimDecisions,
  type RuntimeDeps,
  type WorkerRuntime,
} from '../src/runtime.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'task-flow-storage-migration-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))

function emptyCli(): OrcaCli {
  return {
    async botList() {
      return []
    },
    async repoList() {
      return []
    },
    async botChats() {
      return []
    },
    async botItems() {
      return []
    },
    async botWork() {
      return []
    },
    async worktreePs() {
      return []
    },
    async orchestrationInbox() {
      return []
    },
    async openEditor() {
      return true
    },
    async orchestrationWorkerList() {
      return []
    },
    async orchestrationWorkerShow() {
      return null
    },
    async agentList() {
      return []
    },
    async agentRead() {
      return { ok: true, entries: [], limited: false, state: null }
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path: string) {
      return {
        path,
        isRepo: true,
        branch: 'main',
        hasUpstream: true,
        aheadCount: 0,
        isDirty: false,
        changedFiles: [],
      }
    },
    async readBindings() {
      return []
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    closeChatsSupported() {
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

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function settle(worker: TestWorker): Promise<void> {
  await waitUntil(
    () => worker.host.callsOf('statusBar.update').length >= 2,
    'initial startup refresh',
  )
}

type StorageHookResult = unknown
type StorageHooks = {
  setLog?: string[]
  deleteLog?: string[]
  getLog?: string[]
  events?: string[]
  beforeSet?: (key: string, value: unknown) => unknown | Promise<unknown>
  beforeGet?: (key: string) => StorageHookResult | Promise<StorageHookResult>
  beforeDelete?: (key: string) => StorageHookResult | Promise<StorageHookResult>
}

const replaceStorageResult = (outcome: unknown): { replaced: boolean; value?: unknown } => {
  if (outcome && typeof outcome === 'object' && 'replace' in outcome) {
    return { replaced: true, value: (outcome as { replace?: unknown }).replace }
  }
  return { replaced: false }
}

async function mountRuntime(options: {
  storage?: Record<string, unknown>
  hooks?: StorageHooks
  now?: () => number
  cli?: OrcaCli
  deps?: Partial<RuntimeDeps>
  settings?: Record<string, unknown>
} = {}): Promise<{
  worker: TestWorker
  runtime: () => WorkerRuntime | null
  host: MockHost
  hooks: StorageHooks
}> {
  const hooks = options.hooks ?? {}
  const host = mockHost({
    settings: { orchestratorBot: 'Orch', ...(options.settings ?? {}) },
    ...(options.storage ? { storage: options.storage as never } : {}),
  })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      const wrappedStorage = {
        get: async (key: string) => {
          hooks.getLog?.push(key)
          if (hooks.beforeGet) {
            const outcome = await hooks.beforeGet(key)
            const replaced = replaceStorageResult(outcome)
            if (replaced.replaced) return replaced.value as never
          }
          return orca.storage.get(key)
        },
        set: async (key: string, value: unknown) => {
          hooks.setLog?.push(key)
          hooks.events?.push(`set:${key}`)
          if (hooks.beforeSet) {
            const outcome = await hooks.beforeSet(key, value)
            if (outcome && typeof outcome === 'object' && 'ok' in (outcome as object)) {
              return outcome as never
            }
          }
          await orca.storage.set(key, value as never)
        },
        delete: async (key: string) => {
          hooks.deleteLog?.push(key)
          hooks.events?.push(`delete:${key}`)
          if (hooks.beforeDelete) {
            const outcome = await hooks.beforeDelete(key)
            const replaced = replaceStorageResult(outcome)
            if (replaced.replaced) return replaced.value as never
          }
          return orca.storage.delete(key)
        },
        keys: () => orca.storage.keys(),
        onDidChange: (handler: (change: { key: string }) => void) => orca.storage.onDidChange(handler),
      }
      const proxy = new Proxy({} as OrcaWorkerApi, {
        get(_target, property) {
          if (property === 'storage') return wrappedStorage
          const value = Reflect.get(orca, property)
          return typeof value === 'function' ? value.bind(orca) : value
        },
      })
      runtime = createWorkerRuntime(proxy as OrcaWorkerApi, {
        cli: options.cli ?? emptyCli(),
        now: options.now ?? (() => Date.now()),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: ROOT },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {} as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
        ...(options.deps ?? {}),
      } satisfies RuntimeDeps)
    },
    deactivate: async () => {
      await runtime?.dispose()
    },
  }
  const worker = await mountWorker(module, { host })
  return { worker, runtime: () => runtime, host, hooks }
}

async function waitForRuntimeMcpUrl(runtime: () => WorkerRuntime | null): Promise<string> {
  let url: string | null = null
  await waitUntil(() => {
    url = runtime()?.mcpUrl ?? null
    return url !== null
  }, 'runtime MCP url')
  return url!
}

async function mcpCall(url: string, name: string, args: unknown): Promise<{
  isError?: boolean
  result: { ok: boolean; [key: string]: unknown }
}> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const payload = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] }
  }
  return {
    ...(payload.result.isError ? { isError: true } : {}),
    result: JSON.parse(payload.result.content[0]!.text) as { ok: boolean; [key: string]: unknown },
  }
}

function legacyPayload(): Record<string, unknown> {
  const at = Date.now() - 60_000
  const cardNote = (letter: string): string => letter.repeat(72 * 1024)
  const openDecisions = Array.from({ length: 20 }, (_, index) => ({
    decisionId: `dec-legacy-open-${index}`,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: `保留开放决策 ${index}`,
    options: [{ label: '好' }],
    context: `O${index}`.padEnd(1000, 'o'),
    status: 'open',
    createdAt: at + 4 + index,
    updatedAt: at + 4 + index,
  }))
  return {
    cards: {
      'card-legacy': {
        cleanup: { state: 'idle', updatedAt: at + 1000 },
        preservedNote: cardNote('A'),
      },
      'card-second': {
        cleanup: { state: 'idle', updatedAt: at + 1001 },
        preservedNote: cardNote('B'),
      },
      'card-third': {
        cleanup: { state: 'idle', updatedAt: at + 1002 },
        preservedNote: cardNote('C'),
      },
    },
    todos: [
      { id: 'todo-1', title: '保留待办', description: '迁移后仍在', createdAt: at + 1, updatedAt: at + 2 },
    ],
    watchdog: { 'alert-1': { signature: 'sig', kind: 'orphan', attempts: 0 } },
    bindings: Array.from({ length: 12 }, (_, index) => ({
      sessionId: `chat-root-${index}`,
      targetChatId: `chat-pm-${index}`,
      targetBot: 'PM',
      subject: `S${index}`.padEnd(320, 'x'),
      status: 'active',
      updatedAt: at + 10 + index,
    })),
    decisions: [
      ...openDecisions,
      {
        decisionId: 'dec-legacy-resolved-1',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '保留这条已解决决策一',
        options: [{ label: '采用' }, { label: '不采用' }],
        context: 'R'.repeat(1000),
        status: 'resolved',
        answer: '采用方案 A',
        resolvedAt: at + 6,
        createdAt: at + 5,
        updatedAt: at + 6,
      },
      {
        decisionId: 'dec-legacy-resolved-2',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '保留这条已解决决策二',
        options: [{ label: '继续' }],
        context: 'Q'.repeat(900),
        status: 'resolved',
        answer: '按计划继续',
        resolvedAt: at + 8,
        createdAt: at + 7,
        updatedAt: at + 8,
      },
      {
        decisionId: 'dec-legacy-dismissed',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '保留这条已作废决策',
        options: [{ label: '好' }],
        status: 'dismissed',
        dismissReason: '被新消息替代',
        dismissedAt: at + 9,
        dismissNotified: true,
        createdAt: at + 9,
        updatedAt: at + 9,
      },
    ],
    discoveredEdges: Array.from({ length: 60 }, (_, index) => ({
      parent: `chat-parent-${index}`,
      child: `chat-child-${index}`,
      updatedAt: at + 100 + index,
      source: 'inbox',
    })),
    onboardingOpened: true,
  }
}

test('v0.15.0 first-upgrade migration writes all shards losslessly, then meta.v2, then deletes only the legacy key', async () => {
  const legacy = legacyPayload()
  const legacyBytes = Buffer.byteLength(JSON.stringify(legacy), 'utf8')
  assert.ok(legacyBytes > 250 * 1024, `legacy payload is near the 256KB cap (${legacyBytes} bytes)`)
  assert.ok(legacyBytes < 256 * 1024, `legacy payload must fit the old cap (${legacyBytes} bytes)`)
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage: { [LEGACY_STORAGE_KEY]: legacy },
    hooks: { events },
  })
  try {
    await settle(worker)
    const storage = host.data().storage as Record<string, unknown>
    assert.equal(LEGACY_STORAGE_KEY in storage, false, 'legacy single key is deleted after all shards land')
    const meta = storage[STORAGE_SHARD_KEYS.meta] as {
      schemaVersion?: number
      onboardingOpened?: boolean
      migratedFromLegacyAt?: number
    }
    assert.equal(meta?.schemaVersion, 2)
    assert.equal(meta?.onboardingOpened, true)
    assert.equal(typeof meta?.migratedFromLegacyAt, 'number')

    // Write order: every data shard lands before meta.v2, and legacy delete is last.
    const expectedData = ['cards', 'bindings', 'edges', 'watchdog', 'decisions'].map(
      (name) => `set:${STORAGE_SHARD_KEYS[name as keyof typeof STORAGE_SHARD_KEYS]}`,
    )
    const metaEvent = `set:${STORAGE_SHARD_KEYS.meta}`
    const deleteEvent = `delete:${LEGACY_STORAGE_KEY}`
    const dataEvents = events.filter((event) => event.startsWith('set:') && event !== metaEvent)
    assert.deepEqual([...dataEvents].sort(), [...expectedData].sort(), 'exactly the five data shards are written')
    const metaIndex = events.indexOf(metaEvent)
    const deleteIndex = events.indexOf(deleteEvent)
    assert.ok(metaIndex > Math.max(...expectedData.map((event) => events.indexOf(event))))
    assert.ok(deleteIndex > metaIndex, 'legacy key is deleted only after meta.v2 commits')
    for (const event of expectedData) {
      assert.ok(Buffer.byteLength(JSON.stringify(storage[event.slice('set:'.length)]), 'utf8') < 256 * 1024)
    }

    const cardsShard = storage[STORAGE_SHARD_KEYS.cards] as {
      cards: Record<string, { preservedNote?: string }>
      todos: { id: string }[]
    }
    assert.equal(cardsShard.cards['card-legacy']?.preservedNote, 'A'.repeat(72 * 1024))
    assert.equal(cardsShard.cards['card-second']?.preservedNote, 'B'.repeat(72 * 1024))
    assert.equal(cardsShard.cards['card-third']?.preservedNote, 'C'.repeat(72 * 1024))
    assert.equal(cardsShard.todos[0]?.id, 'todo-1')
    assert.equal((storage[STORAGE_SHARD_KEYS.bindings] as unknown[]).length, 12)
    assert.equal((storage[STORAGE_SHARD_KEYS.edges] as unknown[]).length, 60)
    assert.equal((storage[STORAGE_SHARD_KEYS.watchdog] as Record<string, unknown>)['alert-1'] != null, true)

    const migratedDecisions = storage[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
    assert.equal(migratedDecisions.length, 23)
    for (let index = 0; index < 20; index += 1) {
      const open = migratedDecisions.find((decision) => decision.decisionId === `dec-legacy-open-${index}`)
      assert.equal(open?.status, 'open')
      assert.equal(open?.ask, `保留开放决策 ${index}`)
      assert.equal(open?.context, `O${index}`.padEnd(1000, 'o'))
      assert.deepEqual(open?.options, [{ label: '好' }])
      assert.equal(open?.sessionId, 'chat-root')
      assert.equal(open?.targetChatId, 'chat-pm')
      assert.equal(open?.targetBot, 'PM')
    }
    const resolvedOne = migratedDecisions.find((decision) => decision.decisionId === 'dec-legacy-resolved-1')
    assert.equal(resolvedOne?.status, 'resolved')
    assert.equal(resolvedOne?.answer, '采用方案 A')
    assert.equal(resolvedOne?.context, 'R'.repeat(1000))
    assert.equal(typeof resolvedOne?.resolvedAt, 'number')
    assert.equal(resolvedOne?.ask, '保留这条已解决决策一')
    const resolvedTwo = migratedDecisions.find((decision) => decision.decisionId === 'dec-legacy-resolved-2')
    assert.equal(resolvedTwo?.status, 'resolved')
    assert.equal(resolvedTwo?.answer, '按计划继续')
    assert.equal(resolvedTwo?.context, 'Q'.repeat(900))
    assert.equal(typeof resolvedTwo?.resolvedAt, 'number')
    assert.equal(
      migratedDecisions.find((decision) => decision.decisionId === 'dec-legacy-dismissed')?.status,
      'dismissed',
    )

    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
    assert.equal(snapshot.warnings.some((warning) => warning.includes('本地存储')), false)
  } finally {
    await worker.deactivate()
  }
})

for (const mode of ['throw', 'ok-false'] as const) {
  test(`v0.15.0 migration shard failure (${mode}) keeps legacy + in-memory state, warns persistently, then recovers`, async () => {
    let failDecisions = true
    const { worker, host } = await mountRuntime({
      storage: { [LEGACY_STORAGE_KEY]: legacyPayload() },
      hooks: {
        beforeSet: (key) => {
          if (failDecisions && key === STORAGE_SHARD_KEYS.decisions) {
            if (mode === 'throw') {
              throw new Error('write failed /Users/alice/private/db token=SECRET_VALUE')
            }
            return { ok: false }
          }
          return undefined
        },
      },
    })
    try {
      await settle(worker)
      const failedStorage = host.data().storage as Record<string, unknown>
      assert.ok(LEGACY_STORAGE_KEY in failedStorage, 'legacy key is never deleted on shard failure')
      assert.equal(STORAGE_SHARD_KEYS.meta in failedStorage, false, 'meta commit marker is withheld on failure')
      assert.equal(STORAGE_SHARD_KEYS.decisions in failedStorage, false)

      for (let round = 0; round < 2; round += 1) {
        const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as { warnings: string[] }
        const persistWarnings = snapshot.warnings.filter((warning) => warning.includes('本地存储'))
        assert.equal(persistWarnings.length, 1, `round ${round} re-injects the persist warning`)
        assert.equal(persistWarnings[0]?.includes('/Users/'), false)
        assert.equal(persistWarnings[0]?.includes('SECRET_VALUE'), false)
        assert.equal(persistWarnings[0]?.includes('分片保存未完成'), true)
      }

      // In-memory state survives the failure and is not lost while storage is degraded.
      assert.ok((await worker.request('taskflow.createTodo', { title: '失败期间的内存待办' })) != null)
      const degraded = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
        todos: { title: string }[]
      }
      assert.equal(degraded.todos.some((todo) => todo.title === '失败期间的内存待办'), true)

      failDecisions = false
      const recovered = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
        todos: { title: string }[]
      }
      assert.equal(
        recovered.warnings.some((warning) => warning.includes('本地存储')),
        false,
        'warning auto-clears once the failed shard lands',
      )
      assert.equal(recovered.todos.some((todo) => todo.title === '失败期间的内存待办'), true)
      const storage = host.data().storage as Record<string, unknown>
      assert.equal(LEGACY_STORAGE_KEY in storage, false)
      assert.equal((storage[STORAGE_SHARD_KEYS.meta] as { schemaVersion?: number })?.schemaVersion, 2)
      assert.equal((storage[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]).length, 23)
    } finally {
      await worker.deactivate()
    }
  })
}

test('v0.15.0 persist flushes only dirty shards after the initial commit', async () => {
  const setLog: string[] = []
  const { worker } = await mountRuntime({ hooks: { setLog } })
  try {
    await settle(worker)
    await worker.request('taskflow.createTodo', { title: '第一条' })
    setLog.length = 0
    await worker.request('taskflow.createTodo', { title: '第二条' })
    assert.deepEqual(setLog, [STORAGE_SHARD_KEYS.cards], 'a cards-only mutation rewrites only the cards shard')
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 dispose awaits the serialized persist chain', async () => {
  let releaseGate: () => void = () => undefined
  let hitGate: () => void = () => undefined
  const hit = new Promise<void>((resolve) => {
    hitGate = resolve
  })
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  let holdCards = false
  const { worker, runtime } = await mountRuntime({
    hooks: {
      beforeSet: async (key) => {
        if (holdCards && key === STORAGE_SHARD_KEYS.cards) {
          holdCards = false
          hitGate()
          await gate
        }
        return undefined
      },
    },
  })
  try {
    await settle(worker)
    holdCards = true
    const pendingTodo = worker.request('taskflow.createTodo', { title: '等待落盘' })
    await hit
    let disposed = false
    const disposing = (runtime()?.dispose() ?? Promise.resolve()).then(() => {
      disposed = true
    })
    await delay(20)
    assert.equal(disposed, false, 'dispose waits for the in-flight storage write')
    releaseGate()
    await pendingTodo
    await disposing
    assert.equal(disposed, true)
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 trimDecisions keeps all open decisions and trims oldest closed under 180KB + 60-row cap', () => {
  const now = 1_700_000_000_000
  const bigOpen = (index: number): StoredDecision => ({
    decisionId: `open-${index}`,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: `开放决策 ${index}`,
    options: [{ label: 'A' }],
    context: 'O'.repeat(45 * 1024),
    status: 'open',
    createdAt: index,
    updatedAt: index,
  })
  const closed = Array.from({ length: 70 }, (_, index) => ({
    decisionId: `closed-${index}`,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: `已解决 ${index}`,
    options: [{ label: 'A' }],
    context: 'C'.repeat(5 * 1024),
    status: 'resolved' as const,
    createdAt: now - 100_000 + index * 100,
    updatedAt: now - 100_000 + index * 100,
    resolvedAt: now - 100_000 + index * 100,
  }))
  const expired = [
    {
      ...closed[0]!,
      decisionId: 'expired-resolved',
      resolvedAt: now - 31 * 24 * 60 * 60_000,
      updatedAt: now - 31 * 24 * 60 * 60_000,
    },
    {
      ...closed[0]!,
      decisionId: 'expired-dismissed',
      status: 'dismissed' as const,
      dismissedAt: now - 31 * 24 * 60 * 60_000,
      updatedAt: now - 31 * 24 * 60 * 60_000,
    },
  ]
  const trimmed = trimDecisions([bigOpen(0), bigOpen(1), ...closed, ...expired], now)
  const opens = trimmed.filter((decision) => decision.status === 'open')
  assert.deepEqual(opens.map((decision) => decision.decisionId).sort(), ['open-0', 'open-1'])
  assert.equal(trimmed.some((decision) => decision.decisionId.startsWith('expired-')), false)
  const closedKept = trimmed.filter((decision) => decision.status !== 'open')
  assert.ok(closedKept.length > 0 && closedKept.length <= MAX_CLOSED_STORED_DECISIONS)
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= MAX_STORED_DECISIONS_BYTES)
  assert.equal(new Set(closedKept.map((decision) => decision.decisionId)).has('closed-69'), true, 'newest closed survive')
  assert.equal(new Set(closedKept.map((decision) => decision.decisionId)).has('closed-0'), false, 'oldest closed are trimmed first')

  const manyClosed = Array.from({ length: 75 }, (_, index) => ({
    ...closed[0]!,
    decisionId: `cap-${index}`,
    context: '',
    resolvedAt: now - 1000 + index,
    updatedAt: now - 1000 + index,
  }))
  const capped = trimDecisions(manyClosed, now)
  assert.equal(capped.length, MAX_CLOSED_STORED_DECISIONS)
  assert.equal(capped[0]?.decisionId, 'cap-74')
})

function v2Storage(cardId = 'card-v2'): Record<string, unknown> {
  const at = Date.now() - 60_000
  return {
    [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
    [STORAGE_SHARD_KEYS.cards]: {
      cards: {
        [cardId]: {
          cleanup: { state: 'idle', updatedAt: at },
          preservedNote: 'existing-v2-card',
        },
      },
      todos: [
        {
          id: 'v2-todo',
          title: 'v2 保留待办',
          createdAt: at,
          updatedAt: at,
        },
      ],
    },
    [STORAGE_SHARD_KEYS.bindings]: [],
    [STORAGE_SHARD_KEYS.edges]: [],
    [STORAGE_SHARD_KEYS.watchdog]: {},
    [STORAGE_SHARD_KEYS.decisions]: [
      {
        decisionId: 'dec-v2-open',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '保留 v2 决策',
        options: [{ label: '好' }],
        status: 'open',
        createdAt: at,
        updatedAt: at,
      },
    ],
  }
}

test('v0.15.0 v2 decisions read failure never writes/deletes, warns without raw error, then auto-retries', async () => {
  let failRead = true
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage: v2Storage(),
    hooks: {
      events,
      beforeGet: (key) => {
        if (failRead && key === STORAGE_SHARD_KEYS.decisions) {
          const error = Object.assign(new Error('/Users/alice/private token=READ_SECRET'), { code: 'ETIMEDOUT' })
          throw error
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储'))
    }, 'decisions read-failure warning')
    const failedSnapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
    const warning = failedSnapshot.warnings.find((entry) => entry.includes('本地存储')) ?? ''
    assert.match(warning, /decisions/)
    assert.match(warning, /timeout/)
    assert.equal(warning.includes('/Users/alice'), false)
    assert.equal(warning.includes('READ_SECRET'), false)
    assert.equal(warning.includes('ETIMEDOUT'), false)
    assert.deepEqual(events, [], 'a failed read blocks every write and delete')

    failRead = false
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
        cards: { id: string }[]
      }
      return (
        snapshot.warnings.every((entry) => !entry.includes('本地存储')) &&
        snapshot.todos.some((todo) => todo.id === 'v2-todo')
      )
    }, 'v2 read retry recovery')
    const recoverSnapshot = (await worker.request('taskflow.getSnapshot', {})) as {
      warnings: string[]
      todos: { id: string }[]
    }
    assert.equal(recoverSnapshot.warnings.some((entry) => entry.includes('本地存储')), false)
    assert.equal(recoverSnapshot.todos.some((todo) => todo.id === 'v2-todo'), true)
    const storage = host.data().storage as Record<string, unknown>
    assert.deepEqual(
      (storage[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]).map((decision) => decision.decisionId),
      ['dec-v2-open'],
    )
    assert.deepEqual(events, [], 'recovery from a read failure is read-only')
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 meta read failure blocks migration until retry and never leaks the raw error', async () => {
  let failRead = true
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage: { [LEGACY_STORAGE_KEY]: legacyPayload() },
    hooks: {
      events,
      beforeGet: (key) => {
        if (failRead && key === STORAGE_SHARD_KEYS.meta) {
          throw new Error('EACCES /private/taskflow token=META_SECRET')
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储'))
    }, 'meta read-failure warning')
    const warning =
      ((await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }).warnings.find((entry) =>
        entry.includes('本地存储'),
      ) ?? ''
    assert.match(warning, /meta/)
    assert.equal(warning.includes('/private/taskflow'), false)
    assert.equal(warning.includes('META_SECRET'), false)
    assert.deepEqual(events, [], 'meta read failure blocks migration writes/deletes')
    const before = host.data().storage as Record<string, unknown>
    assert.equal(STORAGE_SHARD_KEYS.meta in before, false)

    failRead = false
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
        todos: { id: string }[]
      }
      return (
        snapshot.warnings.every((entry) => !entry.includes('本地存储')) &&
        snapshot.todos.some((todo) => todo.id === 'todo-1')
      )
    }, 'meta retry then migration')
    const after = host.data().storage as Record<string, unknown>
    assert.equal(LEGACY_STORAGE_KEY in after, false)
    assert.equal((after[STORAGE_SHARD_KEYS.meta] as { schemaVersion?: number }).schemaVersion, 2)
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 legacy-key read failure blocks writes then auto-retries the lossless migration', async () => {
  let failRead = true
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage: { [LEGACY_STORAGE_KEY]: legacyPayload() },
    hooks: {
      events,
      beforeGet: (key) => {
        if (failRead && key === LEGACY_STORAGE_KEY) {
          throw new Error('ENOENT /Users/bob/legacy token=LEGACY_SECRET')
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储'))
    }, 'legacy read-failure warning')
    const warning =
      ((await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }).warnings.find((entry) =>
        entry.includes('本地存储'),
      ) ?? ''
    assert.match(warning, /legacy/)
    assert.equal(warning.includes('/Users/bob'), false)
    assert.equal(warning.includes('LEGACY_SECRET'), false)
    assert.deepEqual(events, [], 'legacy read failure never deletes or overwrites storage')

    failRead = false
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
        cards: { id: string }[]
      }
      return snapshot.warnings.every((entry) => !entry.includes('本地存储'))
    }, 'legacy retry migration recovery')
    const storage = host.data().storage as Record<string, unknown>
    assert.equal(LEGACY_STORAGE_KEY in storage, false)
    const cards = storage[STORAGE_SHARD_KEYS.cards] as { cards: Record<string, unknown> }
    assert.equal('card-legacy' in cards.cards, true)
    assert.equal((storage[STORAGE_SHARD_KEYS.meta] as { schemaVersion?: number }).schemaVersion, 2)
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 v2 read failure via {ok:false} is treated as failure, not as an empty shard', async () => {
  let failRead = true
  const events: string[] = []
  const storage = v2Storage()
  delete storage[STORAGE_SHARD_KEYS.cards]
  const { worker } = await mountRuntime({
    storage,
    hooks: {
      events,
      beforeGet: (key) => {
        if (failRead && key === STORAGE_SHARD_KEYS.cards) {
          return { replace: { ok: false, error: 'token=OK_FALSE_SECRET' } }
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储'))
    }, 'cards ok:false read warning')
    assert.deepEqual(events, [])
    failRead = false
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as { warnings: string[] }
      return snapshot.warnings.every((entry) => !entry.includes('本地存储'))
    }, 'cards read recovery')
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 a delayed first meta read blocks early panel writes and never clobbers loaded state', async () => {
  let hitRead: () => void = () => undefined
  let releaseRead: () => void = () => undefined
  const hit = new Promise<void>((resolve) => {
    hitRead = resolve
  })
  const gate = new Promise<void>((resolve) => {
    releaseRead = resolve
  })
  let firstMetaRead = true
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage: v2Storage('card-existing'),
    hooks: {
      events,
      beforeGet: async (key) => {
        if (key === STORAGE_SHARD_KEYS.meta && firstMetaRead) {
          firstMetaRead = false
          hitRead()
          await gate
        }
      },
    },
  })
  try {
    await hit
    let created = false
    const pending = worker.request('taskflow.createTodo', { title: '提前创建的待办' }).then(() => {
      created = true
    })
    await delay(20)
    assert.equal(created, false, 'an early write waits for the delayed load promise')
    assert.deepEqual(events, [], 'no write happens before the first read settles')
    releaseRead()
    await pending
    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as {
      cards: { id: string }[]
      todos: { title: string }[]
    }
    assert.equal(snapshot.todos.some((todo) => todo.id === 'v2-todo'), true)
    assert.equal(snapshot.todos.some((todo) => todo.title === '提前创建的待办'), true)
    const storage = host.data().storage as Record<string, unknown>
    const cardsShard = storage[STORAGE_SHARD_KEYS.cards] as {
      cards: Record<string, unknown>
      todos: { title: string }[]
    }
    assert.equal('card-existing' in cardsShard.cards, true)
    assert.equal(cardsShard.todos.some((todo) => todo.title === '提前创建的待办'), true)
    assert.equal((storage[STORAGE_SHARD_KEYS.meta] as { onboardingOpened?: boolean }).onboardingOpened, true)
    assert.equal(events.includes(`set:${STORAGE_SHARD_KEYS.meta}`), false, 'loaded meta is not rewritten')
  } finally {
    releaseRead()
    await worker.deactivate()
  }
})

test('v0.15.0 a deferred explicit meta write stays pending until recovery and persists onboardingOpened', async () => {
  let failMeta = true
  const storage = v2Storage('card-existing')
  storage[STORAGE_SHARD_KEYS.meta] = { schemaVersion: 2, onboardingOpened: false }
  const { worker, host } = await mountRuntime({
    storage,
    hooks: {
      beforeSet: (key) => {
        if (failMeta && key === STORAGE_SHARD_KEYS.meta) {
          throw new Error('ENOSPC /Users/meta token=META_WRITE_SECRET')
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储') && warning.includes('meta'))
    }, 'deferred meta failure warning')
    const failedWarning =
      ((await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }).warnings.find((entry) =>
        entry.includes('本地存储'),
      ) ?? ''
    assert.equal(failedWarning.includes('/Users/meta'), false)
    assert.equal(failedWarning.includes('META_WRITE_SECRET'), false)
    const storageBefore = host.data().storage as Record<string, unknown>
    assert.equal(
      (storageBefore[STORAGE_SHARD_KEYS.meta] as { onboardingOpened?: boolean }).onboardingOpened,
      false,
    )
    failMeta = false
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as { warnings: string[] }
      return snapshot.warnings.every((entry) => !entry.includes('本地存储'))
    }, 'deferred meta retry recovery')
    const storageAfter = host.data().storage as Record<string, unknown>
    assert.equal(
      (storageAfter[STORAGE_SHARD_KEYS.meta] as { onboardingOpened?: boolean }).onboardingOpened,
      true,
      'onboardingOpened survives the deferred meta retry',
    )
  } finally {
    await worker.deactivate()
  }
})

for (const mode of ['throw', 'ok-false'] as const) {
  test(`v0.15.0 legacy delete failure (${mode}) keeps cleanup pending, warns, and retries`, async () => {
    let failDelete = true
    const events: string[] = []
    const { worker, host } = await mountRuntime({
      storage: { [LEGACY_STORAGE_KEY]: legacyPayload() },
      hooks: {
        events,
        beforeDelete: (key) => {
          if (failDelete && key === LEGACY_STORAGE_KEY) {
            if (mode === 'throw') throw new Error('EACCES /Users/delete token=DELETE_SECRET')
            return { replace: { ok: false } }
          }
        },
      },
    })
    try {
      await waitUntil(async () => {
        const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
        return (
          snapshot.warnings.some((warning) => warning.includes('本地存储') && warning.includes('legacy')) &&
          STORAGE_SHARD_KEYS.meta in (host.data().storage as Record<string, unknown>)
        )
      }, 'legacy delete failure warning')
      const warning =
        ((await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }).warnings.find((entry) =>
          entry.includes('本地存储'),
        ) ?? ''
      assert.match(warning, /legacy/)
      assert.equal(warning.includes('DELETE_SECRET'), false)
      assert.equal(warning.includes('/Users/delete'), false)
      const storage = host.data().storage as Record<string, unknown>
      assert.equal(LEGACY_STORAGE_KEY in storage, true)
      const deleteEvent = events.findIndex((event) => event === `delete:${LEGACY_STORAGE_KEY}`)
      const metaEvent = events.findIndex((event) => event === `set:${STORAGE_SHARD_KEYS.meta}`)
      assert.ok(metaEvent >= 0 && deleteEvent > metaEvent, 'meta commits before delete is attempted')

      failDelete = false
      await waitUntil(async () => {
        const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as { warnings: string[] }
        return (
          !(LEGACY_STORAGE_KEY in (host.data().storage as Record<string, unknown>)) &&
          snapshot.warnings.every((entry) => !entry.includes('本地存储'))
        )
      }, 'legacy delete retry recovery')
      const recovered = host.data().storage as Record<string, unknown>
      assert.equal(LEGACY_STORAGE_KEY in recovered, false)
      assert.equal((recovered[STORAGE_SHARD_KEYS.meta] as { schemaVersion?: number }).schemaVersion, 2)
    } finally {
      await worker.deactivate()
    }
  })
}

test('v0.15.0 restart with migratedFromLegacyAt retries residual legacy cleanup without re-importing old values', async () => {
  const storage = v2Storage('card-v2-authoritative')
  storage[STORAGE_SHARD_KEYS.meta] = {
    schemaVersion: 2,
    onboardingOpened: true,
    migratedFromLegacyAt: Date.now() - 5000,
  }
  const staleLegacy = {
    cards: { 'card-stale-legacy': { cleanup: { state: 'idle', updatedAt: Date.now() - 60_000 } } },
    todos: [{ id: 'stale-todo', title: '旧值不应回来' }],
    bindings: [],
    decisions: [
      {
        decisionId: 'dec-stale-legacy',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '旧决策',
        options: [{ label: '好' }],
        status: 'open',
        createdAt: Date.now() - 60_000,
        updatedAt: Date.now() - 60_000,
      },
    ],
    discoveredEdges: [],
  }
  storage[LEGACY_STORAGE_KEY] = staleLegacy
  const events: string[] = []
  const { worker, host } = await mountRuntime({ storage, hooks: { events } })
  try {
    await settle(worker)
    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as {
      cards: { id: string }[]
      todos: { id: string }[]
    }
    assert.equal(snapshot.todos.some((todo) => todo.id === 'v2-todo'), true)
    assert.equal(snapshot.todos.some((todo) => todo.id === 'stale-todo'), false)
    const finalStorage = host.data().storage as Record<string, unknown>
    assert.equal(LEGACY_STORAGE_KEY in finalStorage, false, 'residual legacy key is cleaned up on restart')
    const decisions = finalStorage[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
    assert.deepEqual(decisions.map((decision) => decision.decisionId), ['dec-v2-open'])
    assert.equal(events.filter((event) => event.startsWith('set:')).length, 0, 'v2 data is not rewritten or re-migrated')
    assert.equal(events.some((event) => event === `delete:${LEGACY_STORAGE_KEY}`), true)
  } finally {
    await worker.deactivate()
  }
})

test('v0.15.0 LAN snapshot keeps a persistence warning even when its shard error is timeout-classified', () => {
  const rawWarning = '部分状态暂未写入本地存储（已保留内存状态，正在自动重试）：decisions 分片保存未完成（ETIMEDOUT）'
  const snapshot = {
    warnings: [rawWarning, 'orca bot list 失败：Command failed /Applications/Orca.app token=LEAK'],
    cliError: null,
  } as unknown as Snapshot
  const sanitized = sanitizeSnapshotForLan(snapshot)
  assert.equal(sanitized.warnings.length, 1, 'non-persistence diagnostic still drops; persistence warning survives')
  assert.match(sanitized.warnings[0] ?? '', /本地存储/)
  assert.match(sanitized.warnings[0] ?? '', /storage_error/)
  assert.equal(sanitized.warnings[0]?.includes('ETIMEDOUT'), false)
  assert.equal(sanitized.warnings[0]?.includes('LEAK'), false)
})

test('v0.15.0 trimDecisions terminates with pure open payloads over the 180KB budget and never drops open', () => {
  const now = Date.now()
  const open = Array.from({ length: 3 }, (_, index) => ({
    decisionId: `open-huge-${index}`,
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: `超大开放决策 ${index}`,
    options: [{ label: 'A' }],
    context: 'X'.repeat(100 * 1024),
    status: 'open' as const,
    createdAt: now - 1000 + index,
    updatedAt: now - 1000 + index,
  }))
  const trimmed = trimDecisions(open, now)
  assert.equal(trimmed.length, 3)
  assert.deepEqual(trimmed.map((decision) => decision.decisionId).sort(), open.map((decision) => decision.decisionId).sort())
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') > MAX_STORED_DECISIONS_BYTES)
})


async function mountWorkerEntry(hooks: StorageHooks): Promise<{
  worker: TestWorker
  host: MockHost
}> {
  const host = mockHost({
    settings: {
      orchestratorBot: 'Orch',
      orcaCli: '/nonexistent/orca-review-r1',
      enableMobileWeb: false,
      watchdogEnabled: false,
    },
  })
  const oldDataRoot = process.env.ORCA_USER_DATA_PATH
  const oldMcpPort = process.env.TASK_FLOW_MCP_PORT
  process.env.ORCA_USER_DATA_PATH = ROOT
  process.env.TASK_FLOW_MCP_PORT = '0'
  const module = {
    default: (orca: OrcaWorkerApi) => {
      const wrappedStorage = {
        get: async (key: string) => {
          hooks.getLog?.push(key)
          if (hooks.beforeGet) {
            const outcome = await hooks.beforeGet(key)
            const replaced = replaceStorageResult(outcome)
            if (replaced.replaced) return replaced.value as never
          }
          return orca.storage.get(key)
        },
        set: async (key: string, value: unknown) => {
          hooks.setLog?.push(key)
          if (hooks.beforeSet) {
            const outcome = await hooks.beforeSet(key, value)
            if (outcome && typeof outcome === 'object' && 'ok' in (outcome as object)) {
              return outcome as never
            }
          }
          await orca.storage.set(key, value as never)
        },
        delete: async (key: string) => {
          hooks.deleteLog?.push(key)
          if (hooks.beforeDelete) {
            const outcome = await hooks.beforeDelete(key)
            const replaced = replaceStorageResult(outcome)
            if (replaced.replaced) return replaced.value as never
          }
          return orca.storage.delete(key)
        },
        keys: () => orca.storage.keys(),
        onDidChange: (handler: (change: { key: string }) => void) => orca.storage.onDidChange(handler),
      }
      const proxy = new Proxy({} as OrcaWorkerApi, {
        get(_target, property) {
          if (property === 'storage') return wrappedStorage
          const value = Reflect.get(orca, property)
          return typeof value === 'function' ? value.bind(orca) : value
        },
      })
      workerActivate(proxy as OrcaWorkerApi)
    },
    deactivate: () => workerDeactivate(),
  }
  try {
    const worker = await mountWorker(module, { host })
    return { worker, host }
  } finally {
    if (oldDataRoot === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = oldDataRoot
    if (oldMcpPort === undefined) delete process.env.TASK_FLOW_MCP_PORT
    else process.env.TASK_FLOW_MCP_PORT = oldMcpPort
  }
}

test('v0.15.0 real worker deactivate awaits the in-flight shard write promise', async () => {
  let hitWrite: () => void = () => undefined
  let releaseWrite: () => void = () => undefined
  const hit = new Promise<void>((resolve) => {
    hitWrite = resolve
  })
  const gate = new Promise<void>((resolve) => {
    releaseWrite = resolve
  })
  let hold = true
  const { worker, host } = await mountWorkerEntry({
    beforeSet: async (key) => {
      if (hold && key === STORAGE_SHARD_KEYS.cards) {
        hold = false
        hitWrite()
        await gate
      }
    },
  })
  let pendingTodo: Promise<unknown> | null = null
  try {
    await worker.request('taskflow.getSnapshot', {})
    pendingTodo = worker.request('taskflow.createTodo', { title: '等待 deactivate 写入' })
    await hit
    let deactivated = false
    const deactivating = workerDeactivate().then(() => {
      deactivated = true
    })
    await delay(30)
    assert.equal(deactivated, false, 'deactivate must not resolve while the shard write is held')
    releaseWrite()
    await pendingTodo
    await deactivating
    assert.equal(deactivated, true)
    const cardsShard = (host.data().storage as Record<string, unknown>)[STORAGE_SHARD_KEYS.cards] as {
      todos: { title: string }[]
    }
    assert.equal(cardsShard.todos.some((todo) => todo.title === '等待 deactivate 写入'), true)
  } finally {
    releaseWrite()
    await pendingTodo?.catch(() => undefined)
    await worker.deactivate().catch(() => undefined)
  }
})

test('v0.15.0 real worker deactivate still returns via the ~2s timeout fallback and clears its timer', async () => {
  let hitWrite: () => void = () => undefined
  let releaseWrite: () => void = () => undefined
  const hit = new Promise<void>((resolve) => {
    hitWrite = resolve
  })
  const gate = new Promise<void>((resolve) => {
    releaseWrite = resolve
  })
  let hold = true
  const { worker } = await mountWorkerEntry({
    beforeSet: async (key) => {
      if (hold && key === STORAGE_SHARD_KEYS.cards) {
        hold = false
        hitWrite()
        await gate
      }
    },
  })
  let pendingTodo: Promise<unknown> | null = null
  try {
    await worker.request('taskflow.getSnapshot', {})
    pendingTodo = worker.request('taskflow.createTodo', { title: '超时兜底' })
    await hit
    const started = Date.now()
    await workerDeactivate()
    const elapsed = Date.now() - started
    assert.ok(elapsed >= 1_900, `deactivate waited for the timeout fallback (${elapsed}ms)`)
    assert.ok(elapsed < 3_200, `deactivate returned near the 2s fallback (${elapsed}ms)`)
  } finally {
    releaseWrite()
    await pendingTodo?.catch(() => undefined)
    await worker.deactivate().catch(() => undefined)
  }
})


test('R2 A: failed storage serves only the read-only warning snapshot, starts no scan, then full-scans loaded state without losing historical edges', async () => {
  let failDecisions = true
  let deepStarted = false
  let deepCalls = 0
  let releaseDeep: () => void = () => undefined
  let notifyDeep: () => void = () => undefined
  const deepGate = new Promise<void>((resolve) => {
    releaseDeep = resolve
  })
  const deepStartedPromise = new Promise<void>((resolve) => {
    notifyDeep = resolve
  })
  const chats = ['root', 'pm', 'oldroot', 'oldchild'].map((id) => ({
    id,
    title: id,
    closed: false,
    home: false,
  }))
  const cli = {
    ...emptyCli(),
    async botList() {
      return [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }]
    },
    async botChats() {
      return chats
    },
    async orchestrationInbox(limit: number) {
      if (limit >= 500) {
        deepCalls += 1
        if (!deepStarted) {
          deepStarted = true
          notifyDeep()
        }
        await deepGate
        return [
          {
            id: 'mail-root-pm',
            from_handle: 'orca_session_id:root',
            to_handle: 'orca_session_id:pm',
            type: 'handoff',
            subject: '派发',
            created_at: new Date(Date.now() - 1000).toISOString(),
            read: 1,
          },
        ]
      }
      return []
    },
  } as unknown as OrcaCli
  const storage = v2Storage('card-v2')
  const oldEdge = {
    parent: 'oldroot',
    child: 'oldchild',
    updatedAt: Date.now() - 60_000,
    source: 'inbox',
  }
  storage[STORAGE_SHARD_KEYS.edges] = [oldEdge]
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage,
    cli,
    hooks: {
      events,
      beforeGet: (key) => {
        if (failDecisions && key === STORAGE_SHARD_KEYS.decisions) {
          throw new Error('/Users/alice/private token=READ_SECRET')
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储'))
    }, 'failed storage warning snapshot')
    await delay(250)
    assert.equal(deepCalls, 0, 'no deep scan runs while storage is not ready')
    assert.deepEqual(events, [], 'failed startup never writes or deletes')
    const unavailable = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
      cards: unknown[]
      warnings: string[]
    }
    assert.deepEqual(unavailable.cards, [], 'only a read-only empty snapshot is served')
    assert.equal(deepCalls, 0, 'explicit refresh during failure still starts no scan')
    assert.ok(unavailable.warnings.some((warning) => warning.includes('本地存储')))

    failDecisions = false
    await Promise.race([
      deepStartedPromise,
      delay(3000).then(() => {
        throw new Error('recovery did not trigger a full deep scan')
      }),
    ])
    assert.equal(deepCalls, 1)
    releaseDeep()
    await waitUntil(() => {
      const rows = (((host.data().storage as Record<string, unknown>)[STORAGE_SHARD_KEYS.edges] ?? []) as {
        parent: string
        child: string
      }[])
      return (
        rows.some((edge) => edge.parent === 'oldroot' && edge.child === 'oldchild') &&
        rows.some((edge) => edge.parent === 'root' && edge.child === 'pm')
      )
    }, 'recovered edges retain old edge plus new root->pm')
    const finalRows = (host.data().storage as Record<string, unknown>)[
      STORAGE_SHARD_KEYS.edges
    ] as { parent: string; child: string }[]
    assert.equal(
      finalRows.some((edge) => edge.parent === 'oldroot' && edge.child === 'oldchild'),
      true,
      'oldroot→oldchild survives the first scan after recovery',
    )
  } finally {
    releaseDeep()
    await worker.deactivate()
  }
})

test('R2 E: list_decisions reports retryable storage_unavailable during unread storage, then returns loaded decisions', async () => {
  let failDecisions = true
  const cli = {
    ...emptyCli(),
    async botList() {
      return [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }]
    },
    async botChats() {
      return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
    },
  } as unknown as OrcaCli
  const { worker, runtime } = await mountRuntime({
    storage: v2Storage('card-v2'),
    cli,
    deps: { mcpPort: 0 },
    hooks: {
      beforeGet: (key) => {
        if (failDecisions && key === STORAGE_SHARD_KEYS.decisions) throw new Error('ETIMEDOUT')
      },
    },
  })
  try {
    const url = await waitForRuntimeMcpUrl(runtime)
    const unavailable = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-root' })
    assert.equal(unavailable.result.ok, false)
    assert.equal(unavailable.result.error, 'storage_unavailable')
    assert.equal(unavailable.result.retryable, true)
    assert.equal('decisions' in unavailable.result, false, 'never returns ok:true with an invented empty list')
    failDecisions = false
    await waitUntil(async () => {
      const listed = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-root' })
      return (
        listed.result.ok === true &&
        Array.isArray(listed.result.decisions) &&
        listed.result.decisions.some((row) => (row as { decisionId?: string }).decisionId === 'dec-v2-open')
      )
    }, 'decisions available after read recovery')
  } finally {
    await worker.deactivate()
  }
})

test('R2 F: dispose wakes a write waiting for storage and prevents late write/startup side effects', async () => {
  let notifyHit: () => void = () => undefined
  let releaseMeta: () => void = () => undefined
  const hit = new Promise<void>((resolve) => {
    notifyHit = resolve
  })
  const gate = new Promise<void>((resolve) => {
    releaseMeta = resolve
  })
  const events: string[] = []
  const { worker, runtime, host } = await mountRuntime({
    storage: v2Storage('card-v2'),
    deps: { mcpPort: 0, storageWaitTimeoutMs: 5000 },
    hooks: {
      events,
      beforeGet: async (key) => {
        if (key === STORAGE_SHARD_KEYS.meta) {
          notifyHit()
          await gate
        }
      },
    },
  })
  let pending: Promise<unknown> | null = null
  try {
    await hit
    pending = worker
      .request('taskflow.createTodo', { title: '退出后绝不写入' })
      .catch((error) => ({ thrown: error }))
    const started = Date.now()
    await runtime()!.dispose()
    const elapsed = Date.now() - started
    assert.ok(elapsed < 500, `dispose returns without waiting for the delayed read (${elapsed}ms)`)
    releaseMeta()
    const result = (await pending) as { ok?: boolean; thrown?: unknown }
    assert.ok(result.thrown !== undefined || result.ok === false, 'the waiting write is rejected/cancelled')
    await delay(100)
    assert.equal(events.some((event) => event.startsWith('set:')), false, 'no late write after dispose')
    assert.equal(JSON.stringify(host.data().storage).includes('退出后绝不写入'), false)
    assert.equal(runtime()!.mcpUrl, null, 'startup coroutine stops before starting MCP after dispose')
  } finally {
    releaseMeta()
    await pending?.catch(() => undefined)
    await worker.deactivate()
  }
})

test('R2 F: dispose immediately wakes a write blocked by persistent read failure instead of hanging', async () => {
  const events: string[] = []
  const { worker, runtime } = await mountRuntime({
    storage: v2Storage('card-v2'),
    deps: { storageWaitTimeoutMs: 5000 },
    hooks: {
      events,
      beforeGet: (key) => {
        if (key === STORAGE_SHARD_KEYS.meta) throw new Error('ETIMEDOUT persistent')
      },
    },
  })
  let pending: Promise<unknown> | null = null
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as { warnings: string[] }
      return snapshot.warnings.some((warning) => warning.includes('本地存储'))
    }, 'persistent failure warning')
    pending = worker
      .request('taskflow.createTodo', { title: '失败期间等待' })
      .catch((error) => ({ thrown: error }))
    await delay(40)
    const started = Date.now()
    await runtime()!.dispose()
    const result = (await pending) as { ok?: boolean; thrown?: unknown }
    const elapsed = Date.now() - started
    assert.ok(elapsed < 800, `waiting write woke on dispose (${elapsed}ms)`)
    assert.ok(result.thrown !== undefined || result.ok === false)
    assert.equal(events.some((event) => event.startsWith('set:')), false)
  } finally {
    await pending?.catch(() => undefined)
    await worker.deactivate()
  }
})

test('R2 H: v2 startup is ready during legacy residual failure, retries on backoff without shard reloads, then clears the warning', async () => {
  let failLegacy = true
  const storage = v2Storage('card-v2')
  storage[STORAGE_SHARD_KEYS.meta] = {
    schemaVersion: 2,
    onboardingOpened: true,
    migratedFromLegacyAt: Date.now() - 5000,
  }
  storage[LEGACY_STORAGE_KEY] = {
    cards: { 'card-stale': { cleanup: { state: 'idle', updatedAt: Date.now() - 60_000 } } },
    todos: [{ id: 'stale-todo', title: '旧值' }],
    bindings: [],
    decisions: [],
    discoveredEdges: [],
  }
  const getLog: string[] = []
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage,
    deps: { legacyCleanupBackoffMs: [30, 60] },
    hooks: {
      getLog,
      events,
      beforeGet: (key) => {
        if (failLegacy && key === LEGACY_STORAGE_KEY) {
          throw new Error('/Users/alice/secret token=LEGACY_SECRET')
        }
      },
    },
  })
  try {
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', {})) as {
        todos: { id: string }[]
        warnings: string[]
      }
      return (
        snapshot.todos.some((todo) => todo.id === 'v2-todo') &&
        snapshot.warnings.some((warning) => warning.includes('legacy'))
      )
    }, 'v2 ready while legacy probe fails')
    const warningSnapshot = (await worker.request('taskflow.getSnapshot', {})) as {
      warnings: string[]
    }
    const warning = warningSnapshot.warnings.find((entry) => entry.includes('legacy')) ?? ''
    assert.match(warning, /本地存储/)
    assert.equal(warning.includes('LEGACY_SECRET'), false)
    assert.equal(warning.includes('/Users/alice'), false)
    const created = (await worker.request('taskflow.createTodo', { title: '立即可写' })) as {
      ok: boolean
    }
    assert.equal(created.ok, true, 'v2 remains readable and writable while legacy cleanup fails')
    const metaReadsBefore = getLog.filter((key) => key === STORAGE_SHARD_KEYS.meta).length
    assert.equal(metaReadsBefore, 1)
    await delay(160)
    assert.equal(
      getLog.filter((key) => key === STORAGE_SHARD_KEYS.meta).length,
      1,
      'backoff task never re-runs the 100ms full v2 load cycle',
    )
    assert.ok(
      getLog.filter((key) => key === LEGACY_STORAGE_KEY).length >= 2,
      'legacy residual cleanup retried',
    )
    failLegacy = false
    await waitUntil(async () => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
      }
      const legacyGone = !(LEGACY_STORAGE_KEY in (host.data().storage as Record<string, unknown>))
      return legacyGone && snapshot.warnings.every((entry) => !entry.includes('本地存储'))
    }, 'legacy cleanup succeeds and warning clears')
    assert.equal(getLog.filter((key) => key === STORAGE_SHARD_KEYS.meta).length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('R3 P1-4 initial hung meta read times out writes, serves a read-only snapshot and never writes cards late', async () => {
  let releaseMeta!: () => void
  const metaGate = new Promise<void>((resolve) => {
    releaseMeta = resolve
  })
  let hitMeta!: () => void
  const metaBlocked = new Promise<void>((resolve) => {
    hitMeta = resolve
  })
  let blockedOnce = false
  const events: string[] = []
  const { worker, host } = await mountRuntime({
    storage: v2Storage(),
    deps: { storageWaitTimeoutMs: 40 },
    hooks: {
      events,
      beforeGet: async (key) => {
        if (!blockedOnce && key === STORAGE_SHARD_KEYS.meta) {
          blockedOnce = true
          hitMeta()
          await metaGate
        }
      },
    },
  })
  try {
    await metaBlocked
    const snapshot = (await Promise.race([
      worker.request('taskflow.getSnapshot', {}) as Promise<{ warnings: string[]; todos: unknown[] }>,
      delay(200).then(() => {
        throw new Error('getSnapshot hung behind the first read')
      }),
    ])) as { warnings: string[]; todos: unknown[] }
    assert.ok(
      snapshot.warnings.some((warning) => warning.includes('本地存储')),
      'read-only warning frame is served immediately',
    )

    const startedAt = Date.now()
    const outcome = await Promise.race([
      (worker.request('taskflow.createTodo', { title: '过期写' }) as Promise<{
        ok: boolean
        error?: string
      }>).then((res) => ({ kind: 'result' as const, res })),
      delay(300).then(() => ({ kind: 'hang' as const })),
    ])
    const elapsed = Date.now() - startedAt
    assert.notEqual(outcome.kind, 'hang', 'write request rejects promptly on its deadline')
    assert.ok(elapsed < 250, `write respects the configured 40ms deadline (took ${elapsed}ms)`)
    if (outcome.kind === 'result') {
      assert.equal(outcome.res.ok, false)
      assert.equal(outcome.res.error, 'storage_unavailable')
    }

    releaseMeta()
    await waitUntil(async () => {
      const current = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        todos: { id: string }[]
      }
      return current.todos.some((todo) => todo.id === 'v2-todo')
    }, 'release of the first meta read')
    await delay(150)

    const storage = host.data().storage as Record<string, unknown>
    const cards = storage[STORAGE_SHARD_KEYS.cards] as {
      todos?: { title?: string }[]
    }
    assert.equal(
      (cards.todos ?? []).some((todo) => todo.title === '过期写'),
      false,
      'the expired write never runs after recovery',
    )
    assert.equal(
      events.some((event) => event.startsWith('set:')),
      false,
      'no late storage.set runs for the expired request',
    )
  } finally {
    releaseMeta()
    await worker.deactivate()
  }
})

test('R3 P2-5 legacy residual cleanup and ordinary shard errors stay independent across recovery order', async () => {
  const runScenario = async (legacyRecoversFirst: boolean): Promise<void> => {
    let failLegacy = true
    let failCards = false
    const storage = v2Storage('card-v2')
    storage[STORAGE_SHARD_KEYS.meta] = {
      schemaVersion: 2,
      onboardingOpened: true,
      migratedFromLegacyAt: Date.now() - 5000,
    }
    storage[LEGACY_STORAGE_KEY] = {
      cards: { 'stale-card': { cleanup: { state: 'idle', updatedAt: Date.now() - 60_000 } } },
      todos: [],
      bindings: [],
      decisions: [],
      discoveredEdges: [],
    }
    const { worker } = await mountRuntime({
      storage,
      deps: { legacyCleanupBackoffMs: [500, 1000] },
      hooks: {
        beforeGet: (key) => {
          if (failLegacy && key === LEGACY_STORAGE_KEY) throw new Error('/Users/alice/legacy-secret')
        },
        beforeSet: (key) => {
          if (failCards && key === STORAGE_SHARD_KEYS.cards) throw new Error('EACCES cards')
        },
      },
    })
    const persistWarnings = async (): Promise<string[]> => {
      const snapshot = (await worker.request('taskflow.getSnapshot', { refresh: true })) as {
        warnings: string[]
      }
      return snapshot.warnings.filter((warning) => warning.includes('本地存储'))
    }
    const cardsWarning = 'cards 分片保存未完成'
    const legacyWarning = 'legacy 分片删除未完成'
    try {
      await waitUntil(async () => {
        const warnings = await persistWarnings()
        return warnings.some((warning) => warning.includes(legacyWarning))
      }, 'initial legacy residual warning')

      failCards = true
      await worker.request('taskflow.createTodo', { title: '写卡失败' })
      await waitUntil(async () => {
        const warnings = await persistWarnings()
        return (
          warnings.some((warning) => warning.includes(cardsWarning)) &&
          warnings.some((warning) => warning.includes(legacyWarning))
        )
      }, 'both warnings coexist')
      const both = (await persistWarnings()).join('\n')
      assert.match(both, /cards 分片保存未完成/)
      assert.match(both, /legacy 分片删除未完成/)

      if (legacyRecoversFirst) {
        failLegacy = false
        await waitUntil(async () => {
          const warnings = await persistWarnings()
          return (
            warnings.some((warning) => warning.includes(cardsWarning)) &&
            !warnings.some((warning) => warning.includes(legacyWarning))
          )
        }, 'legacy recovers while cards error remains')
        const remaining = (await persistWarnings()).join('\n')
        assert.match(remaining, /cards 分片保存未完成/)
        assert.equal(remaining.includes(legacyWarning), false)

        failCards = false
        await worker.request('taskflow.createTodo', { title: '再次写卡成功' })
        await waitUntil(async () => (await persistWarnings()).length === 0, 'both errors cleared')
        assert.equal((await persistWarnings()).length, 0)
      } else {
        failCards = false
        await worker.request('taskflow.createTodo', { title: '单独恢复写卡' })
        await waitUntil(async () => {
          const warnings = await persistWarnings()
          return (
            warnings.some((warning) => warning.includes(legacyWarning)) &&
            !warnings.some((warning) => warning.includes(cardsWarning))
          )
        }, 'cards recovers while legacy error remains')
        const remaining = (await persistWarnings()).join('\n')
        assert.match(remaining, /legacy 分片删除未完成/)
        assert.equal(remaining.includes(cardsWarning), false)

        failLegacy = false
        await waitUntil(async () => (await persistWarnings()).length === 0, 'legacy clears last')
        assert.equal((await persistWarnings()).length, 0)
      }
    } finally {
      await worker.deactivate()
    }
  }

  await runScenario(false)
  await runScenario(true)
})


test('sanitizeBindings preserves a valid lastRequestId and drops invalid ones', () => {
  const out = sanitizeBindings([
    {
      sessionId: 's1',
      targetChatId: 'c1',
      targetBot: 'B',
      updatedAt: 1,
      lastRequestId: '  req-1  ',
    },
    {
      sessionId: 's2',
      targetChatId: 'c2',
      targetBot: 'B',
      updatedAt: 2,
      lastRequestId: 'x'.repeat(129),
    },
    {
      sessionId: 's3',
      targetChatId: 'c3',
      targetBot: 'B',
      updatedAt: 3,
      lastRequestId: 'bad\u0000id',
    },
    {
      sessionId: 's4',
      targetChatId: 'c4',
      targetBot: 'B',
      updatedAt: 4,
      lastRequestId: 'r'.repeat(128),
    },
  ])
  assert.equal(out[0]?.lastRequestId, 'req-1')
  assert.equal('lastRequestId' in (out[1] as object), false)
  assert.equal('lastRequestId' in (out[2] as object), false)
  assert.equal(out[3]?.lastRequestId, 'r'.repeat(128))
})

test('sanitizeDecisions caps context and answer at 2000 code points while keeping legacy 1000-char samples intact', () => {
  const base = {
    sessionId: 's',
    targetChatId: 'c',
    targetBot: 'T',
    ask: 'Q',
    options: [{ label: 'A' }],
    status: 'resolved',
    createdAt: 1,
    updatedAt: 1,
  }
  const out = sanitizeDecisions([
    { ...base, decisionId: 'd-2000', context: 'c'.repeat(2000), answer: 'a'.repeat(2000) },
    { ...base, decisionId: 'd-2001', context: 'c'.repeat(2001), answer: 'a'.repeat(2001) },
    { ...base, decisionId: 'd-emoji-2000', context: '😀'.repeat(2000), answer: '😀'.repeat(2000) },
    { ...base, decisionId: 'd-emoji-2001', context: '😀'.repeat(2001), answer: '😀'.repeat(2001) },
  ])
  assert.equal(out[0]?.context?.length, 2000)
  assert.equal(out[0]?.answer?.length, 2000)
  assert.equal(out[1]?.context?.length, 2000)
  assert.equal(out[1]?.answer?.length, 2000)
  assert.equal(out[2]?.context, '😀'.repeat(2000))
  assert.equal(out[2]?.answer, '😀'.repeat(2000))
  assert.equal(out[3]?.context, '😀'.repeat(2000), '2001 emoji truncate to 2000 whole code points')
  assert.equal(out[3]?.answer, '😀'.repeat(2000), 'no lone surrogate is produced')
  assert.equal(out[3]?.context?.length, 4000)
})

const BINDINGS_SHARD_MAX_BYTES = 256 * 1024
function bindingsShardBytes(bindings: unknown): number {
  return Buffer.byteLength(JSON.stringify({ [STORAGE_SHARD_KEYS.bindings]: bindings }), 'utf8')
}

function fullBindingsWithLastRequestId(): Record<string, unknown>[] {
  return Array.from({ length: MAX_STORED_BINDINGS }, (_, index) => ({
    sessionId: `s${String(index).padStart(3, '0')}`.padEnd(128, 'a'),
    targetChatId: `c${String(index).padStart(3, '0')}`.padEnd(128, 'b'),
    targetBot: `bot-${index}`.padEnd(128, 'c'),
    status: 'active',
    roleTopic: 'R'.repeat(200),
    currentAction: 'A'.repeat(300),
    deliveredAt: index + 1,
    deliveredMessageId: 'M'.repeat(128),
    deliveredKind: 'K'.repeat(32),
    updatedAt: index + 1,
    lastRequestId: `req-${index}`.padEnd(128, 'x'),
  }))
}

test('sanitizeBindings and trimBindings enforce the two-tier budget by stripping oldest lastRequestId to <=240 KiB first', () => {
  const raw = fullBindingsWithLastRequestId()
  assert.ok(bindingsShardBytes(raw) > MAX_STORED_BINDINGS_BYTES)
  const sanitized = sanitizeBindings(raw)
  assert.equal(sanitized.length, MAX_STORED_BINDINGS, 'core binding rows are never dropped')
  assert.ok(bindingsShardBytes(sanitized) <= SOFT_STORED_BINDINGS_BYTES, 'soft pass brings wrapped shard to <=240 KiB')
  assert.ok(bindingsShardBytes(sanitized) < BINDINGS_SHARD_MAX_BYTES, 'wrapped bindings shard stays under 256 KiB')
  assert.ok(BINDINGS_SHARD_MAX_BYTES - bindingsShardBytes(sanitized) >= 1024, 'shard wrapper leaves >=1 KiB margin')
  const newest = sanitized.find((binding) => binding.updatedAt === MAX_STORED_BINDINGS)
  const oldest = sanitized.find((binding) => binding.updatedAt === 1)
  assert.equal(newest?.lastRequestId, `req-${MAX_STORED_BINDINGS - 1}`.padEnd(128, 'x'))
  assert.equal('lastRequestId' in (oldest as object), false, 'oldest optional lastRequestId is stripped first')
  assert.ok(sanitized.some((binding) => binding.lastRequestId), 'newest rows keep lastRequestId within soft budget')

  const trimmed = trimBindings(raw as unknown as StoredBinding[])
  assert.equal(trimmed.length, MAX_STORED_BINDINGS)
  assert.ok(bindingsShardBytes(trimmed) <= SOFT_STORED_BINDINGS_BYTES, 'trimmed shard returns to <=240 KiB')
  assert.ok(bindingsShardBytes(trimmed) < BINDINGS_SHARD_MAX_BYTES, 'trimmed wrapped shard stays under 256 KiB')
  assert.ok(BINDINGS_SHARD_MAX_BYTES - bindingsShardBytes(trimmed) >= 1024, 'trimmed shard leaves >=1 KiB margin')
  assert.equal(trimmed[0]?.updatedAt, MAX_STORED_BINDINGS)
  assert.equal(trimmed[0]?.lastRequestId, `req-${MAX_STORED_BINDINGS - 1}`.padEnd(128, 'x'))
})

function legacyBindingsWithoutLastRequestId(): Record<string, unknown>[] {
  return Array.from({ length: MAX_STORED_BINDINGS }, (_, index) => ({
    sessionId: `s${index}`,
    targetChatId: 'c',
    targetBot: 'B',
    status: 'active',
    roleTopic: '角'.repeat(170),
    currentAction: '动'.repeat(200),
    updatedAt: index + 1,
  }))
}

test('legacy 200-row bindings between 240 and 256 KiB survive sanitize, trim and v2 persist+reload with zero row loss', async () => {
  const legacy = legacyBindingsWithoutLastRequestId()
  const legacyBytes = bindingsShardBytes(legacy)
  assert.ok(legacyBytes > SOFT_STORED_BINDINGS_BYTES, `legacy wrapper ${legacyBytes} > 240 KiB`)
  assert.ok(legacyBytes < MAX_STORED_BINDINGS_BYTES, `legacy wrapper ${legacyBytes} < 256 KiB`)
  const sanitized = sanitizeBindings(legacy)
  assert.equal(sanitized.length, MAX_STORED_BINDINGS, 'sanitizeBindings keeps every legacy core row')
  assert.equal(new Set(sanitized.map((binding) => binding.sessionId)).size, MAX_STORED_BINDINGS)
  assert.ok(bindingsShardBytes(sanitized) < MAX_STORED_BINDINGS_BYTES)
  const trimmed = trimBindings(legacy as unknown as StoredBinding[])
  assert.equal(trimmed.length, MAX_STORED_BINDINGS, 'trimBindings keeps every legacy core row')
  assert.equal(new Set(trimmed.map((binding) => binding.sessionId)).size, MAX_STORED_BINDINGS)

  const seededRows = legacy.map((row, index) =>
    index === 0 ? { ...row, sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'PM' } : row,
  )
  const seeded: Record<string, unknown> = {
    [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
    [STORAGE_SHARD_KEYS.cards]: { cards: {}, todos: [] },
    [STORAGE_SHARD_KEYS.bindings]: seededRows,
    [STORAGE_SHARD_KEYS.edges]: [],
    [STORAGE_SHARD_KEYS.watchdog]: {},
    [STORAGE_SHARD_KEYS.decisions]: [],
  }
  const first = await mountRuntime({ storage: seeded, cli: roundtripCli(), deps: { mcpPort: 0 } })
  let persisted: Record<string, unknown>
  try {
    await settle(first.worker)
    const url = await waitForRuntimeMcpUrl(first.runtime)
    assert.equal(
      (
        await mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body: 'legacy row budget report 1',
        })
      ).result.ok,
      true,
    )
    persisted = JSON.parse(JSON.stringify(first.host.data().storage)) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }
  const persistedRows = persisted[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
  assert.equal(persistedRows.length, MAX_STORED_BINDINGS, 'persist keeps all 200 legacy rows')
  assert.equal(new Set(persistedRows.map((row) => row.sessionId)).size, MAX_STORED_BINDINGS)
  assert.ok(persistedRows.some((row) => row.sessionId === 's199'))
  assert.ok(bindingsShardBytes(persistedRows) < MAX_STORED_BINDINGS_BYTES)

  const second = await mountRuntime({ storage: persisted, cli: roundtripCli(), deps: { mcpPort: 0 } })
  try {
    await settle(second.worker)
    const url = await waitForRuntimeMcpUrl(second.runtime)
    assert.equal(
      (
        await mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body: 'legacy row budget report 2',
        })
      ).result.ok,
      true,
    )
    const reloaded = second.host.data().storage as Record<string, unknown>
    const reloadedRows = reloaded[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    assert.equal(reloadedRows.length, MAX_STORED_BINDINGS, 'reload keeps all 200 legacy rows')
    assert.equal(new Set(reloadedRows.map((row) => row.sessionId)).size, MAX_STORED_BINDINGS)
    assert.ok(reloadedRows.some((row) => row.sessionId === 's199'))
    assert.ok(bindingsShardBytes(reloadedRows) < MAX_STORED_BINDINGS_BYTES)
  } finally {
    await second.worker.deactivate()
  }
})

test('bindings over the 256 KiB wrapped hard cap drop oldest core rows only as a last resort', () => {
  const rows = legacyBindingsWithoutLastRequestId().map((row) => ({
    ...row,
    dispatchKey: 'D'.repeat(512),
  }))
  assert.ok(bindingsShardBytes(rows) > MAX_STORED_BINDINGS_BYTES)
  const sanitized = sanitizeBindings(rows)
  assert.ok(sanitized.length > 0 && sanitized.length < MAX_STORED_BINDINGS, 'hard cap trims some oldest rows')
  assert.ok(bindingsShardBytes(sanitized) <= MAX_STORED_BINDINGS_BYTES)
  assert.equal(sanitized.some((row) => row.sessionId === 's199'), true, 'newest row is kept')
  assert.equal(sanitized.some((row) => row.sessionId === 's0'), false, 'oldest row is dropped first')
  const trimmed = trimBindings(rows as unknown as StoredBinding[])
  assert.ok(trimmed.length > 0 && trimmed.length < MAX_STORED_BINDINGS)
  assert.ok(bindingsShardBytes(trimmed) <= MAX_STORED_BINDINGS_BYTES)
  assert.equal(trimmed.some((row) => row.sessionId === 's199'), true)
})

function roundtripCli(): OrcaCli {
  return {
    ...emptyCli(),
    async botList() {
      return [
        { id: 'bot-orch', name: 'Orch', agent: 'pi' },
        { id: 'bot-pm', name: 'PM', agent: 'pi' },
      ]
    },
    async botChats(botId: string) {
      if (botId === 'bot-orch') {
        return [{ id: 'chat-root', title: '根任务', closed: false, home: false }]
      }
      return [{ id: 'chat-pm', title: 'PM 会话', closed: false, home: false }]
    },
    async sendHandoff(input: { chat?: string }) {
      return {
        ok: true,
        message: input.chat === 'new' ? 'chat-new' : input.chat ?? 'chat-pm',
        messageId: 'msg-roundtrip',
      }
    },
  } as unknown as OrcaCli
}

test('v2 storage roundtrip persists lastRequestId, 2000-code-point decisions, legacy samples and byte budget', async () => {
  const at = Date.now() - 60_000
  const emoji2000 = '😀'.repeat(2000)
  const legacy1000 = 'L'.repeat(1000)
  const seeded: Record<string, unknown> = {
    [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
    [STORAGE_SHARD_KEYS.cards]: { cards: {}, todos: [] },
    [STORAGE_SHARD_KEYS.bindings]: [
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        status: 'active',
        lastRequestId: 'req-roundtrip',
        updatedAt: at + 2,
      },
      {
        sessionId: 'chat-root',
        targetChatId: 'chat-legacy',
        targetBot: 'PM',
        status: 'active',
        updatedAt: at + 1,
      },
    ],
    [STORAGE_SHARD_KEYS.edges]: [],
    [STORAGE_SHARD_KEYS.watchdog]: {},
    [STORAGE_SHARD_KEYS.decisions]: [
      {
        decisionId: 'dec-roundtrip-emoji',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: 'emoji 决策',
        options: [{ label: 'A' }],
        context: emoji2000,
        answer: emoji2000,
        status: 'resolved',
        createdAt: at,
        updatedAt: at,
        resolvedAt: at,
      },
      {
        decisionId: 'dec-roundtrip-legacy-1000',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: 'legacy 决策',
        options: [{ label: 'A' }],
        context: legacy1000,
        status: 'resolved',
        createdAt: at + 1,
        updatedAt: at + 1,
        resolvedAt: at + 1,
      },
      {
        decisionId: 'dec-list-emoji',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '列表摘要 emoji',
        options: [{ label: 'A' }],
        context: '😀'.repeat(401),
        status: 'open',
        createdAt: at + 2,
        updatedAt: at + 2,
      },
    ],
  }

  const first = await mountRuntime({ storage: seeded, cli: roundtripCli(), deps: { mcpPort: 0 } })
  let persisted: Record<string, unknown>
  try {
    await settle(first.worker)
    const url = await waitForRuntimeMcpUrl(first.runtime)
    const listed = await mcpCall(url, 'taskflow_list_decisions', { sessionId: 'chat-root' })
    const listedDecisions = (listed.result as { decisions?: { decisionId: string; context?: string }[] }).decisions ?? []
    const emojiSummary = listedDecisions.find((decision) => decision.decisionId === 'dec-list-emoji')
    assert.equal(emojiSummary?.context, '😀'.repeat(400), '400-code-point summary truncation never splits surrogates')
    assert.equal(emojiSummary?.context?.length, 800)
    const reported = await mcpCall(url, 'taskflow_report', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      body: 'roundtrip report 1',
    })
    assert.equal(reported.result.ok, true)
    const requested = await mcpCall(url, 'taskflow_request_decision', {
      sessionId: 'chat-root',
      chatId: 'chat-pm',
      ask: '往返测试决策',
      options: [{ label: '好' }],
      sourceBot: 'PM',
    })
    assert.equal(requested.result.ok, true)
    persisted = JSON.parse(JSON.stringify(first.host.data().storage)) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }

  const persistedBindings = persisted[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
  const firstRealRequestId = persistedBindings.find((row) => row.targetChatId === 'chat-pm')?.lastRequestId ?? ''
  assert.match(firstRealRequestId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  assert.equal('lastRequestId' in (persistedBindings.find((row) => row.targetChatId === 'chat-legacy') as object), false)
  const persistedDecisions = persisted[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
  const emojiRow = persistedDecisions.find((row) => row.decisionId === 'dec-roundtrip-emoji')
  assert.equal(emojiRow?.context, emoji2000)
  assert.equal(emojiRow?.answer, emoji2000)
  assert.equal(
    persistedDecisions.find((row) => row.decisionId === 'dec-roundtrip-legacy-1000')?.context,
    legacy1000,
  )

  const second = await mountRuntime({ storage: persisted, cli: roundtripCli(), deps: { mcpPort: 0 } })
  try {
    await settle(second.worker)
    const url = await waitForRuntimeMcpUrl(second.runtime)
    assert.equal(
      (
        await mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body: 'roundtrip report 2',
        })
      ).result.ok,
      true,
    )
    assert.equal(
      (
        await mcpCall(url, 'taskflow_request_decision', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          ask: '第二轮往返决策',
          options: [{ label: '好' }],
          sourceBot: 'PM',
        })
      ).result.ok,
      true,
    )
    const reloaded = second.host.data().storage as Record<string, unknown>
    const reloadedBindings = reloaded[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    const reloadedRequestId = reloadedBindings.find((row) => row.targetChatId === 'chat-pm')?.lastRequestId ?? ''
    assert.match(reloadedRequestId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    assert.notEqual(reloadedRequestId, firstRealRequestId)
    assert.equal('lastRequestId' in (reloadedBindings.find((row) => row.targetChatId === 'chat-legacy') as object), false)
    const reloadedDecisions = reloaded[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
    assert.equal(reloadedDecisions.find((row) => row.decisionId === 'dec-roundtrip-emoji')?.context, emoji2000)
    assert.equal(reloadedDecisions.find((row) => row.decisionId === 'dec-roundtrip-emoji')?.answer, emoji2000)
    assert.equal(
      reloadedDecisions.find((row) => row.decisionId === 'dec-roundtrip-legacy-1000')?.context,
      legacy1000,
    )
    assert.ok(reloadedDecisions.some((row) => row.ask === '第二轮往返决策'))
  } finally {
    await second.worker.deactivate()
  }
})

test('v2 storage roundtrip enforces the bindings byte budget for 200 full lastRequestId rows', async () => {
  const rows = fullBindingsWithLastRequestId()
  const firstRow = rows[0]!
  firstRow.sessionId = 'chat-root'
  firstRow.targetChatId = 'chat-pm'
  firstRow.targetBot = 'PM'
  firstRow.updatedAt = 1
  const seeded: Record<string, unknown> = {
    [STORAGE_SHARD_KEYS.meta]: { schemaVersion: 2, onboardingOpened: true },
    [STORAGE_SHARD_KEYS.cards]: { cards: {}, todos: [] },
    [STORAGE_SHARD_KEYS.bindings]: rows,
    [STORAGE_SHARD_KEYS.edges]: [],
    [STORAGE_SHARD_KEYS.watchdog]: {},
    [STORAGE_SHARD_KEYS.decisions]: [],
  }
  assert.ok(Buffer.byteLength(JSON.stringify(rows), 'utf8') > MAX_STORED_BINDINGS_BYTES)

  const first = await mountRuntime({ storage: seeded, cli: roundtripCli(), deps: { mcpPort: 0 } })
  let persisted: Record<string, unknown>
  try {
    await settle(first.worker)
    const url = await waitForRuntimeMcpUrl(first.runtime)
    assert.equal(
      (
        await mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body: 'budget report 1',
        })
      ).result.ok,
      true,
    )
    persisted = JSON.parse(JSON.stringify(first.host.data().storage)) as Record<string, unknown>
  } finally {
    await first.worker.deactivate()
  }
  const persistedRows = persisted[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
  assert.equal(persistedRows.length, MAX_STORED_BINDINGS)
  assert.ok(Buffer.byteLength(JSON.stringify(persistedRows), 'utf8') <= MAX_STORED_BINDINGS_BYTES)
  assert.ok(bindingsShardBytes(persistedRows) <= SOFT_STORED_BINDINGS_BYTES)
  assert.ok(bindingsShardBytes(persistedRows) < BINDINGS_SHARD_MAX_BYTES)
  assert.ok(BINDINGS_SHARD_MAX_BYTES - bindingsShardBytes(persistedRows) >= 1024)
  assert.equal(persistedRows.find((row) => row.updatedAt === MAX_STORED_BINDINGS)?.lastRequestId, `req-${MAX_STORED_BINDINGS - 1}`.padEnd(128, 'x'))

  const second = await mountRuntime({ storage: persisted, cli: roundtripCli(), deps: { mcpPort: 0 } })
  try {
    await settle(second.worker)
    const url = await waitForRuntimeMcpUrl(second.runtime)
    assert.equal(
      (
        await mcpCall(url, 'taskflow_report', {
          sessionId: 'chat-root',
          chatId: 'chat-pm',
          body: 'budget report 2',
        })
      ).result.ok,
      true,
    )
    const reloaded = second.host.data().storage as Record<string, unknown>
    const reloadedRows = reloaded[STORAGE_SHARD_KEYS.bindings] as StoredBinding[]
    assert.equal(reloadedRows.length, MAX_STORED_BINDINGS)
    assert.ok(Buffer.byteLength(JSON.stringify(reloadedRows), 'utf8') <= MAX_STORED_BINDINGS_BYTES)
    assert.ok(bindingsShardBytes(reloadedRows) <= SOFT_STORED_BINDINGS_BYTES)
    assert.ok(bindingsShardBytes(reloadedRows) < BINDINGS_SHARD_MAX_BYTES)
    assert.ok(BINDINGS_SHARD_MAX_BYTES - bindingsShardBytes(reloadedRows) >= 1024)
    assert.equal(
      reloadedRows.find((row) => row.updatedAt === MAX_STORED_BINDINGS)?.lastRequestId,
      `req-${MAX_STORED_BINDINGS - 1}`.padEnd(128, 'x'),
    )
  } finally {
    await second.worker.deactivate()
  }
})
