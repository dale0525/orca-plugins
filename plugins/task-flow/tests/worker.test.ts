import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { mountWorker, type TestWorker } from 'orca/testing'
import type { HandoffInput, OrcaCli } from '../src/orca-cli.ts'
import { createWorkerRuntime, sanitizeTodos, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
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
  /** Every dispatch id the runtime actually spent a `worker-show` probe on. */
  shows: string[]
  agents: RawAgent[]
  inbox: RawInboxMessage[]
  bindings: BindingRow[]
  probes: Record<string, GitProbe>
  stops: string[]
  releases: string[]
  handoffs: HandoffInput[]
  /** When set, every `sendHandoff` fails the way the CLI does without a sender terminal. */
  handoffError: string | null
  opened: { botId: string; chatId: string }[]
  switched: string[]
  editors: string[]
  editorOpenFails: boolean
  botListCalls: number
  /**
   * A one-shot hold on one `gitProbe` call, so a test can interleave a user action with a running
   * poll. A poll probes once while it builds the snapshot and once more in the pass that decides a
   * cleanup advance, so `skip` probes of that poll pass and the next one is held until `promise`
   * resolves. One-shot on purpose: the user action's own Git inspection must never wait on the poll.
   */
  gate: { promise: Promise<void>; skip: number } | null
  /** Probes issued since the current poll started; `botList` resets it. */
  probeInPoll: number
  /** How many probes the gate actually held; the test asserts the interleaving happened. */
  probesHeld: number
  /**
   * A one-shot hold on one `sendHandoff` call, so a test can land a person's action while a watchdog
   * cycle is already mailing. One-shot on purpose: nothing else can queue behind a held handoff.
   */
  handoffGate: { promise: Promise<void> } | null
  /** Narrows which handoff the gate holds; null holds the very next one (the old behaviour). */
  handoffGateWhen: ((input: HandoffInput) => boolean) | null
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
      { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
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
    shows: [],
    agents: [],
    inbox: [],
    bindings: [],
    probes: { '/repo/.worktrees/pm': cleanProbe('/repo/.worktrees/pm', 'feat/pm') },
    stops: [],
    releases: [],
    handoffs: [],
    handoffError: null,
    opened: [],
    switched: [],
    editors: [],
    editorOpenFails: false,
    botListCalls: 0,
    gate: null,
    probeInPoll: 0,
    probesHeld: 0,
    handoffGate: null,
    handoffGateWhen: null,
  }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function fakeCli(target: FakeState): OrcaCli {
  return {
    async botList() {
      target.botListCalls += 1
      target.probeInPoll = 0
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
      target.shows.push(dispatchId)
      const detail = target.workerDetails[dispatchId]
      return detail ? clone(detail) : null
    },
    async agentList() {
      return clone(target.agents)
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path) {
      target.probeInPoll += 1
      const gate = target.gate
      if (gate && target.probeInPoll > gate.skip) {
        // Disarm before awaiting, so no later probe (the user action's own Git inspection)
        // can queue behind a held one.
        target.gate = null
        target.probesHeld += 1
        await gate.promise
      }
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
      if (target.handoffError !== null) return { ok: false, message: target.handoffError }
      const gate = target.handoffGate
      if (gate && (!target.handoffGateWhen || target.handoffGateWhen(input))) {
        // Disarm before awaiting, so a later handoff never waits on a gate that was already released.
        target.handoffGate = null
        await gate.promise
      }
      return { ok: true, message: 'chat-closeout' }
    },
    async openChat(botId, chatId) {
      target.opened.push({ botId, chatId })
      return true
    },
    async switchTerminal(terminalId) {
      target.switched.push(terminalId)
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
  throw new Error(`the worker never published a first snapshot: ${worker.logs.join(' | ')}`)
}

/** Waits until no poll is running any more, so a call count is a stable baseline. */
async function settlePolls(target: FakeState): Promise<void> {
  let seen = -1
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (target.botListCalls === seen) return
    seen = target.botListCalls
    await delay(30)
  }
}

async function mount(
  target: FakeState,
  options: Pick<RuntimeDeps, 'decide' | 'env' | 'now' | 'profileStateDbPath'> = {},
): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
  let runtime: WorkerRuntime | null = null
  const worker = await mountWorker({
    default: (orca) => {
      runtime = createWorkerRuntime(orca, {
        cli: fakeCli(target),
        now: () => Date.now(),
        // A unit test never reads the host's real profile database: it is the machine's private state.
        profileStateDbPath: null,
        ...options,
      })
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

test('opening a node asks the CLI to reveal that chat when the fast path does not confirm', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-pm', botId: 'bot-pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened, [{ botId: 'bot-pm', chatId: 'chat-pm' }])
  } finally {
    await worker.deactivate()
  }
})

test('opening a node fronts the exact session handle first, like a card click', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: true })
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-pm', botId: 'bot-pm' })
    assert.equal(answer.ok, true)
    const calls = worker.host.callsOf('terminal.focus') as { terminalId?: string }[]
    assert.equal(calls.at(-1)?.terminalId, 'orca_session_id:chat-pm')
    assert.deepEqual(target.opened, [], 'the fast path never shells out when focus confirms')
  } finally {
    await worker.deactivate()
  }
})

test('focusing a downstream chat node opens it with its bot, not a bare chat id', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // The fast path (terminal.focus) does not confirm here, so the CLI fallback must name the bot.
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'session:chat-pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened.at(-1), { botId: 'bot-pm', chatId: 'chat-pm' })
  } finally {
    await worker.deactivate()
  }
})

test('a worker focus falls back to terminal switch when terminal.focus does not confirm', async () => {
  const target = state()
  // A worker with no session id: its focus handle is the raw `structworker_`-style terminal handle.
  delete target.workerDetails.ctx_pm
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'worker:ctx_pm' })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.switched, ['term-pm'], 'terminal.focus did not confirm, so switch the terminal')
  } finally {
    await worker.deactivate()
  }
})

test('focusNode falls back to the request focusTarget when the cached node is unknown', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const answer = await worker.request('taskflow.focusNode', {
      nodeId: 'session:not-cached',
      focusTarget: { kind: 'chat', chatId: 'chat-pm', botId: 'bot-pm' },
    })
    assert.equal(answer.ok, true)
    assert.deepEqual(target.opened.at(-1), { botId: 'bot-pm', chatId: 'chat-pm' })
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

test('the prompt hook never injects into the orchestrator own turn', async () => {
  const target = state()
  // A worker running in the orchestrator's own chat: its terminal belongs to the orchestrator.
  target.workers.push({
    dispatchId: 'ctx_root',
    state: 'working',
    liveness: 'live',
    agent: 'pi',
    workspace: 'bot-home::/repo/bots/orch',
    startedAt: NOW - 5000,
    terminal: 'term-root',
  })
  target.workerDetails.ctx_root = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-root' }] } }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = [
      '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '请继续。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-root',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.equal(decision.event.prompt, prompt, 'the orchestrator own prompt goes through untouched')
  } finally {
    await worker.deactivate()
  }
})

