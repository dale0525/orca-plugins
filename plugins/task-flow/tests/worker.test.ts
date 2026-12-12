import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mountWorker, type TestWorker } from 'orca/testing'
import type { HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import { createWorkerRuntime, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
import { PROTOCOL_MARKER } from '../src/protocol.ts'
import type {
  BindingRow,
  GitProbe,
  RawAgent,
  RawBot,
  RawChat,
  RawInboxMessage,
  RawItem,
  RawWork,
  RawWorker,
  RawWorkerShow,
  RawWorktree,
} from '../src/protocol.ts'

const NOW = Date.now()

type FakeState = {
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  itemsByBot: Record<string, RawItem[]>
  workByBot: Record<string, RawWork[]>
  worktrees: RawWorktree[]
  workers: RawWorker[]
  workerDetails: Record<string, RawWorkerShow>
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  probes: Record<string, GitProbe>
  stops: string[]
  releases: string[]
  handoffs: HandoffInput[]
  opened: { botId: string; chatId: string }[]
  editors: string[]
  editorOpenFails: boolean
  botListCalls: number
}

function cleanProbe(path: string, branch: string): GitProbe {
  return {
    path,
    isRepo: true,
    branch,
    hasUpstream: true,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
  }
}

function state(): FakeState {
  return {
    bots: [
      { id: 'bot-orch', name: 'Orch', agent: 'pi' },
      { id: 'bot-pm', name: 'PM', agent: 'pi' },
      { id: 'bot-closeout', name: 'Closeout', agent: 'pi' },
    ],
    chatsByBot: {
      'bot-orch': [
        { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: false },
      ],
      'bot-pm': [{ id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: false }],
      'bot-closeout': [],
    },
    itemsByBot: {
      'bot-orch': [
        {
          uid: 'item-root',
          title: '根 Item',
          status: 'in_progress',
          chat: { id: 'chat-root' },
          links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
        },
      ],
      'bot-pm': [{ uid: 'item-pm', title: '执行 Item', status: 'in_progress', chat: { id: 'chat-pm' } }],
      'bot-closeout': [],
    },
    workByBot: {},
    worktrees: [
      {
        worktreeId: 'wt-pm',
        path: '/repo/.worktrees/pm',
        repo: 'repo',
        branch: 'feat/pm',
        agents: [{ orcaSessionId: 'chat-pm' }],
      },
      { worktreeId: 'bot-home', path: '/home/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
    ],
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
    agents: [],
    inbox: [],
    bindings: [],
    probes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
    stops: [],
    releases: [],
    handoffs: [],
    opened: [],
    editors: [],
    editorOpenFails: false,
    botListCalls: 0,
  }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function fakeCli(target: FakeState): OrcaCli {
  return {
    async botList() {
      target.botListCalls += 1
      return clone(target.bots)
    },
    async botChats(botId) {
      return clone(target.chatsByBot[botId] ?? [])
    },
    async botItems(botId) {
      return clone(target.itemsByBot[botId] ?? [])
    },
    async botWork(botId) {
      return clone(target.workByBot[botId] ?? [])
    },
    async worktreePs() {
      return clone(target.worktrees)
    },
    async orchestrationInbox() {
      return clone(target.inbox)
    },
    async orchestrationWorkerList() {
      return clone(target.workers)
    },
    async orchestrationWorkerShow(dispatchId) {
      const detail = target.workerDetails[dispatchId]
      return detail ? clone(detail) : null
    },
    async agentList() {
      return clone(target.agents)
    },
    async gitProbe(path) {
      return clone(target.probes[path] ?? cleanProbe(path, 'main'))
    },
    async readBindings() {
      return clone(target.bindings)
    },
    async stopWorker(dispatchId) {
      target.stops.push(dispatchId)
      return true
    },
    async releaseWorker(dispatchId) {
      target.releases.push(dispatchId)
      return true
    },
    async sendHandoff(input) {
      target.handoffs.push(clone(input))
      return { ok: true, message: 'chat-closeout' }
    },
    async openChat(botId, chatId) {
      target.opened.push({ botId, chatId })
      return true
    },
    async openEditor(_pluginKey, path) {
      target.editors.push(path)
      return !target.editorOpenFails
    },
  }
}

/** A finished worker: the tree is clean, so a drag to done needs no pre-flight dialog. */
function settleDownstreamWorker(target: FakeState): void {
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      workspace: 'wt-pm::/repo/.worktrees/pm',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
      terminalState: 'active',
    },
  ]
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function settle(worker: TestWorker): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (worker.host.callsOf('statusBar.update').length >= 2) return
    await delay(20)
  }
  throw new Error('the worker never published a first snapshot')
}

async function mount(
  target: FakeState,
  options: Pick<RuntimeDeps, 'decide' | 'env'> = {},
): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
  let runtime: WorkerRuntime | null = null
  const worker = await mountWorker({
    default: (orca) => {
      runtime = createWorkerRuntime(orca, { cli: fakeCli(target), now: () => Date.now(), ...options })
    },
    deactivate: () => runtime?.dispose(),
  })
  return { worker, runtime: () => runtime }
}

