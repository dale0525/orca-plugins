// The worker runtime: settings, the polling loop, the event-driven refresh, the status bar, the
// prompt hook and every panel/board RPC handler. All IO arrives through `OrcaCli` and the Orca
// worker API, so the whole runtime can be mounted in a test with a fake CLI.
import type { OrcaWorkerApi } from 'orca/worker'
import { existsSync } from 'node:fs'
import { ensureBoardFile, PLUGIN_KEY, pluginDataDir, type PathEnv } from './board-file.ts'
import {
  advanceCleanup,
  executeCleanup,
  inspectCleanup,
  type BotTarget,
  type CleanupIo,
} from './cleanup-orchestrator.ts'
import { buildGraph, normalizeSessionId, resolveBot, type GraphInput, type GraphResult } from './graph-builder.ts'
import { createOrcaCli, type OrcaCli } from './orca-cli.ts'
import { decidePromptHook } from './prompt-hook.ts'
import type {
  BoardCard,
  CloseoutInspection,
  CloseoutTier,
  GitProbe,
  LaneId,
  RawChat,
  RawItem,
  RawWorkerShow,
  RawWork,
  SettingsView,
  Snapshot,
  StoredCardState,
} from './protocol.ts'

const STATUS_BAR_ID = 'task-flow-status'
const STORAGE_KEY = 'taskflow.state.v1'
const UNBIND_MARKER = '[task-flow:unbind]'
const PANEL_ACTIVE_MS = 90_000
const IDLE_REFRESH_MS = 60_000
const EVENT_DEBOUNCE_MS = 800
const MAX_BOTS = 16
const MAX_WORKER_DETAILS = 12
const MAX_PROBED_WORKTREES = 24

export const DEFAULT_SETTINGS: SettingsView = {
  orchestratorBot: '',
  closeoutBot: '',
  bindingFilePath: '',
  refreshSeconds: 15,
  autoCollapseArchivedHours: 24,
  enablePromptProtocolHook: true,
  orcaCli: '',
}

type StoredState = { cards: Record<string, StoredCardState> }

export type RuntimeDeps = {
  cli?: OrcaCli
  now?: () => number
  env?: PathEnv
  /** Overridable so a test can prove the hook fails open when its own logic throws. */
  decide?: typeof decidePromptHook
}