test('the prompt hook never injects into the orchestrator own session terminals', async () => {
  const target = state()
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  // `worktree ps` names the sessions running in the bot home folder, worker or not. The root chat is
  // open too, so it must be part of the open set (otherwise the board correctly drops it as history).
  home.agents = [{ orcaSessionId: 'sess-home' }, { orcaSessionId: 'chat-root' }]
  // `agent list` names the same session by worktree id, with its terminal pane.
  target.agents = [{ orcaSessionId: 'sess-agent', paneKey: 'pane-agent', worktreeId: 'bot-home', state: 'working' }]
  const { worker } = await mount(target)
  try {
    // `agents.list` reports the bot home's own terminals as well.
    worker.host.respond('agents.list', {
      agents: [
        {
          terminalId: 'term-home',
          title: '编排会话',
          agent: 'pi',
          state: 'working',
          stateStartedAt: NOW,
          sessionId: 'sess-list',
        },
      ],
    })
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    // `agent.status.changed` reports a session no poll has seen yet.
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-event',
      terminalId: 'term-event',
      sessionId: 'sess-event',
      state: 'working',
      receivedAt: NOW,
    })
    // A downstream bot answering the orchestrator with a handoff or a question: neither may be
    // read as a dispatch to the orchestrator itself.
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (question) ────',
      'Subject: 需要裁定',
      '',
      '下游把问题回传给编排 Bot。',
    ].join('\n')
    const ownTerminals = [
      'sess-home',
      'sess-agent',
      'pane-agent',
      'term-home',
      'sess-list',
      'term-event',
      'sess-event',
      'pane-event',
      'chat-root',
      'orca_session_id:chat-root',
    ]
    for (const terminalId of ownTerminals) {
      const decision = await worker.hooks.fire('agent.prompt.before', {
        agent: 'pi',
        terminalId,
        prompt,
        inputKind: 'orchestration',
      })
      assert.equal(decision.kind, 'continue')
      if (decision.kind !== 'continue') return
      assert.equal(decision.event.prompt, prompt, `${terminalId} 属于编排 Bot，不应被注入下游协议`)
    }
    // A downstream terminal still gets the protocol: the guard is not a blanket pass.
    const downstream = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-pm',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(downstream.kind, 'continue')
    if (downstream.kind !== 'continue') return
    assert.ok(downstream.event.prompt.includes(PROTOCOL_MARKER), 'the downstream worker is still gated')
  } finally {
    await worker.deactivate()
  }
})

test('a fresh orchestrator own terminal is gated at once, inside the debounce window', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await settlePolls(target)
    const baseline = target.botListCalls
    // A terminal Orca opens in the orchestrator's home folder, seen by no poll yet.
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-fresh',
      terminalId: 'term-fresh',
      sessionId: 'sess-fresh',
      state: 'working',
      receivedAt: NOW,
    })
    // A `handoff` from a chat in the chain is exactly what the protocol hook would inject into:
    // without the live terminal set it is read as a dispatch to the orchestrator itself.
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '下游把结论回传给编排 Bot。',
    ].join('\n')
    for (const terminalId of ['term-fresh', 'sess-fresh', 'pane-fresh']) {
      const decision = await worker.hooks.fire('agent.prompt.before', {
        agent: 'pi',
        terminalId,
        prompt,
        inputKind: 'orchestration',
      })
      assert.equal(decision.kind, 'continue')
      if (decision.kind !== 'continue') return
      assert.equal(decision.event.prompt, prompt, `${terminalId} 是编排 Bot 的新终端，必须立即放行`)
    }
    assert.equal(
      target.botListCalls,
      baseline,
      'the guard must hold in memory, before the 800ms debounced refresh runs',
    )
  } finally {
    await worker.deactivate()
  }
})

test('switching the orchestrator bot drops the previous bot own terminals', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.emit('agent.status.changed', {
      workspaceId: 'bot-home',
      paneKey: 'pane-old',
      terminalId: 'term-old',
      sessionId: 'sess-old',
      state: 'working',
      receivedAt: NOW,
    })
    const prompt = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (handoff) ────',
      'Subject: 回报',
      '',
      '下游把结论回传给编排 Bot。',
    ].join('\n')
    const fire = (terminalId: string) =>
      worker.hooks.fire('agent.prompt.before', { agent: 'pi', terminalId, prompt, inputKind: 'orchestration' })

    const before = await fire('term-old')
    assert.equal(before.kind, 'continue')
    if (before.kind !== 'continue') return
    assert.equal(before.event.prompt, prompt, 'Orch 在配置里时，它的终端不被注入')

    await worker.request('taskflow.saveSettings', { orchestratorBot: 'PM' })
    // The settings change queues one more poll; wait for it, so the terminal set is rebuilt for the
    // new orchestrator instead of the one that was still running when the setting changed.
    await runtime()?.refresh()
    const after = await fire('term-old')
    assert.equal(after.kind, 'continue')
    if (after.kind !== 'continue') return
    assert.ok(
      after.event.prompt.includes(PROTOCOL_MARKER),
      '换了编排 Bot 后，旧 Bot 缓存的终端不得继续被当作编排自身',
    )
  } finally {
    await worker.deactivate()
  }
})

test('dragging a reclaimed card back out of done really undoes the cleanup', async () => {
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
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'reclaimed')
    assert.equal(snapshot.cards[0]?.lane, 'done')

    const answer = await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'in_progress' })
    assert.equal(answer.requiresInspection, false)
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.cleanupState, 'idle')
    assert.equal(snapshot.cards[0]?.archived, false)
    assert.notEqual(snapshot.cards[0]?.lane, 'done', 'the card is derived again, not stuck in done')
  } finally {
    await worker.deactivate()
  }
})

test('clearing a stale binding mails the session that still holds it', async () => {
  const target = state()
  // The orchestrator's own chat is open in its home folder, so it stays a live root.
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  target.bindings = [{ sessionId: 'chat-root', status: 'active', targetChatId: 'chat-gone', subject: '旧任务' }]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // The binding table is only read for the configured orchestrator bot's home folder.
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    const alert = snapshot.tree?.driftAlerts.find((entry) => entry.kind === 'target_chat_closed_but_bound')
    assert.ok(alert, 'the stale binding shows up as drift')
    assert.equal(alert?.targetChatId, 'chat-gone')

    const answer = await worker.request('taskflow.clearStaleBinding', {
      chatId: alert?.chatId ?? '',
      targetChatId: alert?.targetChatId ?? '',
    })
    assert.equal(answer.ok, true)
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.chat, 'chat-root')
    assert.equal(target.handoffs[0]?.bot, 'Orch')
    assert.match(target.handoffs[0]?.subject ?? '', /task-flow:unbind/)
    assert.match(target.handoffs[0]?.body ?? '', /chat-gone/)
  } finally {
    await worker.deactivate()
  }
})

