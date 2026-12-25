import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGraph, slimTreeForSnapshot, type GraphInput } from '../src/graph-builder.ts'
import { DEFAULT_SETTINGS, hardTrimSnapshot, trimSnapshotForWire } from '../src/runtime.ts'
import { watchdogView } from '../src/watchdog.ts'
import { snapshotSignature } from '../src/protocol.ts'
import type {
  BoardCard,
  ChangedFile,
  FlowCardNode,
  GitProbe,
  RawBot,
  RawChat,
  RawItem,
  RawWork,
  RawWorker,
  RawItemLink,
  RawWorktree,
  Snapshot,
} from '../src/protocol.ts'

const NOW = 1_700_000_000_000
const HISTORY_PER_CARD = 100

/**
 * The resident snapshot must never approach the host's 256 KiB post cap. This builds a deliberately
 * large world — 12 bots, 20 orchestrator cards, several worktrees per card, hundreds of changed files
 * and a long Worker history per card — then asserts the *wire* snapshot is far under 200 KiB while the
 * raw graph (with every changedFiles list and historical worker) would blow well past it.
 */
function bigInput(): GraphInput {
  const bots: RawBot[] = Array.from({ length: 12 }, (_, index) => ({
    id: `bot-${index}`,
    name: index === 0 ? 'Orch' : `Bot${index}`,
    agent: 'pi',
  }))
  const chatsByBot: Record<string, RawChat[]> = {}
  const itemsByBot: Record<string, RawItem[]> = {}
  const workByBot: Record<string, RawWork[]> = {}
  for (const bot of bots) {
    chatsByBot[bot.id] = []
    itemsByBot[bot.id] = []
    workByBot[bot.id] = []
  }
  const workers: RawWorker[] = []
  const workerDetails: GraphInput['workerDetails'] = {}
  const worktrees: RawWorktree[] = []
  const gitProbes: Record<string, GitProbe> = {}
  const changedFiles = (tag: string): ChangedFile[] =>
    Array.from({ length: 400 }, (_, index) => ({ code: 'M', path: `${tag}/src/module-${index}.ts` }))

  for (let card = 0; card < 20; card += 1) {
    const rootId = `chat-root-${card}`
    const childBot = bots[(card % 11) + 1]!
    const childId = `chat-child-${card}`
    chatsByBot['bot-0']!.push({
      id: rootId,
      title: `编排会话 ${card}`,
      lastActivityAt: NOW - card * 1000,
      home: false,
      closed: false,
    })
    chatsByBot[childBot.id]!.push({
      id: childId,
      title: `下游会话 ${card}`,
      lastActivityAt: NOW - card * 1000 - 500,
      home: false,
      closed: false,
    })

    const liveDispatch = `ctx-${card}`
    const links: RawItemLink[] = [{ kind: 'dispatch', ref: liveDispatch }]
    workers.push({
      dispatchId: liveDispatch,
      state: 'working',
      liveness: 'live',
      agent: 'pi',
      workspace: `wt-${card}-0::/repo/wt-${card}-0`,
      startedAt: NOW - 5000,
      terminal: `term-${card}`,
    })
    workerDetails[liveDispatch] = { worker: { effects: [{ kind: 'terminal', sessionId: childId }] } }
    // A long closed history a card never needs to re-send: each attempt is linked, so it really
    // lands in the tree AND the card's worker list before slimming trims it away.
    for (let history = 0; history < HISTORY_PER_CARD; history += 1) {
      const dispatchId = `ctx-${card}-h${history}`
      links.push({ kind: 'dispatch', ref: dispatchId, startedAt: NOW - 100_000 - history * 1000 })
      workers.push({
        dispatchId,
        taskId: `task-${card}-${history}`,
        state: 'succeeded',
        liveness: 'exited',
        agent: 'pi',
        workspace: `wt-${card}-0::/repo/wt-${card}-0`,
        startedAt: NOW - 100_000 - history * 1000,
        terminal: `term-${card}-h${history}`,
      })
    }

    itemsByBot['bot-0']!.push({
      uid: `item-root-${card}`,
      title: `根 Item ${card}`,
      status: 'in_progress',
      chat: { id: rootId },
      links: [{ kind: 'dispatch', ref: liveDispatch }],
    })
    itemsByBot[childBot.id]!.push({
      uid: `item-child-${card}`,
      title: `子 Item ${card}`,
      status: 'in_progress',
      chat: { id: childId },
      links,
    })

    for (let worktreeIndex = 0; worktreeIndex < 3; worktreeIndex += 1) {
      const path = `/repo/wt-${card}-${worktreeIndex}`
      worktrees.push({
        worktreeId: `wt-${card}-${worktreeIndex}`,
        path,
        repo: `repo-${card}`,
        branch: `feat/${card}-${worktreeIndex}`,
        agents: [{ orcaSessionId: worktreeIndex === 0 ? childId : `sess-${card}-${worktreeIndex}` }],
      })
      gitProbes[path] = {
        path,
        isRepo: true,
        branch: `feat/${card}-${worktreeIndex}`,
        hasUpstream: true,
        aheadCount: 0,
        isDirty: true,
        changedFiles: changedFiles(`wt-${card}-${worktreeIndex}`),
      }
    }
  }

  return {
    now: NOW,
    orchestratorBot: '',
    bots,
    chatsByBot,
    itemsByBot,
    workByBot,
    worktrees,
    workers,
    workerDetails,
    agents: [],
    inbox: [],
    bindings: Array.from({ length: 20 }, (_, card) => ({
      sessionId: `chat-root-${card}`,
      targetChatId: `chat-child-${card}`,
      status: 'working',
      currentAction: `正在推进 ${card}`,
    })),
    gitProbes,
    cardStates: {},
    focusedWorkspace: null,
    selectedChatId: null,
    todos: [],
  }
}

