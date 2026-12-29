import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { mountWorker, mockHost, type MockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ExecFileFn, HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import {
  DEEP_LIMIT,
  LEGACY_STORAGE_KEY,
  STORAGE_SHARD_KEYS,
  createWorkerRuntime,
  mergeBindings,
  observeDeliveryEvidence,
  sanitizeBindings,
  trimBindings,
  type RuntimeDeps,
  type WorkerRuntime,
} from '../src/runtime.ts'
import type {
  AgentCliRunResult,
  BindingRow,
  ListAgentClisResult,
  RawInboxMessage,
  RawRepo,
  Snapshot,
  StoredBinding,
} from '../src/protocol.ts'
import type { SpawnProcess, SpawnProcessFn } from '../src/agent-clis.ts'

const TEST_DATA_ROOT = mkdtempSync(join(tmpdir(), 'task-flow-wave1b-'))
after(() => rmSync(TEST_DATA_ROOT, { recursive: true, force: true }))

const NOW = Date.now()
function persistedState(worker: Pick<TestWorker, 'host'>): Record<string, unknown> {
  const raw = worker.host.data().storage as Record<string, unknown>
  const cardsRaw = raw[STORAGE_SHARD_KEYS.cards]
  const envelope =
    cardsRaw && typeof cardsRaw === 'object' && !Array.isArray(cardsRaw) && 'cards' in (cardsRaw as object)
      ? (cardsRaw as Record<string, unknown>)
      : null
  const meta = (raw[STORAGE_SHARD_KEYS.meta] ?? {}) as Record<string, unknown>
  return {
    cards: envelope ? envelope.cards ?? {} : cardsRaw ?? {},
    todos: envelope ? envelope.todos ?? [] : [],
    watchdog: raw[STORAGE_SHARD_KEYS.watchdog] ?? {},
    bindings: raw[STORAGE_SHARD_KEYS.bindings] ?? [],
    decisions: raw[STORAGE_SHARD_KEYS.decisions] ?? [],
    discoveredEdges: raw[STORAGE_SHARD_KEYS.edges] ?? [],
    onboardingOpened: meta.onboardingOpened,
  }
}


type FakeState = {
  bots: { id: string; name: string; agent?: string }[]
  chatsByBot: Record<string, { id: string; title: string; lastActivityAt: number; home: boolean; closed: boolean }[]>
  repos: RawRepo[]
  repoListCalls: number
  handoffs: HandoffInput[]
  nextChat: number
  agentCalls: { file: string; args: string[] }[]
  inbox: RawInboxMessage[]
  /** Every `orchestrationInbox(limit)` the runtime asked for, so a test can prove the deep sweep ran once. */
  inboxLimits: number[]
  /** When set, an `orchestrationInbox` call with this exact limit fails (returns [] + flags probe failure). */
  inboxFailsAtLimit: number | null
  /** Whether the most recent `orchestrationInbox` call failed, surfaced through `probeFailures()`. */
  lastInboxFailed: boolean
  installedAgents: { id: string; name: string }[]
  spawns: FakeProcess[]
  spawnBehavior: 'success' | 'fail' | 'hang'
}

type FakeProcess = SpawnProcess & {
  file: string
  args: string[]
  killed: string[]
  emit(stream: 'stdout' | 'stderr', text: string): void
  exit(code: number | null): void
}

function state(): FakeState {
  return {
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-tester', name: 'Tester', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [{ id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false }],
    },
    repos: [
      {
        id: 'repo-1',
        displayName: 'Web',
        gitRemoteIdentity: { canonicalKey: 'github.com/acme/webapp' },
      },
      {
        id: 'repo-2',
        displayName: 'CLI',
        gitRemoteIdentity: { canonicalKey: 'github.com/acme/cli-core' },
      },
      {
        id: 'repo-3',
        displayName: 'GitLab',
        gitRemoteIdentity: { canonicalKey: 'gitlab.com/acme/other' },
      },
    ],
    repoListCalls: 0,
    handoffs: [],
    nextChat: 1,
    agentCalls: [],
    inbox: [],
    inboxLimits: [],
    inboxFailsAtLimit: null,
    lastInboxFailed: false,
    installedAgents: [{ id: 'pi', name: 'Pi' }],
    spawns: [],
    spawnBehavior: 'success',
  }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function fakeCli(target: FakeState): OrcaCli {
  return {
    async botList() {
      return clone(target.bots)
    },
    async repoList() {
      target.repoListCalls += 1
      return clone(target.repos)
    },
    async botChats(botId) {
      return clone(target.chatsByBot[botId] ?? [])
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
    async orchestrationInbox(limit?: number) {
      target.inboxLimits.push(limit ?? 0)
      const failed = target.inboxFailsAtLimit !== null && limit === target.inboxFailsAtLimit
      target.lastInboxFailed = failed
      return failed ? [] : clone(target.inbox)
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
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path) {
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
    async stopWorker() {
      return true
    },
    async releaseWorker() {
      return { ok: true, state: 'released' as const }
    },
    async sendHandoff(input) {
      target.handoffs.push(clone(input))
      const chatId = `chat-new-${target.nextChat++}`
      target.chatsByBot['bot-orch'] = [
        ...(target.chatsByBot['bot-orch'] ?? []),
        {
          id: chatId,
          title: input.subject,
          lastActivityAt: Date.now(),
          home: false,
          closed: false,
        },
      ]
      return { ok: true, message: chatId }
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
    closeChatsSupported() {
      return true
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    botItemsFailedBots() {
      return new Set()
    },
    probeFailures() {
      return { workerList: false, inbox: target.lastInboxFailed, worktreePs: false }
    },
    lastError() {
      return null
    },
  } as unknown as OrcaCli
}

function fakeAgentExec(target: FakeState): ExecFileFn {
  return async (file, args) => {
    target.agentCalls.push({ file, args: [...args] })
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0\n', stderr: '', code: 0 }
    if (args[0] === '--version' && file === 'pi') return { stdout: '1.8.0\n', stderr: '', code: 0 }
    if (file === 'which' && args[0] === 'pi') {
      return {
        stdout: '/home/tester/.local/lib/node_modules/@earendil-works/pi-coding-agent/bin/pi\n',
        stderr: '',
        code: 0,
      }
    }
    return { stdout: '', stderr: 'spawn ENOENT', code: 1 }
  }
}

function fakeSpawn(target: FakeState): SpawnProcessFn {
  return (file, args) => {
    const dataCbs: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void)[] = []
    const exitCbs: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = []
    const proc: FakeProcess = {
      file,
      args: [...args],
      killed: [],
      onData(callback) {
        dataCbs.push(callback)
      },
      onExit(callback) {
        exitCbs.push(callback)
      },
      kill(signal) {
        proc.killed.push(signal ?? 'SIGTERM')
        for (const callback of exitCbs) callback(null, (signal ?? 'SIGTERM') as NodeJS.Signals)
      },
      emit(stream, text) {
        for (const callback of dataCbs) callback({ stream, text })
      },
      exit(code) {
        for (const callback of exitCbs) callback(code, null)
      },
    }
    target.spawns.push(proc)
    if (target.spawnBehavior === 'success') {
      queueMicrotask(() => {
        proc.emit('stdout', 'added 1 package in 2s\n')
        proc.exit(0)
      })
    } else if (target.spawnBehavior === 'fail') {
      queueMicrotask(() => {
        proc.emit('stderr', 'npm ERR! code EACCES\n')
        proc.exit(1)
      })
    }
    return proc
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function settle(worker: TestWorker): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (worker.host.callsOf('statusBar.update').length >= 2) return
    await delay(20)
  }
  throw new Error(`worker never published a snapshot: ${worker.logs.join(' | ')}`)
}

async function mount(
  target: FakeState,
  options: { host?: MockHost; mcpPort?: number | null } = {},
): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
  const { host, mcpPort } = options
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: fakeCli(target),
        now: () => Date.now(),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: TEST_DATA_ROOT },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        agentCliExecFile: fakeAgentExec(target),
        agentCliSpawn: fakeSpawn(target),
        listOrcaInstalled: async () => clone(target.installedAgents),
        shellEnv: { PATH: '/usr/bin', HOME: '/home/tester' },
        platform: 'darwin',
        home: '/home/tester',
        ...(mcpPort !== undefined ? { mcpPort } : {}),
      } satisfies RuntimeDeps)
    },
    deactivate: () => runtime?.dispose(),
  }
  const worker = host ? await mountWorker(module, { host }) : await mountWorker(module)
  return { worker, runtime: () => runtime }
}