test('the first refresh publishes a snapshot and keeps the status bar current', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.mode, 'orchestrator_recent')
    assert.equal(snapshot.focus.chatId, 'chat-root')
    assert.equal(snapshot.cards.length, 1)
    assert.equal(snapshot.cards[0]?.lane, 'in_progress')
    assert.equal(snapshot.cards[0]?.activeWorkerCount, 1)
    assert.equal(snapshot.tree?.root.chatId, 'chat-root')
    assert.deepEqual(snapshot.tree?.nodes.map((node) => node.chatId), ['chat-root', 'chat-pm'])
    assert.deepEqual(snapshot.bots.map((bot) => bot.name), ['Orch', 'PM', 'Closeout'])
    assert.equal(snapshot.settings.refreshSeconds, 15)
    assert.equal(snapshot.settings.enablePromptProtocolHook, true)
    assert.deepEqual(worker.refusals, [])
    const updates = worker.host.callsOf('statusBar.update') as { id: string; text: string }[]
    assert.equal(updates.at(-1)?.id, 'task-flow-status')
    assert.equal(updates.at(-1)?.text, 'Task Flow')
  } finally {
    await worker.deactivate()
  }
})

test('selecting a session locks the panel onto that chat, even a downstream one', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.selectChat', { chatId: 'chat-pm' })
    assert.equal(answer.ok, true)
    assert.equal(answer.focus.mode, 'selected')
    assert.equal(answer.focus.chatId, 'chat-pm')
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.tree?.root.chatId, 'chat-pm')
    assert.equal(snapshot.tree?.root.depth, 0)
  } finally {
    await worker.deactivate()
  }
})

test('saving the orchestrator and closeout bots persists them and refreshes', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.saveSettings', {
      orchestratorBot: 'Orch',
      closeoutBot: 'Closeout',
      refreshSeconds: 1,
    })
    assert.equal(answer.ok, true)
    assert.equal(answer.settings.orchestratorBot, 'Orch')
    assert.equal(answer.settings.closeoutBot, 'Closeout')
    assert.equal(answer.settings.refreshSeconds, 5, 'below the minimum it clamps to 5')
    assert.equal(worker.host.data().settings.orchestratorBot, 'Orch')
    assert.equal(worker.host.data().settings.closeoutBot, 'Closeout')
    assert.ok(answer.warnings.some((warning) => warning.includes('已更新设置 orchestratorBot')))
  } finally {
    await worker.deactivate()
  }
})

test('dragging a clean card to done runs the cascade without asking', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, false)
    assert.equal(answer.lane, 'done')
    assert.deepEqual(target.stops, [])
    assert.deepEqual(target.releases, ['ctx_pm'])
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.chat, 'chat-pm')
    assert.match(target.handoffs[0]?.body ?? '', /task-flow:cleanup/)

    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.lane, 'done')
    assert.equal(snapshot.cards[0]?.cleanupState, 'cleaning')
  } finally {
    await worker.deactivate()
  }
})

