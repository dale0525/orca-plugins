import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { mockHost, mountWorker, type MockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { OrcaCli } from '../src/orca-cli.ts'
import type { StoredDecision } from '../src/protocol.ts'
import {
  LEGACY_STORAGE_KEY,
  MAX_CLOSED_STORED_DECISIONS,
  MAX_STORED_DECISIONS_BYTES,
  STORAGE_SHARD_KEYS,
  createWorkerRuntime,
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

type StorageHooks = {
  setLog?: string[]
  beforeSet?: (key: string, value: unknown) => unknown | Promise<unknown>
}

async function mountRuntime(options: {
  storage?: Record<string, unknown>
  hooks?: StorageHooks
  now?: () => number
} = {}): Promise<{
  worker: TestWorker
  runtime: () => WorkerRuntime | null
  host: MockHost
  hooks: StorageHooks
}> {
  const hooks = options.hooks ?? {}
  const host = mockHost({
    settings: { orchestratorBot: 'Orch' },
    ...(options.storage ? { storage: options.storage as never } : {}),
  })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      const wrappedStorage = {
        get: (key: string) => orca.storage.get(key),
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
        delete: (key: string) => orca.storage.delete(key),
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
        cli: emptyCli(),
        now: options.now ?? (() => Date.now()),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: ROOT },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: {} as never,
        mobileHostname: 'test-mac',
        mobileLogger: () => undefined,
      } satisfies RuntimeDeps)
    },
    deactivate: async () => {
      await runtime?.dispose()
    },
  }
  const worker = await mountWorker(module, { host })
  return { worker, runtime: () => runtime, host, hooks }
}

function legacyPayload(): Record<string, unknown> {
  const filler = 'x'.repeat(250 * 1024)
  const at = Date.now() - 60_000
  return {
    cards: {
      'card-legacy': {
        cleanup: { state: 'idle', updatedAt: at + 1000 },
        preservedNote: filler,
      },
    },
    todos: [{ id: 'todo-1', title: '保留待办', description: '迁移后仍在', createdAt: at + 1, updatedAt: at + 2 }],
    watchdog: { 'alert-1': { signature: 'sig', kind: 'orphan', attempts: 0 } },
    bindings: [
      { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'PM', status: 'active', updatedAt: at + 3 },
    ],
    decisions: [
      {
        decisionId: 'dec-legacy-open',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'PM',
        ask: '保留这条开放决策',
        options: [{ label: '好' }],
        status: 'open',
        createdAt: at + 4,
        updatedAt: at + 4,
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
        dismissedAt: at + 5,
        dismissNotified: true,
        createdAt: at + 5,
        updatedAt: at + 5,
      },
    ],
    discoveredEdges: [{ parent: 'chat-root', child: 'chat-pm', updatedAt: at + 6, source: 'inbox' }],
    onboardingOpened: true,
  }
}

test('v0.15.0 first-upgrade migration writes all shards losslessly, then meta.v2, then deletes only the legacy key', async () => {
  const legacy = legacyPayload()
  assert.ok(Buffer.byteLength(JSON.stringify(legacy), 'utf8') > 250 * 1024)
  assert.ok(Buffer.byteLength(JSON.stringify(legacy), 'utf8') < 256 * 1024)
  const { worker, host } = await mountRuntime({ storage: { [LEGACY_STORAGE_KEY]: legacy } })
  try {
    await settle(worker)
    const storage = host.data().storage as Record<string, unknown>
    assert.equal(LEGACY_STORAGE_KEY in storage, false, 'legacy single key is deleted after all shards land')
    const meta = storage[STORAGE_SHARD_KEYS.meta] as { schemaVersion?: number; onboardingOpened?: boolean; migratedFromLegacyAt?: number }
    assert.equal(meta?.schemaVersion, 2)
    assert.equal(meta?.onboardingOpened, true)
    assert.equal(typeof meta?.migratedFromLegacyAt, 'number')
    const cardsShard = storage[STORAGE_SHARD_KEYS.cards] as {
      cards: Record<string, { preservedNote?: string }>
      todos: { id: string }[]
    }
    assert.equal(cardsShard.cards['card-legacy']?.preservedNote, 'x'.repeat(250 * 1024), 'large card payload survives losslessly')
    assert.equal(cardsShard.todos[0]?.id, 'todo-1')
    assert.equal((storage[STORAGE_SHARD_KEYS.bindings] as unknown[]).length, 1)
    const migratedDecisions = storage[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]
    assert.equal(migratedDecisions.length, 2)
    assert.equal(migratedDecisions.find((decision) => decision.decisionId === 'dec-legacy-open')?.status, 'open')
    assert.equal(
      migratedDecisions.find((decision) => decision.decisionId === 'dec-legacy-dismissed')?.status,
      'dismissed',
    )
    assert.equal((storage[STORAGE_SHARD_KEYS.watchdog] as Record<string, unknown>)['alert-1'] != null, true)
    assert.equal((storage[STORAGE_SHARD_KEYS.edges] as unknown[]).length, 1)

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
      assert.equal((storage[STORAGE_SHARD_KEYS.decisions] as StoredDecision[]).length, 2)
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