test('Agent CLI RPCs stay off the regular 15s poll', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await delay(80)
    assert.equal(target.agentCalls.length, 0, 'no Agent CLI probe during the regular snapshot poll')
  } finally {
    await worker.deactivate()
  }
})

test('Agent CLI RPCs list, run with streaming progress, cancel, and reject unknown cli ids', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const listed = (await worker.request('taskflow.listAgentClis', {})) as ListAgentClisResult
    assert.equal(listed.ok, true)
    const pi = listed.items.find((item) => item.id === 'pi')!
    assert.equal(pi.installed, true)
    assert.equal(pi.version, '1.8.0')
    assert.equal(pi.source, 'external')
    const opencode = listed.items.find((item) => item.id === 'opencode')!
    assert.equal(opencode.installed, false)
    assert.equal(opencode.action, 'install')

    // Unknown CLI: never spawns anything.
    const unknown = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'not-a-cli',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(unknown.ok, false)
    assert.equal(target.spawns.length, 0)

    // Managed CLIs are write-protected at the backend for both update and install bypasses.
    for (const action of ['update', 'install'] as const) {
      const refused = (await worker.request('taskflow.runAgentCliAction', {
        cliId: 'opencode',
        action,
      })) as AgentCliRunResult
      assert.equal(refused.ok, false)
      assert.equal(refused.error, 'orca_managed')
      assert.match(refused.message, /托管|自动更新/)
      assert.equal(target.spawns.length, 0)
    }

    // A successful external install streams output via taskflow.agentCliProgress.
    target.spawnBehavior = 'success'
    const run = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'pi',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(run.ok, true)
    assert.equal(run.exitCode, 0)
    assert.equal(target.spawns.length, 1)
    assert.equal(target.spawns[0]?.file, 'npm')
    assert.deepEqual(target.spawns[0]?.args, ['install', '-g', '@earendil-works/pi-coding-agent@latest'])
    const progress = worker.posts.filter((post) => post.event === 'taskflow.agentCliProgress')
    assert.ok(progress.length >= 2, 'progress events were posted while running')
    assert.ok(run.tail.some((line) => line.includes('added 1 package')))

    // Failure keeps the exit code + log tail.
    target.spawnBehavior = 'fail'
    const failed = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'pi',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(failed.ok, false)
    assert.equal(failed.exitCode, 1)
    assert.equal(failed.message, '安装失败（退出码 1）')
    assert.ok(failed.tail.includes('npm ERR! code EACCES'))

    // Cancel aborts a hanging run.
    target.spawnBehavior = 'hang'
    const pending = worker.request('taskflow.runAgentCliAction', {
      cliId: 'pi',
      action: 'install',
    }) as Promise<AgentCliRunResult>
    await delay(40)
    const hangProc = target.spawns.at(-1)!
    const cancelled = await worker.request('taskflow.cancelAgentCliAction', { cliId: 'pi' })
    assert.equal(cancelled.ok, true)
    const result = await pending
    assert.equal(result.cancelled, true)
    assert.equal(result.message, '已取消执行')
    assert.deepEqual(hangProc.killed, ['SIGTERM'])
  } finally {
    await worker.deactivate()
  }
})