function wireSnapshot(input: GraphInput): Snapshot {
  const graph = buildGraph(input)
  return trimSnapshotForWire({
    generatedAt: NOW,
    focus: graph.focus,
    tree: graph.trees[0] ?? null,
    cards: graph.cards,
    sessions: graph.sessions,
    bots: input.bots.map((bot) => ({ id: bot.id, name: bot.name, agent: bot.agent ?? null })),
    todos: [],
    orchestratorConfigured: graph.orchestratorConfigured,
    cliError: null,
    settings: DEFAULT_SETTINGS,
    statusBar: graph.statusBar,
    watchdog: { enabled: false, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0 } },
    mobileWeb: { enabled: false, listening: false, port: null, configuredPort: 41744, addresses: [] },
    warnings: [],
  })
}

test('a large resident snapshot slims well under 200 KiB on the wire', () => {
  const input = bigInput()
  const graph = buildGraph(input)
  assert.equal(graph.cards.length, 20, 'the world really has twenty cards')

  // The raw graph carries every changedFiles list and the whole closed Worker history: it is big.
  const rawBytes = Buffer.byteLength(
    JSON.stringify({ tree: graph.trees[0], cards: graph.cards }),
    'utf8',
  )
  assert.ok(rawBytes > 200 * 1024, `the un-slimmed graph (${rawBytes} bytes) would breach the cap`)

  const snapshot = wireSnapshot(input)
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
  assert.ok(bytes < 200 * 1024, `the wire snapshot (${bytes} bytes) must stay well under 200 KiB`)

  // The slimming is real: no changedFiles and no deep tree history ride along.
  const json = JSON.stringify(snapshot)
  assert.ok(!json.includes('module-399.ts'), 'no changedFiles list is shipped in the snapshot')
  assert.ok(snapshot.tree, 'the focused tree is still present')
  assert.equal(snapshot.tree?.root.children.length, 0, 'the deep node recursion is broken')
  for (const node of snapshot.tree?.nodes ?? []) assert.equal(node.workers.length, 0, 'node history is dropped')
  // Only the live worker stays on a card; the closed history is trimmed away.
  const firstCard = snapshot.cards[0]!
  assert.ok(firstCard.workers.length <= 2, `expected a trimmed worker list, got ${firstCard.workers.length}`)
})

