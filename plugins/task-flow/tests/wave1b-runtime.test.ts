import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { mountWorker, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ExecFileFn, ExecFileResult, HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import { createWorkerRuntime, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
import type { AgentCliRunResult, ListAgentClisResult, ListIssuesResult, RawRepo, Snapshot } from '../src/protocol.ts'
import type { SpawnProcess, SpawnProcessFn } from '../src/agent-clis.ts'

const TEST_DATA_ROOT = mkdtempSync(join(tmpdir(), 'task-flow-wave1b-'))
after(() => rmSync(TEST_DATA_ROOT, { recursive: true, force: true }))

const NOW = Date.now()

type FakeState = {
  bots: { id: string; name: string; agent?: string }[]
  chatsByBot: Record<string, { id: string; title: string; lastActivityAt: number; home: boolean; closed: boolean }[]>
  repos: RawRepo[]
  repoListCalls: number
  handoffs: HandoffInput[]
  nextChat: number
  ghMode: 'ok' | 'auth' | 'rate' | 'timeout'
  ghCalls: { file: string; args: string[] }[]
  agentCalls: { file: string; args: string[] }[]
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
    ghMode: 'ok',
    ghCalls: [],
    agentCalls: [],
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
      return { workerList: false, inbox: false, worktreePs: false }
    },
    lastError() {
      return null
    },
  } as unknown as OrcaCli
}

function fakeGh(target: FakeState): ExecFileFn {
  return async (file, args) => {
    target.ghCalls.push({ file, args: [...args] })
    if (target.ghMode === 'timeout') {
      return { stdout: '', stderr: 'Command failed: gh issue list', code: 1, timedOut: true }
    }
    if (target.ghMode === 'auth') {
      return { stdout: '', stderr: 'To get started with GitHub CLI, please run: gh auth login', code: 1 }
    }
    if (target.ghMode === 'rate') {
      return { stdout: '', stderr: 'API rate limit exceeded', code: 1 }
    }
    if (args[0] === 'api' && args[1] === 'user') {
      return { stdout: JSON.stringify({ login: 'owner' }), stderr: '', code: 0 }
    }
    if (args[0] === 'issue' && args[1] === 'view') {
      return {
        stdout: JSON.stringify({
          title: 'External bug report',
          body: 'x'.repeat(2000),
          author: { login: 'contributor' },
          labels: [{ name: 'bug' }],
          url: 'https://github.com/acme/webapp/issues/139',
        }),
        stderr: '',
        code: 0,
      }
    }
    const repo = args[args.indexOf('--repo') + 1] ?? 'acme/webapp'
    const rows =
      repo === 'acme/webapp'
        ? [
            {
              number: 142,
              title: 'Support multi-repo filter',
              author: { login: 'owner' },
              labels: [{ name: 'ready-for-agent' }],
              updatedAt: '2026-01-02T00:00:00Z',
              url: 'https://github.com/acme/webapp/issues/142',
            },
            {
              number: 139,
              title: 'External bug report',
              author: { login: 'contributor' },
              labels: [{ name: 'bug' }],
              updatedAt: '2026-01-01T00:00:00Z',
              url: 'https://github.com/acme/webapp/issues/139',
            },
          ]
        : [
            {
              number: 7,
              title: 'CLI issue',
              author: { login: 'owner' },
              labels: [],
              updatedAt: '2026-01-03T00:00:00Z',
              url: 'https://github.com/acme/cli-core/issues/7',
            },
          ]
    return { stdout: JSON.stringify(rows), stderr: '', code: 0 }
  }
}

function fakeAgentExec(target: FakeState): ExecFileFn {
  return async (file, args) => {
    target.agentCalls.push({ file, args: [...args] })
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0\n', stderr: '', code: 0 }
    if (args[0] === '--version' && file === 'pi') return { stdout: '1.8.0\n', stderr: '', code: 0 }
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
): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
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
        ghExecFile: fakeGh(target),
        agentCliExecFile: fakeAgentExec(target),
        agentCliSpawn: fakeSpawn(target),
        listOrcaInstalled: async () => clone(target.installedAgents),
        shellEnv: { PATH: '/usr/bin', HOME: '/home/tester' },
        platform: 'darwin',
        home: '/home/tester',
      } satisfies RuntimeDeps)
    },
    deactivate: () => runtime?.dispose(),
  }
  const worker = await mountWorker(module)
  return { worker, runtime: () => runtime }
}