test('Agent CLI RPCs expose activeRun, refuse a duplicate run and clear after cancel', async () => {
  const target = state()
  target.spawnBehavior = 'hang'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const pending = worker.request('taskflow.runAgentCliAction', {
      cliId: 'pi',
      action: 'install',
    }) as Promise<AgentCliRunResult>
    await delay(50)
    const listed = (await worker.request('taskflow.listAgentClis', {})) as ListAgentClisResult
    assert.equal(listed.activeRun?.cliId, 'pi')
    assert.match(listed.activeRun?.commandDisplay ?? '', /npm install -g @earendil-works\/pi-coding-agent@latest/)
    const duplicate = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'pi',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(duplicate.ok, false)
    assert.match(duplicate.message, /已有 Agent CLI 安装任务正在执行/)
    assert.equal(target.spawns.length, 1)
    const cancelled = await worker.request('taskflow.cancelAgentCliAction', { cliId: 'pi' })
    assert.equal(cancelled.ok, true)
    const result = await pending
    assert.equal(result.cancelled, true)
    const after = (await worker.request('taskflow.listAgentClis', {})) as ListAgentClisResult
    assert.equal(after.activeRun, null)
  } finally {
    await worker.deactivate()
  }
})

test('legacy storage with issueLinks and old GitHub settings loads silently and stops writing issueLinks', async () => {
  const key = await storageKeyOf()
  const target = state()
  const legacyStorage = {
    cards: { 'chat-root': { archivedAt: 12345 } },
    watchdog: {},
    todos: [{ id: 'todo-legacy', title: '旧待办', description: '保留我', createdAt: 10, updatedAt: 20 }],
    bindings: [
      { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'Tester', status: 'active', updatedAt: 30 },
    ],
    decisions: [
      {
        decisionId: 'dec-legacy',
        sessionId: 'chat-root',
        targetChatId: 'chat-pm',
        targetBot: 'Tester',
        ask: '是否继续？',
        options: [{ label: '继续' }],
        status: 'open',
        createdAt: 40,
        updatedAt: 40,
      },
    ],
    issueLinks: [
      {
        issueKey: 'acme/webapp#139',
        url: 'https://github.com/acme/webapp/issues/139',
        orchestratorChatId: 'chat-new-1',
        bot: 'Orch',
        createdAt: 50,
      },
    ],
    onboardingOpened: true,
  }
  const host = mockHost({
    settings: {
      orchestratorBot: 'Orch',
      githubIssueExtraRepos: 'acme/extra',
      githubIssueExcludedRepos: 'acme/excluded',
    },
    storage: { [key]: legacyStorage },
  })
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    const snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.equal(snapshot.settings.orchestratorBot, 'Orch')
    const stored = persistedState(worker) as {
      cards?: Record<string, { archivedAt?: number }>
      todos?: { id: string; title: string }[]
      bindings?: StoredBinding[]
      decisions?: { decisionId: string }[]
    }
    assert.equal(stored.cards?.['chat-root']?.archivedAt, 12345)
    assert.equal(stored.todos?.[0]?.title, '旧待办')
    assert.equal(stored.bindings?.[0]?.targetChatId, 'chat-pm')
    assert.equal(stored.decisions?.[0]?.decisionId, 'dec-legacy')

    const created = (await worker.request('taskflow.createTodo', { title: '新待办' })) as { ok: boolean }
    assert.equal(created.ok, true)
    const persisted = persistedState(worker) as Record<string, unknown>
    assert.equal('issueLinks' in persisted, false, 'the removed key is never written back')
    assert.equal((persisted.todos as { title: string }[]).some((todo) => todo.title === '旧待办'), true)
    assert.equal(
      (persisted.cards as Record<string, { archivedAt?: number }>)['chat-root']?.archivedAt,
      12345,
      'cards survive the createTodo-triggered persist intact',
    )
    assert.equal(
      (persisted.bindings as StoredBinding[])[0]?.targetChatId,
      'chat-pm',
      'bindings survive the createTodo-triggered persist intact',
    )
    assert.equal(
      (persisted.decisions as { decisionId: string }[])[0]?.decisionId,
      'dec-legacy',
      'decisions survive the createTodo-triggered persist intact',
    )
    const afterWrite = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    const afterSettings = afterWrite.settings as unknown as Record<string, unknown>
    assert.equal('githubIssueExtraRepos' in afterSettings, false, 'old extra-repos setting is not exposed')
    assert.equal('githubIssueExcludedRepos' in afterSettings, false, 'old excluded-repos setting is not exposed')
  } finally {
    await worker.deactivate()
  }
})