test('a big snapshot where every card carries an issueLink badge still stays under 200 KiB', () => {
  const snapshot = wireSnapshot(bigInput())
  const withBadges: Snapshot = {
    ...snapshot,
    cards: snapshot.cards.map((card, index) => ({
      ...card,
      issueLink: {
        issueKey: `acme/webapp#${100 + index}`,
        url: `https://github.com/acme/webapp/issues/${100 + index}`,
      },
    })),
  }
  assert.equal(withBadges.cards.every((card) => card.issueLink !== undefined), true)
  const bytes = Buffer.byteLength(JSON.stringify(withBadges), 'utf8')
  assert.ok(bytes < 200 * 1024, `snapshot with issueLink badges (${bytes} bytes) stays under 200 KiB`)
})

test('large needs-you questions/images are stripped from the wire snapshot and watchdog view', () => {
  const input = bigInput()
  const marker = 'HUGE_QUESTION_PAYLOAD_MARKER'
  const question = {
    eventId: 'evt-big',
    text: `${marker} ${'请选择发布策略 '.repeat(2000)}`,
    gist: `${marker} gist ${'摘要'.repeat(2000)}`,
    decisions: [
      {
        question: `${marker} 是否切换灰度方案？`,
        replies: [{ label: '切换', detail: 'x'.repeat(2000), recommended: true }, { label: '保持' }],
      },
    ],
    images: Array.from({ length: 40 }, (_, index) => ({
      name: `shot-${index}.png`,
      dataUrl: `${marker}-IMAGE-${index}-${'A'.repeat(4000)}`,
    })),
  }
  for (const botItems of Object.values(input.itemsByBot)) {
    for (const item of botItems) item.question = question
  }
  const snapshot = wireSnapshot(input)
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
  assert.ok(bytes < 200 * 1024, `the wire snapshot with huge questions stays under 200 KiB (${bytes})`)
  const json = JSON.stringify(snapshot)
  assert.ok(!json.includes(marker), 'item.question is stripped before the snapshot hits the wire')
  for (const node of snapshot.tree?.nodes ?? []) {
    assert.ok(node.items.every((item) => !('question' in item)), 'slim nodes carry no question payload')
  }

  const alert = {
    id: 'orphan_chat_or_item:downstream_needs_you:chat-child',
    kind: 'orphan_chat_or_item' as const,
    subKind: 'downstream_needs_you' as const,
    severity: 'warning' as const,
    title: '下游误设待你确认：Bot1',
    detail: '应改回 planned',
    remediationMode: 'auto_orchestrator_downgrade' as const,
    targetChatId: 'chat-child',
    detectedAt: NOW,
    attempts: 0,
    maxAttempts: 2,
    status: 'open' as const,
    needsYouQuestion: question,
  }
  const view = watchdogView([alert], { enabled: true, lastScanAt: NOW, state: {} })
  const viewJson = JSON.stringify(view)
  assert.ok(!viewJson.includes(marker), 'watchdogView strips needsYouQuestion for the frontend')
  assert.ok(Buffer.byteLength(viewJson, 'utf8') < 50 * 1024)
})

test('slimTreeForSnapshot strips children and changedFiles but keeps flowNodes and driftAlerts', () => {
  const graph = buildGraph(bigInput())
  const tree = graph.trees[0]!
  const slim = slimTreeForSnapshot(tree)
  assert.equal(slim.root.children.length, 0)
  assert.equal(slim.flowNodes.length, tree.flowNodes.length)
  assert.deepEqual(slim.driftAlerts, tree.driftAlerts)
  for (const worktree of slim.root.worktrees) assert.deepEqual(worktree.changedFiles, [])
})

/* ------------------------------------------------ hard trim: done-first, then active (phase 2) */

function flowNodes(count: number): FlowCardNode[] {
  return Array.from({ length: count }, (_, index) => ({
    nodeId: `node-${index}`,
    kind: 'worker',
    parentNodeId: null,
    avatar: { kind: 'initials', value: 'X', tone: 'slate' },
    botName: 'Bot',
    title: 'x'.repeat(2000),
    agent: 'pi',
    model: null,
    startedAt: null,
    lastActivityAt: null,
    status: 'done',
    projectName: null,
    branch: null,
    worktreePath: null,
    pr: null,
    gitDirty: false,
    primaryItem: null,
    focusTarget: { kind: 'worker' },
    activityText: '',
  }))
}