test('a worktree the tier B closeout already deleted counts as cleaned, not as a probe error', async () => {
  const target = state()
  // A second worktree that exists only in the graph: not on disk and not in `worktree ps`.
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [{ kind: 'dispatch', ref: 'ctx_gone' }],
    },
  ]
  settleDownstreamWorker(target)
  target.workers.push({
    dispatchId: 'ctx_gone',
    state: 'succeeded',
    liveness: 'exited',
    agent: 'pi',
    workspace: 'wt-gone::/repo/.worktrees/gone',
    startedAt: NOW - 60_000,
    terminal: 'term-gone',
  })
  target.workerDetails.ctx_gone = { worker: { effects: [{ kind: 'terminal', sessionId: 'chat-pm' }] } }
  target.probes['/repo/.worktrees/gone'] = {
    path: '/repo/.worktrees/gone',
    isRepo: false,
    branch: null,
    hasUpstream: false,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
    error: 'fatal: cannot change to /repo/.worktrees/gone',
  }
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
      closeoutTier: 'B',
    })
    assert.equal(delegated.cleanupState, 'closing_out')

    // The closeout bot reports back on its temporary chat.
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout',
        title: '收尾',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '已推送并清理 worktree',
        home: false,
        closed: false,
      },
    ]
    // A refresh already in flight coalesces with this one, so poll until the advance lands.
    const rootCard = (snapshot: { cards: { cardId: string; cleanupState: string }[] }) =>
      snapshot.cards.find((card) => card.cardId === 'chat-root')
    let cleanupState = delegated.cleanupState
    for (let attempt = 0; attempt < 40 && cleanupState === 'closing_out'; attempt += 1) {
      await delay(25)
      const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
      cleanupState = rootCard(snapshot)?.cleanupState ?? ''
    }
    assert.notEqual(cleanupState, 'blocked', 'a deleted worktree is not a Git failure')
    assert.equal(cleanupState, 'cleaning')
  } finally {
    await worker.deactivate()
  }
})

test('a cleanup the user starts mid-poll is never overwritten by the stale advance', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // Dirty, so the stale advance would decide to block the card.
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: true,
    aheadCount: 0,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout',
        title: '收尾',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '完成',
        home: false,
        closed: false,
      },
    ]

    // Hold the poll inside the Git probe of the pass that decides the advance, then let the person
    // start a cleanup of their own. That pass probes once to build the snapshot and once more before
    // it may write, so skipping one probe of the poll holds the one that decides the write.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await settlePolls(target)
    await delay(150)
    target.gate = { promise: held, skip: 1 }
    // Safety net: a gate nobody releases may slow this test down, but it can never hang the suite.
    const watchdog = setTimeout(() => release(), 1500)
    void runtime()?.refresh()
    for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(5)
    assert.equal(target.probesHeld, 1, 'the poll is held inside the probe that decides the advance')
    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning')
    release()
    // Wait for the held pass to reach its guard instead of racing it.
    for (let attempt = 0; attempt < 100 && !worker.logs.some((line) => line.includes('跳过本次')); attempt += 1) {
      await delay(5)
    }
    clearTimeout(watchdog)
    target.gate = null

    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const card = snapshot.cards.find((candidate) => candidate.cardId === 'chat-root')
    assert.equal(card?.cleanupState, 'cleaning', 'the user action survives the stale poll')
    assert.ok(
      worker.logs.some((line) => line.includes('跳过本次')),
      'the stale write is skipped, not silently merged',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a card dragged out of the cleanup mid-poll fires none of the stale cleanup side effects', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { closeoutBot: 'Closeout' })
    const delegated = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'delegate_closeout_then_clean',
    })
    assert.equal(delegated.cleanupState, 'closing_out')
    // The closeout bot replies, so the next advance would clean the tree for real.
    target.chatsByBot['bot-closeout'] = [
      {
        id: 'chat-closeout',
        title: '收尾',
        lastActivityAt: Date.now() + 5000,
        lastSaid: '已推送',
        home: false,
        closed: false,
      },
    ]

    // Hold the poll inside the Git probe of the pass that decides the advance, then let the person
    // switch the card to another cleanup mode while that pass is held.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await settlePolls(target)
    await delay(150)
    target.gate = { promise: held, skip: 1 }
    // Safety net: a gate nobody releases may slow this test down, but it can never hang the suite.
    const watchdog = setTimeout(() => release(), 1500)
    void runtime()?.refresh()
    for (let attempt = 0; attempt < 100 && target.probesHeld === 0; attempt += 1) await delay(5)
    assert.equal(target.probesHeld, 1, 'the poll is held inside the probe that decides the advance')
    const kept = await worker.request('taskflow.executeCleanup', {
      cardId: 'chat-root',
      mode: 'keep_changes_close_sessions',
    })
    assert.equal(kept.cleanupState, 'cleaning')
    // Everything the person's own cleanup did is the baseline the stale pass must not add to.
    const stops = target.stops.length
    const releases = target.releases.length
    const handoffs = target.handoffs.length
    const progress = worker.posts.filter((post) => post.event === 'taskflow.cleanupProgress').length

    release()
    for (let attempt = 0; attempt < 100 && !worker.logs.some((line) => line.includes('跳过本次清理')); attempt += 1) {
      await delay(5)
    }
    clearTimeout(watchdog)
    target.gate = null
    await delay(50)

    assert.deepEqual(target.stops.slice(stops), [], 'no worker is stopped for the cleanup the person replaced')
    assert.deepEqual(target.releases.slice(releases), [], 'no worker is released for it either')
    assert.equal(target.handoffs.length, handoffs, 'no cleanup handoff is mailed')
    assert.equal(
      worker.posts.filter((post) => post.event === 'taskflow.cleanupProgress').length,
      progress,
      'no stale cleanup progress is published',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('跳过本次清理')),
      'the stale pass gives up instead of acting',
    )
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.cards.find((card) => card.cardId === 'chat-root')?.cleanupState, 'cleaning')
  } finally {
    await worker.deactivate()
  }
})

test('the snapshot carries a quiet health watchdog view when nothing is wrong', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.watchdog.enabled, true)
    assert.deepEqual(snapshot.watchdog.counts, { total: 0, critical: 0, warning: 0 })
    assert.deepEqual(snapshot.watchdog.alerts, [])
    assert.equal(snapshot.settings.watchdogIntervalMinutes, 5)
    assert.equal(snapshot.settings.watchdogAutoDispatch, true)
    assert.equal(snapshot.settings.watchdogStaleHours, 24)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('a reclaimable worker is released by the watchdog without mailing anyone', async () => {
  const target = state()
  target.workers = [
    {
      dispatchId: 'ctx_pm',
      state: 'succeeded',
      liveness: 'exited',
      terminalState: 'reclaimable',
      agent: 'pi',
      startedAt: NOW - 60_000,
      terminal: 'term-pm',
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const result = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    assert.deepEqual(target.releases, ['ctx_pm'])
    assert.equal(target.handoffs.length, 0, 'a safe release needs no orchestrator round trip')
    // The worker was auto-released, so it is handled: it must not clutter the drawer or the pill.
    assert.equal(result.watchdog.alerts.length, 0, 'a released worker is hidden from the drawer')
    assert.deepEqual(result.watchdog.counts, { total: 0, critical: 0, warning: 0 })
    // The attempt is still persisted, so a still-broken finding can escalate after its cooldown.
    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number; lastDispatchedAt?: number }>
    }
    const history = Object.values(persisted.watchdog ?? {})[0]
    assert.equal(history?.attempts, 1, 'the silent release is recorded in history')
    assert.equal(typeof history?.lastDispatchedAt, 'number', 'the release starts the cooldown')
  } finally {
    await worker.deactivate()
  }
})