// --- WP2 问题2：交付证据（deliveredAt / deliveredMessageId / deliveredKind） --------------------

test('sanitizeBindings keeps valid delivery evidence and drops malformed or legacy shapes', () => {
  const raw = [
    {
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'Tester',
      status: 'active',
      updatedAt: 100,
      deliveredAt: 1234,
      deliveredMessageId: '  msg-1  ',
      deliveredKind: ' handoff ',
    },
    // deliveredAt NaN / string, blank messageId, overlong kind → dropped or sliced
    {
      sessionId: 's2',
      targetChatId: 'c2',
      targetBot: 'B',
      updatedAt: 200,
      deliveredAt: Number.NaN,
      deliveredMessageId: '   ',
      deliveredKind: 'k'.repeat(40),
    },
    { sessionId: 's3', targetChatId: 'c3', targetBot: 'B', updatedAt: 300, deliveredAt: '999' },
    // An overlong messageId is sliced to 128.
    { sessionId: 's4', targetChatId: 'c4', targetBot: 'B', updatedAt: 400, deliveredMessageId: 'm'.repeat(200) },
    // Legacy row: none of the new fields exists.
    { sessionId: 's5', targetChatId: 'c5', targetBot: 'B', updatedAt: 500 },
  ] as unknown[]
  const out = sanitizeBindings(raw)
  const [a, b, c, d, e] = out
  assert.equal(a?.deliveredAt, 1234)
  assert.equal(a?.deliveredMessageId, 'msg-1')
  assert.equal(a?.deliveredKind, 'handoff')
  assert.equal(b?.deliveredAt, undefined)
  assert.equal(b?.deliveredMessageId, undefined)
  assert.equal(b?.deliveredKind, 'k'.repeat(32))
  assert.equal(c?.deliveredAt, undefined)
  assert.equal(d?.deliveredMessageId, 'm'.repeat(128))
  assert.equal('deliveredAt' in (e as StoredBinding), false)
  // trimBindings spreads the object, so the new fields survive the newest-200 trim unchanged.
  const trimmed = trimBindings([
    { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'Tester', status: 'active', updatedAt: 100, deliveredAt: 1234, deliveredMessageId: 'msg-1', deliveredKind: 'handoff' },
  ])
  assert.equal(trimmed[0]?.deliveredAt, 1234)
  assert.equal(trimmed[0]?.deliveredKind, 'handoff')
})