function boardCard(cardId: string, lane: BoardCard['lane'], nodes: number): BoardCard {
  return {
    cardId,
    orchestratorChatId: `chat-${cardId}`,
    orchestratorBotId: null,
    avatar: { kind: 'initials', value: 'X', tone: 'slate' },
    title: cardId,
    lane,
    subStatus: '',
    activityText: '',
    targetBots: [],
    participants: [],
    projects: [],
    branches: [],
    activeWorkerCount: 0,
    workers: [],
    confirmSummary: '',
    cleanupState: 'idle',
    cleanupMessage: null,
    driftAlerts: [],
    archived: false,
    updatedAt: 1,
    embeddedNodes: flowNodes(nodes),
  }
}

function snapshotOfCards(cards: BoardCard[]): Snapshot {
  return {
    generatedAt: 1,
    focus: { mode: 'none', chatId: null, botId: null, botName: null, botChatOptions: [], note: '', highlightedNodeId: null },
    tree: null,
    cards,
    sessions: [],
    bots: [],
    todos: [],
    orchestratorConfigured: true,
    cliError: null,
    settings: DEFAULT_SETTINGS,
    statusBar: { needsConfirm: 0, blocked: 0 },
    watchdog: { enabled: false, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0 } },
    mobileWeb: { enabled: false, listening: false, port: null, configuredPort: 41744, addresses: [] },
    warnings: [],
  }
}

test('hard trim phase 1 slims only the done cards, keeping active-card detail when it suffices', () => {
  const card = snapshotOfCards([
    boardCard('done', 'done', 120), // ~240 KB of heavy done history
    boardCard('active', 'in_progress', 3),
  ])
  const trimmed = hardTrimSnapshot(card)
  const done = trimmed.cards.find((entry) => entry.cardId === 'done')!
  const active = trimmed.cards.find((entry) => entry.cardId === 'active')!
  assert.equal(done.embeddedNodes.length, 0, 'the done history is dropped first')
  assert.equal(active.embeddedNodes.length, 3, 'active-card detail survives phase 1')
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 200 * 1024)
})

test('hard trim falls to phase 2 only when the active lanes themselves exceed the cap', () => {
  const card = snapshotOfCards([
    boardCard('done', 'done', 1),
    boardCard('active', 'in_progress', 120), // the active lane itself is over the cap
  ])
  const trimmed = hardTrimSnapshot(card)
  const active = trimmed.cards.find((entry) => entry.cardId === 'active')!
  assert.equal(active.embeddedNodes.length, 0, 'phase 2 trims the active lane only after phase 1 cannot help')
})

test('hard trim phase 2 also drops the project picker list so it cannot push the snapshot over the cap', () => {
  const base = snapshotOfCards([
    boardCard('done', 'done', 1),
    boardCard('active', 'in_progress', 120),
  ])
  const withProjects: Snapshot = {
    ...base,
    projects: Array.from({ length: 400 }, (_, index) => ({
      id: `repo-${index}`,
      name: `Project ${index}`,
      path: `/workspace/${'deep/'.repeat(20)}project-${index}`,
      kind: 'git' as const,
    })),
  }
  const trimmed = hardTrimSnapshot(withProjects)
  assert.deepEqual(trimmed.projects, [], 'the picker list is the first non-card payload dropped in phase 2')
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 200 * 1024)
})


test('hard trim drops the project picker list before trimming active-card detail', () => {
  const base = snapshotOfCards([
    boardCard('done', 'done', 1),
    boardCard('active', 'in_progress', 5),
  ])
  const withProjects: Snapshot = {
    ...base,
    projects: Array.from({ length: 1500 }, (_, index) => ({
      id: `repo-${index}`,
      name: `Project ${index}`,
      path: `/workspace/${'deep/'.repeat(20)}project-${index}`,
      kind: 'git' as const,
    })),
  }
  assert.ok(
    Buffer.byteLength(JSON.stringify(withProjects), 'utf8') > 200 * 1024,
    'the project list alone pushes the snapshot over the cap',
  )
  const trimmed = hardTrimSnapshot(withProjects)
  assert.deepEqual(trimmed.projects, [], 'the picker list is dropped before active-card detail')
  assert.equal(
    trimmed.cards.find((card) => card.cardId === 'active')?.embeddedNodes.length,
    5,
    'active-card detail survives when dropping projects already fits the budget',
  )
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 200 * 1024)
})