test('a residual downstream chat is nudged to the orchestrator bot with the watchdog marker', async () => {
  const target = state()
  // A downstream chat whose worker still runs is not orphaned; only a settled tree is residual.
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const result = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, true)
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.bot, 'Orch')
    assert.equal(target.handoffs[0]?.chat, 'chat-root')
    assert.match(target.handoffs[0]?.subject ?? '', /\[task-flow:watchdog\]/)
    assert.match(target.handoffs[0]?.body ?? '', /自治处置成功请静默闭环/)
    // A nudge to the orchestrator means it is silently self-healing: hide it from the drawer.
    assert.equal(result.watchdog.alerts.length, 0, 'the nudged chat is hidden while it self-heals')
    assert.deepEqual(result.watchdog.counts, { total: 0, critical: 0, warning: 0 })
    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number }>
    }
    assert.equal(Object.values(persisted.watchdog ?? {})[0]?.attempts, 1, 'the silent nudge is recorded')

    // The cooldown keeps a second cycle from mailing the same nudge again.
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a critical watchdog finding shows up in the status bar, a warning does not', async () => {
  const target = state()
  // The downstream item claims to be in progress, but its tree has no live worker and went quiet.
  target.workers = []
  const home = target.worktrees.find((worktree) => worktree.botHome === true)
  assert.ok(home)
  home.agents = [{ orcaSessionId: 'chat-root' }]
  target.chatsByBot['bot-pm'] = [
    { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 40 * 60_000, home: false, closed: false },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    // A ghost finding is only meaningful inside a configured orchestration chain.
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.watchdog.counts.critical, 1)
    const updates = worker.host.callsOf('statusBar.update') as { text: string; tone: string }[]
    assert.match(updates.at(-1)?.text ?? '', /巡检 1/)
    assert.equal(updates.at(-1)?.tone, 'danger')
  } finally {
    await worker.deactivate()
  }
})

test('ignoring an alert for 24 hours keeps the watchdog from mailing it', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts[0]?.id ?? ''
    assert.ok(alertId.length > 0)
    const ignored = await worker.request('taskflow.ignoreWatchdogAlert', { alertId })
    assert.equal(ignored.ok, true)
    assert.equal(ignored.watchdog.alerts[0]?.status, 'ignored')
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('a manual retry bypasses the cooldown and the third attempt trips the breaker', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 1)
    // The first silent nudge is hidden from the drawer, so read its id from the persisted history.
    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, unknown>
    }
    const alertId = Object.keys(persisted.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)

    const retried = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(retried.ok, true)
    assert.equal(target.handoffs.length, 2, 'a manual retry ignores the 15 minute cooldown')
    assert.match(target.handoffs[1]?.body ?? '', /第 2\/2 次/)

    const broken = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(broken.ok, true)
    assert.equal(broken.watchdog.alerts[0]?.status, 'circuit_broken')
    assert.equal(target.handoffs.length, 3)
    assert.match(target.handoffs[2]?.subject ?? '', /\[task-flow:escalate\]/)
    assert.equal(worker.host.callsOf('notifications.show').length, 1, 'the owner is told once')

    // Repeating the escalation must not spam the orchestrator or the owner.
    await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(target.handoffs.length, 3)
    assert.equal(worker.host.callsOf('notifications.show').length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a watchdog instruction mailed to the orchestrator is never injected with the protocol', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const prompt = [
      '──── From: ORCA_SESSION_ID:AAAA (orca_session_id:chat-root) (handoff) ────',
      'Subject: [task-flow:watchdog] 自治处置：残留下游会话',
      '',
      '下游会话 chat-pm 的上游任务已关闭，它仍未关闭，需要清理。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'term-pm',
      prompt,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.equal(decision.event.prompt, prompt, 'the watchdog instruction goes through untouched')
  } finally {
    await worker.deactivate()
  }
})

test('turning the watchdog off silences the scan and the actions', async () => {
  const target = state()
  target.workers = [
    { dispatchId: 'ctx_pm', state: 'succeeded', liveness: 'exited', terminalState: 'reclaimable' },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { watchdogEnabled: false })
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.watchdog.enabled, false)
    assert.deepEqual(snapshot.watchdog.alerts, [])
    const result = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(result.ok, false)
    assert.deepEqual(target.releases, [])
  } finally {
    await worker.deactivate()
  }
})

/** A worktree whose chat is closed and whose worker is settled: exactly the leftover the probe is for. */
function orphanWorktreeState(): FakeState {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-pm'] = [
    {
      id: 'chat-pm',
      title: '执行任务',
      lastActivityAt: NOW - 3 * 24 * 3_600_000,
      home: false,
      closed: true,
    },
  ]
  return target
}

test('a dirty orphan worktree is reported with its real Git state, never as clean', async () => {
  const target = orphanWorktreeState()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: true,
    branch: 'feat/pm',
    hasUpstream: false,
    aheadCount: 2,
    isDirty: true,
    changedFiles: [{ code: 'M', path: 'src/a.ts' }],
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = snapshot.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alert, 'the leftover worktree is reported')
    assert.equal(alert?.worktreePath, '/repo/.worktrees/pm')
    assert.match(alert?.detail ?? '', /未提交改动 1 个文件/)
    assert.match(alert?.detail ?? '', /未推送提交 2 个/)
    assert.match(alert?.detail ?? '', /无上游分支/)
    assert.doesNotMatch(alert?.detail ?? '', /干净/)
    assert.equal(alert?.remediationMode, 'escalate_only')
    assert.deepEqual(target.stops, [], 'nothing is deleted or stopped automatically')
  } finally {
    await worker.deactivate()
  }
})

test('an orphan worktree whose Git probe failed is unverified, never clean', async () => {
  const target = orphanWorktreeState()
  target.probes['/repo/.worktrees/pm'] = {
    path: '/repo/.worktrees/pm',
    isRepo: false,
    branch: null,
    hasUpstream: false,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
    error: 'fatal: not a git repository',
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = snapshot.watchdog.alerts.find((entry) => entry.subKind === 'orphan_worktree')
    assert.ok(alert)
    assert.match(alert?.detail ?? '', /探测失败/)
    assert.match(alert?.detail ?? '', /待人工核查/)
    assert.doesNotMatch(alert?.detail ?? '', /干净/)
  } finally {
    await worker.deactivate()
  }
})

test('a person ignoring an alert mid-cycle keeps the ignore after the cycle persists', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const before = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alertId = before.watchdog.alerts[0]?.id ?? ''
    assert.ok(alertId.length > 0)

    // Hold the cycle inside the handoff it already planned, then let the person ignore the alert.
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    // Safety net: a gate nobody releases may slow this test down, but it can never hang the suite.
    const watchdog = setTimeout(() => release(), 1500)
    const cycle = worker.request('taskflow.runWatchdogNow', {})
    for (let attempt = 0; attempt < 100 && target.handoffs.length === 0; attempt += 1) await delay(5)
    assert.equal(target.handoffs.length, 1, 'the cycle is held inside the handoff it planned')
    const ignored = await worker.request('taskflow.ignoreWatchdogAlert', { alertId })
    assert.equal(ignored.ok, true)
    release()
    const result = await cycle
    clearTimeout(watchdog)
    target.handoffGate = null
    assert.equal(result.ok, true)

    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number; ignoredUntil?: number }>
    }
    const entry = persisted.watchdog?.[alertId]
    assert.ok(entry?.ignoredUntil, 'the concurrent ignore survives the cycle that was already running')
    assert.equal(entry?.attempts, 1, 'the attempt the cycle made is recorded too')

    const after = await worker.request('taskflow.getSnapshot', { refresh: true })
    const alert = after.watchdog.alerts.find((candidate) => candidate.id === alertId)
    assert.equal(alert?.status, 'ignored')
    assert.equal(target.handoffs.length, 1, 'the ignore lands after the one handoff the cycle planned')
  } finally {
    await worker.deactivate()
  }
})