test('mergeBindings carries delivery evidence onto the rendered binding row, legacy rows untouched', () => {
  const stored: StoredBinding[] = [
    {
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'Tester',
      status: 'active',
      deliveredAt: 5000,
      deliveredMessageId: 'm-1',
      deliveredKind: 'reply',
      updatedAt: 6000,
    },
  ]
  const legacy: BindingRow[] = [
    { sessionId: 'legacy-root', targetChatId: 'legacy-pm', targetBot: 'B', status: 'active', updatedAt: '2020-01-01T00:00:00.000Z' },
  ]
  const rows = mergeBindings(stored, legacy)
  const storedRow = rows.find((row) => row.targetChatId === 'chat-pm')!
  assert.equal(storedRow.deliveredAt, 5000)
  assert.equal(storedRow.deliveredMessageId, 'm-1')
  assert.equal(storedRow.deliveredKind, 'reply')
  const legacyRow = rows.find((row) => row.targetChatId === 'legacy-pm')!
  assert.equal('deliveredAt' in legacyRow, false)
  assert.equal('deliveredKind' in legacyRow, false)
})

test('observeDeliveryEvidence records downstream→orchestrator replies, ignores dispatch direction and released bindings', () => {
  const at = '2026-01-02T03:04:05.000Z'
  const ts = Date.parse(at)
  const bindings: StoredBinding[] = [
    { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'Tester', status: 'active', updatedAt: 1 },
    { sessionId: 'chat-root', targetChatId: 'chat-old', targetBot: 'Tester', status: 'released', updatedAt: 1 },
  ]

  // A return handoff with no `Re:` subject is still a return (downstream chat-pm → orchestrator chat-root).
  const handoff = observeDeliveryEvidence(bindings, [
    { id: 'm-handoff', from_handle: 'chat-pm', to_handle: 'chat-root', type: 'handoff', subject: '结果汇报', created_at: at },
  ])
  assert.equal(handoff.changed, true)
  const pm = handoff.bindings.find((b) => b.targetChatId === 'chat-pm')!
  assert.equal(pm.deliveredAt, ts)
  assert.equal(pm.deliveredMessageId, 'm-handoff')
  assert.equal(pm.deliveredKind, 'handoff')
  assert.equal(handoff.bindings.find((b) => b.targetChatId === 'chat-old')!.deliveredAt, undefined)

  // A dispatch-direction handoff (orchestrator → downstream) is not evidence.
  const dispatch = observeDeliveryEvidence(bindings, [
    { id: 'm-dispatch', from_handle: 'chat-root', to_handle: 'chat-pm', type: 'handoff', subject: '派单', created_at: at },
  ])
  assert.equal(dispatch.changed, false)

  // A released binding never records evidence even on a genuine reply.
  const released = observeDeliveryEvidence(bindings, [
    { id: 'm-old', from_handle: 'chat-old', to_handle: 'chat-root', type: 'reply', subject: '完成', created_at: at },
  ])
  assert.equal(released.changed, false)

  // A `Re:`/`回复:` subject with an empty type still counts (kind defaults to 'reply').
  const re = observeDeliveryEvidence(bindings, [
    { id: 'm-re', from_handle: 'chat-pm', to_handle: 'chat-root', type: '', subject: 'Re: 进度', created_at: at },
  ])
  assert.equal(re.bindings.find((b) => b.targetChatId === 'chat-pm')!.deliveredKind, 'reply')

  // An older message never overwrites newer recorded evidence.
  const newer: StoredBinding[] = [
    { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'Tester', status: 'active', updatedAt: 1, deliveredAt: ts, deliveredMessageId: 'newer', deliveredKind: 'reply' },
  ]
  const older = observeDeliveryEvidence(newer, [
    { id: 'm-older', from_handle: 'chat-pm', to_handle: 'chat-root', type: 'reply', subject: '早', created_at: new Date(ts - 60_000).toISOString() },
  ])
  assert.equal(older.changed, false)
  assert.equal(older.bindings[0]?.deliveredMessageId, 'newer')
})