export type WorkerRuntime = {
  refresh(): Promise<Snapshot | null>
  dispose(): void
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/** Every setting coerced to its declared type, so a stale or hand-edited value cannot crash a poll. */
export function coerceSettings(raw: Record<string, unknown>): SettingsView {
  const text = (value: unknown, fallback: string): string =>
    typeof value === 'string' ? value.trim().slice(0, 1024) : fallback
  return {
    orchestratorBot: text(raw.orchestratorBot, DEFAULT_SETTINGS.orchestratorBot),
    closeoutBot: text(raw.closeoutBot, DEFAULT_SETTINGS.closeoutBot),
    bindingFilePath: text(raw.bindingFilePath, DEFAULT_SETTINGS.bindingFilePath),
    refreshSeconds: Math.round(clampNumber(raw.refreshSeconds, DEFAULT_SETTINGS.refreshSeconds, 5, 300)),
    autoCollapseArchivedHours: clampNumber(
      raw.autoCollapseArchivedHours,
      DEFAULT_SETTINGS.autoCollapseArchivedHours,
      1,
      720,
    ),
    enablePromptProtocolHook:
      typeof raw.enablePromptProtocolHook === 'boolean'
        ? raw.enablePromptProtocolHook
        : DEFAULT_SETTINGS.enablePromptProtocolHook,
    orcaCli: text(raw.orcaCli, DEFAULT_SETTINGS.orcaCli),
  }
}

function chatsClosedMap(chatsByBot: Record<string, RawChat[]>): Record<string, boolean> {
  const closed: Record<string, boolean> = {}
  for (const chats of Object.values(chatsByBot)) {
    for (const chat of chats) closed[chat.id.toLowerCase()] = chat.closed === true
  }
  return closed
}

function chatsBySession(chatsByBot: Record<string, RawChat[]>): Map<string, RawChat> {
  const byId = new Map<string, RawChat>()
  for (const chats of Object.values(chatsByBot)) {
    for (const chat of chats) byId.set(chat.id.toLowerCase(), chat)
  }
  return byId
}

/** A worker detail is only worth caching once it can no longer change. */
function isSettledDetail(detail: RawWorkerShow): boolean {
  if (detail.dispatch?.completedAt) return true
  const status = (detail.dispatch?.status ?? '').toLowerCase()
  return ['succeeded', 'failed', 'cancelled', 'canceled', 'done', 'settled', 'stopped'].includes(status)
}

/** Two cleanup records name the same run when the stamp the user's action set is unchanged. */
function sameCleanup(
  left: StoredCardState['cleanup'] | undefined,
  right: NonNullable<StoredCardState['cleanup']>,
): boolean {
  if (!left) return false
  return (
    left.state === right.state &&
    left.mode === right.mode &&
    left.startedAt === right.startedAt &&
    left.updatedAt === right.updatedAt
  )
}

export function createWorkerRuntime(orca: OrcaWorkerApi, deps: RuntimeDeps = {}): WorkerRuntime {
  const now = deps.now ?? (() => Date.now())
  const decide = deps.decide ?? decidePromptHook
  const env = deps.env ?? process.env
  const disposables: { dispose(): void }[] = []
  const workerDetailCache = new Map<string, RawWorkerShow>()
  const warnings: string[] = []

  let settings: SettingsView = { ...DEFAULT_SETTINGS }
  let stored: StoredState = { cards: {} }
  let selectedChatId: string | null = null
  let lastSnapshot: Snapshot | null = null
  let lastSnapshotAt = 0
  let lastPanelRequestAt = 0
  let lastChainChatIds: string[] = []
  let lastOrchestratorChatIds: string[] = []
  let lastOrchestratorTerminalIds = new Set<string>()
  /**
   * The orchestrator's own non-worker terminals, as `agents.list` and `agent.status.changed` name
   * them. They live outside `worker-list`, so without this cache a `handoff` or `question` a
   * downstream bot sends the orchestrator would be read as a dispatch and get the protocol injected.
   */
  const orchestratorOwnTerminals = new Set<string>()
  let orchestratorOwnTerminalsFor = ''
  /** The bot home worktree ids, to tell the orchestrator's own agent events from downstream ones. */
  let lastOrchestratorWorkspaceIds = new Set<string>()
  let lastWorktreePaths = new Set<string>()
  let lastChatsByBot: Record<string, RawChat[]> = {}
  let lastTrees = new Map<string, GraphResult['trees'][number]>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<Snapshot | null> | null = null
  let refreshQueued = false
  let disposed = false

  let cli: OrcaCli | null = deps.cli ?? null
  let cliSelector = settings.orcaCli

  const getCli = (): OrcaCli => {
    if (deps.cli) return deps.cli
    if (!cli || cliSelector !== settings.orcaCli) {
      cliSelector = settings.orcaCli
      cli = createOrcaCli({ orcaCli: settings.orcaCli, onWarning: (message) => noteWarning(message) })
    }
    return cli
  }

  const noteWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }

  /** Folds a terminal, pane or session handle to the bare lowercase id the hook compares on. */
  const noteOrchestratorTerminal = (handle: string | null | undefined): void => {
    const id = normalizeSessionId(handle)
    if (id) orchestratorOwnTerminals.add(id)
  }

  /**
   * Drops the terminals cached for a previous orchestrator bot. Called the moment the setting
   * changes, so a cleared or switched `orchestratorBot` never keeps gating on stale ids until the
   * next poll's `agents.list` refills the set.
   */
  const forgetOrchestratorTerminals = (orchestratorBot: string): void => {
    if (orchestratorOwnTerminalsFor === orchestratorBot) return
    orchestratorOwnTerminals.clear()
    orchestratorOwnTerminalsFor = orchestratorBot
  }

  const isOrchestratorWorkspace = (workspaceId: string | null | undefined): boolean => {
    const id = (workspaceId ?? '').trim().toLowerCase()
    if (id.length === 0) return false
    for (const candidate of lastOrchestratorWorkspaceIds) {
      if (candidate === id || candidate.endsWith(`::${id}`)) return true
    }
    return false
  }

  /**
   * Whether a prompt's terminal belongs to the orchestrator itself, in either id form. The live
   * `orchestratorOwnTerminals` set counts too: an `agent.status.changed` event lands there at once,
   * so the guard holds inside the 800ms debounce window, before any poll rebuilds the snapshot.
   */
  const isOrchestratorOwnTerminal = (handle: string | null | undefined): boolean => {
    const id = normalizeSessionId(handle)
    if (!id) return false
    if (orchestratorOwnTerminals.has(id)) return true
    return lastOrchestratorTerminalIds.has(id) || lastOrchestratorTerminalIds.has(`orca_session_id:${id}`)
  }

  const panelActive = (): boolean => now() - lastPanelRequestAt < PANEL_ACTIVE_MS

  const persist = async (): Promise<void> => {
    await orca.storage.set(STORAGE_KEY, stored as never).catch((error) => {
      orca.log(`task-flow: 保存清理追踪态失败：${String(error)}`)
    })
  }

  const cardState = (cardId: string): StoredCardState => stored.cards[cardId] ?? {}

  const setCardState = async (cardId: string, next: StoredCardState): Promise<void> => {
    stored = { cards: { ...stored.cards, [cardId]: next } }
    await persist()
  }

  const resolveBindingsPath = (botHomePath: string | null): string | null => {
    if (settings.bindingFilePath.trim().length > 0) return settings.bindingFilePath.trim()
    if (!botHomePath) return null
    return `${botHomePath.replace(/\/+$/, '')}/memory/session-bindings.md`
  }

  const collectInput = async (): Promise<{
    input: GraphInput
    chatsByBot: Record<string, RawChat[]>
  }> => {
    const client = getCli()
    const bots = await client.botList()
    if (bots.length === 0) noteWarning('orca bot list 没有返回任何 Bot')
    const usedBots = bots.slice(0, MAX_BOTS)
    const orchestrator = resolveBot(bots, settings.orchestratorBot)
    if (settings.orchestratorBot.trim().length > 0 && !orchestrator) {
      noteWarning(`设置里的编排 Bot「${settings.orchestratorBot}」不在 orca bot list 里`)
    }

    const [chatsLists, itemsLists, workLists] = await Promise.all([
      Promise.all(usedBots.map((bot) => client.botChats(bot.id))),
      Promise.all(usedBots.map((bot) => client.botItems(bot.id))),
      Promise.all(usedBots.map((bot) => client.botWork(bot.id))),
    ])
    const chatsByBot: Record<string, RawChat[]> = {}
    const itemsByBot: Record<string, RawItem[]> = {}
    const workByBot: Record<string, RawWork[]> = {}
    usedBots.forEach((bot, index) => {
      chatsByBot[bot.id] = chatsLists[index] ?? []
      itemsByBot[bot.id] = itemsLists[index] ?? []
      workByBot[bot.id] = workLists[index] ?? []
    })

    const [worktrees, workers, inbox, agents] = await Promise.all([
      client.worktreePs(300),
      client.orchestrationWorkerList(),
      client.orchestrationInbox(60),
      client.agentList(),
    ])
    lastWorktreePaths = new Set(
      worktrees.map((worktree) => worktree.path).filter((path): path is string => Boolean(path)),
    )

    const dispatchIds: string[] = []
    for (const items of Object.values(itemsByBot)) {
      for (const item of items) {
        for (const link of item.links ?? []) {
          if (link.kind === 'dispatch' && link.ref && !dispatchIds.includes(link.ref)) {
            dispatchIds.push(link.ref)
          }
        }
      }
    }
    const workerDetails: Record<string, RawWorkerShow> = {}
    // `bot item list` is newest-change-first, so the first dispatch ids are the live ones.
    const fresh = dispatchIds.slice(0, MAX_WORKER_DETAILS)
    await Promise.all(
      fresh.map(async (dispatchId) => {
        const cached = workerDetailCache.get(dispatchId)
        if (cached) {
          workerDetails[dispatchId] = cached
          return
        }
        const detail = await client.orchestrationWorkerShow(dispatchId)
        if (!detail) return
        // A live worker's detail changes every poll; only a settled one may be reused.
        if (isSettledDetail(detail)) {
          if (workerDetailCache.size > 200) workerDetailCache.clear()
          workerDetailCache.set(dispatchId, detail)
        }
        workerDetails[dispatchId] = detail
      }),
    )

    const botHomes = orchestrator
      ? worktrees.filter((worktree) => worktree.botHome === true && worktree.bot === orchestrator.name)
      : []
    const botHome = botHomes[0]
    lastOrchestratorWorkspaceIds = new Set(botHomes.map((worktree) => worktree.worktreeId.toLowerCase()))
    // Another orchestrator owns a different set of terminals; the old ones must not linger.
    forgetOrchestratorTerminals(settings.orchestratorBot)
    const homeAgents = await Promise.all(
      botHomes.map((worktree) =>
        // A host without `agents.list` (or without that workspace) simply tells us nothing.
        orca.host.call('agents.list', { workspaceId: worktree.worktreeId }).catch(() => null),
      ),
    )
    for (const list of homeAgents) {
      for (const agent of list?.agents ?? []) {
        noteOrchestratorTerminal(agent.sessionId)
        noteOrchestratorTerminal(agent.terminalId)
      }
    }
    const bindingsPath = resolveBindingsPath(botHome?.path ?? null)
    const bindings = bindingsPath ? await client.readBindings(bindingsPath) : []

    const context = await orca.host
      .call('workspace.readContext')
      .catch(() => null)

    const input: GraphInput = {
      now: now(),
      orchestratorBot: settings.orchestratorBot,
      bots,
      chatsByBot,
      itemsByBot,
      workByBot,
      worktrees,
      workers,
      workerDetails,
      agents,
      inbox,
      bindings,
      gitProbes: {},
      cardStates: stored.cards,
      focusedWorkspace: context
        ? {
            workspaceId: context.workspaceId,
            path: null,
            branch: context.branch ?? null,
            displayName: context.displayName ?? null,
          }
        : null,
      selectedChatId,
    }

    // The focused workspace's path only comes from `worktree ps`; match it by the id Orca gave us.
    if (context?.workspaceId) {
      const match = worktrees.find(
        (worktree) =>
          worktree.worktreeId === context.workspaceId ||
          worktree.worktreeId.endsWith(`::${context.workspaceId}`),
      )
      if (match?.path) input.focusedWorkspace = { ...input.focusedWorkspace, path: match.path }
    }

    return { input, chatsByBot }
  }

  const probePathsFor = (graph: GraphResult): string[] => {
    const paths: string[] = []
    const focused = graph.focus.chatId
      ? graph.trees.find((tree) => tree.root.chatId === graph.focus.chatId)
      : undefined
    const ordered = focused ? [focused, ...graph.trees.filter((tree) => tree !== focused)] : graph.trees
    for (const tree of ordered) {
      for (const node of tree.nodes) {
        for (const worktree of node.worktrees) {
          if (!paths.includes(worktree.path)) paths.push(worktree.path)
        }
      }
    }
    return paths.slice(0, MAX_PROBED_WORKTREES)
  }

  const probeAll = async (paths: string[]): Promise<Record<string, GitProbe>> => {
    const client = getCli()
    const probes: Record<string, GitProbe> = {}
    await Promise.all(
      paths.map(async (path) => {
        probes[path] = await client.gitProbe(path)
      }),
    )
    return probes
  }

  /**
   * Everything the hook must treat as the orchestrator's own: its workers' terminals, the session
   * terminals of its own panes, and its chat ids in both the bare and `orca_session_id:` forms a
   * prompt header carries.
   */
  const orchestratorTerminalsOf = (graph: GraphResult): Set<string> => {
    const ids = new Set<string>(orchestratorOwnTerminals)
    for (const handle of graph.orchestrator.terminalIds) {
      const id = normalizeSessionId(handle)
      if (id) ids.add(id)
    }
    for (const chatId of graph.orchestrator.chatIds) {
      const id = normalizeSessionId(chatId)
      if (!id) continue
      ids.add(id)
      ids.add(`orca_session_id:${id}`)
    }
    return ids
  }

  const snapshotOf = (graph: GraphResult, input: GraphInput): Snapshot => {
    const tree = graph.focus.chatId
      ? (graph.trees.find((candidate) => candidate.root.chatId === graph.focus.chatId) ?? null)
      : null

    lastTrees = new Map(graph.trees.map((candidate) => [candidate.root.chatId, candidate]))
    lastChainChatIds = graph.trees.flatMap((candidate) => candidate.nodes.map((node) => node.chatId))
    lastOrchestratorChatIds = graph.orchestrator.chatIds
    lastOrchestratorTerminalIds = orchestratorTerminalsOf(graph)

    return {
      generatedAt: graph.trees[0]?.generatedAt ?? now(),
      focus: graph.focus,
      tree,
      cards: graph.cards,
      sessions: graph.sessions,
      bots: input.bots.map((bot) => ({ id: bot.id, name: bot.name, agent: bot.agent ?? null })),
      settings,
      statusBar: graph.statusBar,
      warnings: [...warnings],
    }
  }

  const buildSnapshot = async (): Promise<Snapshot | null> => {
    warnings.length = 0
    const { input, chatsByBot } = await collectInput()
    const firstPass = buildGraph(input)
    const probes = await probeAll(probePathsFor(firstPass))
    let graph = buildGraph({ ...input, gitProbes: probes })
    let snapshot = snapshotOf(graph, input)
    lastChatsByBot = chatsByBot

    // A cleanup that finished in this very refresh must not be published one poll late.
    const changed = await advanceCleanups(snapshot)
    if (changed) {
      graph = buildGraph({ ...input, gitProbes: probes, cardStates: stored.cards })
      snapshot = snapshotOf(graph, input)
    }
    return snapshot
  }

  const updateStatusBar = async (snapshot: Snapshot): Promise<void> => {
    const { needsConfirm, blocked } = snapshot.statusBar
    const parts: string[] = []
    if (needsConfirm > 0) parts.push(`待确认 ${needsConfirm}`)
    if (blocked > 0) parts.push(`阻塞 ${blocked}`)
    const text = parts.length > 0 ? parts.join(' · ') : 'Task Flow'
    await orca.host
      .call('statusBar.update', {
        id: STATUS_BAR_ID,
        text,
        tone: blocked > 0 ? 'danger' : needsConfirm > 0 ? 'warning' : 'neutral',
        tooltip:
          parts.length > 0 ? `${parts.join('，')}（点击打开全宽看板）` : 'Task Flow：暂无待确认或阻塞',
      })
      .catch(() => {})
  }

  const cleanupIo = (): CleanupIo => {
    const client = getCli()
    return {
      stopWorker: (dispatchId) => client.stopWorker(dispatchId),
      releaseWorker: (dispatchId) => client.releaseWorker(dispatchId),
      sendHandoff: (input) => client.sendHandoff(input),
      now,
    }
  }

  const botTargetOf = (nameOrId: string, snapshot: Snapshot): BotTarget | null => {
    const needle = nameOrId.trim()
    if (needle.length === 0) return null
    const bot =
      snapshot.bots.find((candidate) => candidate.id === needle) ??
      snapshot.bots.find((candidate) => candidate.name === needle) ??
      snapshot.bots.find((candidate) => candidate.name.toLowerCase() === needle.toLowerCase())
    return bot ? { botId: bot.id, botName: bot.name } : null
  }

  const firstLevelChat = (
    card: BoardCard,
    snapshot: Snapshot,
  ): { botId: string; botName: string; chatId: string } | null => {
    const tree = lastTrees.get(card.cardId)
    if (!tree) return null
    const shallowest = tree.nodes
      .filter((node) => node.depth === 1 && node.botId)
      .sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))[0]
    if (!shallowest?.botId) return null
    return {
      botId: shallowest.botId,
      botName: shallowest.botName ?? shallowest.botId,
      chatId: shallowest.chatId,
    }
  }

  /**
   * A worktree the closeout already deleted is cleaned, not broken: when the folder is gone from
   * disk and `worktree ps` no longer lists it, probing it would only invent a Git error.
   */
  const pruneReclaimedWorktrees = (paths: string[]): string[] =>
    paths.filter((path) => {
      if (lastWorktreePaths.has(path)) return true
      try {
        return existsSync(path)
      } catch {
        return true
      }
    })

  const inspectionFor = async (cardId: string): Promise<CloseoutInspection | null> => {
    const tree = lastTrees.get(cardId)
    if (!tree) return null
    const paths = [...new Set(tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))]
    const probes = await probeAll(paths)
    return inspectCleanup({ cardId, tree, gitProbes: probes })
  }

  const advanceCleanups = async (snapshot: Snapshot): Promise<boolean> => {
    const closedMap = chatsClosedMap(lastChatsByBot)
    const byId = chatsBySession(lastChatsByBot)
    let changed = false
    for (const card of snapshot.cards) {
      const state = cardState(card.cardId)
      if (!state.cleanup) continue
      if (state.cleanup.state !== 'closing_out' && state.cleanup.state !== 'cleaning') continue
      const tree = lastTrees.get(card.cardId)
      if (!tree) continue

      const worktreePaths = pruneReclaimedWorktrees(
        [...new Set(tree.nodes.flatMap((node) => node.worktrees.map((worktree) => worktree.path)))],
      )
      const probes = await probeAll(worktreePaths)
      // A user action (a drag out of「已完成」, a new cleanup mode) that landed while the probes ran
      // owns the card now: this pass must not stop a worker, mail a handoff or post progress for
      // the cleanup it was tracking.
      const superseded = (): boolean => !sameCleanup(cardState(card.cardId).cleanup, state.cleanup)
      if (superseded()) {
        orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理`)
        continue
      }
      const closeoutChatId = state.cleanup.closeoutChatId
      const closeoutChat = closeoutChatId ? byId.get(closeoutChatId.toLowerCase()) : undefined
      const closeoutReplyObserved = Boolean(
        closeoutChat &&
          (closeoutChat.closed === true ||
            (closeoutChat.lastSaid !== null &&
              closeoutChat.lastSaid !== undefined &&
              (closeoutChat.lastActivityAt ?? 0) > state.cleanup.startedAt)),
      )

      const advanced = advanceCleanup({
        state: state.cleanup,
        chatsClosed: closedMap,
        gitProbes: probes,
        worktreePaths,
        closeoutReplyObserved,
        now: now(),
      })

      let nextState: StoredCardState = {
        ...state,
        cleanup: { ...state.cleanup, state: advanced.state, message: advanced.message, updatedAt: now(), pendingChatIds: advanced.pendingChatIds },
      }

      if (advanced.actions.includes('continue_clean')) {
        const inspection = inspectCleanup({ cardId: card.cardId, tree, gitProbes: probes })
        const closeoutTarget = settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null
        const result = await executeCleanup({
          request: { cardId: card.cardId, mode: 'auto_clean' },
          tree,
          inspection,
          closeoutBot: closeoutTarget,
          fallbackChat: firstLevelChat(card, snapshot),
          ...(closeoutChatId && closeoutTarget
            ? { extraChats: [{ ...closeoutTarget, chatId: closeoutChatId }] }
            : {}),
          io: cleanupIo(),
        })
        nextState = { ...state, cleanup: result.state }
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理进度`)
          continue
        }
        orca.panels.post('taskflow.cleanupProgress', {
          cardId: card.cardId,
          cleanupState: result.cleanupState,
          message: result.message,
        })
      } else if (advanced.actions.includes('reclaim') || advanced.actions.includes('blocked')) {
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次清理进度`)
          continue
        }
        orca.panels.post('taskflow.cleanupProgress', {
          cardId: card.cardId,
          cleanupState: advanced.state,
          message: advanced.message,
        })
      }

      if (JSON.stringify(nextState) !== JSON.stringify(state)) {
        // The same guard again for a write that awaits nothing: a stale result never overwrites a
        // user action that landed after the checks above.
        if (superseded()) {
          orca.log(`task-flow: 卡片 ${card.cardId} 的清理状态已被更新的操作接管，跳过本次写入`)
          continue
        }
        await setCardState(card.cardId, nextState)
        changed = true
      }
    }
    return changed
  }

  const publish = async (snapshot: Snapshot): Promise<void> => {
    lastSnapshot = snapshot
    lastSnapshotAt = now()
    await updateStatusBar(snapshot)
    if (panelActive()) orca.panels.post('taskflow.snapshot', snapshot)
  }

  const refresh = async (): Promise<Snapshot | null> => {
    if (disposed) return lastSnapshot
    if (inFlight) {
      // A caller that arrives mid-refresh waits for the same run instead of getting nothing.
      refreshQueued = true
      return inFlight
    }
    inFlight = (async () => {
      try {
        const snapshot = await buildSnapshot()
        if (snapshot) await publish(snapshot)
        return snapshot
      } catch (error) {
        orca.log(`task-flow: 刷新失败：${error instanceof Error ? error.message : String(error)}`)
        return lastSnapshot
      }
    })()
    try {
      return await inFlight
    } finally {
      inFlight = null
      if (refreshQueued && !disposed) {
        refreshQueued = false
        void refresh()
      }
    }
  }

  const schedule = (delayMs: number): void => {
    if (timer) clearTimeout(timer)
    if (disposed) return
    timer = setTimeout(() => {
      void refresh().finally(() => schedule(panelActive() ? settings.refreshSeconds * 1000 : IDLE_REFRESH_MS))
    }, Math.max(1000, delayMs))
  }

  const refreshSoon = (): void => {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      void refresh()
    }, EVENT_DEBOUNCE_MS)
  }

  const loadSettings = async (): Promise<void> => {
    const raw = await orca.settings.get().catch(() => ({}) as Record<string, unknown>)
    const next = coerceSettings(raw as Record<string, unknown>)
    forgetOrchestratorTerminals(next.orchestratorBot)
    settings = next
  }

  const loadStored = async (): Promise<void> => {
    const raw = await orca.storage.get(STORAGE_KEY).catch(() => null)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const cards = (raw as { cards?: unknown }).cards
      stored = {
        cards:
          cards && typeof cards === 'object' && !Array.isArray(cards)
            ? (cards as Record<string, StoredCardState>)
            : {},
      }
    }
  }

  const currentSnapshot = async (): Promise<Snapshot> => {
    lastPanelRequestAt = now()
    if (!lastSnapshot || now() - lastSnapshotAt > settings.refreshSeconds * 1000) {
      const snapshot = await refresh()
      if (snapshot) return snapshot
    }
    if (lastSnapshot) return lastSnapshot
    return {
      generatedAt: now(),
      focus: {
        mode: 'none',
        chatId: null,
        botId: null,
        botName: null,
        botChatOptions: [],
        note: '还没有拿到任何数据',
      },
      tree: null,
      cards: [],
      sessions: [],
      bots: [],
      settings,
      statusBar: { needsConfirm: 0, blocked: 0 },
      warnings: [...warnings],
    }
  }

  const showPanel = async (): Promise<string> => {
    try {
      await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
      return '已切换右侧栏；若 Task Flow 面板未出现，请点右侧栏的 Task Flow 图标。'
    } catch (error) {
      return `无法切换右侧栏：${error instanceof Error ? error.message : String(error)}`
    }
  }

  const openBoard = async (): Promise<string> => {
    const path = ensureBoardFile(pluginDataDir(env))
    // `editor.open` refuses any path outside a workspace (measured: `path must be relative and
    // inside the workspace`), so the board is opened through the CLI, which accepts an absolute
    // file and never writes into a project repository.
    const opened = await getCli().openEditor(PLUGIN_KEY, path)
    if (opened) return `已打开全宽看板（锚点文件：${path}）`
    await showPanel()
    return `打开看板失败，已改为打开右侧面板；也可以在 + 菜单里新建「Task Flow 看板」（锚点文件：${path}）`
  }

  // --- registrations -----------------------------------------------------------------------

  const handle = (name: string, handler: (input: never, context: never) => unknown): void => {
    disposables.push(orca.panels.handle(name as never, handler as never))
  }

  disposables.push(
    orca.commands.register('taskFlow.showPanel', async () => showPanel()),
    orca.commands.register('taskFlow.openBoard', async () => openBoard()),
    orca.commands.register('taskFlow.refresh', async () => {
      const snapshot = await refresh()
      return snapshot
        ? `已刷新：待确认 ${snapshot.statusBar.needsConfirm} · 阻塞 ${snapshot.statusBar.blocked}`
        : '刷新失败，请查看 orca plugin logs'
    }),
  )

  handle('taskflow.getSnapshot', (async (input: { selectedChatId?: string; refresh?: boolean } | undefined) => {
    lastPanelRequestAt = now()
    const nextSelection = input?.selectedChatId
    if (nextSelection !== undefined && (nextSelection || null) !== selectedChatId) {
      selectedChatId = nextSelection || null
      await refresh()
    }
    if (input?.refresh) await refresh()
    return currentSnapshot()
  }))

  handle('taskflow.selectChat', (async (input: { chatId: string | null }) => {
    selectedChatId = input.chatId
    const snapshot = await refresh()
    return { ok: true as const, focus: snapshot?.focus ?? (await currentSnapshot()).focus }
  }))

  handle('taskflow.saveSettings', (async (input: Partial<SettingsView>) => {
    const next = coerceSettings({ ...settings, ...input })
    const changed: string[] = []
    for (const key of Object.keys(next) as (keyof SettingsView)[]) {
      if (next[key] === settings[key]) continue
      await orca.settings.set(key, next[key] as never)
      changed.push(key)
    }
    forgetOrchestratorTerminals(next.orchestratorBot)
    settings = next
    const snapshot = await refresh()
    return {
      ok: true as const,
      settings,
      warnings: [...(snapshot?.warnings ?? warnings), ...changed.map((key) => `已更新设置 ${key}`)],
    }
  }))

  handle('taskflow.moveCard', (async (input: { cardId: string; toLane: LaneId }) => {
    const snapshot = await currentSnapshot()
    const card = snapshot.cards.find((candidate) => candidate.cardId === input.cardId)
    if (!card) {
      throw Object.assign(new Error('找不到这张卡片'), { code: 'invalid_params' })
    }
    if (input.toLane !== 'done') {
      const state = cardState(card.cardId)
      if (state.archivedAt !== undefined || state.cleanup) {
        // Dragging a reclaimed or blocked card back out of「已完成」really undoes it: the stored
        // cleanup and archive flags go away, so the derived lane takes over again.
        const { archivedAt: _archived, cleanup: _cleanup, ...rest } = state
        await setCardState(card.cardId, rest)
      }
      await refresh()
      return { ok: true as const, lane: card.lane, requiresInspection: false }
    }

    const inspection = await inspectionFor(card.cardId)
    if (!inspection) {
      throw Object.assign(new Error('缺少该卡片的关联树，无法预检'), { code: 'action_failed' })
    }
    if (!inspection.isClean) {
      return { ok: true as const, lane: card.lane, requiresInspection: true, inspection }
    }
    const tree = lastTrees.get(card.cardId)
    if (!tree) return { ok: true as const, lane: card.lane, requiresInspection: true, inspection }
    const result = await executeCleanup({
      request: { cardId: card.cardId, mode: 'auto_clean' },
      tree,
      inspection,
      closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
      fallbackChat: firstLevelChat(card, snapshot),
      io: cleanupIo(),
    })
    await setCardState(card.cardId, { ...cardState(card.cardId), cleanup: result.state })
    await refresh()
    return { ok: true as const, lane: 'done' as const, requiresInspection: false, inspection }
  }))

  handle('taskflow.inspectCleanup', (async (input: { cardId: string }) => {
    await currentSnapshot()
    const inspection = await inspectionFor(input.cardId)
    if (!inspection) {
      throw Object.assign(new Error('找不到这张卡片的关联树'), { code: 'invalid_params' })
    }
    return inspection
  }))

  handle('taskflow.executeCleanup', (async (input: { cardId: string; mode: string; closeoutTier?: CloseoutTier }) => {
    const snapshot = await currentSnapshot()
    const card = snapshot.cards.find((candidate) => candidate.cardId === input.cardId)
    const tree = lastTrees.get(input.cardId)
    if (!card || !tree) {
      throw Object.assign(new Error('找不到这张卡片的关联树'), { code: 'invalid_params' })
    }
    const inspection = (await inspectionFor(input.cardId)) ?? inspectCleanup({ cardId: input.cardId, tree, gitProbes: {} })
    const result = await executeCleanup({
      request: {
        cardId: input.cardId,
        mode:
          input.mode === 'delegate_closeout_then_clean'
            ? 'delegate_closeout_then_clean'
            : input.mode === 'keep_changes_close_sessions'
              ? 'keep_changes_close_sessions'
              : 'auto_clean',
        ...(input.closeoutTier === 'B' ? { closeoutTier: 'B' as const } : input.closeoutTier === 'A' ? { closeoutTier: 'A' as const } : {}),
      },
      tree,
      inspection,
      closeoutBot: settings.closeoutBot ? botTargetOf(settings.closeoutBot, snapshot) : null,
      fallbackChat: firstLevelChat(card, snapshot),
      io: cleanupIo(),
    })
    await setCardState(input.cardId, { ...cardState(input.cardId), cleanup: result.state })
    orca.panels.post('taskflow.cleanupProgress', {
      cardId: input.cardId,
      cleanupState: result.cleanupState,
      message: result.message,
    })
    return {
      cardId: input.cardId,
      cleanupState: result.cleanupState,
      message: [result.message, ...result.warnings].join('；'),
      pendingChatIds: result.pendingChatIds,
      ...(result.closeoutChatId ? { closeoutChatId: result.closeoutChatId } : {}),
    }
  }))

  handle('taskflow.openBoard', (async () => {
    try {
      return { ok: true as const, message: await openBoard() }
    } catch (error) {
      return {
        ok: false as const,
        message: `打开看板失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }))

  handle('taskflow.openNode', (async (input: { chatId?: string; botId?: string }) => {
    if (!input.chatId) return { ok: false as const, message: '没有可打开的会话 id' }
    const ok = await getCli().openChat(input.botId ?? '', input.chatId)
    return { ok, message: ok ? '已打开会话' : '打开会话失败，请查看 orca plugin logs' }
  }))

  handle('taskflow.archiveCard', (async (input: { cardId: string; archived: boolean }) => {
    const state = cardState(input.cardId)
    if (input.archived) await setCardState(input.cardId, { ...state, archivedAt: now() })
    else {
      const { archivedAt: _drop, ...rest } = state
      await setCardState(input.cardId, rest)
    }
    return { ok: true as const }
  }))

  handle('taskflow.clearStaleBinding', (async (input: { chatId: string; targetChatId?: string }) => {
    const chatId = input.chatId.trim()
    const node = chatId
      ? [...lastTrees.values()].flatMap((tree) => tree.nodes).find((candidate) => candidate.chatId === chatId)
      : undefined
    const bot = node?.botName ?? node?.botId ?? ''
    if (!chatId || bot.length === 0) {
      return { ok: false as const, message: '找不到持有这条绑定的编排会话' }
    }
    const target = (input.targetChatId ?? '').trim()
    const sent = await getCli().sendHandoff({
      bot,
      chat: chatId,
      subject: `${UNBIND_MARKER} 清理失效绑定`,
      body: [
        `${UNBIND_MARKER} 清理失效绑定`,
        `绑定表里仍有一行指向已关闭的会话${target ? ` ${target}` : ''}，请清理它：`,
        '1. 在 memory/session-bindings.md 里删掉该行，或把 status 改成 released。',
        '2. 该绑定对应的 Item 若仍未关闭，先把它关闭。',
        '3. 不要重新打开那个已关闭的会话。',
      ].join('\n'),
      type: 'handoff',
    })
    return {
      ok: sent.ok,
      message: sent.ok ? '已把解绑提示发给该编排会话' : `解绑提示发送失败：${sent.message}`,
    }
  }))

  disposables.push(
    orca.hooks.on('agent.prompt.before', async (event, next) => {
      try {
        // The orchestrator's own turns are never downstream: injecting the protocol into them would
        // make it police itself and drop its own replies (or answer a downstream `handoff` as if it
        // were the dispatched worker).
        if (isOrchestratorOwnTerminal(event.terminalId)) {
          return next(event)
        }
        const decision = decide(event, {
          enabled: settings.enablePromptProtocolHook,
          orchestratorBot: settings.orchestratorBot,
          orchestratorChatIds: lastOrchestratorChatIds,
          chainChatIds: lastChainChatIds,
        })
        if (decision.action === 'inject') return next({ ...event, prompt: decision.prompt })
        return next(event)
      } catch (error) {
        orca.log(`task-flow: 协议注入异常，已放行原 prompt：${String(error)}`)
        return next(event)
      }
    }),
  )

  for (const event of ['workspace.changed', 'workspace.created', 'workspace.removed'] as const) {
    disposables.push(orca.events.on(event, () => refreshSoon()))
  }

  disposables.push(
    orca.events.on('agent.status.changed', (payload) => {
      // A session Orca reports in the orchestrator's own workspace is the orchestrator's, not a
      // downstream one — remembered at once, so the next prompt is gated even before a poll lands.
      if (isOrchestratorWorkspace(payload.workspaceId)) {
        noteOrchestratorTerminal(payload.sessionId)
        noteOrchestratorTerminal(payload.terminalId)
        noteOrchestratorTerminal(payload.paneKey)
      }
      refreshSoon()
    }),
  )

  disposables.push(
    orca.settings.onDidChange(() => {
      void loadSettings().then(() => refresh())
    }),
  )

  void (async () => {
    await loadStored()
    await loadSettings()
    await orca.host
      .call('statusBar.update', { id: STATUS_BAR_ID, text: 'Task Flow', tone: 'neutral' })
      .catch(() => {})
    await refresh()
    schedule(settings.refreshSeconds * 1000)
  })()

  return {
    refresh,
    dispose() {
      disposed = true
      if (timer) clearTimeout(timer)
      if (debounceTimer) clearTimeout(debounceTimer)
      for (const disposable of disposables) disposable.dispose()
      disposables.length = 0
    },
  }
}

