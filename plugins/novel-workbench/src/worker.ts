import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import type { OrcaWorkerApi } from 'orca/worker'
import { startBridgeServer, type BridgeServer } from './bridge-server.ts'
import { createServerManager, normalizeLanAccessPort, type ServerState, type WorkbenchSettings } from './server-manager.ts'
import { closeStaleWorkbenchTabs, openWorkbench } from './browser-pane.ts'
import { createAgentDispatcher, createCliRunner, type DispatchRequest } from './agent-dispatch.ts'
import { createPromptHook } from './prompt-hook.ts'
import { DEFAULT_MCP_PORT, startMcpHttpServer, type McpHttpServer } from './mcp-http-server.ts'
import { createZhuqueKey, keyFingerprint, ZHUQUE_ENV_KEY } from './zhuque-key.ts'
import {
  classifyWorkspace,
  findWorkspaceRow,
  isLocalHost,
  pickWorkspaceRoot,
  readActiveWork,
  resolveCorpusDir,
  resolveConfiguredWorksRoot,
  resolveWorksRoot,
  resolveWorkspace,
  type ActiveProject,
  type WorkspaceInfo,
} from './workspace-detect.ts'

type Disposable = { dispose(): void }

type Runtime = {
  orca: OrcaWorkerApi
  bridge: BridgeServer
  servers: ReturnType<typeof createServerManager>
  dispatcher: ReturnType<typeof createAgentDispatcher>
  mcpHttp: McpHttpServer | null
  mcpError: string | null
  bridgeToken: string
  activeWorkspace: WorkspaceInfo | null
  workspaces: Map<string, WorkspaceInfo>
  terminalWorkspace: Map<string, string>
  activeProjects: Map<string, ActiveProject>
  lastAgents: Map<string, Record<string, unknown>[]>
  discoveredWorksRoot: string | null
  corpusDir: string
  refreshGeneration: number
  disposables: Disposable[]
}

let runtime: Runtime | null = null
let settingsCache: Record<string, any> = {}
/** The `enableLanAccess` value the running servers were last reconciled to. */
let lastAppliedLanAccess = false
/** The `lanAccessPort` value the running servers were last reconciled to. */
let lastAppliedLanAccessPort = 10001
/** Serializes settings-change handling so overlapping events never restart concurrently. */
let settingsChangeChain: Promise<void> = Promise.resolve()
/** A short timer that folds rapid successive settings changes into one pass. */
let settingsChangeTimer: ReturnType<typeof setTimeout> | null = null
let settingsChangePending = false
/** How long a burst of settings events is collected before the latest target is applied. */
const SETTINGS_CHANGE_DEBOUNCE_MS = 50
/** The key the server process will spawn with: the stored secret, else the ambient variable. */
let effectiveZhuqueApiKey = ''

function log(message: string): void {
  try {
    runtime?.orca.log(message)
  } catch {
    // Logging is best effort.
  }
}

async function loadSettings(orca: OrcaWorkerApi): Promise<void> {
  try {
    settingsCache = (await orca.settings.get()) as Record<string, any>
  } catch {
    settingsCache = {}
  }
}

function workbenchSettings(): WorkbenchSettings {
  return {
    autoStartServer: settingsCache.autoStartServer !== false,
    defaultPort: Number(settingsCache.defaultPort) || 0,
    enableLanReader: settingsCache.enableLanReader === true,
    enableLanAccess: settingsCache.enableLanAccess === true,
    lanAccessPort: normalizeLanAccessPort(settingsCache.lanAccessPort),
    lanReaderPort: Number(settingsCache.lanReaderPort) || 10000,
    zhuqueApiKey: effectiveZhuqueApiKey,
  }
}

/**
 * The notification text for a LAN access switch change.
 *
 * @param enabled - whether LAN access is now on.
 * @param lanUrls - the LAN URLs the restarted server reported, if any.
 * @returns the message shown to the writer.
 */
export function lanAccessNotification(enabled: boolean, lanUrls: string[]): string {
  if (!enabled) return '已关闭局域网访问，已恢复仅本机访问'
  const urls = Array.isArray(lanUrls)
    ? lanUrls.filter((url) => typeof url === 'string' && url !== '')
    : []
  if (urls.length > 0) return `已开启局域网访问：${urls.join(', ')}`
  return '已开启局域网访问，但未检测到可用局域网地址，请检查网络连接'
}

/**
 * The notification text for a LAN access port change.
 *
 * @param lanUrls - the LAN URLs the restarted server reported, if any.
 * @returns the message shown to the writer.
 */