test('observeDeliveryEvidence scopes direction to the binding real ancestor chain (nested / multi-orchestrator)', () => {
  const at = '2026-01-02T03:04:05.000Z'
  const ts = Date.parse(at)
  // A→B is the binding under test; D→X is an unrelated orchestrator; P→A makes P a real ancestor of A.
  const bindings: StoredBinding[] = [
    { sessionId: 'A', targetChatId: 'B', targetBot: 'T1', status: 'active', updatedAt: 1 },
    { sessionId: 'D', targetChatId: 'X', targetBot: 'T2', status: 'active', updatedAt: 1 },
    { sessionId: 'P', targetChatId: 'A', targetBot: 'T3', status: 'active', updatedAt: 1 },
  ]
  const aToB = (result: { bindings: StoredBinding[] }): StoredBinding =>
    result.bindings.find((b) => b.targetChatId === 'B')!

  // B reports to D (an unrelated orchestrator, NOT in A's lineage) → must not become A→B's evidence.
  for (const type of ['handoff', 'status'] as const) {
    const viaHandoff = observeDeliveryEvidence(bindings, [
      { id: `m-b-to-d-${type}`, from_handle: 'B', to_handle: 'D', type, subject: '给别的编排', created_at: at },
    ])
    assert.equal(viaHandoff.changed, false, `B→D (${type}) is not A→B evidence`)
    assert.equal(aToB(viaHandoff).deliveredAt, undefined)
  }
  // A `Re:` subject to a non-ancestor is likewise ignored.
  const reToD = observeDeliveryEvidence(bindings, [
    { id: 'm-b-to-d-re', from_handle: 'B', to_handle: 'D', type: '', subject: 'Re: 别的线程', created_at: at },
  ])
  assert.equal(reToD.changed, false, 'a Re: to a non-ancestor is not A→B evidence')

  // B reports to its own orchestrator A → recorded.
  const toOwn = observeDeliveryEvidence(bindings, [
    { id: 'm-b-to-a', from_handle: 'B', to_handle: 'A', type: 'status', subject: '进度', created_at: at },
  ])
  assert.equal(toOwn.changed, true)
  assert.equal(aToB(toOwn).deliveredAt, ts)
  assert.equal(aToB(toOwn).deliveredMessageId, 'm-b-to-a')
  assert.equal(aToB(toOwn).deliveredKind, 'status')

  // B reports to P (a real ancestor of A) → also recorded for A→B.
  const toAncestor = observeDeliveryEvidence(bindings, [
    { id: 'm-b-to-p', from_handle: 'B', to_handle: 'P', type: 'handoff', subject: '向上汇报', created_at: at },
  ])
  assert.equal(toAncestor.changed, true)
  assert.equal(aToB(toAncestor).deliveredAt, ts)
  assert.equal(aToB(toAncestor).deliveredKind, 'handoff')
})

/** Seeded legacy single-key storage for migration-sensitive tests. */
async function storageKeyOf(): Promise<string> {
  return LEGACY_STORAGE_KEY
}

/** A host whose plugin storage already holds the given bindings (plus otherwise-empty state). */
function seededHost(key: string, bindings: StoredBinding[]): MockHost {
  return mockHost({
    storage: {
      [key]: { cards: {}, watchdog: {}, todos: [], bindings, decisions: [], onboardingOpened: true },
    },
  })
}

async function waitForMcpUrl(runtime: () => WorkerRuntime | null): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const url = runtime()?.mcpUrl
    if (url) return url
    await delay(20)
  }
  throw new Error('the MCP endpoint never started')
}

async function mcpCall(url: string, name: string, args: unknown): Promise<{
  isError?: boolean
  result: { ok: boolean; [key: string]: unknown }
}> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const payload = (await response.json()) as { result: { isError?: boolean; content: { text: string }[] } }
  return {
    ...(payload.result.isError ? { isError: true } : {}),
    result: JSON.parse(payload.result.content[0]!.text) as { ok: boolean; [key: string]: unknown },
  }
}