test('a dirty card is intercepted with the pre-flight inspection and nothing is stopped', async () => {
  const target = state()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [
      { code: 'M', path: 'src/a.ts' },
      { code: '??', path: 'notes.md' },
    ],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(answer.requiresInspection, true)
    assert.ok(answer.inspection)
    assert.equal(answer.inspection?.isClean, false)
    assert.match(answer.inspection?.reasons.join('\n') ?? '', /src\/a\.ts/)
    assert.deepEqual(target.stops, [])
    assert.equal(target.handoffs.length, 0)

    const inspected = await worker.request('taskflow.inspectCleanup', { cardId: 'chat-root' })
    assert.equal(inspected.cardId, 'chat-root')
    assert.equal(inspected.worktrees.length, 1)
    assert.equal(inspected.worktrees[0]?.hasUpstream, false)
  } finally {
    await worker.deactivate()
  }
})

test('the three cleanup modes each reach the right target', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })

    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'B',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    assert.equal(delegated.closeoutChatId, 'chat-closeout')
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.bot, 'Closeout')
    assert.equal(target.handoffs[0]?.chat, 'new')
    assert.match(target.handoffs[0]?.subject ?? '', /closeout:B/)

    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning')
    assert.match(kept.message, /保留本地改动/)
  } finally {
    await worker.deactivate()
  }
})

test('the tracked cleanup reclaims once every downstream chat closes', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal(snapshot.cards[0]?.subStatus, '已回收')
    const progress = worker.posts.filter((post) => post.event === 'taskflow.cleanupProgress')
    assert.ok(progress.length > 0)
  } finally {
    await worker.deactivate()
  }
})

test('archiving a card persists and folds it into done', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.archiveCard', { cardId: 'chat-root', archived: true })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.archived, true)
    assert.equal(snapshot.cards[0]?.lane, 'done')

    await worker.request('taskflow.archiveCard', { cardId: 'chat-root', archived: false })
    await worker.request('taskflow.getSnapshot', { refresh: true })
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.archived, false)
  } finally {
    await worker.deactivate()
  }
})

test('opening a node asks the CLI to reveal that chat', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-pm', botId: 'bot-pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened, [{ botId: 'bot-pm', chatId: 'chat-pm' }])
  } finally {
    await worker.deactivate()
  }
})

test('the prompt hook injects the protocol into an in-chain dispatch', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = [
      '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-root) (handoff) ────',
      'Subject: 开发任务',
      '',
      '请实现后端。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-1',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.ok(decision.event.prompt.includes(PROTOCOL_MARKER))
    assert.ok(decision.event.prompt.includes('请实现后端。'))
  } finally {
    await worker.deactivate()
  }
})

test('the prompt hook fails open when its own logic throws', async () => {
  const target = state()
  const { worker } = await mount(target, {
    decide: () => {
      throw new Error('boom')
    },
  })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-root) (handoff) ────\n任务'
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-1',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.equal(decision.event.prompt, prompt, 'the original prompt goes through untouched')
    assert.ok(worker.logs.some((line) => line.includes('协议注入异常')))
  } finally {
    await worker.deactivate()
  }
})

test('an agent status event triggers an immediate refresh', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const before = target.botListCalls
    await worker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: Date.now(),
    })
    for (let attempt = 0; attempt < 60 && target.botListCalls === before; attempt += 1) await delay(50)
    assert.ok(target.botListCalls > before, 'the event debounced into a real refresh')
  } finally {
    await worker.deactivate()
  }
})

test('opening the board writes the anchor file into the plugin data dir, never into a repository', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-board-'))
  try {
    const target = state()
    const { worker } = await mount(target, { env: { ORCA_USER_DATA_PATH: root } })
    try {
      await settle(worker)
      const message = (await worker.command('taskFlow.openBoard')) as string
      assert.match(message, /已打开全宽看板/)
      const expected = join(root, 'plugins-data', 'dale0525.task-flow', 'Task Flow', 'board.taskflow')
      assert.deepEqual(target.editors, [expected])
      assert.ok(existsSync(expected), 'the anchor document exists in the plugin data folder')
    } finally {
      await worker.deactivate()
    }

    target.editorOpenFails = true
    const failing = await mount(target, { env: { ORCA_USER_DATA_PATH: root } })
    try {
      await settle(failing.worker)
      const message = (await failing.worker.command('taskFlow.openBoard')) as string
      assert.match(message, /已改为打开右侧面板/)
      assert.ok(failing.worker.host.callsOf('commands.run').length > 0)
    } finally {
      await failing.worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