test('local todos can be created, updated and deleted, and show up in「待分配」', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const created = await worker.request('taskflow.createTodo', { title: '  写周报  ', description: '本周总结' })
    assert.equal(created.ok, true)
    assert.equal(created.todo?.title, '写周报')
    const id = created.todo?.id as string
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(snapshot.cards.some((card) => card.todo?.title === '写周报'))

    const updated = await worker.request('taskflow.updateTodo', { id, title: '写月报' })
    assert.equal(updated.todo?.title, '写月报')
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(snapshot.cards.some((card) => card.todo?.title === '写月报'))

    const removed = await worker.request('taskflow.deleteTodo', { id })
    assert.equal(removed.ok, true)
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(!snapshot.cards.some((card) => card.todo?.id === id))

    const blank = await worker.request('taskflow.createTodo', { title: '   ' })
    assert.equal(blank.ok, false)
  } finally {
    await worker.deactivate()
  }
})

test('starting a todo without an orchestrator is refused and the todo is kept', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const created = await worker.request('taskflow.createTodo', { title: '待开始' })
    const start = await worker.request('taskflow.startTodo', { id: created.todo?.id as string })
    assert.equal(start.ok, false)
    assert.match(start.message, /请先在配置中选择编排 Bot/)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(snapshot.cards.some((card) => card.todo?.title === '待开始'), 'the user text is never dropped')
  } finally {
    await worker.deactivate()
  }
})

test('starting a todo creates a new orchestrator chat and removes the todo', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const created = await worker.request('taskflow.createTodo', { title: '一键开始', description: '正文内容' })
    const id = created.todo?.id as string
    const start = await worker.request('taskflow.startTodo', { id })
    assert.equal(start.ok, true)
    assert.equal(start.newChatId, 'chat-closeout')
    assert.equal(target.handoffs.length, 1)
    assert.equal(target.handoffs[0]?.chat, 'new', 'the new chat is created via --chat new, never bot new-chat')
    assert.equal(target.handoffs[0]?.subject, '一键开始')
    assert.equal(target.handoffs[0]?.body, '一键开始\n\n正文内容', 'the title is never dropped, the description is appended')
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.ok(!snapshot.cards.some((card) => card.todo?.id === id), 'the started todo leaves「待分配」')
  } finally {
    await worker.deactivate()
  }
})

test('a todo with a target bot and no description keeps the title and names the bot on line one', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const created = await worker.request('taskflow.createTodo', {
      title: '调研竞品',
      targetBot: '调研专家',
    })
    assert.equal(created.todo?.targetBot, '调研专家')
    const start = await worker.request('taskflow.startTodo', { id: created.todo?.id as string })
    assert.equal(start.ok, true)
    assert.equal(
      target.handoffs[0]?.body,
      '请交给 调研专家 处理：\n调研竞品',
      'the target bot is named and the title is never dropped',
    )
  } finally {
    await worker.deactivate()
  }
})


test('sanitizeTodos strips a persisted starting flag so a restart never locks a todo', () => {
  const out = sanitizeTodos([
    { id: 't1', title: '重启后', description: '', createdAt: 1, updatedAt: 1, starting: true },
    { id: 't2', title: '普通', description: 'd', createdAt: 2, updatedAt: 2 },
  ])
  assert.equal(out.length, 2)
  assert.equal('starting' in out[0]!, false, 'a persisted starting:true is stripped on load')
})

test('an in-flight todo start is memory-only: the persisted todo never carries starting', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const created = await worker.request('taskflow.createTodo', { title: '进行中', description: '' })
    const id = created.todo?.id as string
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    const startPromise = worker.request('taskflow.startTodo', { id })
    for (let attempt = 0; attempt < 100 && target.handoffs.length === 0; attempt += 1) await delay(5)
    assert.equal(target.handoffs.length, 1, 'the start is held inside the handoff')

    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.cards.find((card) => card.todo?.id === id)?.todo?.starting, true, 'the running state is visible')

    const persisted = Object.values(worker.host.data().storage)[0] as { todos?: { id: string; starting?: boolean }[] }
    const stored = persisted.todos?.find((todo) => todo.id === id)
    assert.ok(stored, 'the todo is still persisted while starting')
    assert.equal(stored?.starting, undefined, 'starting is never written to storage')

    release()
    await startPromise
  } finally {
    await worker.deactivate()
  }
})

test('the snapshot never inlines a bot avatar; getAvatar serves the bytes on demand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tf-avatar-'))
  try {
    // A real PNG header plus padding: big enough that the old inline base64 blew past 256 KiB.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(350 * 1024, 1),
    ])
    writeFileSync(join(root, 'avatar.png'), png)
    const target = state()
    target.worktrees = target.worktrees.map((worktree) =>
      worktree.botHome
        ? { ...worktree, path: root, agents: [{ orcaSessionId: 'chat-root' }] }
        : worktree,
    )
    const { worker } = await mount(target)
    try {
      await settle(worker)
      const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
      const json = JSON.stringify(snapshot)
      assert.ok(
        Buffer.byteLength(json, 'utf8') < 256 * 1024,
        `the snapshot (${Buffer.byteLength(json, 'utf8')} bytes) must stay well under 256 KiB`,
      )
      assert.ok(!json.includes('base64,'), 'no base64 data URL is inlined in the snapshot')
      const card = snapshot.cards.find((candidate) => candidate.orchestratorChatId === 'chat-root')
      assert.equal(card?.avatar.kind, 'botAvatar', 'the bot face is a lightweight reference')
      if (card?.avatar.kind === 'botAvatar') {
        assert.ok(card.avatar.fingerprint.length > 0)
        assert.ok(card.avatar.fallbackInitials.length > 0)
      }
      const avatar = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.match(avatar.dataUrl ?? '', /^data:image\/png;base64,/)
      assert.ok((avatar.fingerprint ?? '').length > 0)
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a chat jump focuses the exact session handle first, with no child process', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: true })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'session:chat-pm' })
    assert.equal(answer.ok, true)
    const calls = worker.host.callsOf('terminal.focus') as { terminalId?: string }[]
    assert.equal(calls.at(-1)?.terminalId, 'orca_session_id:chat-pm')
    assert.deepEqual(target.opened, [], 'the fast path never shells out when focus confirms')
  } finally {
    await worker.deactivate()
  }
})

test('a worker with a session handle and no switchable terminal falls back to workspace.open', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    worker.host.respond('terminal.focus', { focused: false })
    worker.host.respond('workspace.open', { opened: true })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'worker:ctx_pm' })
    assert.equal(answer.ok, true)
    assert.equal(worker.host.callsOf('workspace.open').length, 1, 'the final fallback opens the workspace')
    assert.deepEqual(target.switched, [], 'a session handle is never sent to `terminal switch`')
  } finally {
    await worker.deactivate()
  }
})