test('observing a downstream→orchestrator return persists delivery evidence across inbox scroll', async () => {
  const key = await storageKeyOf()
  const target = state()
  const at = '2026-01-02T03:04:05.000Z'
  const ts = Date.parse(at)
  target.inbox = [{ id: 'm-handoff', from_handle: 'chat-pm', to_handle: 'chat-root', type: 'handoff', subject: '结果汇报', created_at: at }]
  const host = seededHost(key, [
    { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'Tester', status: 'active', updatedAt: 10 },
  ])
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    let stored = persistedState(worker) as { bindings?: StoredBinding[] }
    let binding = stored.bindings?.find((b) => b.targetChatId === 'chat-pm')!
    assert.equal(binding.deliveredAt, ts)
    assert.equal(binding.deliveredMessageId, 'm-handoff')
    assert.equal(binding.deliveredKind, 'handoff')

    // Simulate the reply scrolling out of the 60-row inbox window: a fresh refresh must not lose it.
    target.inbox = []
    await worker.request('taskflow.getSnapshot', { refresh: true })
    stored = persistedState(worker) as { bindings?: StoredBinding[] }
    binding = stored.bindings?.find((b) => b.targetChatId === 'chat-pm')!
    assert.equal(binding.deliveredAt, ts, 'delivery evidence is persisted, not re-derived from the live inbox')
    assert.equal(binding.deliveredMessageId, 'm-handoff')
  } finally {
    await worker.deactivate()
  }
})

test('cold-start deep-window edge backfill sweeps DEEP_LIMIT once, never on the 15s poll', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    assert.equal(
      target.inboxLimits.filter((limit) => limit === DEEP_LIMIT).length,
      1,
      'the first full scan sweeps the deep window exactly once',
    )
    assert.equal(
      target.inboxLimits.every((limit) => limit === DEEP_LIMIT || limit === 60),
      true,
      'every other inbox probe stays on the normal 60-row window',
    )
    // Another refresh (a Fast Poll) must not re-run the deep sweep: the latch is per process start.
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.inboxLimits.filter((limit) => limit === DEEP_LIMIT).length,
      1,
      'the deep sweep is not repeated after startup',
    )
  } finally {
    await worker.deactivate()
  }
})

test('cold-start deep-window backfill still runs once when the store already has edges (restart)', async () => {
  const key = await storageKeyOf()
  const target = state()
  const host = mockHost({
    storage: {
      [key]: {
        cards: {},
        watchdog: {},
        todos: [],
        bindings: [],
        decisions: [],
        discoveredEdges: [
          { parent: 'chat-old', child: 'chat-older', updatedAt: Date.now() - 1000, source: 'inbox' },
        ],
        onboardingOpened: true,
      },
    },
  })
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    assert.equal(
      target.inboxLimits.filter((limit) => limit === DEEP_LIMIT).length,
      1,
      'a restart whose store is not empty still backfills once (the latch is not keyed on storage)',
    )
  } finally {
    await worker.deactivate()
  }
})

test('P2-1: a failed cold-start deep sweep does not latch — the next full scan retries', async () => {
  const target = state()
  target.inboxFailsAtLimit = DEEP_LIMIT
  const { worker } = await mount(target)
  try {
    await settle(worker)
    assert.equal(
      target.inboxLimits.filter((limit) => limit === DEEP_LIMIT).length,
      1,
      'the first full scan attempted the deep sweep',
    )
    assert.equal(target.lastInboxFailed, true, 'the deep sweep failed')

    // Heal the probe, then force another full scan: the latch must still be open so it retries.
    target.inboxFailsAtLimit = null
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.inboxLimits.filter((limit) => limit === DEEP_LIMIT).length,
      2,
      'the deep sweep retried after the failure (the latch was not set on failure)',
    )
    assert.equal(target.lastInboxFailed, false)

    // Now it succeeded and latched: a further full scan must not sweep the deep window again.
    await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      target.inboxLimits.filter((limit) => limit === DEEP_LIMIT).length,
      2,
      'once a deep sweep succeeds the latch closes',
    )
  } finally {
    await worker.deactivate()
  }
})