test('the snapshot mobileWeb field is tiny even with live LAN/Tailscale addresses', () => {
  const snapshot: Snapshot = {
    ...wireSnapshot(bigInput()),
    mobileWeb: {
      enabled: true,
      listening: true,
      port: 41744,
      configuredPort: 41744,
      addresses: [
        { url: 'http://my-mac.tail1234.ts.net:41744', kind: 'tailscale', label: 'Tailscale' },
        { url: 'http://192.168.1.20:41744', kind: 'lan', label: 'en0' },
      ],
    },
  }
  const mobileBytes = Buffer.byteLength(JSON.stringify(snapshot.mobileWeb), 'utf8')
  assert.ok(mobileBytes < 1024, `mobileWeb (${mobileBytes} bytes) stays well under 1 KiB`)
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), 'utf8') < 200 * 1024)
  assert.equal('question' in (snapshot.tree?.nodes[0]?.items[0] ?? {}), false)
})

test('#28 activeWorkers 明细参与两阶段裁剪，wire 快照稳定 < 200KiB', () => {
  const card = boardCard('active', 'in_progress', 4)
  const hugeWorkers = Array.from({ length: 600 }, (_, index) => ({
    dispatchId: `ctx-${index}`,
    title: `Worker ${index} ` + '标题'.repeat(400),
    state: 'working' as const,
    elapsedMs: index,
    agent: 'pi',
    ownerBotName: 'PM',
    focusTarget: { kind: 'worker' as const, chatId: `chat-${index}` },
  }))
  card.activeWorkerCount = hugeWorkers.length
  card.embeddedNodes = card.embeddedNodes.map((node) => ({
    ...node,
    activeWorkerCount: hugeWorkers.length,
    subtreeActiveWorkerCount: hugeWorkers.length,
    activeWorkers: hugeWorkers,
    directActiveWorkerCount: hugeWorkers.length,
    directActiveWorkers: hugeWorkers,
  }))
  card.participants = [
    {
      botId: 'bot-pm',
      botName: 'PM',
      chatId: 'chat-pm',
      avatar: { kind: 'initials', value: 'P', tone: 'tone-1' },
      status: 'working',
      isActiveFocus: false,
      isDelivered: false,
      activityText: '推进中',
      activeWorkerCount: hugeWorkers.length,
      subtreeActiveWorkerCount: hugeWorkers.length,
      activeWorkers: hugeWorkers,
      directActiveWorkerCount: hugeWorkers.length,
      directActiveWorkers: hugeWorkers,
    },
  ]
  const snapshot = snapshotOfCards([card])
  assert.ok(
    Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 200 * 1024,
    'the raw activeWorkers detail alone breaches the cap',
  )
  const trimmed = hardTrimSnapshot(snapshot)
  assert.ok(
    Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 200 * 1024,
    'hard trim strips the heavy detail back under 200 KiB',
  )
  const active = trimmed.cards[0]!
  assert.equal(active.participants[0]?.activeWorkers, undefined, 'participant activeWorkers detail is dropped')
  assert.equal(active.participants[0]?.directActiveWorkers, undefined, 'participant directActiveWorkers detail is dropped')
  assert.ok(active.activeWorkerCount > 0, 'only the detail is dropped; the count survives')
  assert.equal(active.participants[0]?.directActiveWorkerCount, hugeWorkers.length, 'direct count survives')
})