test('a workspace change clears the manual selection so the panel follows the new workspace', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.selectChat', { chatId: 'chat-pm' })
    const selected = await worker.request('taskflow.getSnapshot', {})
    assert.equal(selected.focus.mode, 'selected')
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'another-workspace', branch: 'main', displayName: 'other', terminals: [] },
    })
    await delay(60)
    const after = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.notEqual(after.focus.mode, 'selected', 'a cross-workspace move drops the manual lock')
  } finally {
    await worker.deactivate()
  }
})

test('a card jump into another workspace keeps its highlight through the switch it causes', async () => {
  const target = state()
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    // Start on the orchestrator home workspace's full flow.
    worker.host.respond('workspace.readContext', {
      workspaceId: 'bot-home',
      branch: '',
      displayName: 'orch',
      terminals: [],
    })
    await runtime()?.refresh()
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.chatId, 'chat-root')

    // Click the downstream bot, which lives in another workspace (wt-pm).
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.focusNode', { nodeId: 'session:chat-pm' })
    assert.equal(answer.ok, true)
    assert.equal(answer.highlightedNodeId, 'session:chat-pm')

    // Orca now reports the workspace switch the jump itself caused.
    worker.host.respond('workspace.readContext', { workspaceId: 'wt-pm', branch: 'feat/pm', displayName: 'pm', terminals: [] })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'wt-pm', branch: 'feat/pm', displayName: 'pm', terminals: [] },
    })
    await runtime()?.refresh()

    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.focus.mode, 'selected', 'the jump keeps its lock through its own workspace switch')
    assert.equal(snapshot.focus.chatId, 'chat-root')
    assert.equal(snapshot.focus.highlightedNodeId, 'session:chat-pm', 'the tapped node stays highlighted')
    assert.equal(snapshot.tree?.root.chatId, 'chat-root', 'the full orchestrator flow is still shown')

    // A later, hand switch to a third workspace resumes automatic following.
    worker.host.respond('workspace.readContext', { workspaceId: 'wt-exp', branch: 'feat/exp', displayName: 'exp', terminals: [] })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'wt-exp', branch: 'feat/exp', displayName: 'exp', terminals: [] },
    })
    await runtime()?.refresh()
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.notEqual(snapshot.focus.mode, 'selected', 'a later hand switch drops the lock again')
  } finally {
    await worker.deactivate()
  }
})

test('an agent status event inside the focused workspace highlights that conversation', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane-pm',
      sessionId: 'chat-pm',
      state: 'working',
      receivedAt: Date.now(),
    })
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(snapshot.focus.mode, 'active', 'the panel follows the most recent activity')
    assert.equal(snapshot.focus.chatId, 'chat-root')
    assert.match(snapshot.focus.highlightedNodeId ?? '', /ctx_pm|chat-pm/)
  } finally {
    await worker.deactivate()
  }
})

test('a downstream status report to the orchestrator gets the three-state hint', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const status = [
      '──── From: ORCA_SESSION_ID:BBBB (orca_session_id:chat-pm) (status) ────',
      'Subject: 进展',
      '',
      '后台仍在推进。',
    ].join('\n')
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'chat-root',
      prompt: status,
      inputKind: 'orchestration',
    })
    assert.equal(decision.kind, 'continue')
    if (decision.kind !== 'continue') return
    assert.ok(decision.event.prompt.includes('[task-flow-orchestrator-state:v1]'), 'the hint is appended')
    assert.ok(decision.event.prompt.includes('working'))
    assert.ok(decision.event.prompt.includes('blocked'))
    assert.ok(decision.event.prompt.includes('waiting_user'))
    assert.ok(decision.event.prompt.includes('done'))

    // A handoff (a dispatch, not a reply) and the watchdog's own mail never carry the hint.
    const handoff = status.replace('(status)', '(handoff)')
    const hopHandoff = await worker.hooks.fire('agent.prompt.before', {
      agent: 'pi',
      terminalId: 'chat-root',
      prompt: handoff,
      inputKind: 'orchestration',
    })
    assert.equal(hopHandoff.kind, 'continue')
    if (hopHandoff.kind === 'continue') {
      assert.equal(hopHandoff.event.prompt, handoff)
    }
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------------------------------ worker details and history */

test('a worker that runs in its own conversation is not torn off its dispatching chat', async () => {
  const target = state()
  // `effects` names the worker's own internal conversation, which is not a bot chat.
  target.workerDetails = {
    ctx_pm: { worker: { effects: [{ kind: 'terminal', sessionId: 'structworker-internal-1' }] } },
  }
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.equal(snapshot.cards[0]?.activeWorkerCount, 1, 'the active worker never disappears from its parent')
    assert.equal(snapshot.tree?.root.workers[0]?.dispatchId, 'ctx_pm')
    assert.equal(
      snapshot.tree?.root.workers[0]?.chatId,
      'structworker-internal-1',
      'the worker conversation is kept for focus only',
    )
    assert.deepEqual(
      snapshot.cards[0]?.embeddedNodes.filter((node) => node.kind === 'worker').map((node) => node.nodeId),
      ['worker:ctx_pm'],
    )
  } finally {
    await worker.deactivate()
  }
})

test('a failed attempt a retry already resolved never shows as a failed node', async () => {
  const target = state()
  target.itemsByBot['bot-pm'] = [
    {
      uid: 'item-pm',
      title: '执行 Item',
      status: 'in_progress',
      chat: { id: 'chat-pm' },
      links: [
        { kind: 'dispatch', ref: 'ctx_retry_1', startedAt: NOW - 30_000 },
        { kind: 'dispatch', ref: 'ctx_retry_2', startedAt: NOW - 20_000 },
      ],
    },
  ]
  target.workerDetails = {}
  target.workers = [
    {
      dispatchId: 'ctx_retry_1',
      taskId: 'task_1',
      state: 'failed',
      liveness: 'exited',
      agent: 'pi',
      startedAt: NOW - 30_000,
    },
    {
      dispatchId: 'ctx_retry_2',
      taskId: 'task_1',
      state: 'succeeded',
      liveness: 'exited',
      agent: 'pi',
      startedAt: NOW - 20_000,
    },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.deepEqual(
      snapshot.cards[0]?.embeddedNodes.filter((node) => node.status === 'failed'),
      [],
      'the resolved retry is not rendered as a live failure',
    )
    assert.equal(snapshot.cards[0]?.activeWorkerCount, 0)
  } finally {
    await worker.deactivate()
  }
})

test('the detail budget goes to live and open-item dispatches before closed history', async () => {
  const target = state()
  const closedHistory = Array.from({ length: 12 }, (_, index) => ({
    uid: `item-old-${index}`,
    title: `已结束 Item ${index}`,
    status: 'done',
    chat: { id: 'chat-root' },
    links: [{ kind: 'dispatch', ref: `ctx_old_${index}` }],
  }))
  target.itemsByBot['bot-orch'] = [
    ...closedHistory,
    {
      uid: 'item-root',
      title: '根 Item',
      status: 'in_progress',
      chat: { id: 'chat-root' },
      links: [{ kind: 'dispatch', ref: 'ctx_pm' }],
    },
  ]
  target.workerDetails = {}
  const { worker } = await mount(target)
  try {
    await settle(worker)
    assert.ok(target.shows.includes('ctx_pm'), 'the live worker is probed even when history fills the list')
  } finally {
    await worker.deactivate()
  }
})