export function lanPortChangeNotification(lanUrls: string[]): string {
  const urls = Array.isArray(lanUrls)
    ? lanUrls.filter((url) => typeof url === 'string' && url !== '')
    : []
  if (urls.length > 0) return `局域网访问端口已更新：${urls.join(', ')}`
  return '局域网访问端口已更新，但未检测到可用局域网地址，请检查网络连接'
}

/**
 * The `lan:` line `novelWorkbench.showStatus` prints, covering all three states.
 *
 * @param server - the workspace's server state, or null when it is not running.
 * @returns the status line.
 */
export function lanStatusLine(server: { lanEnabled: boolean; lanUrls: string[] } | null): string {
  if (!server || server.lanEnabled !== true) return 'lan: 未开启'
  if (Array.isArray(server.lanUrls) && server.lanUrls.length > 0) return `lan: ${server.lanUrls.join(', ')}`
  return 'lan: 未检测到可用局域网地址，请检查网络连接'
}

/**
 * Whether a root is the main checkout (a real `.git` directory), the one that owns the fixed LAN access port.
 *
 * @param root - the workspace root.
 * @returns true when `.git` is a directory.
 */
function isMainCheckoutRoot(root: string): boolean {
  try {
    return statSync(`${root}/.git`).isDirectory()
  } catch {
    return false
  }
}

/**
 * Pick the LAN URLs a notification should show: the main checkout first, then the
 * active workspace, then any restarted server that reported addresses. A worktree's random port
 * must not win over the main checkout's bookmark-friendly one.
 *
 * @param servers - the servers that were just restarted or started.
 * @param activeWorkspaceId - the workspace the writer is looking at, if any.
 * @returns the URLs to show, or null when none reported any.
 */
export function selectLanUrls(
  servers: { workspaceId: string; rootKey: string; port: number; lanUrls: string[] }[],
  activeWorkspaceId: string | null,
): string[] | null {
  const withUrls = servers.filter((server) => Array.isArray(server.lanUrls) && server.lanUrls.length > 0)
  if (withUrls.length === 0) return null
  const preferred = withUrls.find((server) => isMainCheckoutRoot(server.rootKey))
    ?? withUrls.find((server) => server.workspaceId === activeWorkspaceId)
    ?? withUrls[0]
  return preferred.lanUrls
}

function detectSettings() {
  return {
    novelRepoPath: typeof settingsCache.novelRepoPath === 'string' ? settingsCache.novelRepoPath : undefined,
    corpusDir: typeof settingsCache.corpusDir === 'string' ? settingsCache.corpusDir : undefined,
    linkedBotName: typeof settingsCache.linkedBotName === 'string' ? settingsCache.linkedBotName : undefined,
  }
}

function dispatchTarget(): 'bot' | 'workspace-agent' {
  return settingsCache.dispatchTarget === 'workspace-agent' ? 'workspace-agent' : 'bot'
}

function splitDirection(): 'right' | 'left' | 'down' | 'up' {
  const value = String(settingsCache.splitDirection || 'right')
  return value === 'left' || value === 'down' || value === 'up' ? value : 'right'
}

function defaultAgent(): string {
  const value = String(settingsCache.defaultAgent || 'auto')
  return value === 'codex' || value === 'claude' || value === 'antigravity' ? value : 'auto'
}

async function resolveBridgeToken(orca: OrcaWorkerApi): Promise<string> {
  const stored = await orca.storage.get('bridgeToken')
  if (typeof stored === 'string' && stored.length >= 16) return stored
  const token = randomBytes(32).toString('hex')
  await orca.storage.set('bridgeToken', token)
  return token
}

function statusText(active: ActiveProject | null): string {
  const text = active?.title ? `Novel · ${active.title}` : 'Novel'
  return text.slice(0, 64)
}

async function updateStatusBar(state: Runtime, text: string): Promise<void> {
  try {
    await state.orca.host.call('statusBar.update', { id: 'workbench', visible: true, text })
  } catch (error) {
    log(`statusBar.update failed: ${String(error)}`)
  }
}

async function hideStatusBar(state: Runtime): Promise<void> {
  try {
    await state.orca.host.call('statusBar.update', { id: 'workbench', visible: false })
  } catch (error) {
    log(`statusBar.update (hide) failed: ${String(error)}`)
  }
}

async function notify(state: Runtime, title: string, body: string): Promise<void> {
  try {
    await state.orca.host.call('notifications.show', { title, body })
  } catch {
    // A missed notification must not break the command.
  }
}