test('GitHub Issues and Agent CLI RPCs stay off the regular 15s poll', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await delay(80)
    assert.equal(target.ghCalls.length, 0, 'no gh call during the regular snapshot poll')
    assert.equal(target.agentCalls.length, 0, 'no Agent CLI probe during the regular snapshot poll')
  } finally {
    await worker.deactivate()
  }
})

test('listIssues discovers GitHub repos, decorates author relations and supports discoveryOnly', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const discovery = (await worker.request('taskflow.listIssues', {
      discoveryOnly: true,
    })) as ListIssuesResult
    assert.deepEqual(discovery.repos, ['acme/cli-core', 'acme/webapp'])
    assert.deepEqual(discovery.discovered, ['acme/cli-core', 'acme/webapp'])
    assert.equal(discovery.issues.length, 0)
    assert.equal(target.ghCalls.length, 0)

    const listed = (await worker.request('taskflow.listIssues', {})) as ListIssuesResult
    assert.equal(listed.ok, true)
    assert.equal(listed.issues.length, 3)
    const ownerIssue = listed.issues.find((row) => row.issueKey === 'acme/webapp#142')!
    assert.equal(ownerIssue.authorRelation, 'owner')
    const externalIssue = listed.issues.find((row) => row.issueKey === 'acme/webapp#139')!
    assert.equal(externalIssue.authorRelation, 'external')
    // Newest updatedAt first.
    assert.equal(listed.issues[0]?.issueKey, 'acme/cli-core#7')
    // Repo filter narrows to one repo without touching the others.
    const scoped = (await worker.request('taskflow.listIssues', { repo: 'acme/webapp' })) as ListIssuesResult
    assert.equal(scoped.issues.every((row) => row.repo === 'acme/webapp'), true)
    assert.equal(scoped.issues.length, 2)
  } finally {
    await worker.deactivate()
  }
})

test('listIssues classifies gh auth / rate limit / timeout errors in Chinese with retryable flags', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    for (const [mode, kind, pattern] of [
      ['auth', 'not_logged_in', /gh auth login/],
      ['rate', 'rate_limited', /限流/],
      ['timeout', 'timeout', /超时/],
    ] as const) {
      target.ghMode = mode
      const answer = (await worker.request('taskflow.listIssues', { refresh: true })) as ListIssuesResult
      assert.equal(answer.ok, false)
      assert.equal(answer.error?.kind, kind)
      assert.equal(answer.error?.retryable, true)
      assert.match(answer.error?.message ?? '', pattern)
      assert.equal(answer.issues.length, 0)
    }
  } finally {
    await worker.deactivate()
  }
})