test('a mail the CLI refused never counts as an automatic attempt', async () => {
  const target = state()
  // A settled downstream chat whose upstream is closed is the one shape the watchdog cleans up.
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  target.handoffError = 'no_active_sender_terminal: Could not determine the calling terminal'
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    const refused = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(refused.ok, true)
    const alert = refused.watchdog.alerts[0]
    assert.equal(alert?.attempts, 0, 'a refused mail is not an attempt')
    assert.equal(alert?.status, 'open', 'a refused mail never looks auto-dispatched')
    assert.match(alert?.lastActionMessage ?? '', /未送达/)
    assert.match(alert?.lastActionMessage ?? '', /no_active_sender_terminal/)
    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number; lastDispatchedAt?: number; escalatedAt?: number }>
    }
    const entry = persisted.watchdog?.[alert?.id ?? '']
    assert.equal(entry?.attempts ?? 0, 0, 'nothing is booked for a mail that never left')
    assert.equal(entry?.lastDispatchedAt, undefined, 'nothing was dispatched, so nothing is cooling down')

    // Once the identity fix lands the very next cycle mails the nudge for real, as attempt 1.
    target.handoffError = null
    const delivered = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 2, 'both cycles reached the fake CLI')
    // Once the nudge really leaves it is auto-handled: hidden, but the attempt is on record.
    assert.equal(delivered.watchdog.alerts.length, 0, 'the delivered nudge is hidden from the drawer')
    const afterPersisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number }>
    }
    assert.equal(Object.values(afterPersisted.watchdog ?? {})[0]?.attempts, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a refused escalation never trips the breaker', async () => {
  const target = state()
  settleDownstreamWorker(target)
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    // The first silent nudge is hidden from the drawer, so read its id from the persisted history.
    const persisted0 = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, unknown>
    }
    const alertId = Object.keys(persisted0.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)
    await worker.request('taskflow.triggerWatchdogAction', { alertId })

    // The third attempt is the escalation; the CLI refuses it just like the identity bug did.
    target.handoffError = 'no_active_sender_terminal'
    const refused = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(refused.ok, false, 'a manual trigger whose mail never left reports the real failure')
    assert.match(refused.message, /未送达/)
    assert.match(refused.message, /no_active_sender_terminal/)
    // A refused escalation never fakes a breaker: the alert stays hidden (still auto-dispatched).
    assert.equal(
      refused.watchdog.alerts.find((entry) => entry.id === alertId),
      undefined,
      'a local send failure never surfaces a breaker',
    )
    assert.ok(
      worker.logs.some((line) => line.includes('健康巡检自动处置未送达')),
      'the refused escalation reason is recorded',
    )
    assert.equal(
      worker.host.callsOf('notifications.show').length,
      0,
      'the notification paired with a refused escalation is skipped',
    )
    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { escalatedAt?: number; attempts?: number }>
    }
    assert.equal(
      persisted.watchdog?.[alertId]?.escalatedAt,
      undefined,
      'no escalation timestamp is written for a mail that never left',
    )
    assert.equal(persisted.watchdog?.[alertId]?.attempts, 2, 'the two real attempts are kept')

    // A real escalation delivery is still allowed to trip the breaker afterwards.
    target.handoffError = null
    const broken = await worker.request('taskflow.triggerWatchdogAction', { alertId })
    assert.equal(broken.ok, true)
    assert.equal(broken.watchdog.alerts.find((entry) => entry.id === alertId)?.status, 'circuit_broken')
    assert.equal(worker.host.callsOf('notifications.show').length, 1, 'the owner is told once it landed')
  } finally {
    await worker.deactivate()
  }
})

test('a failed escalation in a background cycle opens no breaker and no notification', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // A planned keepalive Item, so advancing the clock cannot trip the (unrelated) ghost red line.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  // A controllable clock, so the 15 minute cooldown and the escalation deadline are real time here.
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    await worker.request('taskflow.runWatchdogNow', {})
    clock.value += 16 * 60_000
    const nudged = await worker.request('taskflow.runWatchdogNow', {})
    // Both silent nudges stay hidden; read the id from the persisted history.
    assert.equal(nudged.watchdog.alerts.length, 0, 'the silently nudged alert stays hidden')
    const persistedBefore = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number }>
    }
    const alertId = Object.keys(persistedBefore.watchdog ?? {})[0] ?? ''
    assert.ok(alertId.length > 0)
    assert.equal(persistedBefore.watchdog?.[alertId]?.attempts, 2, 'two real nudges already landed')
    assert.equal(worker.host.callsOf('notifications.show').length, 0)

    // The second cooldown has expired: this cycle is the escalation, and the CLI refuses it.
    clock.value += 16 * 60_000
    target.handoffError = 'no_active_sender_terminal: Could not determine the calling terminal'
    const refused = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(refused.ok, true, 'a background cycle still finishes; only the action failed')
    assert.equal(refused.watchdog.alerts.length, 0, 'a refused escalation never surfaces as a breaker')
    assert.ok(
      worker.logs.some((line) => line.includes('健康巡检自动处置未送达')),
      'the failed escalation is surfaced in the logs',
    )
    assert.equal(worker.host.callsOf('notifications.show').length, 0, 'no paired notification is shown')
    const persisted = Object.values(worker.host.data().storage)[0] as {
      watchdog?: Record<string, { attempts?: number; escalatedAt?: number }>
    }
    assert.equal(persisted.watchdog?.[alertId]?.escalatedAt, undefined, 'no escalation stamp was written')
    assert.equal(persisted.watchdog?.[alertId]?.attempts, 2, 'the two delivered nudges stay on record')

    // A plain refresh re-applies the persisted history: still hidden, because no breaker landed.
    target.handoffError = null
    clock.value += 60_000
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.equal(
      snapshot.watchdog.alerts.find((entry) => entry.id === alertId),
      undefined,
      'the drawer never shows a breaker for an escalation that never reached anyone',
    )
  } finally {
    await worker.deactivate()
  }
})

test('a silently handled alert stays hidden through both cooldowns, then surfaces as a breaker', async () => {
  const target = state()
  settleDownstreamWorker(target)
  // A planned keepalive Item, so advancing the clock never trips the (unrelated) ghost red line.
  target.itemsByBot['bot-pm'] = [
    { uid: 'item-pm', title: '执行 Item', status: 'planned', chat: { id: 'chat-pm' } },
  ]
  target.chatsByBot['bot-orch'] = [
    { id: 'chat-root', title: '根任务', lastActivityAt: NOW - 1000, home: false, closed: true },
  ]
  // A controllable clock, so both 15 minute cooldowns and the escalation deadline are real time here.
  const clock = { value: Date.now() }
  const { worker } = await mount(target, { now: () => clock.value })
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })

    const first = await worker.request('taskflow.runWatchdogNow', {})
    assert.deepEqual(first.watchdog.counts, { total: 0, critical: 0, warning: 0 }, 'fully auto-handled: no pill noise')
    assert.equal(target.handoffs.length, 1, 'attempt 1 is mailed silently')

    clock.value += 16 * 60_000
    const second = await worker.request('taskflow.runWatchdogNow', {})
    assert.deepEqual(second.watchdog.counts, { total: 0, critical: 0, warning: 0 }, 'still hidden on the second silent attempt')
    assert.equal(target.handoffs.length, 2, 'attempt 2 is mailed after its own cooldown')

    clock.value += 16 * 60_000
    const broken = await worker.request('taskflow.runWatchdogNow', {})
    assert.equal(target.handoffs.length, 3, 'the second cooldown expires into one escalation')
    assert.deepEqual(broken.watchdog.counts, { total: 1, critical: 0, warning: 1 }, 'a real breaker surfaces again in the pill')
    const alert = broken.watchdog.alerts.find((entry) => entry.id.startsWith('orphan_chat_or_item:orphan_downstream_chat'))
    assert.equal(alert?.status, 'circuit_broken', 'the still-broken finding reappears as a breaker')
    assert.equal(worker.host.callsOf('notifications.show').length, 1, 'the owner is reminded exactly once')
  } finally {
    await worker.deactivate()
  }
})