test('dispatch-direction handoffs and released bindings never record delivery evidence', async () => {
  const key = await storageKeyOf()
  const target = state()
  const at = '2026-01-02T03:04:05.000Z'
  target.inbox = [
    { id: 'm-dispatch', from_handle: 'chat-root', to_handle: 'chat-pm', type: 'handoff', subject: '派单', created_at: at },
    { id: 'm-release', from_handle: 'chat-old', to_handle: 'chat-root', type: 'reply', subject: '完成', created_at: at },
  ]
  const host = seededHost(key, [
    { sessionId: 'chat-root', targetChatId: 'chat-pm', targetBot: 'Tester', status: 'active', updatedAt: 10 },
    { sessionId: 'chat-root', targetChatId: 'chat-old', targetBot: 'Tester', status: 'released', updatedAt: 10 },
  ])
  const { worker } = await mount(target, { host })
  try {
    await settle(worker)
    const stored = persistedState(worker) as { bindings?: StoredBinding[] }
    assert.equal(stored.bindings?.find((b) => b.targetChatId === 'chat-pm')!.deliveredAt, undefined)
    assert.equal(stored.bindings?.find((b) => b.targetChatId === 'chat-old')!.deliveredAt, undefined)
  } finally {
    await worker.deactivate()
  }
})

test('re-dispatch refreshes updatedAt and clears stale delivery evidence', async () => {
  const key = await storageKeyOf()
  const target = state()
  target.chatsByBot['bot-tester'] = [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW, home: false, closed: false }]
  const host = seededHost(key, [
    {
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'Tester',
      status: 'active',
      updatedAt: 1000,
      deliveredAt: 2000,
      deliveredMessageId: 'old-msg',
      deliveredKind: 'reply',
    },
  ])
  const { worker, runtime } = await mount(target, { host, mcpPort: 0 })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const url = await waitForMcpUrl(runtime)
    const before = persistedState(worker) as { bindings?: StoredBinding[] }
    assert.equal(before.bindings?.find((b) => b.targetChatId === 'chat-pm')?.deliveredAt, 2000)

    const dispatch = await mcpCall(url, 'taskflow_dispatch', {
      sessionId: 'chat-root',
      targetBot: 'Tester',
      roleTopic: '重派',
      body: '重新派单',
      chatId: 'chat-pm',
      currentAction: '重做',
    })
    assert.equal(dispatch.result.ok, true)

    const after = persistedState(worker) as { bindings?: StoredBinding[] }
    const binding = after.bindings?.find((b) => b.targetChatId === 'chat-pm')!
    assert.equal(binding.deliveredAt, undefined, 'a re-dispatch clears the old delivery evidence')
    assert.equal(binding.deliveredMessageId, undefined)
    assert.equal(binding.deliveredKind, undefined)
    assert.ok(binding.updatedAt > 1000, 'a re-dispatch refreshes updatedAt')
  } finally {
    await worker.deactivate()
  }
})

test('a taskflow_report deliveredAt is monotonic: the observer never rolls a later report back', () => {
  const reportTs = Date.parse('2026-02-01T00:00:00.000Z')
  const binding: StoredBinding[] = [
    {
      sessionId: 'chat-root',
      targetChatId: 'chat-pm',
      targetBot: 'Tester',
      status: 'active',
      updatedAt: 1,
      deliveredAt: reportTs,
      deliveredMessageId: 'msg-report',
      deliveredKind: 'report',
    },
  ]
  // An older return message can never lower a report-written delivery timestamp.
  const older = observeDeliveryEvidence(binding, [
    {
      id: 'm-old',
      from_handle: 'chat-pm',
      to_handle: 'chat-root',
      type: 'handoff',
      subject: '早先汇报',
      created_at: new Date(reportTs - 60_000).toISOString(),
    },
  ])
  assert.equal(older.changed, false)
  assert.equal(older.bindings[0]!.deliveredAt, reportTs)
  assert.equal(older.bindings[0]!.deliveredMessageId, 'msg-report')
  assert.equal(older.bindings[0]!.deliveredKind, 'report')

  // A strictly newer return advances it (still max-monotonic).
  const newer = observeDeliveryEvidence(binding, [
    {
      id: 'm-new',
      from_handle: 'chat-pm',
      to_handle: 'chat-root',
      type: 'handoff',
      subject: '后续汇报',
      created_at: new Date(reportTs + 60_000).toISOString(),
    },
  ])
  assert.equal(newer.changed, true)
  assert.equal(newer.bindings[0]!.deliveredAt, reportTs + 60_000)
})