test('dispatchIssue sends structured context, writes issueLinks, badges the main card and dedupes', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const dispatched = await worker.request('taskflow.dispatchIssue', {
      repo: 'acme/webapp',
      number: 139,
      targetBot: 'Tester',
    })
    assert.equal(dispatched.ok, true)
    assert.equal(dispatched.newChatId, 'chat-new-1')
    assert.equal(dispatched.issueKey, 'acme/webapp#139')
    const handoff = target.handoffs[0]!
    assert.equal(handoff.bot, 'Orch')
    assert.equal(handoff.chat, 'new')
    assert.equal(handoff.type, 'handoff')
    assert.ok(handoff.body.startsWith('请交给 Tester 处理：\n'))
    for (const expected of [
      '仓库：acme/webapp',
      'Issue：#139',
      'URL：https://github.com/acme/webapp/issues/139',
      '标题：External bug report',
      '标签：bug',
      '作者：@contributor（外部用户提出（非仓库 owner））',
      '外部 Issue 协作边界',
      '正文摘要：',
    ]) {
      assert.ok(handoff.body.includes(expected), `dispatch body missing ${expected}`)
    }
    assert.equal(handoff.body.includes('x'.repeat(1201)), false, 'issue body is truncated to ≤1200 chars')

    // Storage persists one issueLinks row.
    const stored = Object.values(worker.host.data().storage)[0] as {
      issueLinks?: { issueKey: string; orchestratorChatId: string }[]
    }
    assert.equal(stored.issueLinks?.length, 1)
    assert.equal(stored.issueLinks?.[0]?.orchestratorChatId, 'chat-new-1')

    // The snapshot main card carries only the minimal issueLink badge.
    let snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    for (let attempt = 0; attempt < 20 && !snapshot.cards.some((entry) => entry.orchestratorChatId === 'chat-new-1'); attempt += 1) {
      // A write refresh can coalesce behind an in-flight poll and land its queued run right after.
      await delay(10)
      snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    }
    const card = snapshot.cards.find((entry) => entry.orchestratorChatId === 'chat-new-1')
    assert.ok(
      card,
      `the dispatched issue card lands in the board snapshot (cards: ${snapshot.cards.map((entry) => entry.cardId).join(', ')}; sessions: ${snapshot.sessions.map((entry) => entry.chatId).join(', ')})`,
    )
    assert.deepEqual(card.issueLink, {
      issueKey: 'acme/webapp#139',
      url: 'https://github.com/acme/webapp/issues/139',
    })

    // The list marks it「处理中」and a second dispatch is idempotent (no second handoff).
    const listed = (await worker.request('taskflow.listIssues', {})) as ListIssuesResult
    const linked = listed.issues.find((row) => row.issueKey === 'acme/webapp#139')
    assert.deepEqual(linked?.linked, { chatId: 'chat-new-1', bot: 'Orch' })
    const again = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 139 })
    assert.equal(again.ok, true)
    assert.equal(again.alreadyLinked, true)
    assert.equal(again.newChatId, 'chat-new-1')
    assert.equal(target.handoffs.length, 1)

    // Once the linked chat is closed, re-dispatching is allowed and replaces the one link row.
    target.chatsByBot['bot-orch'] = target.chatsByBot['bot-orch']!.map((chat) =>
      chat.id === 'chat-new-1' ? { ...chat, closed: true } : chat,
    )
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const redispatch = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 139 })
    assert.equal(redispatch.ok, true)
    assert.equal(redispatch.alreadyLinked, undefined)
    assert.equal(redispatch.newChatId, 'chat-new-2')
    assert.equal(target.handoffs.length, 2)
    const storedAfter = Object.values(worker.host.data().storage)[0] as {
      issueLinks?: { issueKey: string; orchestratorChatId: string }[]
    }
    assert.equal(storedAfter.issueLinks?.length, 1)
    assert.equal(storedAfter.issueLinks?.[0]?.orchestratorChatId, 'chat-new-2')
  } finally {
    await worker.deactivate()
  }
})

test('dispatchIssue refuses when no orchestrator bot is configured', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 142 })
    assert.equal(answer.ok, false)
    assert.match(answer.message, /编排 Bot/)
    assert.equal(target.handoffs.length, 0)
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

    // A successful install streams output via taskflow.agentCliProgress.
    target.spawnBehavior = 'success'
    const run = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'opencode',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(run.ok, true)
    assert.equal(run.exitCode, 0)
    assert.equal(target.spawns.length, 1)
    assert.equal(target.spawns[0]?.file, 'npm')
    assert.deepEqual(target.spawns[0]?.args, ['install', '-g', 'opencode-ai@latest'])
    const progress = worker.posts.filter((post) => post.event === 'taskflow.agentCliProgress')
    assert.ok(progress.length >= 2, 'progress events were posted while running')
    assert.ok(run.tail.some((line) => line.includes('added 1 package')))

    // Failure keeps the exit code + log tail.
    target.spawnBehavior = 'fail'
    const failed = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'opencode',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(failed.ok, false)
    assert.equal(failed.exitCode, 1)
    assert.equal(failed.message, '安装失败（退出码 1）')
    assert.ok(failed.tail.includes('npm ERR! code EACCES'))

    // Cancel aborts a hanging run.
    target.spawnBehavior = 'hang'
    const pending = worker.request('taskflow.runAgentCliAction', {
      cliId: 'opencode',
      action: 'install',
    }) as Promise<AgentCliRunResult>
    await delay(40)
    const hangProc = target.spawns.at(-1)!
    const cancelled = await worker.request('taskflow.cancelAgentCliAction', { cliId: 'opencode' })
    assert.equal(cancelled.ok, true)
    const result = await pending
    assert.equal(result.cancelled, true)
    assert.equal(result.message, '已取消执行')
    assert.deepEqual(hangProc.killed, ['SIGTERM'])
  } finally {
    await worker.deactivate()
  }
})

// Keep a direct reference to ExecFileResult in this file's type graph for clarity.
const _resultShape: ExecFileResult = { stdout: '', stderr: '', code: 0 }
void _resultShape