test('#28 rework trimSnapshotForWire 真实路径：未超限保留 tree.flowNodes.activeWorkers，超限时裁剪并守住 200KiB', () => {
  const smallNode = {
    ...flowNodes(1)[0]!,
    activeWorkerCount: 1,
    subtreeActiveWorkerCount: 1,
    activeWorkers: [
      {
        dispatchId: 'ctx-1',
        title: '小 Worker',
        state: 'working' as const,
        elapsedMs: 1,
        agent: 'pi',
        ownerBotName: 'PM',
        focusTarget: { kind: 'worker' as const, chatId: 'chat-pm' },
      },
    ],
    directActiveWorkerCount: 1,
    directActiveWorkers: [
      {
        dispatchId: 'ctx-1',
        title: '小 Worker',
        state: 'working' as const,
        elapsedMs: 1,
        agent: 'pi',
        ownerBotName: 'PM',
        focusTarget: { kind: 'worker' as const, chatId: 'chat-pm' },
      },
    ],
  }
  const smallTree = {
    root: {
      chatId: 'chat-root',
      botId: 'bot-orch',
      botName: 'Orch',
      chatTitle: '根',
      closed: false,
      home: false,
      depth: 0,
      lastActivityAt: NOW,
      items: [],
      workers: [],
      worktrees: [],
      driftAlerts: [],
      children: [],
    },
    nodes: [],
    flowNodes: [smallNode],
    driftAlerts: [],
    generatedAt: NOW,
  }
  const small = trimSnapshotForWire({ ...snapshotOfCards([boardCard('active', 'in_progress', 0)]), tree: smallTree })
  assert.equal(small.tree?.flowNodes[0]?.activeWorkers?.length, 1, '预算内保留 activeWorkers 明细')
  assert.equal(small.tree?.flowNodes[0]?.directActiveWorkers?.length, 1, '预算内保留 directActiveWorkers 明细')
  assert.equal(small.tree?.flowNodes[0]?.directActiveWorkerCount, 1)

  const hugeWorkers = Array.from({ length: 500 }, (_, index) => ({
    dispatchId: `ctx-${index}`,
    title: `Worker ${index} ` + '标题'.repeat(400),
    state: 'working' as const,
    elapsedMs: index,
    agent: 'pi',
    ownerBotName: 'PM',
    focusTarget: { kind: 'worker' as const, chatId: `chat-${index}` },
  }))
  const hugeTree = {
    ...smallTree,
    flowNodes: Array.from({ length: 4 }, (_, index) => ({
      ...smallNode,
      nodeId: `node-${index}`,
      title: '巨大标题'.repeat(400),
      activeWorkers: hugeWorkers,
      activeWorkerCount: hugeWorkers.length,
      directActiveWorkers: hugeWorkers,
      directActiveWorkerCount: hugeWorkers.length,
    })),
  }
  const big = trimSnapshotForWire({ ...snapshotOfCards([boardCard('active', 'in_progress', 0)]), tree: hugeTree })
  assert.ok(Buffer.byteLength(JSON.stringify(big), 'utf8') < 200 * 1024)
  for (const node of big.tree?.flowNodes ?? []) {
    assert.equal(node.activeWorkers, undefined, '超限后 tree.flowNodes.activeWorkers 被裁剪')
    assert.equal(node.directActiveWorkers, undefined, '超限后 tree.flowNodes.directActiveWorkers 被裁剪')
    assert.equal(node.directActiveWorkerCount, hugeWorkers.length, '超限裁剪仍保留 directActiveWorkerCount')
  }
})

test('#28 rework hardTrimSnapshot 最终 byte 守卫：超大根节点也不会击穿 200KiB', () => {
  const marker = 'HUGE_ROOT_MARKER'
  const root = {
    chatId: 'chat-root',
    botId: 'bot-orch',
    botName: 'Orch',
    chatTitle: `${marker} ` + '根标题'.repeat(60000),
    closed: false,
    home: false,
    depth: 0,
    lastActivityAt: NOW,
    items: [],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
  }
  const tree = {
    root,
    nodes: [root],
    flowNodes: flowNodes(2).map((node) => ({ ...node, title: `${marker} ` + node.title.repeat(20) })),
    driftAlerts: [],
    generatedAt: NOW,
  }
  const snapshot: Snapshot = {
    ...snapshotOfCards([boardCard('active', 'in_progress', 2)]),
    tree,
  }
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 200 * 1024)
  const trimmed = hardTrimSnapshot(snapshot)
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 200 * 1024)
  assert.ok((trimmed.tree?.root.chatTitle.length ?? 0) <= 200, '超大根节点标题被截断')
  assert.equal(JSON.stringify(trimmed).includes('根标题'.repeat(70)), false, '超大根节点正文不再全量携带')
})