test('the runtime reads a Bot face from the profile database once per refresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'taskflow-runtime-avatar-'))
  try {
    const home = join(root, 'bot-home')
    mkdirSync(home, { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ avatar: 'mascot:O1' }))
    writeFileSync(join(home, 'avatar.png'), png)
    const dbPath = join(root, 'profile-state.db')
    const db = new DatabaseSync(dbPath)
    try {
      db.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT NOT NULL)')
      db.prepare('INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)').run(
        'bots',
        JSON.stringify([{ id: 'bot-orch', avatar: 'upload:abc123', avatarRevision: 1 }]),
      )
    } finally {
      db.close()
    }

    const target = state()
    const botHome = target.worktrees.find((worktree) => worktree.botHome === true)
    assert.ok(botHome)
    botHome.path = home
    const { worker } = await mount(target, { profileStateDbPath: dbPath })
    try {
      await settle(worker)
      const snapshot = await worker.request('taskflow.getSnapshot', {})
      assert.equal(snapshot.cards[0]?.avatar.kind, 'botAvatar', 'the database upload wins over bot.json')
      const bytes = await worker.request('taskflow.getAvatar', { botId: 'bot-orch' })
      assert.equal(
        bytes.dataUrl,
        `data:image/png;base64,${png.toString('base64')}`,
        'the bytes come from the avatar.png the database points at',
      )
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reclaiming a card auto-unbinds the secretary exactly once', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:cleanup]')).length,
      1,
      'the cleanup handoff went to the downstream chat, not the secretary',
    )
    // Close the downstream chat so the tracked cleanup reclaims this poll.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    await runtime()?.refresh()
    const unbinds = target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'))
    assert.equal(unbinds.length, 1, 'a reclaim fires exactly one finish-line unbind')
    assert.equal(unbinds[0]?.bot, 'Orch')
    assert.equal(unbinds[0]?.chat, 'chat-root')
    // A further refresh must not re-mail it.
    await runtime()?.refresh()
    assert.equal(
      target.handoffs.filter((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')).length,
      1,
      'the unboundSent guard stops a second unbind',
    )
  } finally {
    await worker.deactivate()
  }
})

/* ------------------------------------------------------------------ 0.5.0 review fixes */

test('editing a todo can clear targetBot back to the auto decision', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    const created = await worker.request('taskflow.createTodo', {
      title: '带首轮 Bot',
      description: '',
      targetBot: 'PM',
    })
    assert.equal(created.todo?.targetBot, 'PM')
    const id = created.todo?.id as string
    let snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.match(
      snapshot.cards.find((card) => card.todo?.id === id)?.activityText ?? '',
      /PM/,
      'the card names the first-round bot before it is cleared',
    )

    const cleared = await worker.request('taskflow.updateTodo', { id, targetBot: '' })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.todo?.targetBot, undefined, 'an empty string clears the stored bot')
    snapshot = await worker.request('taskflow.getSnapshot', {})
    assert.doesNotMatch(
      snapshot.cards.find((card) => card.todo?.id === id)?.activityText ?? '',
      /PM/,
      'the cleared target no longer leaks into the card text',
    )
  } finally {
    await worker.deactivate()
  }
})

test('opening a chat without a bot id fills the session handle and the configured orchestrator bot', async () => {
  const target = state()
  const { worker } = await mount(target)
  try {
    await settle(worker)
    await worker.request('taskflow.saveSettings', { orchestratorBot: 'Orch' })
    worker.host.respond('terminal.focus', { focused: false })
    const answer = await worker.request('taskflow.openNode', { chatId: 'chat-unknown' })
    assert.equal(answer.ok, true)
    const calls = worker.host.callsOf('terminal.focus') as { terminalId?: string }[]
    assert.equal(calls.at(-1)?.terminalId, 'orca_session_id:chat-unknown')
    assert.deepEqual(target.opened, [{ botId: 'bot-orch', chatId: 'chat-unknown' }])
  } finally {
    await worker.deactivate()
  }
})

test('an unbind in flight never overwrites a card a person dragged back out', async () => {
  const target = state()
  settleDownstreamWorker(target)
  const { worker, runtime } = await mount(target)
  try {
    await settle(worker)
    // No orchestrator setting: the root tab is not in the open set, and without an orchestrator the
    // open-set filter stays fail-open so the card survives the settled worker (same as the reclaim test).
    await worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'done' })
    // Close the downstream chat so the next poll reclaims and mails the finish-line unbind.
    target.chatsByBot['bot-pm'] = [
      { id: 'chat-pm', title: '执行任务', lastActivityAt: NOW - 2000, home: false, closed: true },
    ]
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    target.handoffGate = { promise: held }
    // Hold only the finish-line unbind: an earlier cleanup handoff in the same poll passes through.
    target.handoffGateWhen = (input) => (input.subject ?? '').includes('[task-flow:unbind]')
    const safety = setTimeout(() => release(), 500)
    const poll = runtime()?.refresh()
    for (
      let attempt = 0;
      attempt < 200 && !target.handoffs.some((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]'));
      attempt += 1
    ) {
      await delay(5)
    }
    assert.ok(
      target.handoffs.some((handoff) => (handoff.subject ?? '').includes('[task-flow:unbind]')),
      'the unbind mail is in flight',
    )

    // The person drags the card back out while that mail is being awaited. The handler clears the
    // stored cleanup before its own refresh, so start it and let it reach that point before releasing.
    const movedPromise = worker.request('taskflow.moveCard', { cardId: 'chat-root', toLane: 'in_progress' })
    await delay(20)
    release()
    const moved = await movedPromise
    assert.equal(moved.ok, true, 'the drag-out lands while the unbind mail is still in flight')
    await poll
    clearTimeout(safety)
    target.handoffGate = null
    target.handoffGateWhen = null

    const persisted = Object.values(worker.host.data().storage)[0] as {
      cards?: Record<string, { cleanup?: { unboundSent?: boolean } }>
    }
    assert.equal(persisted.cards?.['chat-root']?.cleanup, undefined, 'the stale pass never writes unboundSent back')
    // A fresh read: the in-flight poll republished the stale「已完成」snapshot after the drag-out.
    const snapshot = await worker.request('taskflow.getSnapshot', { refresh: true })
    assert.notEqual(snapshot.cards.find((card) => card.cardId === 'chat-root')?.lane, 'done')
  } finally {
    await worker.deactivate()
  }
})