test('dispatchIssue validates targetBot before touching GitHub', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    for (const [raw, pattern] of [
      ['Tester\nrm -rf', /非法字符/],
      ['Tester\u0000', /非法字符/],
      ['Ghost', /未找到指定的首轮 Bot/],
      ['Orch', /编排 Bot 自身/],
      ['bot-orch', /编排 Bot 自身/],
    ] as const) {
      const answer = await worker.request('taskflow.dispatchIssue', {
        repo: 'acme/webapp',
        number: 139,
        targetBot: raw,
      })
      assert.equal(answer.ok, false)
      assert.match(answer.message, pattern)
      assert.equal(target.handoffs.length, 0)
    }
    assert.equal(target.ghCalls.length, 0, 'invalid targetBot is rejected before gh is called')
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
      cliId: 'opencode',
      action: 'install',
    }) as Promise<AgentCliRunResult>
    await delay(50)
    const listed = (await worker.request('taskflow.listAgentClis', {})) as ListAgentClisResult
    assert.equal(listed.activeRun?.cliId, 'opencode')
    assert.match(listed.activeRun?.commandDisplay ?? '', /npm install -g opencode-ai@latest/)
    const duplicate = (await worker.request('taskflow.runAgentCliAction', {
      cliId: 'codex',
      action: 'install',
    })) as AgentCliRunResult
    assert.equal(duplicate.ok, false)
    assert.match(duplicate.message, /已有 Agent CLI 安装任务正在执行/)
    assert.equal(target.spawns.length, 1)
    const cancelled = await worker.request('taskflow.cancelAgentCliAction', { cliId: 'opencode' })
    assert.equal(cancelled.ok, true)
    const result = await pending
    assert.equal(result.cancelled, true)
    const after = (await worker.request('taskflow.listAgentClis', {})) as ListAgentClisResult
    assert.equal(after.activeRun, null)
  } finally {
    await worker.deactivate()
  }
})

test('a vanished linked chat no longer locks the Issue as 处理中 after a full scan', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const first = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 139 })
    assert.equal(first.ok, true)
    assert.equal(first.newChatId, 'chat-new-1')
    target.chatsByBot['bot-orch'] = target.chatsByBot['bot-orch']!.filter((chat) => chat.id !== 'chat-new-1')
    await worker.request('taskflow.getSnapshot', { refresh: true })
    const listed = (await worker.request('taskflow.listIssues', {})) as ListIssuesResult
    assert.equal(listed.issues.find((row) => row.issueKey === 'acme/webapp#139')?.linked, undefined)
    const again = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 139 })
    assert.equal(again.ok, true)
    assert.equal(again.alreadyLinked, undefined)
    assert.equal(again.newChatId, 'chat-new-2')
    const stored = Object.values(worker.host.data().storage)[0] as { issueLinks?: { orchestratorChatId: string }[] }
    assert.equal(stored.issueLinks?.length, 1)
    assert.equal(stored.issueLinks?.[0]?.orchestratorChatId, 'chat-new-2')
  } finally {
    await worker.deactivate()
  }
})

test('switching the orchestrator Bot frees Issue links created under the previous Bot', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const first = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 139 })
    assert.equal(first.ok, true)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Tester' })
    const listed = (await worker.request('taskflow.listIssues', {})) as ListIssuesResult
    assert.equal(listed.issues.find((row) => row.issueKey === 'acme/webapp#139')?.linked, undefined)
    const again = await worker.request('taskflow.dispatchIssue', { repo: 'acme/webapp', number: 139 })
    assert.equal(again.ok, true)
    assert.equal(again.alreadyLinked, undefined)
    assert.equal(target.handoffs.at(-1)?.bot, 'Tester')
  } finally {
    await worker.deactivate()
  }
})

test('changing orcaCli clears the discovered GitHub repo cache', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.listIssues', { discoveryOnly: true })
    const firstCount = target.repoListCalls
    assert.ok(firstCount >= 1)
    await worker.request('taskflow.listIssues', { discoveryOnly: true })
    assert.equal(target.repoListCalls, firstCount, 'repo discovery stays cached while settings are unchanged')
    await worker.request('taskflow.saveSettings', { orcaCli: '/opt/custom/orca' })
    await worker.request('taskflow.listIssues', { discoveryOnly: true })
    const afterChange = target.repoListCalls
    assert.ok(afterChange > firstCount, 'changing orcaCli invalidates the repo cache')
    await worker.request('taskflow.listIssues', { discoveryOnly: true })
    assert.equal(target.repoListCalls, afterChange)
  } finally {
    await worker.deactivate()
  }
})