test('#28 rework-2 hardTrimSnapshot 清空 todo/cleanupIssues/issueLink/avatar 与 tree.driftAlerts 后仍守住 200KiB', () => {
  const heavyCards: BoardCard[] = Array.from({ length: 60 }, (_, index) => ({
    ...boardCard(`heavy-${index}`, 'in_progress', 1),
    title: `重卡 ${index} ` + '标题'.repeat(200),
    todo: {
      id: `todo-${index}`,
      title: `待办 ${index}`,
      description: 'D'.repeat(4000),
      createdAt: NOW,
      updatedAt: NOW,
    },
    cleanupIssues: Array.from({ length: 10 }, (__, issue) => ({
      chatId: `chat-${index}-${issue}`,
      kind: 'blocked' as const,
      reason: 'R'.repeat(1000),
      message: 'M'.repeat(1000),
      retryable: false,
    })),
    issueLink: { issueKey: `#${index}`, url: `https://example.com/${'x'.repeat(1000)}` },
  }))
  const base = snapshotOfCards(heavyCards)
  const snapshot: Snapshot = {
    ...base,
    tree: {
      root: {
        chatId: 'chat-root',
        botId: 'bot-orch',
        botName: 'Orch',
        chatTitle: '根',
        closed: false,
        home: false,
        depth: 0,
        lastActivityAt: NOW,
        items: [],
        workers: [],
        worktrees: [],
        driftAlerts: [],
        children: [],
      },
      nodes: [],
      flowNodes: [],
      driftAlerts: Array.from({ length: 500 }, (_, index) => ({
        kind: 'item_in_progress_without_worker' as const,
        chatId: null,
        detail: `drift-${index} ` + 'A'.repeat(2000),
      })),
      generatedAt: NOW,
    },
  }
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 200 * 1024)
  const trimmed = hardTrimSnapshot(snapshot)
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 200 * 1024)
  for (const card of trimmed.cards) {
    assert.equal(card.todo, undefined, '最终兜底清空 todo')
    assert.equal(card.cleanupIssues, undefined, '最终兜底清空 cleanupIssues')
    assert.equal(card.issueLink, undefined, '最终兜底清空 issueLink')
    assert.deepEqual(card.avatar, { kind: 'initials', value: '', tone: '' }, '最终兜底清空头像引用')
  }
  assert.deepEqual(trimmed.tree?.driftAlerts, [], '最终兜底清空 tree.driftAlerts')
})

test('#28 rework-3 hardTrimSnapshot 大 watchdog.alerts/focus 也强制回落到 200KiB 内', () => {
  const base = snapshotOfCards([boardCard('active', 'in_progress', 1)])
  const snapshot: Snapshot = {
    ...base,
    focus: {
      ...base.focus,
      note: 'F'.repeat(20_000),
      botChatOptions: Array.from({ length: 400 }, (_, index) => ({
        botId: `bot-${index}`,
        botName: `Bot ${index} ` + 'N'.repeat(200),
        chatId: `chat-${index}`,
        closed: false,
      })),
    },
    watchdog: {
      ...base.watchdog,
      alerts: Array.from({ length: 500 }, (_, index) => ({
        id: `alert-${index}`,
        kind: 'worker_stalled_or_orphan' as const,
        subKind: 'stalled_worker' as const,
        severity: 'warning' as const,
        title: `告警 ${index}`,
        detail: 'D'.repeat(2000),
        remediationMode: 'escalate_only' as const,
        detectedAt: NOW,
        attempts: 0,
        maxAttempts: 3,
        status: 'open' as const,
      })),
    },
  }
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 200 * 1024)
  const trimmed = hardTrimSnapshot(snapshot)
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') < 200 * 1024)
  assert.deepEqual(trimmed.watchdog.alerts, [])
  assert.deepEqual(trimmed.focus.botChatOptions, [])
  assert.equal(trimmed.focus.note, '')
})