/**
 * Whether the plugin's secrets file is protected by the OS keyring.
 *
 * The check is a host method (`secrets.protection`, host API 1.1) rather than a member of
 * `orca.secrets`; `null` means this Orca cannot say, which is treated as unprotected.
 *
 * @param orca - the worker API.
 * @returns the host's answer, or null when it does not offer the method.
 */
async function secretProtection(orca: OrcaWorkerApi): Promise<{ status?: string } | null> {
  if (!orca.host.has('secrets.protection')) return null
  return await orca.host.call('secrets.protection', {})
}

/**
 * Restart every workbench server this worker knows is running, so it spawns again with the
 * new key, then take over the ones it does not know about: a reload starts with nothing in memory,
 * and only the stored records still say those are up. A failure is logged: the key is still
 * stored, and the writer can restart by hand.
 *
 * @param state - the runtime.
 */
async function restartRunningServers(state: Runtime): Promise<void> {
  for (const server of [...state.servers.states.values()]) {
    try {
      await state.servers.restartServer({ workspaceId: server.workspaceId, path: server.rootKey })
    } catch (error) {
      log(`restart after the Zhuque key changed failed for ${server.rootKey}: ${String(error)}`)
    }
  }
  await state.servers.adoptAndReconcile(keyFingerprint(effectiveZhuqueApiKey))
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

function minimalWorkspaceForServer(server: ServerState): WorkspaceInfo {
  return {
    workspaceId: server.workspaceId,
    path: server.path,
    hostId: 'local',
    kind: 'worktree',
    branch: null,
    worksRoot: server.rootKey,
    worksRootValid: true,
    isNovelWorksRoot: true,
    isLinkedBotWindow: false,
    isWorkbenchWindow: true,
    paneWorktreeSelector: `path:${server.path}`,
    terminals: [],
  }
}

/**
 * Restart one workspace's server, open (or reuse) its workbench tab, and close any tab still
 * pointing at the previous origin. Shared by `novelWorkbench.restartServer` and the automatic
 * restart when LAN access is switched on or off.
 *
 * @param state - the runtime.
 * @param workspace - the workspace whose server restarts.
 * @returns the new server state, the open result, and the previous URL when one was running.
 */
async function restartServerAndReconcile(
  state: Runtime,
  workspace: WorkspaceInfo,
  options: { open?: boolean } = {},
): Promise<{ server: ServerState; opened: Record<string, unknown>; previousUrl: string | null }> {
  const previous = await state.servers.statusForWorkspace(workspace.worksRoot)
  const previousUrl = previous?.url ?? null
  const server = await state.servers.restartServer({ workspaceId: workspace.workspaceId, path: workspace.worksRoot })
  let opened: Record<string, unknown> = { ok: false, skipped: true }
  if (options.open !== false) {
    opened = await openWorkbench({
      serverUrl: server.url,
      workspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      worktreeSelector: workspace.paneWorktreeSelector,
      splitDirection: splitDirection(),
      theme: 'auto',
    })
  }
  if (previousUrl !== null) {
    const oldOrigin = originOf(previousUrl)
    const newOrigin = originOf(server.url)
    if (oldOrigin && newOrigin && oldOrigin !== newOrigin) {
      await closeStaleWorkbenchTabs(oldOrigin, workspace.workspaceId, {
        worktreeSelector: workspace.paneWorktreeSelector,
      })
    }
  }
  return { server, opened, previousUrl }
}

/**
 * Apply a change to the `enableLanAccess` setting: restart every running server, or start the
 * active workspace's server when auto-start is on, then notify the writer. A failed restart is
 * logged and reported, never thrown at the settings change.
 *
 * @param state - the runtime.
 * @param enabled - whether LAN access is now on.
 */
async function handleLanAccessChange(
  state: Runtime,
  enabled: boolean,
  reason: 'enable' | 'port' = 'enable',
): Promise<void> {
  const running = [...state.servers.states.values()]
  const activeId = state.activeWorkspace?.workspaceId ?? null
  const handledRoots = new Set<string>()
  const restarted: ServerState[] = []
  let failed = false
  for (const server of running) {
    if (handledRoots.has(server.rootKey)) continue
    handledRoots.add(server.rootKey)
    // A port change only affects the main checkout's fixed LAN port; worktrees always keep
    // their random isolated port, so restarting them would only churn ports and close tabs.
    if (reason === 'port' && !isMainCheckoutRoot(server.rootKey)) continue
    const workspace = state.workspaces.get(server.workspaceId) ?? minimalWorkspaceForServer(server)
    // Only the workspace the writer is looking at may steal focus; a server running in a
    // background window is restarted and its stale tab closed, never brought forward.
    const focus = activeId !== null && server.workspaceId === activeId
    try {
      const result = await restartServerAndReconcile(state, workspace, { open: focus })
      restarted.push(result.server)
    } catch (error) {
      failed = true
      log(`restart after LAN settings changed failed for ${server.rootKey}: ${String(error)}`)
      await notify(state, '网文创作工作台', `重启失败：${String(error)}`)
    }
  }
  const active = state.activeWorkspace
  if (
    active && active.isWorkbenchWindow && active.worksRootValid
    && !running.some((server) => server.workspaceId === active.workspaceId)
    && workbenchSettings().autoStartServer
    && (reason !== 'port' || isMainCheckoutRoot(active.worksRoot))
  ) {
    try {
      const ensured = await state.servers.ensureServer({ workspaceId: active.workspaceId, path: active.worksRoot })
      restarted.push(ensured)
    } catch (error) {
      failed = true
      log(`auto-start after LAN settings changed failed for ${active.worksRoot}: ${String(error)}`)
      await notify(state, '网文创作工作台', `重启失败：${String(error)}`)
    }
  }
  if (failed) return
  if (enabled && restarted.length === 0 && !workbenchSettings().autoStartServer) {
    await notify(state, '网文创作工作台', '设置已保存，工作台服务启动后生效')
    return
  }
  const lanUrls = selectLanUrls(restarted, activeId) ?? []
  await notify(state, '网文创作工作台', reason === 'port'
    ? lanPortChangeNotification(lanUrls)
    : lanAccessNotification(enabled, lanUrls))
}

async function listAgents(state: Runtime, workspaceId: string): Promise<Record<string, unknown>[]> {
  const minor = Number(state.orca.api?.minor ?? 10)
  const listed = minor >= 10
    ? await state.orca.host.call('agents.list', { workspaceId })
    : await state.orca.host.call('agents.list')
  const agents = (Array.isArray(listed?.agents) ? listed.agents : []) as unknown as Record<string, unknown>[]
  if (minor >= 10) return agents
  return agents.filter((row) => (
    !row || row.workspaceId === undefined || row.workspaceId === null || row.workspaceId === workspaceId
  ))
}

async function refreshAgents(state: Runtime, workspace: WorkspaceInfo): Promise<void> {
  try {
    const agents = await listAgents(state, workspace.workspaceId)
    state.lastAgents.set(workspace.workspaceId, agents)
    for (const agent of agents) {
      if (agent && typeof agent.terminalId === 'string' && agent.terminalId !== '') {
        state.terminalWorkspace.set(agent.terminalId, workspace.workspaceId)
      }
    }
  } catch (error) {
    log(`agents.list failed: ${String(error)}`)
  }
}

async function refreshWorkspace(
  state: Runtime,
  context?: { workspaceId?: string; branch: string; displayName: string; terminals: { id: string; title?: string }[] } | null,
): Promise<WorkspaceInfo | null> {
  const generation = state.refreshGeneration + 1
  state.refreshGeneration = generation
  let workspace: WorkspaceInfo | null = null
  try {
    const usableContext = context && context.workspaceId ? context : undefined
    workspace = await resolveWorkspace(state.orca, usableContext, detectSettings())
  } catch (error) {
    log(`workspace detection failed: ${String(error)}`)
  }
  if (generation !== state.refreshGeneration) return null
  if (!workspace || !workspace.isWorkbenchWindow) {
    state.activeWorkspace = null
    await hideStatusBar(state)
    return null
  }
  state.activeWorkspace = workspace
  state.workspaces.set(workspace.workspaceId, workspace)
  if (workspace.worksRootValid) state.discoveredWorksRoot = workspace.worksRoot
  for (const terminal of workspace.terminals) {
    if (terminal && typeof terminal.id === 'string') {
      state.terminalWorkspace.set(terminal.id, workspace.workspaceId)
    }
  }
  if (!state.activeProjects.has(workspace.workspaceId)) {
    const active = workspace.worksRootValid ? readActiveWork(workspace.worksRoot) : null
    if (active) state.activeProjects.set(workspace.workspaceId, active)
  }
  await updateStatusBar(state, statusText(state.activeProjects.get(workspace.workspaceId) ?? null))
  await refreshAgents(state, workspace)
  if (workbenchSettings().autoStartServer && workspace.worksRootValid) {
    void state.servers.ensureServer({ workspaceId: workspace.workspaceId, path: workspace.worksRoot }).catch((error) => {
      log(`auto-start workbench server failed: ${String(error)}`)
    })
  }
  return workspace
}

async function resolveDispatchWorkspace(state: Runtime, body: Record<string, any>): Promise<WorkspaceInfo | null> {
  const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : state.activeWorkspace?.workspaceId
  if (workspaceId) {
    const known = state.workspaces.get(workspaceId)
    if (known) return known
    try {
      const row = await findWorkspaceRow(state.orca, workspaceId)
      if (row && isLocalHost(row.hostId)) {
        const discovered = await resolveWorksRoot(state.orca, detectSettings())
        const workspace = classifyWorkspace(row, { ...detectSettings(), resolvedWorksRoot: discovered ?? '' })
        if (!workspace.isWorkbenchWindow) return state.activeWorkspace
        state.workspaces.set(workspace.workspaceId, workspace)
        return workspace
      }
    } catch (error) {
      log(`dispatch workspace lookup failed: ${String(error)}`)
    }
  }
  return state.activeWorkspace
}

async function handleDispatch(state: Runtime, body: Record<string, any>): Promise<Record<string, unknown>> {
  const workspace = await resolveDispatchWorkspace(state, body)
  if (!workspace || !workspace.isWorkbenchWindow) {
    return { ok: false, fallback: 'clipboard', reason: 'not_novel_works_workspace' }
  }
  const routing = body.routing && typeof body.routing === 'object' ? body.routing : null
  const payload = body.payload && typeof body.payload === 'object' ? body.payload : null
  const request: DispatchRequest = {
    mode: body.mode === 'orchestrated' || body.kind === 'orchestrated' ? 'orchestrated' : 'chat',
    dispatchTarget: body.dispatchTarget === 'workspace-agent' || body.dispatchTarget === 'bot'
      ? body.dispatchTarget
      : dispatchTarget(),
    prompt: typeof body.prompt === 'string' ? body.prompt : (typeof payload?.prompt === 'string' ? payload.prompt : ''),
    workspaceId: workspace.workspaceId,
    workspacePath: workspace.worksRoot,
    worksRoot: workspace.worksRoot,
    projectPath: typeof body.projectPath === 'string'
      ? body.projectPath
      : (typeof payload?.projectPath === 'string' ? payload.projectPath : undefined),
    projectSlug: typeof body.projectSlug === 'string'
      ? body.projectSlug
      : (typeof payload?.projectSlug === 'string' ? payload.projectSlug : undefined),
    workTitle: typeof body.workTitle === 'string'
      ? body.workTitle
      : (typeof payload?.workTitle === 'string' ? payload.workTitle : undefined),
    subject: typeof body.subject === 'string' ? body.subject : undefined,
    botName: detectSettings().linkedBotName,
    agent: typeof body.agent === 'string' ? body.agent : (typeof routing?.agent === 'string' ? routing.agent : null),
    model: typeof body.model === 'string' ? body.model : (typeof routing?.model === 'string' ? routing.model : null),
    effort: typeof body.effort === 'string' ? body.effort : (typeof routing?.effort === 'string' ? routing.effort : null),
    spec: body.spec ?? payload?.spec ?? body.prompt ?? payload?.task ?? body.task ?? payload,
    task: body.task,
    routing,
  }
  const result = await state.dispatcher.dispatch(request)
  if (result.ok === true && typeof result.terminalId === 'string' && result.terminalId !== '') {
    state.terminalWorkspace.set(result.terminalId, workspace.workspaceId)
  }
  return result
}

async function handleActiveProject(
  state: Runtime,
  workspaceId: string | null,
  activeProject: ActiveProject | null,
): Promise<void> {
  const incomingId = workspaceId || state.activeWorkspace?.workspaceId || null
  if (!incomingId) return
  let known = state.workspaces.get(incomingId) ?? null
  if (!known) {
    try {
      const row = await findWorkspaceRow(state.orca, incomingId)
      if (row && isLocalHost(row.hostId)) {
        const discovered = await resolveWorksRoot(state.orca, detectSettings())
        const classified = classifyWorkspace(row, { ...detectSettings(), resolvedWorksRoot: discovered ?? '' })
        if (classified.isWorkbenchWindow) {
          state.workspaces.set(classified.workspaceId, classified)
          known = classified
        }
      }
    } catch (error) {
      log(`active-project workspace lookup failed: ${String(error)}`)
    }
  }
  const worksRoot = known?.worksRoot ?? state.activeWorkspace?.worksRoot ?? null
  const ids = new Set<string>([incomingId])
  if (worksRoot) {
    for (const workspace of state.workspaces.values()) {
      if (workspace.isWorkbenchWindow && workspace.worksRoot === worksRoot) ids.add(workspace.workspaceId)
    }
  }
  for (const id of ids) {
    if (activeProject) state.activeProjects.set(id, activeProject)
    else state.activeProjects.delete(id)
  }
  if (state.activeWorkspace && ids.has(state.activeWorkspace.workspaceId)) {
    await updateStatusBar(state, statusText(activeProject))
  }
}

function promptHookHandler(state: Runtime) {
  return createPromptHook({
    isEnabled: () => settingsCache.injectActiveWorkHook !== false,
    getActiveProject: (terminalId: string) => {
      const workspaceId = state.terminalWorkspace.get(terminalId)
      if (!workspaceId) return null
      return state.activeProjects.get(workspaceId) ?? null
    },
  })
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  await loadSettings(orca)
  lastAppliedLanAccess = settingsCache.enableLanAccess === true
  lastAppliedLanAccessPort = normalizeLanAccessPort(settingsCache.lanAccessPort)
  settingsChangeChain = Promise.resolve()
  settingsChangePending = false
  settingsChangeTimer = null
  const bridgeToken = await resolveBridgeToken(orca)
  const holder: { current: Runtime | null } = { current: null }

  const bridge = await startBridgeServer({
    token: bridgeToken,
    plugin: 'novel-workbench',
    version: '0.1.0',
    onDispatch: (payload) => (holder.current
      ? handleDispatch(holder.current, payload)
      : { ok: false, fallback: 'clipboard', reason: 'worker_starting' }),
    onActiveProject: (workspaceId, activeProject) => (holder.current
      ? handleActiveProject(holder.current, workspaceId, activeProject)
      : undefined),
    onAgents: () => {
      const current = holder.current
      if (!current?.activeWorkspace) return []
      return current.lastAgents.get(current.activeWorkspace.workspaceId) ?? []
    },
    getDispatchTarget: () => dispatchTarget(),
    getLinkedBotName: () => detectSettings().linkedBotName || '白金网络作家',
    log,
  })

  const servers = createServerManager({
    bridgeUrl: bridge.url,
    bridgeToken,
    getSettings: async () => workbenchSettings(),
    storage: orca.storage,
    getKeyFingerprint: () => keyFingerprint(effectiveZhuqueApiKey),
    log,
  })
  const dispatcher = createAgentDispatcher({
    host: orca.host,
    runCli: createCliRunner(),
    defaultAgent: () => defaultAgent(),
    defaultDispatchTarget: () => dispatchTarget(),
    linkedBotName: () => detectSettings().linkedBotName || '白金网络作家',
    storage: orca.storage,
    apiMinor: () => orca.api.minor,
    log,
  })
  const state: Runtime = {
    orca,
    bridge,
    servers,
    dispatcher,
    mcpHttp: null,
    mcpError: null,
    bridgeToken,
    activeWorkspace: null,
    workspaces: new Map(),
    terminalWorkspace: new Map(),
    activeProjects: new Map(),
    lastAgents: new Map(),
    discoveredWorksRoot: null,
    corpusDir: '',
    refreshGeneration: 0,
    disposables: [],
  }
  holder.current = state
  runtime = state

  // The key is stored encrypted, so the plaintext setting is only ever an input: it is moved
  // into the secrets file and blanked here, before any server can spawn with it.
  const zhuqueKey = createZhuqueKey({
    settings: () => settingsCache,
    writeSetting: async (key, value) => {
      await orca.settings.set(key, value)
      // The cache is what the migration reads next: it must not still hold the plaintext.
      settingsCache = { ...settingsCache, [key]: value }
    },
    readSecret: (key) => orca.secrets.get(key),
    writeSecret: (key, value) => orca.secrets.set(key, value),
    protection: () => secretProtection(orca),
    env: () => process.env[ZHUQUE_ENV_KEY],
    notifyUnprotected: () => notify(state, '网文创作工作台', '当前系统没有可用的钥匙串，朱雀密钥未保存'),
    restart: () => restartRunningServers(state),
    onEffective: (key) => { effectiveZhuqueApiKey = key },
    log,
  })
  state.disposables.push(zhuqueKey)
  // The migration republishes the key; a read that failed leaves the last known value in place
  // and says so, rather than blanking it.
  const { keyReliable } = await zhuqueKey.migrate()
  // A reload starts with nothing in memory, so a server that survived it is still up and its
  // bridge registration died with the worker that reloaded. Taking it over again is safe in every
  // case — liveness, `states`, bridge — and only the restart that follows depends on the key: an
  // unreadable secrets file means the key is unknown, so `null` adopts and restarts nothing.
  await servers.adoptAndReconcile(keyReliable ? keyFingerprint(effectiveZhuqueApiKey) : null)

  state.corpusDir = await resolveCorpusDir(orca, detectSettings())
  state.discoveredWorksRoot = await resolveWorksRoot(orca, detectSettings())

  state.mcpHttp = await startMcpHttpServer({
    port: DEFAULT_MCP_PORT,
    getWorkspaceRoot: () => pickWorkspaceRoot({
      active: state.activeWorkspace,
      configured: resolveConfiguredWorksRoot(detectSettings()),
      discovered: state.discoveredWorksRoot,
    }),
    discoverWorkspaceRoot: () => resolveWorksRoot(orca, detectSettings()),
    getToolDefaults: async () => ({
      corpus_dir: state.corpusDir,
      samples_dir: process.env.NOVEL_WORKBENCH_SAMPLES_DIR || undefined,
    }),
    log: (message) => log(`mcp http: ${message}`),
  }).catch((error) => {
    log(`mcp http failed to start: ${String(error)}`)
    state.mcpError = String(error)
    return null
  })

  const applySettings = async (): Promise<void> => {
    await loadSettings(orca)
    state.corpusDir = await resolveCorpusDir(orca, detectSettings())
    state.discoveredWorksRoot = await resolveWorksRoot(orca, detectSettings())
    // Before the workspace refresh, which may start a server: a new key must be in the
    // settings the server spawns with, and a changed one restarts the servers already up.
    await zhuqueKey.migrate()
    const nextLanAccess = settingsCache.enableLanAccess === true
    const nextLanAccessPort = normalizeLanAccessPort(settingsCache.lanAccessPort)
    // Compare against the value the running servers were last reconciled to, not the value
    // whichever event happened to see: a rapid on/off burst that lands back on the last target
    // changes nothing and restarts nothing.
    const lanAccessChanged = nextLanAccess !== lastAppliedLanAccess
    const lanPortChanged = nextLanAccessPort !== lastAppliedLanAccessPort
    lastAppliedLanAccess = nextLanAccess
    lastAppliedLanAccessPort = nextLanAccessPort
    if (lanAccessChanged) {
      await handleLanAccessChange(state, nextLanAccess)
    } else if (nextLanAccess && lanPortChanged) {
      await handleLanAccessChange(state, true, 'port')
    }
    await refreshWorkspace(state)
  }

  const scheduleSettings = (): void => {
    settingsChangePending = true
    if (settingsChangeTimer !== null) return
    settingsChangeTimer = setTimeout(() => {
      settingsChangeTimer = null
      if (!settingsChangePending) return
      settingsChangePending = false
      settingsChangeChain = settingsChangeChain
        .then(applySettings)
        .catch((error) => { log(`settings change handling failed: ${String(error)}`) })
    }, SETTINGS_CHANGE_DEBOUNCE_MS)
  }

  state.disposables.push({
    dispose: () => {
      if (settingsChangeTimer !== null) clearTimeout(settingsChangeTimer)
      settingsChangeTimer = null
      settingsChangePending = false
    },
  })
  state.disposables.push(orca.settings.onDidChange(scheduleSettings))
  state.disposables.push(orca.hooks.on('agent.prompt.before', promptHookHandler(state)))

  state.disposables.push(orca.events.on('workspace.changed', async ({ context }) => {
    await refreshWorkspace(state, context)
  }))
  state.disposables.push(orca.events.on('workspace.removed', async (payload) => {
    const removedId = payload?.workspaceListId ?? payload?.workspaceId
    if (removedId) {
      state.workspaces.delete(removedId)
      state.activeProjects.delete(removedId)
      state.lastAgents.delete(removedId)
      for (const [terminalId, workspaceId] of state.terminalWorkspace) {
        if (workspaceId === removedId) state.terminalWorkspace.delete(terminalId)
      }
    }
    if (typeof payload?.path === 'string' && payload.path !== '') {
      try {
        await state.servers.stopForWorkspace(payload.path)
      } catch (error) {
        log(`workspace.removed cleanup failed: ${String(error)}`)
      }
    }
    if (
      state.activeWorkspace
      && payload?.path === state.activeWorkspace.path
      && (!removedId || removedId === state.activeWorkspace.workspaceId)
    ) {
      state.activeWorkspace = null
      await hideStatusBar(state)
    }
  }))
  state.disposables.push(orca.events.on('agent.status.changed', (payload) => {
    const terminalId = payload?.terminalId
    if (!terminalId) return
    const workspaceId = payload?.workspaceListId
      ?? payload?.workspaceId
      ?? state.terminalWorkspace.get(terminalId)
      ?? null
    if (!workspaceId) return
    state.terminalWorkspace.set(terminalId, workspaceId)
    const bucket = state.lastAgents.get(workspaceId) ?? []
    const index = bucket.findIndex((row) => row?.terminalId === terminalId)
    const row = {
      terminalId,
      title: payload?.title ?? null,
      agent: index >= 0 ? bucket[index]?.agent ?? null : null,
      state: payload?.state ?? 'working',
      stateStartedAt: payload?.mainAgent?.stateStartedAt ?? payload?.receivedAt ?? Date.now(),
    }
    if (index >= 0) bucket[index] = { ...bucket[index], ...row }
    else bucket.push(row)
    state.lastAgents.set(workspaceId, bucket)
  }))

  state.disposables.push(orca.commands.register('novelWorkbench.open', async () => {
    const workspace = state.activeWorkspace ?? await refreshWorkspace(state)
    if (!workspace || !workspace.isWorkbenchWindow) return '当前工作区不是网文创作工作台窗口'
    if (!workspace.worksRootValid) {
      const message = `作品仓库不可用：${workspace.worksRoot}。请检查设置 novelRepoPath。`
      await notify(state, '网文创作工作台', message)
      return message
    }
    try {
      const server = await state.servers.ensureServer({ workspaceId: workspace.workspaceId, path: workspace.worksRoot })
      const opened = await openWorkbench({
        serverUrl: server.url,
        workspaceId: workspace.workspaceId,
        workspacePath: workspace.path,
        worktreeSelector: workspace.paneWorktreeSelector,
        splitDirection: splitDirection(),
        theme: 'auto',
      })
      if (opened.ok !== true) {
        await notify(state, '网文创作工作台', `打开失败：${String(opened.reason || 'unknown')}`)
        return `打开失败：${String(opened.reason || 'unknown')}`
      }
      return `网文创作工作台已打开：${server.url}`
    } catch (error) {
      await notify(state, '网文创作工作台', String(error))
      return `打开失败：${String(error)}`
    }
  }))

  state.disposables.push(orca.commands.register('novelWorkbench.restartServer', async () => {
    const workspace = state.activeWorkspace ?? await refreshWorkspace(state)
    if (!workspace || !workspace.isWorkbenchWindow) return '当前工作区不是网文创作工作台窗口'
    if (!workspace.worksRootValid) return `作品仓库不可用：${workspace.worksRoot}。请检查设置 novelRepoPath。`
    try {
      const { server, opened } = await restartServerAndReconcile(state, workspace)
      if (opened.ok !== true) {
        const reason = String(opened.reason || 'unknown')
        await notify(state, '网文创作工作台', `已重启，但打开失败：${reason}`)
        return `网文创作工作台已重启（${server.url}），但打开失败：${reason}`
      }
      return `网文创作工作台已重启：${server.url}`
    } catch (error) {
      await notify(state, '网文创作工作台', `重启失败：${String(error)}`)
      return `重启失败：${String(error)}`
    }
  }))

  state.disposables.push(orca.commands.register('novelWorkbench.showStatus', async () => {
    const workspace = state.activeWorkspace ?? await refreshWorkspace(state)
    if (!workspace || !workspace.isWorkbenchWindow) return '当前工作区不是网文创作工作台窗口'
    const server = await state.servers.statusForWorkspace(workspace.worksRoot)
    const active = state.activeProjects.get(workspace.workspaceId)
    return [
      '网文创作工作台',
      `workspace: ${workspace.workspaceId}`,
      `window: ${workspace.path}${workspace.isLinkedBotWindow ? '（关联 Bot 窗口）' : ''}`,
      `worksRoot: ${workspace.worksRoot}${workspace.worksRootValid ? '' : '（不可用）'}`,
      `server: ${server ? `${server.url} (pid ${server.pid})` : '未运行'}`,
      lanStatusLine(server),
      `mcp: ${state.mcpHttp ? state.mcpHttp.url : `未启动${state.mcpError ? `（${state.mcpError}）` : ''}`}`,
      `bridge: ${state.bridge.url}`,
      `dispatchTarget: ${dispatchTarget()}`,
      `active work: ${active ? `${active.title} (${active.path})` : '无'}`,
    ].join('\n')
  }))

  await refreshWorkspace(state)
}

export async function deactivate(): Promise<void> {
  const state = runtime
  runtime = null
  if (!state) return
  for (const disposable of state.disposables) {
    try { disposable.dispose() } catch { /* best effort */ }
  }
  state.servers?.deactivate()
  try {
    await state.mcpHttp?.close()
  } catch {
    // The worker is stopping; a closed listener is expected.
  }
  try {
    await state.bridge?.close()
  } catch {
    // The worker is stopping; a closed bridge socket is expected.
  }
}