test('#28 final hardTrimSnapshot 清理 settings/mobileWeb 重字段后仍 <200KiB', () => {
  const base = snapshotOfCards([boardCard('active', 'in_progress', 1)])
  const snapshot: Snapshot = {
    ...base,
    cliError: 'E'.repeat(500_000),
    settings: {
      ...base.settings,
      orchestratorBot: 'O'.repeat(120_000),
      closeoutBot: 'C'.repeat(120_000),
      bindingFilePath: 'B'.repeat(120_000),
      orcaCli: 'X'.repeat(120_000),
      githubIssueExtraRepos: 'E'.repeat(120_000),
      githubIssueExcludedRepos: 'F'.repeat(120_000),
    },
    mobileWeb: {
      ...base.mobileWeb,
      addresses: Array.from({ length: 1000 }, (_, index) => ({
        url: `ws://192.168.1.20:${41744 + index}/` + 'A'.repeat(200),
        kind: 'lan' as const,
        label: `地址 ${index}`,
      })),
      error: 'W'.repeat(50_000),
    },
  }
  ;(snapshot.settings as unknown as Record<string, unknown>).extraMutable = 'Z'.repeat(500_000)
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 200 * 1024)
  const trimmed = hardTrimSnapshot(snapshot)
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') < 200 * 1024)
  assert.equal(trimmed.settings.orchestratorBot, '')
  assert.equal(trimmed.settings.bindingFilePath, '')
  assert.deepEqual(trimmed.mobileWeb.addresses, [])
  assert.equal(trimmed.cliError, null, '超大 cliError 也被清空')
  assert.equal(
    (trimmed.settings as unknown as Record<string, unknown>).extraMutable,
    undefined,
    '第三次清理后的固定骨架丢弃额外可变字段',
  )
})

/* ------------------------------------------------------------ v0.10.0 Issue #40 snapshot */

test('#40 快照含 cleanupProgress/legacyWindows 仍 <200KiB，hardTrim 保留计数与 isolatedCount 并丢明细', () => {
  const base = wireSnapshot(bigInput())
  const withNewFields: Snapshot = {
    ...base,
    cards: base.cards.map((card, index) => ({
      ...card,
      cleanupProgress: {
        total: 30,
        closed: 20,
        pending: 5,
        items: Array.from({ length: 20 }, (_, item) => ({
          chatId: `chat-${index}-${item}`,
          botName: `Bot ${item}`,
          title: `会话标题 ${index}-${item} ${'长标题'.repeat(20)}`,
          state: 'pending' as const,
          reasonText: '仍有未关闭 Item',
          retryable: true,
        })),
      },
      cleanupIsolatedCount: 5,
      cleanupArchivedNotice: '任务已归档；有 5 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
    })),
    legacyWindows: Array.from({ length: 600 }, (_, index) => ({
      chatId: `legacy-${index}`,
      botName: `Bot ${index}`,
      sessionTitle: `底层遗留窗口 ${index}`,
      reasonKind: 'platform_locked' as const,
      reasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
      rootCardId: 'chat-root-0',
      source: 'cleanup' as const,
      detectedAt: NOW,
      ignored: false,
    })),
    legacyIgnoredChatIds: ['legacy-1'],
  }
  const trimmed = trimSnapshotForWire(withNewFields)
  const bytes = Buffer.byteLength(JSON.stringify(trimmed), 'utf8')
  assert.ok(bytes < 200 * 1024, `snapshot with new fields (${bytes} bytes) must stay under 200 KiB`)

  const hard = hardTrimSnapshot(withNewFields)
  assert.ok(Buffer.byteLength(JSON.stringify(hard), 'utf8') < 200 * 1024)
  assert.equal('legacyWindows' in hard, false, 'hard trim drops legacyWindows')
  for (const card of hard.cards) {
    assert.equal(card.cleanupProgress?.total, 30)
    assert.equal(card.cleanupProgress?.closed, 20)
    assert.equal(card.cleanupProgress?.pending, 5)
    assert.equal(card.cleanupProgress?.items, undefined, 'hard trim drops per-target items')
    assert.equal(card.cleanupIsolatedCount, 5)
  }
})

test('#40 snapshotSignature 对时间戳不抖动且内容变化才变化', () => {
  const base = wireSnapshot(bigInput())
  const withLegacy: Snapshot = {
    ...base,
    generatedAt: NOW,
    legacyWindows: [
      {
        chatId: 'legacy-a',
        botName: 'PM',
        reasonKind: 'platform_locked',
        reasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
        detectedAt: NOW,
        ignored: false,
      },
    ],
    legacyIgnoredChatIds: [],
  }
  const ticked: Snapshot = { ...withLegacy, generatedAt: NOW + 15_000 }
  assert.equal(snapshotSignature(withLegacy), snapshotSignature(ticked))
  const changed: Snapshot = { ...withLegacy, legacyIgnoredChatIds: ['legacy-a'] }
  assert.notEqual(snapshotSignature(withLegacy), snapshotSignature(changed))
})
